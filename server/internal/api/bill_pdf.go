package api

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-pdf/fpdf"
	"github.com/skip2/go-qrcode"

	"restrodine/server/internal/catalog"
)

// The bill as a PDF: the same bill the app prints (billDocument), in the same 80 mm receipt layout. Guests get
// it with the WhatsApp bill message, and can open it from their bill page.

//go:embed fonts/NotoSans-Regular.ttf
var fontRegular []byte

//go:embed fonts/NotoSans-Bold.ttf
var fontBold []byte

//go:embed fonts/NotoSansMono-Regular.ttf
var fontMono []byte

//go:embed fonts/NotoSansMono-Bold.ttf
var fontMonoBold []byte

// pdfMoney writes an amount with its currency: ₹1,18,000.00 (Indian grouping), or USD 1,180.00.
func pdfMoney(v int64, currency string) string {
	d := catalog.Currencies[currency]
	neg := v < 0
	if neg {
		v = -v
	}
	pow := int64(1)
	for i := 0; i < d; i++ {
		pow *= 10
	}
	whole, frac := v/pow, v%pow
	digits := strconv.FormatInt(whole, 10)
	var out string
	if currency == "INR" && len(digits) > 3 {
		head, tail := digits[:len(digits)-3], digits[len(digits)-3:]
		for len(head) > 2 {
			tail = head[len(head)-2:] + "," + tail
			head = head[:len(head)-2]
		}
		out = head + "," + tail
	} else {
		for len(digits) > 3 {
			out = "," + digits[len(digits)-3:] + out
			digits = digits[:len(digits)-3]
		}
		out = digits + out
	}
	if d > 0 {
		out += "." + fmt.Sprintf("%0*d", d, frac)
	}
	if currency == "INR" {
		out = "₹" + out
	} else {
		out = currency + " " + out
	}
	if neg {
		out = "-" + out
	}
	return out
}

// billNumber writes an amount the way the printed bill does: digits only, the currency named once on TOTAL.
func billNumber(v int64, currency string) string {
	out := pdfMoney(v, currency)
	neg := strings.HasPrefix(out, "-")
	out = strings.TrimPrefix(out, "-")
	out = strings.TrimPrefix(strings.TrimPrefix(out, "₹"), currency+" ")
	if neg {
		return "-" + out
	}
	return out
}

func billPct(bp int) string { return strconv.FormatFloat(float64(bp)/100, 'f', -1, 64) + "%" }

var billMethods = map[string]string{"cash": "Cash", "card": "Card", "upi": "UPI", "online": "Online", "other": "Other", "split": "Split", "points": "Points"}

// renderBillPDF lays the bill out exactly like the 80 mm receipt the app prints (apps/web/src/app/app/orders/
// [id]/bill/page.tsx): the same lines, words and order, so the guest's PDF is the bill they know. It is drawn
// twice: once to measure, then on a page as long as the bill.
func (s *Server) renderBillPDF(doc map[string]any) ([]byte, error) {
	var height float64
	for pass := 0; pass < 2; pass++ {
		h := 3000.0
		if pass == 1 {
			h = height
		}
		pdf := fpdf.NewCustom(&fpdf.InitType{UnitStr: "mm", Size: fpdf.SizeType{Wd: 80, Ht: h}})
		end := s.drawReceipt(pdf, doc)
		if pass == 0 {
			height = end + 4
			continue
		}
		var out bytes.Buffer
		if err := pdf.Output(&out); err != nil {
			return nil, err
		}
		return out.Bytes(), nil
	}
	return nil, nil
}

