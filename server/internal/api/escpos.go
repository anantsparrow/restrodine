package api

import (
	"bytes"
	"fmt"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"restrodine/server/internal/catalog"
)

// escpos builds a receipt for ESC/POS thermal printers (Epson, TVS, Posiflex, Xprinter and most others).
// Text is printed in the printer's default code page, so it is kept to plain ASCII.
type escpos struct {
	b     bytes.Buffer
	width int // characters per line in normal size
}

func newESCPOS(width int) *escpos {
	e := &escpos{width: width}
	e.b.Write([]byte{0x1b, 0x40}) // initialise
	return e
}

func (e *escpos) align(a byte) *escpos { e.b.Write([]byte{0x1b, 0x61, a}); return e } // 0 left, 1 centre, 2 right
func (e *escpos) bold(on bool) *escpos { e.b.Write([]byte{0x1b, 0x45, b2i(on)}); return e }
func (e *escpos) size(w, h int) *escpos {
	e.b.Write([]byte{0x1d, 0x21, byte((w-1)<<4 | (h - 1))})
	return e
}
func (e *escpos) feed(n int) *escpos    { e.b.Write([]byte{0x1b, 0x64, byte(n)}); return e }
func (e *escpos) text(s string) *escpos { e.b.WriteString(asciiOnly(s)); return e }
func (e *escpos) line(s string) *escpos { return e.text(s).text("\n") }
func (e *escpos) rule(ch byte) *escpos  { return e.line(strings.Repeat(string(ch), e.width)) }
func (e *escpos) cut() *escpos          { e.feed(4); e.b.Write([]byte{0x1d, 0x56, 0x42, 0x00}); return e }
func (e *escpos) drawer() *escpos       { e.b.Write([]byte{0x1b, 0x70, 0x00, 0x19, 0xfa}); return e } // pulse pin 2
func (e *escpos) bytes() []byte         { return e.b.Bytes() }

// qr prints a QR code with the printer's own QR support (GS ( k, model 2), which most ESC/POS printers
// since about 2012 have. Older printers skip it and print nothing in its place.
func (e *escpos) qr(data string) *escpos {
	if len(data) > 700 {
		return e
	}
	e.b.Write([]byte{0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00}) // model 2
	e.b.Write([]byte{0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, 6})          // module size 6 dots
	e.b.Write([]byte{0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31})       // error correction M
	n := len(data) + 3
	e.b.Write([]byte{0x1d, 0x28, 0x6b, byte(n % 256), byte(n / 256), 0x31, 0x50, 0x30})
	e.b.WriteString(data)
	e.b.Write([]byte{0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30}) // print it
	return e
}

// maxRasterBytes caps one printed picture. Printers buffer the whole command before printing, and cheap ones
// have small buffers; a logo never needs more than this.
const maxRasterBytes = 64 << 10

// raster prints a 1-bit picture with GS v 0 (normal density), which every ESC/POS printer we support has.
// It sits on its own line at the left: the caller pads the bitmap to centre it, since not every printer
// applies ESC a to pictures.
func (e *escpos) raster(m *monoBitmap) *escpos {
	if m == nil || len(m.bits) == 0 || len(m.bits) > maxRasterBytes {
		return e
	}
	e.b.Write(rasterHeader(m.w/8, m.h))
	e.b.Write(m.bits)
	return e
}

// rasterHeader is GS v 0 m xL xH yL yH: the row length in bytes, then the height in dots, both little-endian.
func rasterHeader(rowBytes, height int) []byte {
	return []byte{0x1d, 0x76, 0x30, 0x00, byte(rowBytes), byte(rowBytes >> 8), byte(height), byte(height >> 8)}
}

func b2i(v bool) byte {
	if v {
		return 1
	}
	return 0
}

// wrapped prints s across as many lines as it needs, at a character width of w.
func (e *escpos) wrapped(s string, w int) *escpos {
	for _, l := range wrapText(asciiOnly(s), w) {
		e.line(l)
	}
	return e
}

// pair prints left text and a right-aligned value on one line, wrapping the left text when it is long.
func (e *escpos) pair(left, right string) *escpos {
	left, right = asciiOnly(left), asciiOnly(right)
	room := e.width - len(right) - 1
	if room < 8 {
		room = 8
	}
	lines := wrapText(left, room)
	for i, l := range lines {
		if i == len(lines)-1 {
			pad := e.width - len(l) - len(right)
			if pad < 1 {
				pad = 1
			}
			e.line(l + strings.Repeat(" ", pad) + right)
		} else {
			e.line(l)
		}
	}
	return e
}

func wrapText(s string, w int) []string {
	if w < 1 {
		w = 1
	}
	var out []string
	for _, para := range strings.Split(s, "\n") {
		words := strings.Fields(para)
		cur := ""
		for _, word := range words {
			for len(word) > w {
				if cur != "" {
					out = append(out, cur)
					cur = ""
				}
				out = append(out, word[:w])
				word = word[w:]
			}
			switch {
			case cur == "":
				cur = word
			case len(cur)+1+len(word) <= w:
				cur += " " + word
			default:
				out = append(out, cur)
				cur = word
			}
		}
		out = append(out, cur)
	}
	return out
}

// asciiOnly folds accents (é -> e), swaps the rupee sign, and replaces anything else a basic code page can't print.
func asciiOnly(s string) string {
	s = strings.NewReplacer("₹", "Rs.", "€", "EUR ", "£", "GBP ", "×", "x", "–", "-", "—", "-", "‘", "'", "’", "'", "“", "\"", "”", "\"", "…", "...").Replace(s)
	var b strings.Builder
	for _, r := range norm.NFKD.String(s) {
		switch {
		case r == '\n' || (r >= 32 && r < 127):
			b.WriteRune(r)
		case unicode.Is(unicode.Mn, r):
			// combining accent: drop it, keep the letter
		default:
			b.WriteByte('?')
		}
	}
	return b.String()
}

// printMoney formats minor units without a symbol (thermal printers rarely have one): 12345 -> "123.45".
func printMoney(v int64, currency string) string {
	d := catalog.Currencies[currency]
	neg := v < 0
	if neg {
		v = -v
	}
	out := ""
	if d == 0 {
		out = fmt.Sprintf("%d", v)
	} else {
		p := int64(1)
		for i := 0; i < d; i++ {
			p *= 10
		}
		out = fmt.Sprintf("%d.%0*d", v/p, d, v%p)
	}
	if neg {
		return "-" + out
	}
	return out
}
