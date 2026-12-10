package api

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-pdf/fpdf"
	"github.com/jackc/pgx/v5"
)

// The sales report as a PDF, attached to the daily, weekly and monthly WhatsApp reports: totals against the
// period before, day by day, payment methods, order types, top items and staff. The same figures as the
// Reports page (bills issued in the period, cancelled ones left out).

type reportRow struct {
	Label  string
	Count  int
	Amount int64
}

type reportDoc struct {
	Restaurant, Freq, Label, Currency string
	From, To                          time.Time // local midnights; To is the day after the last day
	Cur, Prev                         totals
	Days                              []reportRow // Label is the date
	Methods, Types, Items, Staff      []reportRow
	Generated                         time.Time
}

func (s *Server) reportData(ctx context.Context, rid, freq string, from, to time.Time) (*reportDoc, error) {
	d := &reportDoc{Freq: freq, From: from, To: to, Generated: time.Now()}
	var tz string
	if err := s.DB.QueryRow(ctx, `SELECT name, currency, timezone FROM restaurants WHERE id=$1`, rid).Scan(&d.Restaurant, &d.Currency, &tz); err != nil {
		return nil, err
	}
	d.Label = reportLabel(freq, from, to)
	sc := &reportScope{Restaurant: rid}
	var err error
	if d.Cur, err = s.totals(ctx, sc, from, to); err != nil {
		return nil, err
	}
	span := to.Sub(from)
	// The period before, of the same kind: yesterday, last week, last calendar month.
	prevFrom := from.Add(-span)
	if freq == "monthly" {
		prevFrom = from.AddDate(0, -1, 0)
	}
	if d.Prev, err = s.totals(ctx, sc, prevFrom, from); err != nil {
		return nil, err
	}
	wh, args := sc.where(from, to)
	rows := func(sql string, extra ...any) ([]reportRow, error) {
		r, err := s.DB.Query(ctx, sql, append(args, extra...)...)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(r, func(r pgx.CollectableRow) (reportRow, error) {
			var x reportRow
			return x, r.Scan(&x.Label, &x.Count, &x.Amount)
		})
	}
	if span > 26*time.Hour {
		if d.Days, err = rows(`SELECT to_char(d, 'Dy DD Mon'), coalesce(x.n,0)::int, coalesce(x.v,0) FROM generate_series($5::date, $6::date, '1 day') d
			LEFT JOIN (SELECT (o.billed_at AT TIME ZONE $7)::date AS bday, count(*) AS n, sum(o.total) AS v FROM orders o WHERE `+wh+` GROUP BY 1) x ON x.bday = d::date ORDER BY d`,
			from.Format("2006-01-02"), to.AddDate(0, 0, -1).Format("2006-01-02"), tz); err != nil {
			return nil, err
		}
	}
	if d.Methods, err = rows(`SELECT p.method, count(*)::int, sum(p.amount) FROM order_payments p JOIN orders o ON o.id=p.order_id
		WHERE p.kind='payment' AND p.voided_at IS NULL AND ` + wh + ` GROUP BY 1 ORDER BY 3 DESC`); err != nil {
		return nil, err
	}
	for i := range d.Methods {
		d.Methods[i].Label = methodLabel(d.Methods[i].Label)
	}
	if d.Types, err = rows(`SELECT CASE o.type WHEN 'dine_in' THEN 'Dine-in' WHEN 'takeaway' THEN 'Takeaway' ELSE 'Delivery' END, count(*)::int, sum(o.total) FROM orders o WHERE ` + wh + ` GROUP BY 1 ORDER BY 3 DESC`); err != nil {
		return nil, err
	}
	if d.Items, err = rows(`SELECT i.name, sum(i.quantity)::int, sum(i.line_total) FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE i.voided_at IS NULL AND ` + wh + ` GROUP BY 1 ORDER BY 3 DESC LIMIT 15`); err != nil {
		return nil, err
	}
	if d.Staff, err = rows(`SELECT coalesce(u.name,'Guests (QR and online)'), count(*)::int, sum(o.total) FROM orders o LEFT JOIN users u ON u.id=o.created_by WHERE ` + wh + ` GROUP BY 1 ORDER BY 3 DESC LIMIT 10`); err != nil {
		return nil, err
	}
	return d, nil
}