func (s *Server) drawReceipt(pdf *fpdf.Fpdf, doc map[string]any) float64 {
	bill := doc["bill"].(*billOut)
	items := doc["items"].([]orderItemOut)
	re := doc["restaurant"].(map[string]any)
	o := doc["order"].(map[string]any)
	gst := doc["gst"].(map[string]any)
	cur := doc["currency"].(string)
	str := func(v any) string {
		if p, ok := v.(*string); ok && p != nil {
			return *p
		}
		if s, ok := v.(string); ok {
			return s
		}
		return ""
	}
	m := func(v int64) string { return billNumber(v, cur) }
	loc, err := time.LoadLocation(str(re["timezone"]))
	if err != nil {
		loc = time.UTC
	}

	const margin, size, big, lh = 3.0, 8.3, 10.4, 4.0
	pdf.AddUTF8FontFromBytes("Mono", "", fontMono)
	pdf.AddUTF8FontFromBytes("Mono", "B", fontMonoBold)
	pdf.SetMargins(margin, margin, margin)
	pdf.SetAutoPageBreak(false, 0)
	title := "Bill"
	if bill.BillNo != nil {
		title += " " + *bill.BillNo
	}
	pdf.SetTitle(title, true)
	pdf.SetCreator("Restrodine", true)
	pdf.AddPage()
	pdf.SetTextColor(0, 0, 0)
	pageW, _ := pdf.GetPageSize()
	W := pageW - 2*margin

	font := func(bold bool, sz float64) {
		style := ""
		if bold {
			style = "B"
		}
		pdf.SetFont("Mono", style, sz)
	}
	center := func(t string, bold bool, sz float64) {
		font(bold, sz)
		pdf.MultiCell(W, lh*sz/size, t, "", "C", false)
	}
	dash := func() {
		pdf.Ln(1.5)
		pdf.SetDrawColor(0, 0, 0)
		pdf.SetLineWidth(0.2)
		pdf.SetDashPattern([]float64{0.9, 0.7}, 0)
		y := pdf.GetY()
		pdf.Line(margin, y, margin+W, y)
		pdf.SetDashPattern([]float64{}, 0)
		pdf.Ln(1.5)
	}
	// pair: text on the left (wrapping), text on the right on its first line.
	pair := func(left, right string, bold bool, sz float64) {
		font(bold, sz)
		rw := pdf.GetStringWidth(right) + 1
		y := pdf.GetY()
		pdf.MultiCell(W-rw, lh*sz/size, left, "", "L", false)
		y2 := pdf.GetY()
		pdf.SetXY(margin+W-rw, y)
		pdf.CellFormat(rw, lh*sz/size, right, "", 0, "R", false, 0, "")
		pdf.SetXY(margin, y2)
	}
	full := func(t string) {
		font(false, size)
		pdf.MultiCell(W, lh, t, "", "L", false)
	}

	// Header, centred.
	if name, _ := doc["logo"].(string); name != "" {
		if img, w, h := s.pdfLogo(pdf, name); img != "" {
			dh := 15.7
			dw := w / h * dh
			if dw > W*0.6 {
				dw, dh = W*0.6, W*0.6*h/w
			}
			pdf.ImageOptions(img, margin+(W-dw)/2, pdf.GetY(), dw, dh, false, fpdf.ImageOptions{ImageType: "PNG"}, 0, "")
			pdf.SetY(pdf.GetY() + dh + 1.5)
		}
	}
	st, _ := doc["style"].(billStyle)
	if st.NameSize == "normal" {
		center(str(re["name"]), true, size)
	} else {
		center(str(re["name"]), true, big)
	}
	if a := str(re["address"]); a != "" {
		center(a, false, size)
	}
	if p := str(re["phone"]); p != "" {
		center("Tel "+p, false, size)
	}
	if l := str(gst["legalName"]); l != "" && l != str(re["name"]) {
		center(l, false, size)
	}
	if t := str(re["taxId"]); t != "" {
		label := "Tax no."
		if str(re["country"]) == "IN" {
			label = "GSTIN"
		}
		center(label+" "+t, false, size)
	}
	if f := str(gst["fssai"]); f != "" {
		center("FSSAI Lic. No. "+f, false, size)
	}
	if h := str(doc["header"]); h != "" {
		pdf.Ln(1)
		center(h, false, size)
	}
	pdf.Ln(1.5)
	center(doc["docType"].(string), true, size)
	if tok, _ := doc["token"].(int); tok > 0 {
		center("TOKEN", true, size)
		center(strconv.Itoa(tok), true, size*3)
	}
	if gst["scheme"] == "composition" && str(re["country"]) == "IN" {
		center("Composition taxable person, not eligible to collect tax on supplies", false, 7.6)
	}
	dash()

	// Bill, time, table, order.
	when := o["createdAt"].(time.Time)
	if bill.BilledAt != nil {
		when = *bill.BilledAt
	}
	billNo := ""
	if bill.BillNo != nil {
		billNo = *bill.BillNo
	}
	pair("Bill "+billNo, when.In(loc).Format("02/01/06, 15:04"), false, size)
	where := "Takeaway"
	switch {
	case str(o["table"]) != "":
		where = "Table " + str(o["table"])
	case o["type"] == "delivery":
		where = "Delivery"
	}
	pair(where, "Order #"+strconv.Itoa(o["number"].(int)), false, size)
	if c := str(o["cashier"]); c != "" {
		full("Served by " + c)
	}
	if c := str(o["customerName"]); c != "" {
		label := "Guest"
		if str(o["deliveryAddress"]) != "" {
			label = "Deliver to"
		}
		t := label + " " + c
		if ph := str(o["customerPhone"]); ph != "" {
			t += " · " + guestPhone(ph)
		}
		full(t)
	}
	if a := str(o["deliveryAddress"]); a != "" {
		if l := str(o["deliveryLandmark"]); l != "" {
			a += ", " + l
		}
		full(a)
	}
	if d := str(o["driver"]); d != "" {
		full("Driver " + d)
	}
	if c := str(gst["customerGstin"]); c != "" {
		pdf.Ln(1)
		full("Billed to " + str(gst["customerCompany"]) + "\nGSTIN " + c + "\nPlace of supply " + str(gst["state"]) + " (" + str(gst["stateCode"]) + ")")
	}
	dash()

	// Items: Item, Qty, (Rate,) Amount.
	qtyW, amtW, rateW := 7.8, 19.6, 0.0
	if st.Rate {
		rateW = 17.6
	}
	nameW := W - qtyW - amtW - rateW
	font(true, size)
	pdf.CellFormat(nameW, lh, "Item", "", 0, "L", false, 0, "")
	pdf.CellFormat(qtyW, lh, "Qty", "", 0, "R", false, 0, "")
	if st.Rate {
		pdf.CellFormat(rateW, lh, "Rate", "", 0, "R", false, 0, "")
	}
	pdf.CellFormat(amtW, lh, "Amount", "", 1, "R", false, 0, "")
	count := 0
	for _, it := range items {
		if it.Voided {
			continue
		}
		name := it.Name
		if it.Variant != nil {
			name += " (" + *it.Variant + ")"
		}
		mods := []string{}
		for _, raw := range it.Modifiers {
			var mod struct{ Name string }
			if json.Unmarshal(raw, &mod) == nil && mod.Name != "" {
				mods = append(mods, mod.Name)
			}
		}
		font(false, size)
		y := pdf.GetY()
		pdf.MultiCell(nameW-1, lh, name, "", "L", false)
		count += it.Quantity
		if len(mods) > 0 && st.AddOns {
			pdf.SetX(margin + 2)
			pdf.MultiCell(nameW-3, lh, "+ "+strings.Join(mods, ", "), "", "L", false)
		}
		y2 := pdf.GetY()
		pdf.SetXY(margin+nameW, y)
		pdf.CellFormat(qtyW, lh, strconv.Itoa(it.Quantity), "", 0, "R", false, 0, "")
		if st.Rate {
			pdf.CellFormat(rateW, lh, m(it.Unit), "", 0, "R", false, 0, "")
		}
		pdf.CellFormat(amtW, lh, m(it.Total), "", 0, "R", false, 0, "")
		pdf.SetXY(margin, y2)
	}
	if st.ItemCount {
		pdf.Ln(1)
		full("Total items: " + strconv.Itoa(count))
	}
	if sac := str(gst["sac"]); sac != "" {
		pdf.Ln(1)
		full("SAC " + sac + " (restaurant service)")
	}
	dash()

	// Charges.
	pair("Subtotal", m(bill.Subtotal), false, size)
	if bill.DiscountAmount > 0 {
		label := "Discount"
		switch {
		case bill.Complimentary:
			label = "Complimentary"
			if bill.CompReason != nil && *bill.CompReason != "" {
				label += " (" + *bill.CompReason + ")"
			}
		case bill.Coupon != nil && *bill.Coupon != "":
			label = "Coupon " + *bill.Coupon
		case bill.DiscountKind != nil && *bill.DiscountKind == "percent":
			label += " " + billPct(int(bill.DiscountValue))
		}
		pair(label, "-"+m(bill.DiscountAmount), false, size)
	}
	if bill.ServiceCharge > 0 {
		pair("Service charge "+billPct(bill.ServiceBp), m(bill.ServiceCharge), false, size)
	}
	if bill.DeliveryFee > 0 {
		pair("Delivery", m(bill.DeliveryFee), false, size)
	}
	if bill.Packaging > 0 {
		pair("Packaging", m(bill.Packaging), false, size)
	}
	for _, t := range bill.Taxes {
		label := t.Name + " " + billPct(t.RateBp)
		if bill.TaxInclusive {
			label += " incl."
		}
		if base, _ := doc["taxBase"].(bool); base {
			label += " on " + m(t.Base)
		}
		pair(label, m(t.Amount), false, size)
	}
	if bill.Rounding != 0 {
		pair("Round off", m(bill.Rounding), false, size)
	}
	dash()
	pair("TOTAL "+cur, m(bill.Total), true, big)
	if st.Savings && bill.DiscountAmount > 0 && !bill.Complimentary {
		center("You saved "+cur+" "+m(bill.DiscountAmount), true, size)
	}

	// Payments.
	paid := []paymentOut{}
	for _, p := range bill.Payments {
		if !p.Voided {
			paid = append(paid, p)
		}
	}
	if len(paid) > 0 {
		dash()
		for _, p := range paid {
			if !st.Payments {
				break
			}
			label := "Paid "
			if p.Kind == "refund" {
				label = "Refund "
			}
			method := billMethods[p.Method]
			if method == "" {
				method = p.Method
			}
			pair(label+method, m(p.Amount), false, size)
		}
		for _, p := range paid {
			if st.Payments && p.Method == "cash" && p.Tendered != nil && *p.Tendered > p.Amount {
				pair("Cash given", m(*p.Tendered), false, size)
				pair("Change", m(*p.Tendered-p.Amount), false, size)
			}
		}
		if bill.Balance > 0 {
			pair("Balance due", m(bill.Balance), true, size)
		}
	}
	// The same QR as the printed bill: pay the balance, or rate the visit.
	if u := str(doc["payUrl"]); u != "" {
		if png, err := qrcode.Encode(u, qrcode.Medium, 512); err == nil {
			pdf.Ln(2)
			pdf.SetDrawColor(0, 0, 0)
			pdf.SetDashPattern([]float64{0.9, 0.7}, 0)
			pdf.Line(margin, pdf.GetY(), margin+W, pdf.GetY())
			pdf.SetDashPattern([]float64{}, 0)
			pdf.Ln(3)
			if l := str(doc["qrLabel"]); l != "" {
				center(l, true, size)
			}
			pdf.Ln(1)
			pdf.RegisterImageOptionsReader("qr", fpdf.ImageOptions{ImageType: "PNG"}, bytes.NewReader(png))
			const q = 27.5
			pdf.ImageOptions("qr", margin+(W-q)/2, pdf.GetY(), q, q, false, fpdf.ImageOptions{ImageType: "PNG"}, 0, "")
			pdf.SetY(pdf.GetY() + q)
		}
	}
	if f := str(doc["footer"]); f != "" {
		pdf.Ln(3)
		center(f, false, size)
	}
	return pdf.GetY()
}

