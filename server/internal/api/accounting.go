package api

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

/*
Accounting exports for India: GSTR-1 (the monthly return of outward supplies) and Tally vouchers.

Everything is read from numbered bills, per GST registration (seller GSTIN), in the restaurant's own time zone:
  - a bill counts in the month its number was issued; a cancelled bill counts only in the documents-issued table
  - a business guest's GSTIN makes the bill B2B (table 4A); all other bills roll up as B2C small (table 7) by rate
  - restaurant service is always supplied where the restaurant is, so place of supply is the seller's state (intra-state)
  - refunds on B2C bills reduce B2C small (and the SAC summary) in the month of the refund, split by rate in proportion; a refund on a B2B
    bill needs a credit note, which is listed as a warning, not invented
  - value on a bill that carries no tax (packaged water at MRP, exempt items) is reported as nil rated
*/

type acctBill struct {
	ID, BillNo, Status string
	BilledAt           time.Time
	Total, Rounding    int64
	TaxTotal           int64
	CustGSTIN, CustCo  *string
	Number             int
	Table              *string
	rates              map[int]*rateLine // GST rate in basis points (500 = 5%)
	taxes              []taxLine
	payments           map[string]int64
}

type rateLine struct{ Taxable, CGST, SGST, IGST, Cess int64 }

func (b *acctBill) taxable() int64 { return b.Total - b.Rounding - b.TaxTotal }

type acctPeriod struct {
	From, To time.Time
	TZ       *time.Location
	GSTIN    *string
	Label    string
}