func reportLabel(freq string, from, to time.Time) string {
	switch freq {
	case "monthly":
		return from.Format("January 2006")
	case "daily":
		return from.Format("Mon 2 Jan 2006")
	}
	return from.Format("2 Jan") + " to " + to.AddDate(0, 0, -1).Format("2 Jan 2006")
}

func methodLabel(m string) string {
	if v := map[string]string{"upi": "UPI", "cash": "Cash", "card": "Card", "loyalty": "Points", "wallet": "Wallet", "online": "Online"}[m]; v != "" {
		return v
	}
	if m == "" {
		return "Other"
	}
	return strings.ToUpper(m[:1]) + m[1:]
}

func (s *Server) renderReportPDF(d *reportDoc) ([]byte, error) {
	m := func(v int64) string { return pdfMoney(v, d.Currency) }
	pdf := fpdf.New("P", "mm", "A4", "")
	pdf.AddUTF8FontFromBytes("Noto", "", fontRegular)
	pdf.AddUTF8FontFromBytes("Noto", "B", fontBold)
	pdf.SetMargins(16, 16, 16)
	pdf.SetAutoPageBreak(true, 16)
	pdf.SetTitle(d.Restaurant+" sales report, "+d.Label, true)
	pdf.SetCreator("Restrodine", true)
	pdf.AliasNbPages("")
	pdf.SetFooterFunc(func() {
		pdf.SetY(-11)
		pdf.SetFont("Noto", "", 7.5)
		pdf.SetTextColor(140, 140, 140)
		pdf.CellFormat(0, 4, "Made with Restrodine · "+d.Generated.Format("02 Jan 2006 15:04")+" · Page "+strconv.Itoa(pdf.PageNo())+" of {nb}", "", 0, "C", false, 0, "")
	})
	pdf.AddPage()
	pageW, _ := pdf.GetPageSize()
	left, _, right, _ := pdf.GetMargins()
	width := pageW - left - right
	ink := func() { pdf.SetTextColor(20, 23, 31) }
	muted := func() { pdf.SetTextColor(95, 102, 115) }

	ink()
	pdf.SetFont("Noto", "B", 18)
	pdf.CellFormat(width, 9, d.Restaurant, "", 1, "L", false, 0, "")
	muted()
	pdf.SetFont("Noto", "", 10)
	word := map[string]string{"daily": "Daily", "weekly": "Weekly", "monthly": "Monthly"}[d.Freq]
	pdf.CellFormat(width, 5.5, word+" sales report · "+d.Label, "", 1, "L", false, 0, "")
	pdf.Ln(5)

	// Headline figures, with the change against the period before.
	change := func(cur, prev int64) string {
		if prev == 0 {
			if cur == 0 {
				return ""
			}
			return "new"
		}
		pct := float64(cur-prev) / float64(prev) * 100
		return fmt.Sprintf("%+.0f%% vs before", pct)
	}
	cards := []struct{ label, value, delta string }{
		{"Sales", m(d.Cur.Net), change(d.Cur.Net, d.Prev.Net)},
		{"Bills", strconv.Itoa(d.Cur.Bills), change(int64(d.Cur.Bills), int64(d.Prev.Bills))},
		{"Average bill", m(d.Cur.Average), change(d.Cur.Average, d.Prev.Average)},
	}
	cw := (width - 8) / 3
	y := pdf.GetY()
	for i, c := range cards {
		x := left + float64(i)*(cw+4)
		pdf.SetFillColor(246, 247, 249)
		pdf.RoundedRect(x, y, cw, 22, 2, "1234", "F")
		pdf.SetXY(x+4, y+3)
		muted()
		pdf.SetFont("Noto", "", 8.5)
		pdf.CellFormat(cw-8, 4.5, c.label, "", 2, "L", false, 0, "")
		ink()
		pdf.SetFont("Noto", "B", 14)
		pdf.CellFormat(cw-8, 7.5, c.value, "", 2, "L", false, 0, "")
		muted()
		pdf.SetFont("Noto", "", 8)
		pdf.CellFormat(cw-8, 4, c.delta, "", 2, "L", false, 0, "")
	}
	pdf.SetXY(left, y+28)

	heading := func(t string) {
		if pdf.GetY() > 250 {
			pdf.AddPage()
		}
		pdf.Ln(2)
		ink()
		pdf.SetFont("Noto", "B", 11)
		pdf.CellFormat(width, 7, t, "", 1, "L", false, 0, "")
		pdf.SetDrawColor(220, 222, 228)
		pdf.Line(left, pdf.GetY(), left+width, pdf.GetY())
		pdf.Ln(1.5)
	}
	line := func(label, count, amount string, bold bool) {
		if pdf.GetY() > 272 {
			pdf.AddPage()
		}
		style := ""
		if bold {
			style = "B"
		}
		pdf.SetFont("Noto", style, 9)
		ink()
		pdf.CellFormat(width-70, 5.5, label, "", 0, "L", false, 0, "")
		muted()
		pdf.CellFormat(30, 5.5, count, "", 0, "R", false, 0, "")
		ink()
		pdf.CellFormat(40, 5.5, amount, "", 1, "R", false, 0, "")
	}

	heading("Summary")
	t := d.Cur
	line("Gross sales (before discounts)", "", m(t.Gross), false)
	if t.Discounts > 0 {
		line("Discounts", "", "-"+m(t.Discounts), false)
	}
	if t.Service > 0 {
		line("Service charge", "", m(t.Service), false)
	}
	if t.Delivery > 0 {
		line("Delivery fees", "", m(t.Delivery), false)
	}
	if t.Packaging > 0 {
		line("Packaging", "", m(t.Packaging), false)
	}
	line("Taxes", "", m(t.Tax), false)
	if t.Rounding != 0 {
		line("Rounding", "", m(t.Rounding), false)
	}
	billWord := " bills"
	if t.Bills == 1 {
		billWord = " bill"
	}
	line("Net sales", strconv.Itoa(t.Bills)+billWord, m(t.Net), true)
	if t.Refunds > 0 {
		line("Refunds", "", "-"+m(t.Refunds), false)
	}
	if t.Covers > 0 {
		line("Guests (dine-in)", strconv.Itoa(t.Covers), m(t.PerCover)+" each", false)
	}
	if t.Comps > 0 {
		line("On the house", strconv.Itoa(t.Comps)+" bills", m(t.CompsAmount), false)
	}

	section := func(title, countLabel string, rows []reportRow) {
		if len(rows) == 0 {
			return
		}
		heading(title)
		pdf.SetFont("Noto", "", 8)
		muted()
		pdf.CellFormat(width-70, 4.5, "", "", 0, "L", false, 0, "")
		pdf.CellFormat(30, 4.5, countLabel, "", 0, "R", false, 0, "")
		pdf.CellFormat(40, 4.5, "Amount", "", 1, "R", false, 0, "")
		for _, r := range rows {
			line(r.Label, strconv.Itoa(r.Count), m(r.Amount), false)
		}
	}
	section("Day by day", "Bills", d.Days)
	section("Payment methods", "Payments", d.Methods)
	section("Order types", "Bills", d.Types)
	section("Top items", "Sold", d.Items)
	section("Staff", "Bills", d.Staff)
	if t.Bills == 0 {
		pdf.Ln(4)
		muted()
		pdf.SetFont("Noto", "", 9.5)
		pdf.MultiCell(width, 5, "No bills were issued in this period.", "", "L", false)
	}

	var out bytes.Buffer
	if err := pdf.Output(&out); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// publicReportPDF serves a report's PDF by the private token in its link, for 45 days after it was sent.
func (s *Server) publicReportPDF(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	token := strings.TrimSuffix(r.PathValue("token"), ".pdf")
	if err := s.guestLimit(r, "reportpdf", token, 30, 300, 10*time.Minute); err != nil {
		return err
	}
	var rid, freq string
	var from, to time.Time
	err := s.DB.QueryRow(ctx, `SELECT restaurant_id, freq, period_start, period_end FROM report_runs WHERE token=$1 AND created_at > now() - interval '45 days'`, token).
		Scan(&rid, &freq, &from, &to)
	if err == pgx.ErrNoRows {
		return Err(404, "not_found", "This report link has expired. Open Reports in Restrodine instead.")
	}
	if err != nil {
		return err
	}
	var tz string
	if err := s.DB.QueryRow(ctx, `SELECT timezone FROM restaurants WHERE id=$1`, rid).Scan(&tz); err != nil {
		return err
	}
	loc := localNow(tz).Location()
	from = time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, loc)
	to = time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, loc)
	d, err := s.reportData(ctx, rid, freq, from, to)
	if err != nil {
		return err
	}
	b, err := s.renderReportPDF(d)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", `inline; filename="`+reportFileName(d.Freq, d.Label)+`"`)
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Robots-Tag", "noindex")
	_, err = w.Write(b)
	return err
}

