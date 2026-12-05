package api

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// owner is the owner's phone view: today against the same weekday last week, by hour and by branch, how
// people paid, what sold, and what needs a second look (discounts, voids, cancellations, refunds, low stock).
func (s *Server) owner(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	now := localNow(t.Timezone)
	day := now
	if d := r.URL.Query().Get("date"); d != "" {
		p, err := time.ParseInLocation("2006-01-02", d, now.Location())
		if err != nil || p.After(now) {
			return invalid("date", "Choose a day up to today.")
		}
		day = p
	}
	start := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, now.Location())
	end := start.AddDate(0, 0, 1)
	until := end
	if end.After(now) {
		until = now.Add(time.Minute) // today: up to now, and last week up to the same time
	}
	var branches []string
	if t.BranchIDs != nil {
		branches = t.BranchIDs
	}
	sc := &reportScope{Restaurant: t.RestaurantID, Branches: branches}
	today, err := s.totals(ctx, sc, start, until)
	if err != nil {
		return err
	}
	lastWeek, err := s.totals(ctx, sc, start.AddDate(0, 0, -7), until.AddDate(0, 0, -7))
	if err != nil {
		return err
	}

	// Sales by hour, this day and the same weekday last week.
	hours := make([]map[string]int64, 24)
	for i := range hours {
		hours[i] = map[string]int64{"hour": int64(i), "today": 0, "lastWeek": 0}
	}
	rows, err := s.DB.Query(ctx, `SELECT extract(hour FROM o.billed_at AT TIME ZONE $5)::int, (o.billed_at >= $2)::bool, sum(o.total)
		FROM orders o WHERE o.restaurant_id=$1 AND o.status <> 'cancelled' AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))
		AND ((o.billed_at >= $2 AND o.billed_at < $3) OR (o.billed_at >= $2::timestamptz - interval '7 days' AND o.billed_at < $3::timestamptz - interval '7 days'))
		GROUP BY 1, 2`, t.RestaurantID, start, end, branches, t.Timezone)
	if err != nil {
		return err
	}
	for rows.Next() {
		var h int
		var isToday bool
		var v int64
		if err := rows.Scan(&h, &isToday, &v); err != nil {
			rows.Close()
			return err
		}
		if h >= 0 && h < 24 {
			if isToday {
				hours[h]["today"] = v
			} else {
				hours[h]["lastWeek"] = v
			}
		}
	}
	rows.Close()

	w2, args := sc.where(start, until)
	byBranch, err := queryAll(ctx, s.DB, scanNamed, `SELECT b.id::text, b.name, count(o.id)::int, coalesce(sum(o.total),0) FROM branches b
		LEFT JOIN orders o ON o.branch_id=b.id AND `+w2+` WHERE b.restaurant_id=$1 AND ($4::uuid[] IS NULL OR b.id = ANY($4)) GROUP BY b.id, b.name ORDER BY 4 DESC, b.name`, args...)
	if err != nil {
		return err
	}
	pay, err := queryAll(ctx, s.DB, scanNamed, `SELECT p.method, p.method, count(*)::int, sum(p.amount) FROM order_payments p JOIN orders o ON o.id=p.order_id
		WHERE p.kind='payment' AND p.voided_at IS NULL AND o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND ($4::uuid[] IS NULL OR o.branch_id = ANY($4))
		GROUP BY 1 ORDER BY 4 DESC`, args...)
	if err != nil {
		return err
	}
	top, err := queryAll(ctx, s.DB, scanNamed, `SELECT oi.name, oi.name, sum(oi.quantity)::int, sum(oi.line_total) FROM order_items oi JOIN orders o ON o.id=oi.order_id
		WHERE oi.voided_at IS NULL AND `+w2+` GROUP BY 1 ORDER BY 4 DESC LIMIT 8`, args...)
	if err != nil {
		return err
	}

	// Worth a second look: who gave discounts, voided dishes or cancelled orders, and refunds.
	watch := map[string]any{}
	type who struct {
		Name   string `json:"name"`
		Count  int    `json:"count"`
		Amount int64  `json:"amount"`
	}
	scanWho := func(r pgx.CollectableRow) (who, error) {
		var x who
		return x, r.Scan(&x.Name, &x.Count, &x.Amount)
	}
	bf := `($4::uuid[] IS NULL OR o.branch_id = ANY($4))`
	if watch["discounts"], err = queryAll(ctx, s.DB, scanWho, `SELECT coalesce(u.name,'Someone'), count(*)::int, sum(o.discount_amount) FROM orders o LEFT JOIN users u ON u.id=o.discount_by
		WHERE o.discount_amount > 0 AND `+w2+` GROUP BY 1 ORDER BY 3 DESC`, args...); err != nil {
		return err
	}
	if watch["voids"], err = queryAll(ctx, s.DB, scanWho, `SELECT coalesce(u.name,'Someone'), count(*)::int, sum(oi.line_total) FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN users u ON u.id=oi.voided_by
		WHERE o.restaurant_id=$1 AND oi.voided_at >= $2 AND oi.voided_at < $3 AND `+bf+` GROUP BY 1 ORDER BY 3 DESC`, args...); err != nil {
		return err
	}
	if watch["cancelled"], err = queryAll(ctx, s.DB, scanWho, `SELECT coalesce(o.cancel_reason,'No reason'), count(*)::int, sum(o.total) FROM orders o
		WHERE o.restaurant_id=$1 AND o.status='cancelled' AND o.updated_at >= $2 AND o.updated_at < $3 AND `+bf+` GROUP BY 1 ORDER BY 3 DESC LIMIT 10`, args...); err != nil {
		return err
	}
	if watch["refunds"], err = queryAll(ctx, s.DB, scanWho, `SELECT coalesce(u.name,'Someone'), count(*)::int, -sum(p.amount) FROM order_payments p JOIN orders o ON o.id=p.order_id LEFT JOIN users u ON u.id=p.created_by
		WHERE p.kind='refund' AND p.voided_at IS NULL AND o.restaurant_id=$1 AND p.created_at >= $2 AND p.created_at < $3 AND `+bf+` GROUP BY 1 ORDER BY 3 DESC`, args...); err != nil {
		return err
	}
	if t.Has("inventory") {
		type low struct {
			Name   string  `json:"name"`
			Branch string  `json:"branch"`
			Qty    float64 `json:"qty"`
			Level  float64 `json:"level"`
			Unit   string  `json:"unit"`
		}
		if watch["lowStock"], err = queryAll(ctx, s.DB, func(r pgx.CollectableRow) (low, error) {
			var x low
			return x, r.Scan(&x.Name, &x.Branch, &x.Qty, &x.Level, &x.Unit)
		}, `SELECT si.name, b.name, sl.qty::float8, si.reorder_level::float8, si.unit FROM stock_levels sl
			JOIN stock_items si ON si.id=sl.stock_item_id JOIN branches b ON b.id=sl.branch_id
			WHERE si.restaurant_id=$1 AND si.reorder_level > 0 AND sl.qty <= si.reorder_level AND ($2::uuid[] IS NULL OR sl.branch_id = ANY($2))
			ORDER BY sl.qty / nullif(si.reorder_level,0) LIMIT 12`, t.RestaurantID, branches); err != nil {
			return err
		}
	}
	var open int
	var openValue int64
	if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(total),0) FROM orders o WHERE o.restaurant_id=$1 AND o.status NOT IN ('completed','cancelled') AND ($2::uuid[] IS NULL OR o.branch_id = ANY($2))`,
		t.RestaurantID, branches).Scan(&open, &openValue); err != nil {
		return err
	}
	return ok(w, map[string]any{
		"date": start.Format("2006-01-02"), "isToday": end.After(now), "currency": t.Currency,
		"today": today, "lastWeek": lastWeek, "hours": hours, "branches": byBranch, "payments": pay, "topItems": top,
		"watch": watch, "open": map[string]any{"count": open, "value": openValue},
	})
}

// queryAll runs a query and scans every row with scan, never returning a nil slice.
func queryAll[T any](ctx context.Context, q dbtx, scan func(pgx.CollectableRow) (T, error), sql string, args ...any) ([]T, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	return collect(rows, scan)
}