// period reads ?month=YYYY-MM (or ?from=&to= days) and ?gstin= for the restaurant.
func (s *Server) acctPeriod(r *http.Request, t *Tenant) (acctPeriod, error) {
	var p acctPeriod
	loc, err := time.LoadLocation(t.Timezone)
	if err != nil {
		loc = time.UTC
	}
	p.TZ = loc
	q := r.URL.Query()
	if m := q.Get("month"); m != "" {
		start, err := time.ParseInLocation("2006-01", m, loc)
		if err != nil {
			return p, invalid("month", "Choose a month.")
		}
		p.From, p.To, p.Label = start, start.AddDate(0, 1, 0), start.Format("Jan 2006")
	} else {
		f, err1 := time.ParseInLocation("2006-01-02", q.Get("from"), loc)
		to, err2 := time.ParseInLocation("2006-01-02", q.Get("to"), loc)
		if err1 != nil || err2 != nil || to.Before(f) {
			return p, invalid("from", "Choose a date range.")
		}
		if to.Sub(f) > 370*24*time.Hour {
			return p, invalid("to", "Export at most a year at a time.")
		}
		p.From, p.To, p.Label = f, to.AddDate(0, 0, 1), f.Format("2 Jan 2006")+" to "+to.Format("2 Jan 2006")
	}
	if g := strings.TrimSpace(q.Get("gstin")); g != "" && g != "none" {
		var ok bool
		if err := s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM restaurants WHERE id=$1 AND tax_id=$2) OR EXISTS (SELECT 1 FROM branches WHERE restaurant_id=$1 AND gstin=$2)
			OR EXISTS (SELECT 1 FROM orders WHERE restaurant_id=$1 AND seller_gstin=$2)`, t.RestaurantID, g).Scan(&ok); err != nil {
			return p, err
		}
		if !ok {
			return p, invalid("gstin", "That GSTIN isn't one of yours.")
		}
		p.GSTIN = &g
	}
	return p, nil
}

func (s *Server) acctBills(ctx context.Context, rid string, p acctPeriod) ([]*acctBill, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, bill_no, status, billed_at, total, rounding, tax_total, customer_gstin, customer_company, number, table_name
		FROM orders WHERE restaurant_id=$1 AND bill_no IS NOT NULL AND billed_at >= $2 AND billed_at < $3 AND seller_gstin IS NOT DISTINCT FROM $4
		ORDER BY billed_at, bill_no`, rid, p.From, p.To, p.GSTIN)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*acctBill
	byID := map[string]*acctBill{}
	for rows.Next() {
		b := &acctBill{rates: map[int]*rateLine{}, payments: map[string]int64{}}
		if err := rows.Scan(&b.ID, &b.BillNo, &b.Status, &b.BilledAt, &b.Total, &b.Rounding, &b.TaxTotal, &b.CustGSTIN, &b.CustCo, &b.Number, &b.Table); err != nil {
			return nil, err
		}
		out = append(out, b)
		byID[b.ID] = b
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return out, nil
	}
	ids := make([]string, 0, len(out))
	for _, b := range out {
		ids = append(ids, b.ID)
	}
	trows, err := s.DB.Query(ctx, `SELECT order_id::text, name, rate_bp, base, amount FROM order_taxes WHERE order_id::text = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer trows.Close()
	for trows.Next() {
		var id string
		var t taxLine
		if err := trows.Scan(&id, &t.Name, &t.RateBp, &t.Base, &t.Amount); err != nil {
			return nil, err
		}
		b := byID[id]
		b.taxes = append(b.taxes, t)
		addRate(b.rates, t)
	}
	if err := trows.Err(); err != nil {
		return nil, err
	}
	prows, err := s.DB.Query(ctx, `SELECT order_id::text, method, sum(amount) FROM order_payments WHERE order_id::text = ANY($1) AND kind='payment' AND voided_at IS NULL GROUP BY 1, 2`, ids)
	if err != nil {
		return nil, err
	}
	defer prows.Close()
	for prows.Next() {
		var id, m string
		var amt int64
		if err := prows.Scan(&id, &m, &amt); err != nil {
			return nil, err
		}
		byID[id].payments[m] = amt
	}
	return out, prows.Err()
}

// addRate files a tax line under its GST rate: CGST 2.5% + SGST 2.5% is the 5% rate.
func addRate(rates map[int]*rateLine, t taxLine) {
	name := strings.ToUpper(t.Name)
	var rate int
	switch {
	case strings.Contains(name, "CESS"):
		// Cess rides on the main rate's taxable value; file it under the line with the same base if there is one.
		for _, l := range rates {
			if l.Taxable == t.Base {
				l.Cess += t.Amount
				return
			}
		}
		l := rates[0]
		if l == nil {
			l = &rateLine{}
			rates[0] = l
		}
		l.Cess += t.Amount
		return
	case strings.Contains(name, "IGST"):
		rate = t.RateBp
	case strings.Contains(name, "CGST"), strings.Contains(name, "SGST"), strings.Contains(name, "UTGST"):
		rate = t.RateBp * 2
	default:
		rate = t.RateBp // a single "GST" line
	}
	l := rates[rate]
	if l == nil {
		l = &rateLine{}
		rates[rate] = l
	}
	switch {
	case strings.Contains(name, "IGST"):
		l.Taxable, l.IGST = t.Base, l.IGST+t.Amount
	case strings.Contains(name, "CGST"):
		l.Taxable, l.CGST = t.Base, l.CGST+t.Amount
	case strings.Contains(name, "SGST"), strings.Contains(name, "UTGST"):
		l.Taxable, l.SGST = t.Base, l.SGST+t.Amount
	default:
		l.Taxable = t.Base
		l.CGST += t.Amount / 2
		l.SGST += t.Amount - t.Amount/2
	}
}

type acctRefund struct {
	OrderID, Method, BillNo string
	Amount                  int64 // positive: money given back
	At                      time.Time
	B2B                     bool
}

func (s *Server) acctRefunds(ctx context.Context, rid string, p acctPeriod) ([]acctRefund, error) {
	rows, err := s.DB.Query(ctx, `SELECT p.order_id::text, p.method, o.bill_no, -p.amount, p.created_at, o.customer_gstin IS NOT NULL
		FROM order_payments p JOIN orders o ON o.id=p.order_id
		WHERE p.restaurant_id=$1 AND p.kind='refund' AND p.voided_at IS NULL AND p.created_at >= $2 AND p.created_at < $3
		  AND o.bill_no IS NOT NULL AND o.status <> 'cancelled' AND o.seller_gstin IS NOT DISTINCT FROM $4 ORDER BY p.created_at`, rid, p.From, p.To, p.GSTIN)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []acctRefund
	for rows.Next() {
		var x acctRefund
		if err := rows.Scan(&x.OrderID, &x.Method, &x.BillNo, &x.Amount, &x.At, &x.B2B); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// orderRates loads one order's rate split (for refunds on bills from earlier months).
func (s *Server) orderRates(ctx context.Context, orderID string) (map[int]*rateLine, int64, []taxLine, error) {
	var total int64
	if err := s.DB.QueryRow(ctx, `SELECT total FROM orders WHERE id::text=$1`, orderID).Scan(&total); err != nil {
		return nil, 0, nil, err
	}
	rows, err := s.DB.Query(ctx, `SELECT name, rate_bp, base, amount FROM order_taxes WHERE order_id::text=$1`, orderID)
	if err != nil {
		return nil, 0, nil, err
	}
	defer rows.Close()
	rates := map[int]*rateLine{}
	var lines []taxLine
	for rows.Next() {
		var t taxLine
		if err := rows.Scan(&t.Name, &t.RateBp, &t.Base, &t.Amount); err != nil {
			return nil, 0, nil, err
		}
		lines = append(lines, t)
		addRate(rates, t)
	}
	return rates, total, lines, rows.Err()
}

func share(v, part, whole int64) int64 {
	if whole == 0 {
		return 0
	}
	return int64(math.Round(float64(v) * float64(part) / float64(whole)))
}

// ---------------------------------------------------------------- GSTR-1

type gstr1 struct {
	Period    acctPeriod
	B2B       []*acctBill
	B2CS      map[int]*rateLine // by rate, net of B2C refunds
	Nil       int64
	HSNB2B    map[int]*rateLine
	HSNB2C    map[int]*rateLine
	Docs      []docSeries
	Warnings  []string
	BillCount int
	Totals    rateLine
}

type docSeries struct {
	From      string `json:"from"`
	To        string `json:"to"`
	Total     int    `json:"total"`
	Cancelled int    `json:"cancelled"`
}

func (s *Server) buildGSTR1(ctx context.Context, rid string, p acctPeriod) (*gstr1, error) {
	bills, err := s.acctBills(ctx, rid, p)
	if err != nil {
		return nil, err
	}
	g := &gstr1{Period: p, B2CS: map[int]*rateLine{}, HSNB2B: map[int]*rateLine{}, HSNB2C: map[int]*rateLine{}, Docs: []docSeries{}, Warnings: []string{}}
	add := func(m map[int]*rateLine, rate int, l rateLine, sign int64) {
		x := m[rate]
		if x == nil {
			x = &rateLine{}
			m[rate] = x
		}
		x.Taxable += sign * l.Taxable
		x.CGST += sign * l.CGST
		x.SGST += sign * l.SGST
		x.IGST += sign * l.IGST
		x.Cess += sign * l.Cess
	}
	odd := map[string]bool{}
	series := map[string]*docSeries{}
	var order []string
	for _, b := range bills {
		key := b.BillNo
		if i := strings.LastIndex(key, "/"); i >= 0 {
			key = key[:i]
		}
		d := series[key]
		if d == nil {
			d = &docSeries{From: b.BillNo}
			series[key] = d
			order = append(order, key)
		}
		d.To = b.BillNo
		d.Total++
		if b.Status == "cancelled" {
			d.Cancelled++
			continue
		}
		g.BillCount++
		var taxed int64
		for rate, l := range b.rates {
			taxed += l.Taxable
			if b.CustGSTIN != nil {
				add(g.HSNB2B, rate, *l, 1)
			} else {
				add(g.B2CS, rate, *l, 1)
				add(g.HSNB2C, rate, *l, 1)
			}
			add(map[int]*rateLine{0: &g.Totals}, 0, *l, 1)
		}
		for _, t := range b.taxes {
			n := strings.ToUpper(t.Name)
			if !strings.Contains(n, "GST") && !strings.Contains(n, "CESS") {
				odd[t.Name] = true
			}
		}
		if rest := b.taxable() - taxed; rest > 0 && b.CustGSTIN == nil {
			g.Nil += rest
		}
		if b.CustGSTIN != nil {
			g.B2B = append(g.B2B, b)
		}
	}
	for _, k := range order {
		g.Docs = append(g.Docs, *series[k])
	}
	refunds, err := s.acctRefunds(ctx, rid, p)
	if err != nil {
		return nil, err
	}
	for _, r := range refunds {
		if r.B2B {
			g.Warnings = append(g.Warnings, fmt.Sprintf("Refund of %s on B2B bill %s: issue a credit note to the business and report it in CDNR.", inr(r.Amount), r.BillNo))
			continue
		}
		rates, total, _, err := s.orderRates(ctx, r.OrderID)
		if err != nil {
			return nil, err
		}
		for rate, l := range rates {
			back := rateLine{share(l.Taxable, r.Amount, total), share(l.CGST, r.Amount, total), share(l.SGST, r.Amount, total), share(l.IGST, r.Amount, total), share(l.Cess, r.Amount, total)}
			add(g.B2CS, rate, back, -1)
			add(g.HSNB2C, rate, back, -1)
			add(map[int]*rateLine{0: &g.Totals}, 0, back, -1)
		}
	}
	if len(odd) > 0 {
		names := make([]string, 0, len(odd))
		for n := range odd {
			names = append(names, n)
		}
		sort.Strings(names)
		g.Warnings = append(g.Warnings, "Some bills carry taxes that aren't named CGST, SGST, IGST or cess ("+strings.Join(names, ", ")+"). They are reported at their rate as GST split half and half. Rename them in Taxes and bills.")
	}
	if p.GSTIN == nil && g.BillCount > 0 {
		g.Warnings = append(g.Warnings, "These bills were issued without a GSTIN on them. Add your GSTIN in GST and invoices before filing.")
	}
	return g, nil
}

func inr(minor int64) string { return "₹" + money2(minor) }

func money2(minor int64) string {
	neg := minor < 0
	if neg {
		minor = -minor
	}
	s := fmt.Sprintf("%d.%02d", minor/100, minor%100)
	if neg {
		return "-" + s
	}
	return s
}

func rupees(minor int64) float64 { return math.Round(float64(minor)) / 100 }

func rateKeys(m map[int]*rateLine) []int {
	ks := make([]int, 0, len(m))
	for k, v := range m {
		if v.Taxable != 0 || v.CGST != 0 || v.SGST != 0 || v.IGST != 0 || v.Cess != 0 {
			ks = append(ks, k)
		}
	}
	sort.Ints(ks)
	return ks
}

func pct(bp int) float64 { return float64(bp) / 100 }

// GET /accounting/gstr1?month=&gstin=  -> on-screen summary
func (s *Server) gstr1Summary(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	p, err := s.acctPeriod(r, t)
	if err != nil {
		return err
	}
	g, err := s.buildGSTR1(r.Context(), t.RestaurantID, p)
	if err != nil {
		return err
	}
	rows := func(m map[int]*rateLine) []map[string]any {
		out := []map[string]any{}
		for _, k := range rateKeys(m) {
			l := m[k]
			out = append(out, map[string]any{"rateBp": k, "taxable": l.Taxable, "cgst": l.CGST, "sgst": l.SGST, "igst": l.IGST, "cess": l.Cess})
		}
		return out
	}
	b2b := []map[string]any{}
	for _, b := range g.B2B {
		var tax int64
		for _, l := range b.rates {
			tax += l.CGST + l.SGST + l.IGST + l.Cess
		}
		b2b = append(b2b, map[string]any{"billNo": b.BillNo, "date": b.BilledAt.In(p.TZ).Format("2006-01-02"), "gstin": b.CustGSTIN, "company": b.CustCo, "value": b.Total, "taxable": b.taxable(), "tax": tax})
	}
	gstins, err := s.sellerGSTINs(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	var scheme string
	_ = s.DB.QueryRow(r.Context(), `SELECT gst_scheme FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&scheme)
	return ok(w, map[string]any{
		"period": p.Label, "gstin": p.GSTIN, "gstins": gstins, "scheme": scheme, "bills": g.BillCount,
		"b2b": b2b, "b2cs": rows(g.B2CS), "hsnB2b": rows(g.HSNB2B), "hsnB2c": rows(g.HSNB2C), "nil": g.Nil,
		"docs": g.Docs, "warnings": g.Warnings, "sac": restaurantSAC,
		"totals": map[string]any{"taxable": g.Totals.Taxable, "cgst": g.Totals.CGST, "sgst": g.Totals.SGST, "igst": g.Totals.IGST, "cess": g.Totals.Cess},
	})
}