// guestPhone shows a stored phone number the way the bill does: 98765 43210, or +44 7700 900123 as given.
func guestPhone(p string) string {
	d := normPhone(p)
	if len(d) == 12 && strings.HasPrefix(d, "91") {
		d = d[2:]
	}
	if len(d) == 10 {
		return d[:5] + " " + d[5:]
	}
	return p
}

// pdfLogo registers the restaurant's logo with the PDF (as PNG, whatever it was uploaded as) and returns its
// name in the PDF and its size; "" when there is none or it can't be read.
func (s *Server) pdfLogo(pdf *fpdf.Fpdf, name string) (string, float64, float64) {
	if !mediaName.MatchString(name) {
		return "", 0, 0
	}
	l, ok := s.grayLogo(name)
	if !ok {
		return "", 0, 0
	}
	key := "logo-" + name
	pdf.RegisterImageOptionsReader(key, fpdf.ImageOptions{ImageType: "PNG"}, bytes.NewReader(l.png))
	if pdf.Err() {
		pdf.ClearError()
		return "", 0, 0
	}
	return key, l.w, l.h
}

type grayPNG struct {
	png  []byte
	w, h float64
}

// Logos turned black and white, by file name. An upload always gets a new name, so an entry never goes stale;
// the cache is emptied when it grows past a few hundred logos.
var (
	grayLogosMu sync.Mutex
	grayLogos   = map[string]grayPNG{}
)

