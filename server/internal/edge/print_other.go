//go:build !windows

package edge

import "errors"

// Printers installed in the operating system are reached only on Windows; elsewhere (development on a Mac)
// network printers still work.
func rawPrint(name string, data []byte) error {
	return errors.New("printers installed in the computer can only be used on Windows")
}

func windowsPrinters() []string { return nil }