// sellerGSTINs lists every registration the restaurant has billed under or set up.
func (s *Server) sellerGSTINs(ctx context.Context, rid string) ([]map[string]any, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT g, max(label) FROM (
		  SELECT re.tax_id AS g, re.name AS label FROM restaurants re WHERE re.id=$1 AND re.tax_id IS NOT NULL
		  UNION ALL SELECT b.gstin, b.name FROM branches b WHERE b.restaurant_id=$1 AND b.gstin IS NOT NULL
		  UNION ALL SELECT DISTINCT o.seller_gstin, NULL FROM orders o WHERE o.restaurant_id=$1 AND o.seller_gstin IS NOT NULL
		) x GROUP BY g ORDER BY g`, rid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var g string
		var label *string
		if err := rows.Scan(&g, &label); err != nil {
			return nil, err
		}
		_, state := stateOf(&g)
		out = append(out, map[string]any{"gstin": g, "label": label, "state": state})
	}
	return out, rows.Err()
}

// GET /accounting/gstr1/export?month=&gstin=&format=json|b2b|b2cs|hsn|docs|nil
func (s *Server) gstr1Export(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	p, err := s.acctPeriod(r, t)
	if err != nil {
		return err
	}
	if r.URL.Query().Get("month") == "" {
		return invalid("month", "GSTR-1 is filed for a month. Choose one.")
	}
	if p.GSTIN == nil {
		return invalid("gstin", "Choose the GSTIN to file for.")
	}
	g, err := s.buildGSTR1(r.Context(), t.RestaurantID, p)
	if err != nil {
		return err
	}
	pos, _ := stateOf(p.GSTIN)
	fp := p.From.Format("012006")
	format := r.URL.Query().Get("format")
	name := fmt.Sprintf("GSTR1_%s_%s", *p.GSTIN, fp)
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "gstr1.exported", map[string]any{"gstin": *p.GSTIN, "period": fp, "format": format})
	if format == "json" {
		return writeJSONFile(w, name+".json", gstr1JSON(g, *p.GSTIN, fp, pos, p.TZ))
	}
	var head []string
	var body [][]string
	stateLabel := pos + "-" + gstStates[pos]
	switch format {
	case "b2b":
		head = []string{"GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"}
		for _, b := range g.B2B {
			for _, k := range rateKeys(b.rates) {
				l := b.rates[k]
				body = append(body, []string{deref(b.CustGSTIN), deref(b.CustCo), b.BillNo, b.BilledAt.In(p.TZ).Format("02-Jan-2006"), money2(b.Total), stateLabel, "N", "", "Regular B2B", "", fmt.Sprint(pct(k)), money2(l.Taxable), money2(l.Cess)})
			}
		}
	case "b2cs":
		head = []string{"Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"}
		for _, k := range rateKeys(g.B2CS) {
			l := g.B2CS[k]
			body = append(body, []string{"OE", stateLabel, "", fmt.Sprint(pct(k)), money2(l.Taxable), money2(l.Cess), ""})
		}
	case "hsn":
		head = []string{"Type", "HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"}
		for _, part := range []struct {
			typ string
			m   map[int]*rateLine
		}{{"B2B", g.HSNB2B}, {"B2C", g.HSNB2C}} {
			for _, k := range rateKeys(part.m) {
				l := part.m[k]
				body = append(body, []string{part.typ, restaurantSAC, "Restaurant service", "NA", "0", money2(l.Taxable + l.CGST + l.SGST + l.IGST + l.Cess), fmt.Sprint(pct(k)), money2(l.Taxable), money2(l.IGST), money2(l.CGST), money2(l.SGST), money2(l.Cess)})
			}
		}
	case "docs":
		head = []string{"Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"}
		for _, d := range g.Docs {
			body = append(body, []string{"Invoices for outward supply", d.From, d.To, fmt.Sprint(d.Total), fmt.Sprint(d.Cancelled)})
		}
	case "nil":
		head = []string{"Description", "Nil Rated Supplies", "Exempted (other than nil rated/non GST supply)", "Non-GST Supplies"}
		body = append(body, []string{"Intra-State supplies to unregistered persons", money2(g.Nil), "0.00", "0.00"})
	default:
		return invalid("format", "Choose json, b2b, b2cs, hsn, docs or nil.")
	}
	return writeCSV(w, name+"_"+format+".csv", head, body)
}

// gstr1JSON follows the GST portal's offline-tool JSON for the tables a restaurant reports.
func gstr1JSON(g *gstr1, gstin, fp, pos string, tz *time.Location) map[string]any {
	out := map[string]any{"gstin": gstin, "fp": fp, "version": "GST3.2.1", "hash": "hash"}
	byCustomer := map[string][]map[string]any{}
	var custs []string
	for _, b := range g.B2B {
		items := []map[string]any{}
		for i, k := range rateKeys(b.rates) {
			l := b.rates[k]
			items = append(items, map[string]any{"num": i + 1, "itm_det": map[string]any{"rt": pct(k), "txval": rupees(l.Taxable), "iamt": rupees(l.IGST), "camt": rupees(l.CGST), "samt": rupees(l.SGST), "csamt": rupees(l.Cess)}})
		}
		c := *b.CustGSTIN
		if _, seen := byCustomer[c]; !seen {
			custs = append(custs, c)
		}
		byCustomer[c] = append(byCustomer[c], map[string]any{"inum": b.BillNo, "idt": b.BilledAt.In(tz).Format("02-01-2006"), "val": rupees(b.Total), "pos": pos, "rchrg": "N", "inv_typ": "R", "itms": items})
	}
	if len(custs) > 0 {
		b2b := []map[string]any{}
		for _, c := range custs {
			b2b = append(b2b, map[string]any{"ctin": c, "inv": byCustomer[c]})
		}
		out["b2b"] = b2b
	}
	if ks := rateKeys(g.B2CS); len(ks) > 0 {
		b2cs := []map[string]any{}
		for _, k := range ks {
			l := g.B2CS[k]
			b2cs = append(b2cs, map[string]any{"sply_ty": "INTRA", "pos": pos, "typ": "OE", "rt": pct(k), "txval": rupees(l.Taxable), "iamt": rupees(l.IGST), "camt": rupees(l.CGST), "samt": rupees(l.SGST), "csamt": rupees(l.Cess)})
		}
		out["b2cs"] = b2cs
	}
	if g.Nil > 0 {
		out["nil"] = map[string]any{"inv": []map[string]any{{"sply_ty": "INTRAB2C", "nil_amt": rupees(g.Nil), "expt_amt": 0, "ngsup_amt": 0}}}
	}
	hsn := func(m map[int]*rateLine) []map[string]any {
		rows := []map[string]any{}
		for i, k := range rateKeys(m) {
			l := m[k]
			rows = append(rows, map[string]any{"num": i + 1, "hsn_sc": restaurantSAC, "desc": "Restaurant service", "uqc": "NA", "qty": 0, "rt": pct(k), "txval": rupees(l.Taxable), "iamt": rupees(l.IGST), "camt": rupees(l.CGST), "samt": rupees(l.SGST), "csamt": rupees(l.Cess)})
		}
		return rows
	}
	h := map[string]any{}
	if rows := hsn(g.HSNB2B); len(rows) > 0 {
		h["hsn_b2b"] = rows
	}
	if rows := hsn(g.HSNB2C); len(rows) > 0 {
		h["hsn_b2c"] = rows
	}
	if len(h) > 0 {
		out["hsn"] = h
	}
	if len(g.Docs) > 0 {
		docs := []map[string]any{}
		for i, d := range g.Docs {
			docs = append(docs, map[string]any{"num": i + 1, "from": d.From, "to": d.To, "totnum": d.Total, "cancel": d.Cancelled, "net_issue": d.Total - d.Cancelled})
		}
		out["doc_issue"] = map[string]any{"doc_det": []map[string]any{{"doc_num": 1, "doc_typ": "Invoices for outward supply", "docs": docs}}}
	}
	return out
}

func writeJSONFile(w http.ResponseWriter, name string, v any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func writeCSV(w http.ResponseWriter, name string, head []string, rows [][]string) error {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	_, _ = w.Write([]byte("\xef\xbb\xbf")) // BOM so Excel reads ₹ and Hindi names correctly
	cw := csv.NewWriter(w)
	if err := cw.Write(head); err != nil {
		return err
	}
	if err := cw.WriteAll(rows); err != nil {
		return err
	}
	cw.Flush()
	return cw.Error()
}

// ---------------------------------------------------------------- Tally

// Ledger keys an owner can rename to match their books. Tax ledgers default to "Output CGST 2.5%" and so on.
var defaultLedgers = map[string]string{
	"sales": "Restaurant Sales", "cash": "Cash", "card": "Card Payments", "upi": "UPI Payments", "online": "Online Payments",
	"points": "Loyalty Points Redeemed", "other": "Other Payments", "unpaid": "Unpaid Bills", "roundoff": "Round Off",
}

// Which Tally group each ledger is created under when "create ledgers" is ticked.
var ledgerParent = map[string]string{
	"sales": "Sales Accounts", "cash": "Cash-in-Hand", "card": "Bank Accounts", "upi": "Bank Accounts", "online": "Bank Accounts",
	"points": "Indirect Expenses", "other": "Bank Accounts", "unpaid": "Sundry Debtors", "roundoff": "Indirect Expenses",
}

type acctSettings struct {
	Company string            `json:"company"`
	Ledgers map[string]string `json:"ledgers"`
}

func (s *Server) loadAcct(ctx context.Context, rid string) (acctSettings, error) {
	a := acctSettings{Ledgers: map[string]string{}}
	var raw []byte
	err := s.DB.QueryRow(ctx, `SELECT tally_company, ledgers FROM accounting_settings WHERE restaurant_id=$1`, rid).Scan(&a.Company, &raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return a, err
	}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &a.Ledgers)
	}
	for k, v := range defaultLedgers {
		if strings.TrimSpace(a.Ledgers[k]) == "" {
			a.Ledgers[k] = v
		}
	}
	return a, nil
}

func (s *Server) getAccounting(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	a, err := s.loadAcct(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	gstins, err := s.sellerGSTINs(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	var name string
	_ = s.DB.QueryRow(r.Context(), `SELECT coalesce(legal_name, name) FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&name)
	if a.Company == "" {
		a.Company = name
	}
	return ok(w, map[string]any{"settings": a, "defaults": defaultLedgers, "gstins": gstins, "country": t.Country})
}

