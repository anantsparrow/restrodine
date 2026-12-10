//go:build !windows

package edge

import "errors"

// Printers installed in the operating system are reached only on Windows; elsewhere (development on a Mac)
// network printers still work.
func rawPrint(name string, data []byte) error {
	return errors.New("printers installed in the computer can only be used on Windows")
}

func windowsPrinters() []string { return nil }

// Bluetooth printers paired with the computer are found and printed to only on Windows; on Android the app's
// own print service handles them.
func bluetoothPrinters() []FoundPrinter { return nil }

func bluetoothPrint(mac string, data []byte) error {
	return errors.New("Bluetooth printers paired with a computer can only be used on Windows")
}
