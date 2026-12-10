package edge

// Restrodine for Windows prints by itself: no separate agent to install. The computer is the restaurant's
// print agent (made when it was registered), takes kitchen tickets and bills from the same queue the
// standalone agent uses, and sends them as ESC/POS to:
//   - printers installed in Windows (USB thermal printers, shared printers): address "windows:<name>",
//     written RAW through the Windows print spooler;
//   - network printers: address "host:port", over TCP (port 9100);
//   - Bluetooth printers paired with the Windows computer: address "bt:<MAC>", written to the serial port
//     Windows made for it (bluetooth_windows.go);
//   - in the Android app: Bluetooth printers ("bt:<MAC>") and printers on the phone's USB port
//     ("usb:<vendor>:<product>"), through the app's own print service (RD_NATIVE_PRINT), which talks to
//     Android's Bluetooth and USB.
// It also looks for printers (Windows' list, and anything answering on port 9100 on the local network)
// and reports them, so the Printers page can offer them and the first one is set up automatically.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

type printJob struct {
	ID      string `json:"id"`
	Printer string `json:"printer"`
	Address string `json:"address"`
	Copies  int    `json:"copies"`
	Data    string `json:"data"`
}

type FoundPrinter struct {
	Address string `json:"address"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
}

// virtual printers Windows ships with: never receipt printers.
var virtualPrinters = []string{"microsoft print to pdf", "microsoft xps document writer", "onenote", "fax", "send to onenote", "adobe pdf", "anydesk", "pdf"}

// RunPrinting serves the print queue through base, the app's own API address (it reaches the cloud online
// and this computer's copy offline, so tickets print either way).
func (e *Engine) RunPrinting(ctx context.Context, base string) {
	base = strings.TrimRight(base, "/")
	client := &http.Client{Timeout: 45 * time.Second}
	wait := time.Second
	lastScan := time.Time{}
	lastHeal := time.Time{}
	for ctx.Err() == nil {
		d := e.dev()
		// Searching works without anything set up: the list is kept here and sent once printing is set up.
		if time.Since(lastScan) > 30*time.Minute || e.takeScanRequest() {
			lastScan = time.Now()
			token := ""
			if d != nil {
				token = d.PrintToken
			}
			go e.ScanPrinters(ctx, base, token)
		}
		if d == nil {
			sleep(ctx, 3*time.Second)
			continue
		}
		if d.PrintToken == "" {
			// Printing was removed online (or never set up): the computer gets a new key with its own token.
			if time.Since(lastHeal) > time.Minute {
				lastHeal = time.Now()
				if err := e.healPrinting(ctx); err != nil {
					log.Printf("printing: set up again: %v", err)
					e.setPrintError(err.Error())
				} else {
					lastScan = time.Time{}
				}
			}
			sleep(ctx, 3*time.Second)
			continue
		}
		jobs, err := e.fetchJobs(ctx, client, base, d.PrintToken)
		if err != nil {
			if ctx.Err() == nil {
				e.setPrintError(err.Error())
			}
			sleep(ctx, wait)
			if wait < 15*time.Second {
				wait *= 2
			}
			continue
		}
		wait = time.Second
		e.setPrintError("")
		for _, j := range jobs {
			perr := printOne(j)
			if perr != nil {
				log.Printf("print %s: %v", j.Printer, perr)
			}
			body := map[string]any{"ok": perr == nil}
			if perr != nil {
				body["error"] = perr.Error()
			}
			if err := postJSON(ctx, client, base+"/agent/jobs/"+j.ID, d.PrintToken, body, nil); err != nil {
				log.Printf("print report %s: %v", j.ID, err)
			}
		}
	}
}

func sleep(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

func (e *Engine) fetchJobs(ctx context.Context, c *http.Client, base, token string) ([]printJob, error) {
	req, _ := http.NewRequestWithContext(ctx, "GET", base+"/agent/jobs", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Agent-Version", "desktop-"+e.AppVersion)
	res, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if res.StatusCode == 401 {
		var ce struct{ Error struct{ Code string } }
		_ = json.Unmarshal(raw, &ce)
		if ce.Error.Code == "unknown_agent" {
			// This computer's print agent was deleted online. Forget its key so the app sets the computer up
			// again with the signed-in manager, which makes a new one.
			e.dropPrintToken(ctx, token)
			return nil, errors.New("printing was removed online: sign in again as the owner or a manager to set it up")
		}
		// Not in the local copy yet (just registered): wait for the next sync.
		sleep(ctx, 20*time.Second)
		return nil, errors.New("printing is waiting for this computer's setup to sync")
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("print queue answered %d", res.StatusCode)
	}
	var out struct{ Jobs []printJob }
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out.Jobs, nil
}

// dropPrintToken forgets a print agent key the cloud refused, unless the computer has since got a new one.
func (e *Engine) dropPrintToken(ctx context.Context, token string) {
	e.mu.Lock()
	if e.device == nil || e.device.PrintToken != token {
		e.mu.Unlock()
		return
	}
	e.device.PrintToken = ""
	d := *e.device
	e.mu.Unlock()
	if err := e.putState(ctx, nil, "device", d); err != nil {
		log.Printf("printing: forget removed agent: %v", err)
	}
}

type agentError struct {
	Status int
	Code   string
}

func (a *agentError) Error() string { return fmt.Sprintf("status %d %s", a.Status, a.Code) }

// healPrinting asks the cloud for a new print key with the computer's own token, so a computer whose printing
// was removed online prints again without anyone signing in.
func (e *Engine) healPrinting(ctx context.Context) error {
	e.mu.Lock()
	if e.device == nil {
		e.mu.Unlock()
		return nil
	}
	tok := e.device.Token
	e.mu.Unlock()
	var out struct {
		PrintToken string `json:"printToken"`
	}
	if err := e.call(ctx, "POST", "/desktop/print-agent", tok, map[string]any{}, &out); err != nil {
		e.setError(err)
		return err
	}
	if out.PrintToken == "" {
		return errors.New("no print key in the answer")
	}
	e.mu.Lock()
	if e.device == nil || e.device.Token != tok {
		e.mu.Unlock()
		return nil
	}
	e.device.PrintToken = out.PrintToken
	d := *e.device
	e.mu.Unlock()
	log.Printf("printing: set up again")
	return e.putState(ctx, nil, "device", d)
}

func postJSON(ctx context.Context, c *http.Client, url, token string, body any, out any) error {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		var eb struct{ Error struct{ Code string } }
		_ = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&eb)
		return &agentError{Status: res.StatusCode, Code: eb.Error.Code}
	}
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

func printOne(j printJob) error {
	data, err := base64.StdEncoding.DecodeString(j.Data)
	if err != nil {
		return err
	}
	copies := j.Copies
	if copies < 1 {
		copies = 1
	}
	all := bytes.Repeat(data, copies)
	if name, ok := strings.CutPrefix(j.Address, "windows:"); ok {
		return rawPrint(name, all)
	}
	if mac, ok := strings.CutPrefix(j.Address, "bt:"); ok && native.url == "" {
		return bluetoothPrint(mac, all) // paired with this Windows computer
	}
	if strings.HasPrefix(j.Address, "bt:") || strings.HasPrefix(j.Address, "usb:") {
		return nativePrint(j.Address, all)
	}
	conn, err := net.DialTimeout("tcp", j.Address, 5*time.Second)
	if err != nil {
		return fmt.Errorf("printer at %s didn't answer: check it's on and connected to the same network", j.Address)
	}
	defer conn.Close()
	_ = conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
	if _, err := conn.Write(all); err != nil {
		return fmt.Errorf("sending to the printer failed: %v", err)
	}
	return nil
}

func (e *Engine) setPrintError(msg string) {
	e.mu.Lock()
	e.printErr = msg
	e.mu.Unlock()
}

// RequestScan asks the print loop to look for printers again now ("Search again" on the Printers page).
func (e *Engine) RequestScan() {
	e.mu.Lock()
	e.scanAsked = true
	e.mu.Unlock()
}

func (e *Engine) takeScanRequest() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	v := e.scanAsked
	e.scanAsked = false
	return v
}

// ScanPrinters finds printers and reports them.
func (e *Engine) ScanPrinters(ctx context.Context, base, token string) []FoundPrinter {
	var found []FoundPrinter
	for _, name := range windowsPrinters() {
		low := strings.ToLower(name)
		skip := false
		for _, v := range virtualPrinters {
			if strings.Contains(low, v) {
				skip = true
			}
		}
		if !skip {
			found = append(found, FoundPrinter{Address: "windows:" + name, Name: name, Kind: "windows"})
		}
	}
	found = append(found, bluetoothPrinters()...)
	found = append(found, nativePrinters(ctx)...)
	for _, addr := range scanNetwork(ctx) {
		host, _, _ := net.SplitHostPort(addr)
		found = append(found, FoundPrinter{Address: addr, Name: "Network printer " + host, Kind: "network"})
	}
	e.mu.Lock()
	e.found = found
	e.mu.Unlock()
	if found == nil {
		found = []FoundPrinter{}
	}
	log.Printf("printers: found %d", len(found))
	if token == "" {
		return found
	}
	c := &http.Client{Timeout: 20 * time.Second}
	if err := postJSON(ctx, c, base+"/agent/printers", token, map[string]any{"found": found}, nil); err != nil {
		log.Printf("printers: report: %v", err)
		var ae *agentError
		if errors.As(err, &ae) && ae.Code == "unknown_agent" {
			e.dropPrintToken(ctx, token)
		}
	}
	return found
}

// scanNetwork tries port 9100 on every address of this computer's local networks (up to a /24 each).
func scanNetwork(ctx context.Context) []string {
	var targets []string
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipn.IP.To4()
			if ip == nil || !ip.IsPrivate() {
				continue
			}
			for i := 1; i < 255; i++ {
				t := net.IPv4(ip[0], ip[1], ip[2], byte(i)).String()
				if t != ip.String() {
					targets = append(targets, net.JoinHostPort(t, "9100"))
				}
			}
		}
	}
	var mu sync.Mutex
	var hits []string
	sem := make(chan struct{}, 64)
	var wg sync.WaitGroup
	for _, t := range targets {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(addr string) {
			defer wg.Done()
			defer func() { <-sem }()
			c, err := net.DialTimeout("tcp", addr, 400*time.Millisecond)
			if err != nil {
				return
			}
			c.Close()
			mu.Lock()
			hits = append(hits, addr)
			mu.Unlock()
		}(t)
	}
	wg.Wait()
	sort.Strings(hits)
	return hits
}

// The Android app's print service: Bluetooth and USB printers are reached through Android, not from Go.
// RD_NATIVE_PRINT is its address on the phone (http://127.0.0.1:port), RD_NATIVE_KEY the secret it asks
// for, so other apps on the phone can't use it.
var native = struct{ url, key string }{strings.TrimRight(os.Getenv("RD_NATIVE_PRINT"), "/"), os.Getenv("RD_NATIVE_KEY")}

var nativeClient = &http.Client{Timeout: 60 * time.Second}

func nativeRequest(ctx context.Context, method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, native.url+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("X-Native-Key", native.key)
	req.Header.Set("Content-Type", "application/json")
	res, err := nativeClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&e)
		if e.Error == "" {
			e.Error = res.Status
		}
		return errors.New(e.Error)
	}
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

func nativePrint(address string, data []byte) error {
	if native.url == "" {
		return errors.New("Bluetooth and USB printers on a phone are printed by the Restrodine Android app")
	}
	return nativeRequest(context.Background(), "POST", "/print", map[string]string{"address": address, "data": base64.StdEncoding.EncodeToString(data)}, nil)
}

// nativePrinters lists the Bluetooth printers paired with the phone and printers on its USB port.
func nativePrinters(ctx context.Context) []FoundPrinter {
	if native.url == "" {
		return nil
	}
	var list []FoundPrinter
	if err := nativeRequest(ctx, "GET", "/printers", nil, &list); err != nil {
		log.Printf("printers: android: %v", err)
		return nil
	}
	return list
}