func (s *Server) putAccounting(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b acctSettings
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Company = strings.TrimSpace(b.Company)
	if len(b.Company) > 120 {
		return invalid("company", "Keep the company name under 120 characters.")
	}
	clean := map[string]string{}
	for k, v := range b.Ledgers {
		if _, known := defaultLedgers[k]; !known && !strings.HasPrefix(k, "tax:") {
			continue
		}
		v = strings.TrimSpace(v)
		if len(v) > 80 {
			return invalid("ledgers."+k, "Keep ledger names under 80 characters.")
		}
		if v == "" {
			continue
		}
		clean[k] = v
	}
	if s, p := clean["sales"], clean["cash"]; s != "" && strings.EqualFold(s, p) {
		return invalid("ledgers.sales", "Sales and cash need different ledgers.")
	}
	raw, _ := json.Marshal(clean)
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO accounting_settings (restaurant_id, tally_company, ledgers) VALUES ($1,$2,$3)
		ON CONFLICT (restaurant_id) DO UPDATE SET tally_company=$2, ledgers=$3, updated_at=now()`, t.RestaurantID, b.Company, raw); err != nil {
		return err
	}
	return s.getAccounting(w, r)
}

type tallyEntry struct {
	Ledger string
	Amount int64 // positive: credit, negative: debit
}

type tallyVoucher struct {
	Type, Number, Ref, Narration string
	Date                         time.Time
	Party                        string
	Entries                      []tallyEntry
}

func taxLedger(a acctSettings, t taxLine) string {
	key := fmt.Sprintf("tax:%s:%d", strings.ToUpper(t.Name), t.RateBp)
	if v := a.Ledgers[key]; v != "" {
		return v
	}
	return fmt.Sprintf("Output %s %s%%", t.Name, strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.2f", pct(t.RateBp)), "0"), ".0"))
}

func payLedger(a acctSettings, method string) string {
	if v, ok := a.Ledgers[method]; ok {
		return v
	}
	return a.Ledgers["other"]
}

// saleVoucher posts one bill: debit what was received (and what's still owed), credit sales, each tax, and round off.
func saleVoucher(a acctSettings, b *acctBill, tz *time.Location) tallyVoucher {
	v := tallyVoucher{Type: "Sales", Number: b.BillNo, Ref: b.BillNo, Date: b.BilledAt.In(tz)}
	v.Narration = fmt.Sprintf("Order #%d", b.Number)
	if b.Table != nil {
		v.Narration += ", table " + *b.Table
	}
	if b.CustGSTIN != nil {
		v.Narration += ", " + deref(b.CustCo) + " (" + *b.CustGSTIN + ")"
	}
	var paid int64
	methods := make([]string, 0, len(b.payments))
	for m := range b.payments {
		methods = append(methods, m)
	}
	sort.Strings(methods)
	for _, m := range methods {
		amt := b.payments[m]
		if paid+amt > b.Total {
			amt = b.Total - paid // money beyond the bill (a tip handed over) isn't revenue on this voucher
		}
		if amt <= 0 {
			continue
		}
		paid += amt
		v.Entries = append(v.Entries, tallyEntry{payLedger(a, m), -amt})
	}
	if due := b.Total - paid; due > 0 {
		v.Entries = append(v.Entries, tallyEntry{a.Ledgers["unpaid"], -due})
	}
	if len(v.Entries) > 0 {
		v.Party = v.Entries[0].Ledger
	}
	v.Entries = append(v.Entries, tallyEntry{a.Ledgers["sales"], b.taxable()})
	for _, t := range b.taxes {
		if t.Amount != 0 {
			v.Entries = append(v.Entries, tallyEntry{taxLedger(a, t), t.Amount})
		}
	}
	if b.Rounding != 0 {
		v.Entries = append(v.Entries, tallyEntry{a.Ledgers["roundoff"], b.Rounding})
	}
	return v
}

// GET /accounting/tally?from=&to=&gstin=&mode=bill|day&kind=vouchers|ledgers
func (s *Server) tallyExport(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	p, err := s.acctPeriod(r, t)
	if err != nil {
		return err
	}
	a, err := s.loadAcct(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	if a.Company == "" {
		_ = s.DB.QueryRow(ctx, `SELECT coalesce(legal_name, name) FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&a.Company)
	}
	bills, err := s.acctBills(ctx, t.RestaurantID, p)
	if err != nil {
		return err
	}
	var vouchers []tallyVoucher
	for _, b := range bills {
		if b.Status != "cancelled" {
			vouchers = append(vouchers, saleVoucher(a, b, p.TZ))
		}
	}
	if r.URL.Query().Get("mode") == "day" {
		vouchers = byDay(vouchers)
	}
	refunds, err := s.acctRefunds(ctx, t.RestaurantID, p)
	if err != nil {
		return err
	}
	for i, rf := range refunds {
		_, total, lines, err := s.orderRates(ctx, rf.OrderID)
		if err != nil {
			return err
		}
		v := tallyVoucher{Type: "Credit Note", Number: fmt.Sprintf("CN-%s-%d", rf.BillNo, i+1), Ref: rf.BillNo, Date: rf.At.In(p.TZ), Narration: "Refund on bill " + rf.BillNo}
		var taxes int64
		for _, l := range lines {
			if amt := share(l.Amount, rf.Amount, total); amt != 0 {
				v.Entries = append(v.Entries, tallyEntry{taxLedger(a, l), -amt})
				taxes += amt
			}
		}
		v.Entries = append([]tallyEntry{{a.Ledgers["sales"], -(rf.Amount - taxes)}}, v.Entries...)
		v.Entries = append(v.Entries, tallyEntry{payLedger(a, rf.Method), rf.Amount})
		v.Party = payLedger(a, rf.Method)
		vouchers = append(vouchers, v)
	}
	// Two files, imported in this order: the ledgers once (Tally's "All Masters"), then the vouchers.
	masters := r.URL.Query().Get("kind") == "ledgers"
	report := "Vouchers"
	if masters {
		report = "All Masters"
	}
	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n<ENVELOPE>\n <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n <BODY>\n  <IMPORTDATA>\n")
	sb.WriteString("   <REQUESTDESC><REPORTNAME>" + report + "</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>" + x(a.Company) + "</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>\n   <REQUESTDATA>\n")
	if masters {
		writeMasters(&sb, a, vouchers)
	} else {
		for _, v := range vouchers {
			writeVoucher(&sb, v)
		}
	}
	sb.WriteString("   </REQUESTDATA>\n  </IMPORTDATA>\n </BODY>\n</ENVELOPE>\n")
	gst := "all"
	if p.GSTIN != nil {
		gst = *p.GSTIN
	}
	name := fmt.Sprintf("Tally_%s_%s_%s.xml", gst, p.From.Format("20060102"), p.To.AddDate(0, 0, -1).Format("20060102"))
	if masters {
		name = "Tally_ledgers_" + gst + ".xml"
	}
	s.audit(ctx, &t.RestaurantID, &userOf(r).ID, clientIP(r), "tally.exported", map[string]any{"gstin": gst, "vouchers": len(vouchers)})
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	_, err = w.Write([]byte(sb.String()))
	return err
}

