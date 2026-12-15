package api

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// A report covers bills issued in [From, To) local days, at one branch or every branch the caller can see.
type reportScope struct {
	From, To   time.Time // local midnight boundaries
	Days       int
	Branches   []string // nil: every branch
	BranchID   string   // "" when all
	Timezone   string
	Restaurant string
}

func (s *Server) scope(ctx context.Context, r *http.Request) (*reportScope, []map[string]string, error) {
	t := tenantOf(r)
	q := r.URL.Query()
	loc := localNow(t.Timezone).Location()
	today := localNow(t.Timezone)
	today = time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc)
	parse := func(v string, d time.Time) (time.Time, error) {
		if v == "" {
			return d, nil
		}
		return time.ParseInLocation("2006-01-02", v, loc)
	}
	from, err := parse(q.Get("from"), today.AddDate(0, 0, -6))
	if err != nil {
		return nil, nil, invalid("from", "Choose a start date.")
	}
	to, err := parse(q.Get("to"), today)
	if err != nil {
		return nil, nil, invalid("to", "Choose an end date.")
	}
	if to.Before(from) {
		return nil, nil, invalid("to", "The end date is before the start.")
	}
	to = to.AddDate(0, 0, 1)
	days := int(to.Sub(from).Hours()/24 + 0.5)
	if days > 366 {
		return nil, nil, invalid("from", "Reports cover up to a year at a time.")
	}
	// The zone name goes into SQL text (AT TIME ZONE), so only a real IANA name is used.
	tz := "UTC"
	if safeTZ.MatchString(t.Timezone) {
		if _, err := time.LoadLocation(t.Timezone); err == nil {
			tz = t.Timezone
		}
	}
	sc := &reportScope{From: from, To: to, Days: days, Timezone: tz, Restaurant: t.RestaurantID}
	// Branches the caller may see.
	rows, err := s.DB.Query(ctx, `SELECT id::text, name FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, t.RestaurantID)
	if err != nil {
		return nil, nil, err
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]string, error) {
		var id, name string
		err := r.Scan(&id, &name)
		return map[string]string{"id": id, "name": name}, err
	})
	if err != nil {
		return nil, nil, err
	}
	visible := []map[string]string{}
	for _, b := range all {
		if t.CanBranch(b["id"]) {
			visible = append(visible, b)
		}
	}
	if asked := q.Get("branchId"); asked != "" {
		if !slices.ContainsFunc(visible, func(b map[string]string) bool { return b["id"] == asked }) {
			return nil, nil, notFound("That branch")
		}
		sc.BranchID, sc.Branches = asked, []string{asked}
	} else if t.BranchIDs != nil {
		for _, b := range visible {
			sc.Branches = append(sc.Branches, b["id"])
		}
	}
	return sc, visible, nil
}

// where gives the bill filter for orders aliased "o", with its args starting at $1.
func (sc *reportScope) where(from, to time.Time) (string, []any) {
	return `o.restaurant_id=$1 AND o.status <> 'cancelled' AND o.billed_at >= $2 AND o.billed_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))`,
		[]any{sc.Restaurant, from, to, sc.Branches}
}

type totals struct {
	Bills     int   `json:"bills"`
	Gross     int64 `json:"gross"`
	Discounts int64 `json:"discounts"`
	Service   int64 `json:"service"`
	Delivery  int64 `json:"delivery"`
	Packaging int64 `json:"packaging"`
	Tax       int64 `json:"tax"`
	Rounding  int64 `json:"rounding"`
	Net       int64 `json:"net"`
	Refunds   int64 `json:"refunds"`
	Average   int64 `json:"average"`
	// Guests on dine-in bills that recorded them, and what those bills came to, for spend per guest.
	Covers      int   `json:"covers"`
	CoverSales  int64 `json:"coverSales"`
	PerCover    int64 `json:"perCover"`
	Comps       int   `json:"comps"`
	CompsAmount int64 `json:"compsAmount"`
}

func (s *Server) totals(ctx context.Context, sc *reportScope, from, to time.Time) (totals, error) {
	w, args := sc.where(from, to)
	var x totals
	err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(subtotal),0), coalesce(sum(discount_amount),0), coalesce(sum(service_charge),0), coalesce(sum(delivery_fee),0),
			coalesce(sum(tax_total),0), coalesce(sum(rounding),0), coalesce(sum(total),0), coalesce(sum(packaging),0),
			coalesce(sum(covers) FILTER (WHERE covers > 0 AND type='dine_in'),0)::int, coalesce(sum(total) FILTER (WHERE covers > 0 AND type='dine_in'),0),
			count(*) FILTER (WHERE complimentary)::int, coalesce(sum(subtotal) FILTER (WHERE complimentary),0) FROM orders o WHERE `+w, args...).
		Scan(&x.Bills, &x.Gross, &x.Discounts, &x.Service, &x.Delivery, &x.Tax, &x.Rounding, &x.Net, &x.Packaging, &x.Covers, &x.CoverSales, &x.Comps, &x.CompsAmount)
	if err != nil {
		return x, err
	}
	if err := s.DB.QueryRow(ctx, `SELECT coalesce(-sum(p.amount),0) FROM order_payments p JOIN orders o ON o.id=p.order_id
		WHERE p.kind='refund' AND p.voided_at IS NULL AND o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))`, args...).Scan(&x.Refunds); err != nil {
		return x, err
	}
	if x.Bills > 0 {
		x.Average = x.Net / int64(x.Bills)
	}
	if x.Covers > 0 {
		x.PerCover = x.CoverSales / int64(x.Covers)
	}
	return x, nil
}

