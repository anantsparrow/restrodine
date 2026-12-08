package api

import (
	"image"
	"image/color"
	_ "image/jpeg" // logos are uploaded as JPG, PNG or WebP
	_ "image/png"
	"log"
	"os"
	"path/filepath"
	"sync"

	_ "golang.org/x/image/webp"
)

// A thermal printer has no greys: the logo is shrunk to fit, laid on white and dithered to black dots.

const (
	logoMaxHeight = 200        // dots; about 25 mm on a 203 dpi printer, so the logo never dwarfs the bill
	logoMaxPixels = 25_000_000 // refuse to decode anything bigger (a photo, not a logo, or a crafted file)
)

// monoBitmap is a 1-bit picture as printers take it: rows of w/8 bytes, top row first, most significant bit
// leftmost, 1 for a black dot. w is always a multiple of 8.
type monoBitmap struct {
	w, h int
	bits []byte
}

// Uploaded files are never changed in place (each upload gets a new random name), so a converted logo can be
// kept for as long as the process runs. Bounded, so a restaurant swapping logos all day can't grow it forever.
var logoCache = struct {
	sync.Mutex
	m map[string]*monoBitmap
}{m: map[string]*monoBitmap{}}

// billLogo returns the logo ready for a printer paperDots wide, or nil when it can't be printed. A bill
// always prints; at worst without its logo.
func (s *Server) billLogo(name string, paperDots int) *monoBitmap {
	if !mediaName.MatchString(name) || paperDots < 64 {
		return nil
	}
	key := name + "@" + itoa(paperDots)
	logoCache.Lock()
	m, seen := logoCache.m[key]
	logoCache.Unlock()
	if seen {
		return m
	}
	m = loadLogoBitmap(filepath.Join(s.Cfg.MediaDir, name), paperDots)
	logoCache.Lock()
	if len(logoCache.m) >= 64 {
		clear(logoCache.m)
	}
	logoCache.m[key] = m
	logoCache.Unlock()
	return m
}

func loadLogoBitmap(path string, paperDots int) *monoBitmap {
	f, err := os.Open(path)
	if err != nil {
		// Normal on Restrodine for Windows offline: pictures live in the cloud.
		return nil
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width*cfg.Height > logoMaxPixels {
		return nil
	}
	if _, err := f.Seek(0, 0); err != nil {
		return nil
	}
	img, _, err := image.Decode(f)
	if err != nil {
		log.Printf("bill logo %s: %v", filepath.Base(path), err)
		return nil
	}
	w, h := logoSize(cfg.Width, cfg.Height, paperDots/2, logoMaxHeight)
	m := ditherToMono(scaleGray(img, w, h), w, h, paperDots)
	if len(m.bits) > maxRasterBytes {
		return nil
	}
	return m
}

// logoSize fits w x h inside maxW x maxH, keeping the shape. Small logos are enlarged to fill the box too:
// a 64 px favicon-sized logo would be a smudge at 203 dpi.
func logoSize(w, h, maxW, maxH int) (int, int) {
	tw, th := maxW, h*maxW/w
	if th > maxH {
		tw, th = w*maxH/h, maxH
	}
	return max(tw, 1), max(th, 1)
}

// scaleGray box-filters img down (or nearest-neighbours it up) to w x h grey levels, 0 black to 1 white.
// Transparent pixels count as white paper, so a PNG logo with no background prints cleanly.
func scaleGray(img image.Image, w, h int) []float32 {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	out := make([]float32, w*h)
	for y := 0; y < h; y++ {
		y0 := b.Min.Y + y*sh/h
		y1 := max(b.Min.Y+(y+1)*sh/h, y0+1)
		for x := 0; x < w; x++ {
			x0 := b.Min.X + x*sw/w
			x1 := max(b.Min.X+(x+1)*sw/w, x0+1)
			var sum float64
			for sy := y0; sy < y1; sy++ {
				for sx := x0; sx < x1; sx++ {
					sum += luma(img.At(sx, sy))
				}
			}
			out[y*w+x] = float32(sum / float64((y1-y0)*(x1-x0)))
		}
	}
	return out
}

// luma composites c over white and returns its brightness, 0 to 1.
func luma(c color.Color) float64 {
	r, g, b, a := c.RGBA() // premultiplied, 0..0xffff
	paper := float64(0xffff - a)
	return (0.299*(float64(r)+paper) + 0.587*(float64(g)+paper) + 0.114*(float64(b)+paper)) / 0xffff
}

// ditherToMono turns grey levels into black dots with Floyd-Steinberg error diffusion, which keeps soft
// edges and gradients readable where a plain threshold would blot them. The picture is placed in the
// middle of a bitmap as wide as the paper (rounded down to whole bytes) so it prints centred.
func ditherToMono(gray []float32, w, h, paperDots int) *monoBitmap {
	rowBytes := (min(w, paperDots) + 7) / 8
	left := 0
	if paperDots/8 > rowBytes {
		left = (paperDots/8 - rowBytes) / 2 * 8
		rowBytes += left / 8
	}
	m := &monoBitmap{w: rowBytes * 8, h: h, bits: make([]byte, rowBytes*h)}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			old := gray[y*w+x]
			v := float32(1)
			if old < 0.5 {
				v = 0
				px := left + x
				if px < m.w {
					m.bits[y*rowBytes+px/8] |= 0x80 >> (px % 8)
				}
			}
			e := old - v
			if x+1 < w {
				gray[y*w+x+1] += e * 7 / 16
			}
			if y+1 < h {
				if x > 0 {
					gray[(y+1)*w+x-1] += e * 3 / 16
				}
				gray[(y+1)*w+x] += e * 5 / 16
				if x+1 < w {
					gray[(y+1)*w+x+1] += e * 1 / 16
				}
			}
		}
	}
	return m
}