// byDay folds each day's bills into one sales voucher per day, for owners who post daily totals.
func byDay(vs []tallyVoucher) []tallyVoucher {
	var out []tallyVoucher
	idx := map[string]int{}
	for _, v := range vs {
		day := v.Date.Format("2006-01-02")
		i, ok := idx[day]
		if !ok {
			out = append(out, tallyVoucher{Type: "Sales", Number: "DAY-" + day, Date: v.Date, Narration: "Bills of " + v.Date.Format("2 Jan 2006")})
			i = len(out) - 1
			idx[day] = i
		}
		d := &out[i]
		if d.Ref == "" {
			d.Ref = v.Number
		}
		d.Narration = "Bills " + d.Ref + " to " + v.Number
		for _, e := range v.Entries {
			found := false
			for j := range d.Entries {
				if d.Entries[j].Ledger == e.Ledger && (d.Entries[j].Amount < 0) == (e.Amount < 0) {
					d.Entries[j].Amount += e.Amount
					found = true
					break
				}
			}
			if !found {
				d.Entries = append(d.Entries, e)
			}
		}
	}
	for i := range out {
		for _, e := range out[i].Entries {
			if e.Amount < 0 {
				out[i].Party = e.Ledger
				break
			}
		}
	}
	return out
}

func x(s string) string { return html.EscapeString(s) }