func collect[T any](rows pgx.Rows, scan func(pgx.CollectableRow) (T, error)) ([]T, error) {
	out, err := pgx.CollectRows(rows, scan)
	if out == nil {
		out = []T{}
	}
	return out, err
}

type named struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Count  int    `json:"count"`
	Amount int64  `json:"amount"`
	Qty    int    `json:"qty,omitempty"`
}

func scanNamed(r pgx.CollectableRow) (named, error) {
	var n named
	return n, r.Scan(&n.Key, &n.Label, &n.Count, &n.Amount)
}

func (s *Server) reportSummary(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	sc, branches, err := s.scope(ctx, r)
	if err != nil {
		return err
	}
	cur, err := s.totals(ctx, sc, sc.From, sc.To)
	if err != nil {
		return err
	}
	prevFrom := sc.From.AddDate(0, 0, -sc.Days)
	prev, err := s.totals(ctx, sc, prevFrom, sc.From)
	if err != nil {
		return err
	}
	wh, args := sc.where(sc.From, sc.To)
	tz := sc.Timezone
	out := map[string]any{"from": sc.From.Format("2006-01-02"), "to": sc.To.AddDate(0, 0, -1).Format("2006-01-02"), "branchId": sc.BranchID, "branches": branches,
		"totals": cur, "previous": prev, "previousFrom": prevFrom.Format("2006-01-02")}

	// Day by day, every day in the range even when empty.
	rows, err := s.DB.Query(ctx, `SELECT d::date::text, coalesce(x.n,0), coalesce(x.v,0) FROM generate_series($5::date, $6::date, '1 day') d
		LEFT JOIN (SELECT (o.billed_at AT TIME ZONE '`+tz+`')::date AS bday, count(*) AS n, sum(o.total) AS v FROM orders o WHERE `+wh+` GROUP BY 1) x ON x.bday = d::date ORDER BY d`,
		append(args, sc.From.Format("2006-01-02"), sc.To.AddDate(0, 0, -1).Format("2006-01-02"))...)
	if err != nil {
		return err
	}
	if out["days"], err = collect(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var d string
		var n int
		var v int64
		err := r.Scan(&d, &n, &v)
		return map[string]any{"date": d, "bills": n, "sales": v}, err
	}); err != nil {
		return err
	}
	// Hour of day.
	rows, err = s.DB.Query(ctx, `SELECT extract(hour FROM o.created_at AT TIME ZONE '`+tz+`')::int, count(*), sum(o.total) FROM orders o WHERE `+wh+` GROUP BY 1 ORDER BY 1`, args...)
	if err != nil {
		return err
	}
	hours := make([]map[string]any, 24)
	for i := range hours {
		hours[i] = map[string]any{"hour": i, "bills": 0, "sales": int64(0)}
	}
	for rows.Next() {
		var h, n int
		var v int64
		if err := rows.Scan(&h, &n, &v); err != nil {
			rows.Close()
			return err
		}
		hours[h] = map[string]any{"hour": h, "bills": n, "sales": v}
	}
	rows.Close()
	out["hours"] = hours

	groups := map[string]string{
		"types":   `SELECT o.type, CASE o.type WHEN 'dine_in' THEN 'Dine-in' WHEN 'takeaway' THEN 'Takeaway' ELSE 'Delivery' END, count(*)::int, sum(o.total) FROM orders o WHERE ` + wh + ` GROUP BY 1 ORDER BY 4 DESC`,
		"sources": `SELECT o.source, CASE o.source WHEN 'pos' THEN 'POS' WHEN 'qr' THEN 'Table QR' WHEN 'online' THEN 'Online' ELSE 'Kiosk' END, count(*)::int, sum(o.total) FROM orders o WHERE ` + wh + ` GROUP BY 1 ORDER BY 4 DESC`,
		"staff":   `SELECT coalesce(u.id::text,'guest'), coalesce(u.name,'Guests (QR and online)'), count(*)::int, sum(o.total) FROM orders o LEFT JOIN users u ON u.id=o.created_by WHERE ` + wh + ` GROUP BY 1,2 ORDER BY 4 DESC`,
		"categories": `SELECT coalesce(c.id::text,'other'), coalesce(c.name,'Other'), sum(i.quantity)::int, sum(i.line_total) FROM order_items i JOIN orders o ON o.id=i.order_id
			LEFT JOIN menu_items m ON m.id=i.item_id LEFT JOIN menu_categories c ON c.id=m.category_id WHERE i.voided_at IS NULL AND ` + wh + ` GROUP BY 1,2 ORDER BY 4 DESC`,
		"discounts": `SELECT k, k, count(*)::int, sum(o.discount_amount) FROM orders o
			CROSS JOIN LATERAL (SELECT CASE WHEN o.complimentary THEN 'On the house'||coalesce(': '||nullif(o.comp_reason,''),'')
				WHEN o.coupon_id IS NOT NULL THEN 'Coupon '||(SELECT c.code FROM coupons c WHERE c.id=o.coupon_id)
				ELSE coalesce(nullif(o.discount_reason,''),'No reason') END AS k) r
			WHERE o.discount_amount > 0 AND ` + wh + ` GROUP BY 1,2 ORDER BY 4 DESC`,
	}
	if len(branches) > 1 && sc.BranchID == "" {
		groups["branchSales"] = `SELECT b.id::text, b.name, count(o.id)::int, coalesce(sum(o.total),0) FROM branches b LEFT JOIN orders o ON o.branch_id=b.id AND ` + wh + `
			WHERE b.restaurant_id=$1 AND ($4::uuid[] IS NULL OR b.id = ANY($4)) GROUP BY 1,2 ORDER BY 4 DESC`
	}
	for k, sql := range groups {
		rows, err := s.DB.Query(ctx, sql, args...)
		if err != nil {
			return fmt.Errorf("report %s: %w", k, err)
		}
		if out[k], err = collect(rows, scanNamed); err != nil {
			return fmt.Errorf("report %s: %w", k, err)
		}
	}
	// Tax lines need their base too, for the GST return.
	rows, err = s.DB.Query(ctx, `SELECT x.name, x.rate_bp, sum(x.base), sum(x.amount), count(DISTINCT x.order_id)::int FROM order_taxes x JOIN orders o ON o.id=x.order_id WHERE `+wh+` GROUP BY 1,2 ORDER BY 1,2`, args...)
	if err != nil {
		return err
	}
	if out["taxes"], err = collect(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var name string
		var bp, n int
		var base, amt int64
		err := r.Scan(&name, &bp, &base, &amt, &n)
		return map[string]any{"name": name, "rateBp": bp, "base": base, "amount": amt, "bills": n}, err
	}); err != nil {
		return err
	}
	// Top items.
	rows, err = s.DB.Query(ctx, `SELECT i.name, coalesce(i.variant,''), sum(i.quantity)::int, sum(i.line_total), count(DISTINCT o.id)::int FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE i.voided_at IS NULL AND `+wh+` GROUP BY 1,2 ORDER BY 4 DESC LIMIT 25`, args...)
	if err != nil {
		return err
	}
	if out["items"], err = collect(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var name, variant string
		var qty, bills int
		var amt int64
		err := r.Scan(&name, &variant, &qty, &amt, &bills)
		return map[string]any{"name": name, "variant": variant, "qty": qty, "amount": amt, "bills": bills}, err
	}); err != nil {
		return err
	}
	// Payments taken in the period, by method (not by bill date: a shift's money is when it came in).
	rows, err = s.DB.Query(ctx, `SELECT p.method, CASE p.method WHEN 'upi' THEN 'UPI' ELSE initcap(p.method) END, count(*)::int, sum(p.amount) FROM order_payments p JOIN orders o ON o.id=p.order_id
		WHERE p.voided_at IS NULL AND o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4)) GROUP BY 1 ORDER BY 4 DESC`, args...)
	if err != nil {
		return err
	}
	if out["payments"], err = collect(rows, scanNamed); err != nil {
		return err
	}
	// Leaks: removed items and cancelled orders in the period.
	var voidN int
	var voidV int64
	if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(i.line_total),0) FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE i.voided_at >= $2 AND i.voided_at < $3 AND o.restaurant_id=$1 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))`, args...).Scan(&voidN, &voidV); err != nil {
		return err
	}
	var cancN int
	var cancV int64
	if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(o.total),0) FROM orders o WHERE o.status='cancelled' AND o.merged_into IS NULL AND o.updated_at >= $2 AND o.updated_at < $3 AND o.restaurant_id=$1 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))`, args...).Scan(&cancN, &cancV); err != nil {
		return err
	}
	out["voids"] = map[string]any{"count": voidN, "amount": voidV}
	out["cancelled"] = map[string]any{"count": cancN, "amount": cancV}
	// Expenses against sales.
	var spent int64
	if err := s.DB.QueryRow(ctx, `SELECT coalesce(sum(amount),0) FROM expenses e WHERE e.restaurant_id=$1 AND e.deleted_at IS NULL AND e.spent_on >= $2::date AND e.spent_on < $3::date AND ($4::uuid[] IS NULL OR e.branch_id = ANY($4))`, args...).Scan(&spent); err != nil {
		return err
	}
	out["expenses"] = spent
	// New and returning customers among bills with a customer.
	var newC, retC int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE first >= $2), count(*) FILTER (WHERE first < $2) FROM (
			SELECT o.customer_id, (SELECT min(o2.created_at) FROM orders o2 WHERE o2.customer_id=o.customer_id) first FROM orders o WHERE o.customer_id IS NOT NULL AND `+wh+` GROUP BY o.customer_id) x`, args...).Scan(&newC, &retC); err != nil {
		return err
	}
	out["customers"] = map[string]any{"new": newC, "returning": retC}
	return ok(w, out)
}

// ---------------------------------------------------------------- CSV exports

var exportKinds = map[string]string{"bills": "Bills", "items": "Item sales", "taxes": "Tax summary", "payments": "Payments", "daily": "Daily sales"}

func (s *Server) exportReport(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	kind := r.URL.Query().Get("kind")
	if _, ok := exportKinds[kind]; !ok {
		return invalid("kind", "Choose what to export.")
	}
	sc, _, err := s.scope(ctx, r)
	if err != nil {
		return err
	}
	wh, args := sc.where(sc.From, sc.To)
	tz := sc.Timezone
	var head []string
	var sql, totalSQL string // totalSQL: one "Total" row under the data, same columns
	switch kind {
	case "bills":
		head = []string{"Bill no", "Date", "Time", "Branch", "Order", "Type", "Source", "Table", "Guests", "Customer", "Phone", "Items", "Discount", "Service charge", "Delivery", "Packaging", "Tax", "Rounding", "Total", "Paid", "Payment", "Status", "Staff"}
		sql = `SELECT o.bill_no, to_char(o.billed_at AT TIME ZONE '` + tz + `','YYYY-MM-DD'), to_char(o.billed_at AT TIME ZONE '` + tz + `','HH24:MI'), b.name, o.number::text, o.type, o.source,
			coalesce(o.table_name,''), CASE WHEN o.covers > 0 THEN o.covers::text ELSE '' END, coalesce(o.customer_name,''), coalesce(o.customer_phone,''), MONEY(o.subtotal), MONEY(o.discount_amount), MONEY(o.service_charge), MONEY(o.delivery_fee), MONEY(o.packaging), MONEY(o.tax_total), MONEY(o.rounding), MONEY(o.total), MONEY(o.paid_amount),
			coalesce(o.payment_method,''), o.payment_status, coalesce(u.name,'')
			FROM orders o JOIN branches b ON b.id=o.branch_id LEFT JOIN users u ON u.id=o.created_by WHERE ` + wh + ` ORDER BY o.billed_at`
		totalSQL = `SELECT 'Total', count(*)::text || ' bills', '', '', '', '', '', '', coalesce(sum(o.covers),0)::text, '', '', MONEY(coalesce(sum(o.subtotal),0)::bigint), MONEY(coalesce(sum(o.discount_amount),0)::bigint),
			MONEY(coalesce(sum(o.service_charge),0)::bigint), MONEY(coalesce(sum(o.delivery_fee),0)::bigint), MONEY(coalesce(sum(o.packaging),0)::bigint), MONEY(coalesce(sum(o.tax_total),0)::bigint), MONEY(coalesce(sum(o.rounding),0)::bigint),
			MONEY(coalesce(sum(o.total),0)::bigint), MONEY(coalesce(sum(o.paid_amount),0)::bigint), '', '', '' FROM orders o WHERE ` + wh
	case "items":
		head = []string{"Item", "Size", "Quantity", "Sales", "Bills"}
		sql = `SELECT i.name, coalesce(i.variant,''), sum(i.quantity)::text, MONEY(sum(i.line_total)::bigint), count(DISTINCT o.id)::text FROM order_items i JOIN orders o ON o.id=i.order_id
			WHERE i.voided_at IS NULL AND ` + wh + ` GROUP BY 1,2 ORDER BY sum(i.line_total) DESC`
		// Bills counts each bill once, not the column's sum: one bill has many items.
		totalSQL = `SELECT 'Total', '', coalesce(sum(i.quantity),0)::text, MONEY(coalesce(sum(i.line_total),0)::bigint), count(DISTINCT o.id)::text FROM order_items i JOIN orders o ON o.id=i.order_id
			WHERE i.voided_at IS NULL AND ` + wh
	case "taxes":
		head = []string{"Tax", "Rate %", "Taxable value", "Tax", "Bills"}
		sql = `SELECT x.name, trim_scale(x.rate_bp/100.0)::text, MONEY(sum(x.base)::bigint), MONEY(sum(x.amount)::bigint), count(DISTINCT x.order_id)::text FROM order_taxes x JOIN orders o ON o.id=x.order_id
			WHERE ` + wh + ` GROUP BY x.name, x.rate_bp ORDER BY 1, x.rate_bp`
		// Taxable value is left out: CGST and SGST lines share one base, so its sum would count it twice.
		totalSQL = `SELECT 'Total', '', '', MONEY(coalesce(sum(x.amount),0)::bigint), count(DISTINCT x.order_id)::text FROM order_taxes x JOIN orders o ON o.id=x.order_id WHERE ` + wh
	case "payments":
		head = []string{"Date", "Time", "Branch", "Bill no", "Order", "Kind", "Method", "Amount", "Reference", "Taken by", "Voided"}
		sql = `SELECT to_char(p.created_at AT TIME ZONE '` + tz + `','YYYY-MM-DD'), to_char(p.created_at AT TIME ZONE '` + tz + `','HH24:MI'), b.name, coalesce(o.bill_no,''), o.number::text, p.kind, p.method, MONEY(p.amount),
			coalesce(p.reference,''), coalesce(u.name,''), CASE WHEN p.voided_at IS NULL THEN '' ELSE 'yes' END
			FROM order_payments p JOIN orders o ON o.id=p.order_id JOIN branches b ON b.id=o.branch_id LEFT JOIN users u ON u.id=p.created_by
			WHERE o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4)) ORDER BY p.created_at`
		// Net received: refunds are stored negative, voided payments don't count.
		totalSQL = `SELECT 'Total', '', '', '', '', '', '', MONEY(coalesce(sum(p.amount) FILTER (WHERE p.voided_at IS NULL),0)::bigint), '', '', ''
			FROM order_payments p JOIN orders o ON o.id=p.order_id
			WHERE o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))`
	case "daily":
		head = []string{"Date", "Bills", "Guests", "Items", "Discounts", "Service charge", "Delivery", "Packaging", "Tax", "Rounding", "Net sales"}
		sql = `SELECT to_char(o.billed_at AT TIME ZONE '` + tz + `','YYYY-MM-DD'), count(*)::text, coalesce(sum(o.covers),0)::text, MONEY(sum(o.subtotal)::bigint), MONEY(sum(o.discount_amount)::bigint), MONEY(sum(o.service_charge)::bigint),
			MONEY(sum(o.delivery_fee)::bigint), MONEY(sum(o.packaging)::bigint), MONEY(sum(o.tax_total)::bigint), MONEY(sum(o.rounding)::bigint), MONEY(sum(o.total)::bigint) FROM orders o WHERE ` + wh + ` GROUP BY 1 ORDER BY 1`
		totalSQL = `SELECT 'Total', count(*)::text, coalesce(sum(o.covers),0)::text, MONEY(coalesce(sum(o.subtotal),0)::bigint), MONEY(coalesce(sum(o.discount_amount),0)::bigint), MONEY(coalesce(sum(o.service_charge),0)::bigint),
			MONEY(coalesce(sum(o.delivery_fee),0)::bigint), MONEY(coalesce(sum(o.packaging),0)::bigint), MONEY(coalesce(sum(o.tax_total),0)::bigint), MONEY(coalesce(sum(o.rounding),0)::bigint), MONEY(coalesce(sum(o.total),0)::bigint) FROM orders o WHERE ` + wh
	}
	// MONEY() writes minor units as a decimal amount for the restaurant's currency.
	digits := 2
	if d, ok := currencyDigits[t.Currency]; ok {
		digits = d
	}
	money := fmt.Sprintf("rd_money(%d, ", digits)
	sql = strings.ReplaceAll(sql, "MONEY(", money)
	totalSQL = strings.ReplaceAll(totalSQL, "MONEY(", money)
	rows, err := s.DB.Query(ctx, sql, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "report.exported", map[string]any{"kind": kind, "from": sc.From.Format("2006-01-02"), "to": sc.To.AddDate(0, 0, -1).Format("2006-01-02")})
	name := fmt.Sprintf("%s-%s-%s-to-%s.csv", t.Slug, kind, sc.From.Format("2006-01-02"), sc.To.AddDate(0, 0, -1).Format("2006-01-02"))
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	cw := csv.NewWriter(w)
	_ = cw.Write(head)
	if err := writeCSVRows(cw, rows); err != nil {
		return err
	}
	rows.Close()
	// The Total row: same filters as the rows above, so it always matches them.
	trows, err := s.DB.Query(ctx, totalSQL, args...)
	if err != nil {
		return err
	}
	defer trows.Close()
	if err := writeCSVRows(cw, trows); err != nil {
		return err
	}
	cw.Flush()
	return cw.Error()
}

// writeCSVRows writes every row as text; a cell starting with = + or @ gets a ' so spreadsheets don't run it.
func writeCSVRows(cw *csv.Writer, rows pgx.Rows) error {
	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return err
		}
		rec := make([]string, len(vals))
		for i, v := range vals {
			str := ""
			if v != nil {
				str = fmt.Sprint(v)
			}
			if str != "" && strings.ContainsRune("=+@", rune(str[0])) {
				str = "'" + str
			}
			rec[i] = str
		}
		_ = cw.Write(rec)
	}
	return rows.Err()
}

var currencyDigits = map[string]int{"JPY": 0, "KRW": 0, "VND": 0, "BHD": 3, "KWD": 3, "OMR": 3, "JOD": 3}

var safeTZ = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+/-]{0,63}$`)