func (s *Server) grayLogo(name string) (grayPNG, bool) {
	grayLogosMu.Lock()
	l, ok := grayLogos[name]
	grayLogosMu.Unlock()
	if ok {
		return l, true
	}
	f, err := os.Open(filepath.Join(s.Cfg.MediaDir, name))
	if err != nil {
		return grayPNG{}, false
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		return grayPNG{}, false
	}
	b := img.Bounds()
	if b.Dx() == 0 || b.Dy() == 0 {
		return grayPNG{}, false
	}
	// Black and white, as on the printed bill.
	gray := image.NewGray(b)
	draw.Draw(gray, b, image.White, image.Point{}, draw.Src) // transparent parts stay white
	draw.Draw(gray, b, img, b.Min, draw.Over)
	var buf bytes.Buffer
	if png.Encode(&buf, gray) != nil {
		return grayPNG{}, false
	}
	l = grayPNG{png: buf.Bytes(), w: float64(b.Dx()), h: float64(b.Dy())}
	grayLogosMu.Lock()
	if len(grayLogos) > 300 {
		grayLogos = map[string]grayPNG{}
	}
	grayLogos[name] = l
	grayLogosMu.Unlock()
	return l, true
}

// billPDF makes the PDF of an order's bill.
func (s *Server) billPDF(ctx context.Context, restaurantID, orderID string) ([]byte, string, error) {
	doc, err := s.billDocument(ctx, restaurantID, orderID)
	if err != nil {
		return nil, "", err
	}
	b, err := s.renderBillPDF(doc)
	if err != nil {
		return nil, "", err
	}
	name := "bill"
	if bn := doc["bill"].(*billOut).BillNo; bn != nil {
		name = "Bill " + strings.NewReplacer("/", "-", "\\", "-").Replace(*bn)
	}
	return b, name + ".pdf", nil
}

// guestBillPDF serves the bill PDF to whoever has the order's guest link (the guest, and WhatsApp fetching it
// to attach to the bill message). Only numbered bills: an open order has no bill yet.
func (s *Server) guestBillPDF(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	token := strings.TrimSuffix(r.PathValue("token"), ".pdf")
	if err := s.guestLimit(r, "billpdf", token, 30, 300, 10*time.Minute); err != nil {
		return err
	}
	o, err := s.findGuestOrder(ctx, token)
	if err != nil {
		return err
	}
	var billNo *string
	if err := s.DB.QueryRow(ctx, `SELECT bill_no FROM orders WHERE id=$1`, o.ID).Scan(&billNo); err != nil {
		return err
	}
	if billNo == nil {
		return Err(404, "no_bill", "This order has no bill yet.")
	}
	b, name, err := s.billPDF(ctx, o.RestaurantID, o.ID)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", `inline; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Robots-Tag", "noindex")
	_, err = w.Write(b)
	return err
}
