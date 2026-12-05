package api

import (
	"testing"
	"time"
)

var gst5 = []taxRate{{"CGST", 250}, {"SGST", 250}}

// Figures checked by hand and against the live API on 2026-12-04.
func TestComputeBill(t *testing.T) {
	cases := []struct {
		name                                        string
		lines                                       []billLine
		kind                                        string
		value                                       int64
		service                                     int
		inclusive                                   bool
		wantTax, wantService, wantRounding, wantTot int64
	}{
		{"exclusive", []billLine{{21000, gst5}}, "", 0, 0, false, 1050, 0, 50, 22100},
		{"10% off", []billLine{{21000, gst5}}, "percent", 1000, 0, false, 946, 0, -46, 19800},
		{"service on top", []billLine{{7000, gst5}}, "", 0, 1000, false, 386, 700, 14, 8100},
		{"inclusive with service", []billLine{{7000, gst5}}, "", 0, 1000, true, 367, 667, -1, 7700},
		{"amount off capped", []billLine{{5000, nil}}, "amount", 9000, 0, false, 0, 0, 0, 0},
	}
	for _, c := range cases {
		m := computeBill(c.lines, c.kind, c.value, c.service, gst5, c.inclusive, true, 0, nil, 0, nil)
		if m.TaxTotal != c.wantTax || m.Service != c.wantService || m.Rounding != c.wantRounding || m.Total != c.wantTot {
			t.Errorf("%s: got tax %d service %d rounding %d total %d", c.name, m.TaxTotal, m.Service, m.Rounding, m.Total)
		}
	}
}

func TestDeliveryFee(t *testing.T) {
	m := computeBill([]billLine{{20000, gst5}}, "", 0, 0, nil, false, true, 4000, gst5, 0, nil)
	// items 200 + fee 40, GST on both: 12.00
	if m.Delivery != 4000 || m.TaxTotal != 1200 || m.Total != 25200 {
		t.Errorf("got delivery %d tax %d total %d", m.Delivery, m.TaxTotal, m.Total)
	}
}

func TestDiscountSpreadAddsUp(t *testing.T) {
	m := computeBill([]billLine{{333, gst5}, {333, gst5}, {334, gst5}}, "amount", 100, 0, nil, false, false, 0, nil, 0, nil)
	var base int64
	for _, x := range m.Taxes {
		if x.Name == "CGST" {
			base = x.Base
		}
	}
	if base != 900 {
		t.Errorf("taxable base %d, want 900", base)
	}
}

func TestBillSeries(t *testing.T) {
	at := func(s string) time.Time { d, _ := time.Parse("2006-01-02", s); return d }
	for _, c := range []struct {
		day   string
		start int
		want  string
	}{{"2026-12-04", 4, "26-27"}, {"2027-03-31", 4, "26-27"}, {"2027-04-01", 4, "27-28"}, {"2026-12-04", 1, "2026"}} {
		if got := billSeries(at(c.day), c.start); got != c.want {
			t.Errorf("%s/%d: %s, want %s", c.day, c.start, got, c.want)
		}
	}
}