// dashboard is the live "today" view on Home. Money figures only for people who can see reports.
func (s *Server) dashboard(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	now := localNow(t.Timezone)
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var branches []string
	if t.BranchIDs != nil {
		branches = t.BranchIDs
	}
	out := map[string]any{}
	if t.Has("reports") && t.Can("reports.view") {
		sc := &reportScope{Restaurant: t.RestaurantID, Branches: branches}
		today, err := s.totals(ctx, sc, start, now.Add(time.Minute))
		if err != nil {
			return err
		}
		// Same weekday last week, up to the same time of day.
		lastWeek, err := s.totals(ctx, sc, start.AddDate(0, 0, -7), now.AddDate(0, 0, -7))
		if err != nil {
			return err
		}
		out["sales"] = map[string]any{"today": today, "lastWeek": lastWeek}
	}
	bf := `($2::uuid[] IS NULL OR branch_id = ANY($2))`
	var open, waiting, ready int
	var openValue int64
	if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(total),0), count(*) FILTER (WHERE status='placed'), count(*) FILTER (WHERE status='ready')
		FROM orders WHERE restaurant_id=$1 AND status NOT IN ('completed','cancelled') AND `+bf, t.RestaurantID, branches).Scan(&open, &openValue, &waiting, &ready); err != nil {
		return err
	}
	out["orders"] = map[string]any{"open": open, "openValue": openValue, "toAccept": waiting, "ready": ready}
	if t.Has("kot") {
		var kNew, kCooking int
		var oldest *time.Time
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status='new'), count(*) FILTER (WHERE status='preparing'), min(created_at) FILTER (WHERE status IN ('new','preparing'))
			FROM kots WHERE restaurant_id=$1 AND `+bf, t.RestaurantID, branches).Scan(&kNew, &kCooking, &oldest); err != nil {
			return err
		}
		out["kitchen"] = map[string]any{"new": kNew, "cooking": kCooking, "oldest": oldest}
	}
	if t.Has("reservations") {
		var n, covers, toConfirm int
		if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(party_size),0), count(*) FILTER (WHERE status='requested') FROM reservations
			WHERE restaurant_id=$1 AND starts_at >= $3 AND starts_at < $4 AND status IN ('requested','confirmed','seated','completed') AND `+bf,
			t.RestaurantID, branches, start, start.AddDate(0, 0, 1)).Scan(&n, &covers, &toConfirm); err != nil {
			return err
		}
		var next map[string]any
		var name string
		var size int
		var at time.Time
		var table *string
		err := s.DB.QueryRow(ctx, `SELECT r.name, r.party_size, r.starts_at, t.name FROM reservations r LEFT JOIN tables t ON t.id=r.table_id
			WHERE r.restaurant_id=$1 AND r.starts_at >= now() - interval '15 minutes' AND r.starts_at < $3 AND r.status IN ('requested','confirmed') AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2))
			ORDER BY r.starts_at LIMIT 1`, t.RestaurantID, branches, start.AddDate(0, 0, 1)).Scan(&name, &size, &at, &table)
		if err == nil {
			next = map[string]any{"name": name, "partySize": size, "startsAt": at, "table": table}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		out["bookings"] = map[string]any{"count": n, "covers": covers, "toConfirm": toConfirm, "next": next}
	}
	if t.Has("delivery") {
		var pending, out2 int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE delivery_status='pending'), count(*) FILTER (WHERE delivery_status IN ('assigned','picked_up'))
			FROM orders WHERE restaurant_id=$1 AND status <> 'cancelled' AND `+bf, t.RestaurantID, branches).Scan(&pending, &out2); err != nil {
			return err
		}
		out["deliveries"] = map[string]any{"needDriver": pending, "onTheWay": out2}
	}
	if t.Has("cash_register") {
		var openRegs int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM register_sessions WHERE restaurant_id=$1 AND closed_at IS NULL AND `+bf, t.RestaurantID, branches).Scan(&openRegs); err != nil {
			return err
		}
		out["registersOpen"] = openRegs
	}
	return ok(w, out)
}