func amt(minor int64) string { return money2(minor) }

func writeVoucher(sb *strings.Builder, v tallyVoucher) {
	fmt.Fprintf(sb, "    <TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n     <VOUCHER VCHTYPE=\"%s\" ACTION=\"Create\" OBJVIEW=\"Accounting Voucher View\">\n", x(v.Type))
	fmt.Fprintf(sb, "      <DATE>%s</DATE>\n      <VOUCHERTYPENAME>%s</VOUCHERTYPENAME>\n      <VOUCHERNUMBER>%s</VOUCHERNUMBER>\n      <REFERENCE>%s</REFERENCE>\n",
		v.Date.Format("20060102"), x(v.Type), x(v.Number), x(v.Ref))
	fmt.Fprintf(sb, "      <PARTYLEDGERNAME>%s</PARTYLEDGERNAME>\n      <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>\n      <NARRATION>%s</NARRATION>\n", x(v.Party), x(v.Narration))
	for _, e := range v.Entries {
		deemed := "No"
		if e.Amount < 0 {
			deemed = "Yes"
		}
		fmt.Fprintf(sb, "      <ALLLEDGERENTRIES.LIST><LEDGERNAME>%s</LEDGERNAME><ISDEEMEDPOSITIVE>%s</ISDEEMEDPOSITIVE><AMOUNT>%s</AMOUNT></ALLLEDGERENTRIES.LIST>\n", x(e.Ledger), deemed, amt(e.Amount))
	}
	sb.WriteString("     </VOUCHER>\n    </TALLYMESSAGE>\n")
}

