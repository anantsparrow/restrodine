package api

import (
	"bytes"
	"testing"
)

func TestRasterHeader(t *testing.T) {
	got := rasterHeader(48, 300)
	want := []byte{0x1d, 0x76, 0x30, 0x00, 48, 0, 0x2c, 0x01}
	if !bytes.Equal(got, want) {
		t.Fatalf("header = % x, want % x", got, want)
	}
}

func TestDitherPadsToWholeBytesAndCentres(t *testing.T) {
	// A 10-dot-wide all-black picture on 384-dot paper: 2 bytes of picture, centred in 48 bytes.
	gray := make([]float32, 10*2)
	m := ditherToMono(gray, 10, 2, 384)
	if m.w%8 != 0 || m.h != 2 || len(m.bits) != m.w/8*m.h {
		t.Fatalf("bitmap %dx%d with %d bytes", m.w, m.h, len(m.bits))
	}
	rowBytes := m.w / 8
	left := (48 - 2) / 2
	if rowBytes != left+2 {
		t.Fatalf("row is %d bytes, want %d", rowBytes, left+2)
	}
	row := m.bits[:rowBytes]
	for i := 0; i < left; i++ {
		if row[i] != 0 {
			t.Fatalf("left padding byte %d is %08b, want blank", i, row[i])
		}
	}
	if row[left] != 0xff || row[left+1] != 0xc0 {
		t.Fatalf("picture bytes %08b %08b, want 11111111 11000000", row[left], row[left+1])
	}
}

func TestRasterCommand(t *testing.T) {
	m := &monoBitmap{w: 16, h: 1, bits: []byte{0xaa, 0x55}}
	e := newESCPOS(32)
	e.raster(m)
	out := e.bytes()[2:] // after ESC @
	want := append(rasterHeader(2, 1), 0xaa, 0x55)
	if !bytes.Equal(out, want) {
		t.Fatalf("raster = % x, want % x", out, want)
	}
	// Too big for a printer's buffer: nothing is sent.
	big := &monoBitmap{w: 8, h: maxRasterBytes + 1, bits: make([]byte, maxRasterBytes+1)}
	e = newESCPOS(32)
	if e.raster(big); len(e.bytes()) != 2 {
		t.Fatalf("oversized raster was written")
	}
}

func TestLogoSize(t *testing.T) {
	cases := []struct{ w, h, mw, mh, tw, th int }{
		{1000, 500, 192, 200, 192, 96},  // wide: width-bound
		{500, 1000, 192, 200, 100, 200}, // tall: height-bound
		{64, 64, 288, 200, 200, 200},    // small square: enlarged, height-bound
	}
	for _, c := range cases {
		if tw, th := logoSize(c.w, c.h, c.mw, c.mh); tw != c.tw || th != c.th {
			t.Errorf("logoSize(%d,%d,%d,%d) = %d,%d, want %d,%d", c.w, c.h, c.mw, c.mh, tw, th, c.tw, c.th)
		}
	}
}