func reportFileName(freq, label string) string {
	word := map[string]string{"daily": "Daily", "weekly": "Weekly", "monthly": "Monthly"}[freq]
	return word + " sales report " + strings.NewReplacer("/", "-", "\\", "-", `"`, "").Replace(label) + ".pdf"
}

// sampleReportDoc is a made-up month, for the PDF Meta reviews with the report template and the admin's test.
func sampleReportDoc() *reportDoc {
	loc := time.FixedZone("IST", 19800)
	from := time.Date(2026, 11, 1, 0, 0, 0, 0, loc)
	to := from.AddDate(0, 1, 0)
	d := &reportDoc{Restaurant: "Spice Route Cafe", Freq: "monthly", Currency: "INR", From: from, To: to, Generated: to.Add(9 * time.Hour)}
	d.Label = reportLabel("monthly", from, to)
	d.Cur = totals{Bills: 2412, Gross: 128450000, Discounts: 3120000, Tax: 6266500, Net: 131596500, Average: 54559, Covers: 5130, CoverSales: 98000000, PerCover: 19103}
	d.Prev = totals{Bills: 2190, Net: 118230000, Average: 53986}
	for day := from; day.Before(to); day = day.AddDate(0, 0, 1) {
		n := 60 + (day.Day()*7)%45
		d.Days = append(d.Days, reportRow{Label: day.Format("Mon 02 Jan"), Count: n, Amount: int64(n) * 54500})
	}
	d.Methods = []reportRow{{"UPI", 1480, 82130000}, {"Cash", 640, 30210000}, {"Card", 292, 19256500}}
	d.Types = []reportRow{{"Dine-in", 1710, 98200000}, {"Takeaway", 512, 21400000}, {"Delivery", 190, 11996500}}
	d.Items = []reportRow{{"Paneer Tikka", 1320, 36960000}, {"Butter Naan", 4210, 25260000}, {"Dal Makhani", 905, 23530000}, {"Masala Chai", 3110, 9952000}}
	d.Staff = []reportRow{{"Ravi", 980, 53100000}, {"Asha", 860, 47200000}, {"Guests (QR and online)", 572, 31296500}}
	return d
}

func (s *Server) sampleReportPDF(w http.ResponseWriter, r *http.Request) error {
	b, err := samplePDF(&sampleReport, func() ([]byte, error) { return s.renderReportPDF(sampleReportDoc()) })
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Header().Set("Content-Disposition", `inline; filename="Monthly sales report November 2026.pdf"`)
	_, err = w.Write(b)
	return err
}

// The sample PDFs never change, so each is made once: the public links can't be used to load the server.
var (
	sampleMu     sync.Mutex
	sampleBill   []byte
	sampleReport []byte
)

func samplePDF(cache *[]byte, make func() ([]byte, error)) ([]byte, error) {
	sampleMu.Lock()
	defer sampleMu.Unlock()
	if *cache != nil {
		return *cache, nil
	}
	b, err := make()
	if err == nil {
		*cache = b
	}
	return b, err
}
