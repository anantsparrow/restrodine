//go:build windows

package edge

import (
	"fmt"
	"os"
	"sort"
	"strings"
	"time"

	"golang.org/x/sys/windows/registry"
)

// Bluetooth receipt printers on Windows. Pairing one in Windows' Bluetooth settings doesn't install a
// printer: Windows gives it a serial port ("Standard Serial over Bluetooth link (COM5)"), and ESC/POS bytes
// written to that port print. We find these ports in the registry, name them after the paired device, and
// keep the printer's Bluetooth address ("bt:<MAC>", like the Android app) so re-pairing, which can move it
// to another COM port, doesn't break printing.

const (
	sppKeys     = `SYSTEM\CurrentControlSet\Enum\BTHENUM`
	pairedKeys  = `SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices`
	sppService  = "{00001101-0000-1000-8000-00805f9b34fb}" // Serial Port Profile
	btOpenLimit = 25 * time.Second
)

type btPort struct {
	mac, name, port string
}

// btSerialPorts lists the outgoing Bluetooth serial ports of paired devices.
func btSerialPorts() []btPort {
	root, err := registry.OpenKey(registry.LOCAL_MACHINE, sppKeys, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil
	}
	defer root.Close()
	services, _ := root.ReadSubKeyNames(-1)
	var out []btPort
	seen := map[string]bool{}
	for _, svc := range services {
		if !strings.HasPrefix(strings.ToLower(svc), sppService) {
			continue
		}
		sk, err := registry.OpenKey(root, svc, registry.ENUMERATE_SUB_KEYS)
		if err != nil {
			continue
		}
		insts, _ := sk.ReadSubKeyNames(-1)
		sk.Close()
		for _, inst := range insts {
			// Instance ids end in "&<12 hex digits of the address>_C00000000"; all zeros is an incoming port.
			mac := inst
			if i := strings.LastIndex(mac, "_"); i > 0 {
				mac = mac[:i]
			}
			if i := strings.LastIndex(mac, "&"); i >= 0 {
				mac = mac[i+1:]
			}
			mac = strings.ToUpper(mac)
			if len(mac) != 12 || mac == "000000000000" || seen[mac] {
				continue
			}
			pk, err := registry.OpenKey(root, svc+`\`+inst+`\Device Parameters`, registry.QUERY_VALUE)
			if err != nil {
				continue
			}
			port, _, err := pk.GetStringValue("PortName")
			pk.Close()
			if err != nil || !strings.HasPrefix(strings.ToUpper(port), "COM") {
				continue
			}
			name, ok := pairedName(mac)
			if !ok {
				continue // no longer paired
			}
			if notAPrinter(mac) {
				continue // earbuds, phones and the like have serial ports too
			}
			seen[mac] = true
			out = append(out, btPort{mac: colonMAC(mac), name: name, port: port})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].name < out[j].name })
	return out
}

// pairedName is the paired device's name, and whether it is still paired.
func pairedName(mac string) (string, bool) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, pairedKeys+`\`+strings.ToLower(mac), registry.QUERY_VALUE)
	if err != nil {
		return "", false
	}
	defer k.Close()
	raw, _, err := k.GetBinaryValue("Name")
	name := strings.TrimSpace(strings.TrimRight(string(raw), "\x00"))
	if err != nil || name == "" {
		name = "Bluetooth printer " + colonMAC(mac)
	}
	return name, true
}

// notAPrinter says a paired device calls itself something that is never a receipt printer. Every Bluetooth
// device reports a class (the COD value Windows keeps): its major class is bits 8-12. Printers say Imaging
// (6), or nothing useful (0, 31), so only the clear non-printers are skipped.
func notAPrinter(mac string) bool {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, pairedKeys+`\`+strings.ToLower(mac), registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	cod, _, err := k.GetIntegerValue("COD")
	if err != nil {
		return false
	}
	switch (cod >> 8) & 0x1f {
	case 1, 2, 4, 5, 7, 8, 9: // computer, phone, audio/video, keyboard/mouse, wearable, toy, health
		return true
	}
	return false
}

func colonMAC(m string) string {
	var b strings.Builder
	for i := 0; i < len(m); i += 2 {
		if i > 0 {
			b.WriteByte(':')
		}
		b.WriteString(m[i : i+2])
	}
	return b.String()
}

func bluetoothPrinters() []FoundPrinter {
	var out []FoundPrinter
	for _, p := range btSerialPorts() {
		out = append(out, FoundPrinter{Address: "bt:" + p.mac, Name: p.name + " (Bluetooth, " + p.port + ")", Kind: "bluetooth"})
	}
	return out
}

// bluetoothPrint writes to the printer's Bluetooth serial port. Opening the port is what connects to the
// printer, which waits a long time when the printer is off or out of range, so it has a time limit.
func bluetoothPrint(mac string, data []byte) error {
	var port string
	for _, p := range btSerialPorts() {
		if strings.EqualFold(p.mac, mac) {
			port = p.port
		}
	}
	if port == "" {
		return fmt.Errorf("the Bluetooth printer %s isn't paired with this computer: pair it in Windows' Bluetooth settings", mac)
	}
	done := make(chan error, 1)
	go func() {
		f, err := os.OpenFile(`\\.\`+port, os.O_WRONLY, 0)
		if err != nil {
			done <- fmt.Errorf("couldn't connect to the Bluetooth printer on %s: check it's on and near the computer", port)
			return
		}
		defer f.Close()
		if _, err := f.Write(data); err != nil {
			done <- fmt.Errorf("sending to the Bluetooth printer failed: %v", err)
			return
		}
		done <- nil
	}()
	select {
	case err := <-done:
		return err
	case <-time.After(btOpenLimit):
		return fmt.Errorf("the Bluetooth printer on %s didn't answer: check it's on and near the computer", port)
	}
}