// writeMasters creates every ledger the vouchers use, under the usual Tally groups. Existing ledgers are left as they are.
func writeMasters(sb *strings.Builder, a acctSettings, vs []tallyVoucher) {
	parentOf := map[string]string{}
	for k, name := range a.Ledgers {
		if p, ok := ledgerParent[k]; ok {
			parentOf[name] = p
		}
	}
	used := map[string]bool{}
	var names []string
	for _, v := range vs {
		for _, e := range v.Entries {
			if !used[e.Ledger] {
				used[e.Ledger] = true
				names = append(names, e.Ledger)
			}
		}
	}
	sort.Strings(names)
	for _, n := range names {
		parent, known := parentOf[n]
		tax := ""
		if !known {
			parent = "Duties & Taxes"
			head := "State Tax"
			switch u := strings.ToUpper(n); {
			case strings.Contains(u, "CGST"):
				head = "Central Tax"
			case strings.Contains(u, "IGST"):
				head = "Integrated Tax"
			case strings.Contains(u, "CESS"):
				head = "Cess"
			}
			tax = "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>" + head + "</GSTDUTYHEAD>"
		}
		fmt.Fprintf(sb, "    <TALLYMESSAGE xmlns:UDF=\"TallyUDF\"><LEDGER NAME=\"%s\" ACTION=\"Create\"><NAME.LIST><NAME>%s</NAME></NAME.LIST><PARENT>%s</PARENT>%s</LEDGER></TALLYMESSAGE>\n",
			x(n), x(n), x(parent), tax)
	}
}
