package api

import (
	"net/http"
	"time"
)

/*
Closing the day. Orders nobody closed (a table that left without anyone tapping Complete, a test order) and a cash
drawer left open overnight make the next day's screens and reports wrong. The day starts at 04:00 local time, so a
late night still counts as the night before.
*/

func dayStart(tz string) time.Time {
	now := localNow(tz)
	start := time.Date(now.Year(), now.Month(), now.Day(), 4, 0, 0, 0, now.Location())
	if now.Before(start) {
		start = start.AddDate(0, 0, -1)
	}
	return start
}

// GET /day-close?branchId=: what's left open from before today.
func (s *Server) getDayClose(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	since := dayStart(t.Timezone)
	rows, err := s.DB.Query(ctx, `SELECT o.id, o.number, o.type, o.table_name, o.status, o.payment_status, o.total, o.created_at, o.bill_no,
			(EXISTS (SELECT 1 FROM kots k WHERE k.order_id=o.id) OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.kot_id IS NOT NULL))
		FROM orders o WHERE o.branch_id=$1 AND o.status NOT IN ('completed','cancelled') AND o.created_at < $2 ORDER BY o.created_at`, branch, since)
	if err != nil {
		return err
	}
	defer rows.Close()
	orders := []map[string]any{}
	for rows.Next() {
		var id, typ, status, pay string
		var number int
		var table, billNo *string
		var total int64
		var at time.Time
		var sent bool
		if err := rows.Scan(&id, &number, &typ, &table, &status, &pay, &total, &at, &billNo, &sent); err != nil {
			return err
		}
		// What closing it means: paid orders complete; orders never sent to the kitchen or billed can be cancelled
		// by anyone who takes orders; the rest need a person to settle the bill first.
		action := "review"
		switch {
		case pay == "paid":
			action = "complete"
		case !sent && billNo == nil && pay == "unpaid":
			action = "cancel"
		}
		orders = append(orders, map[string]any{"id": id, "number": number, "type": typ, "table": table, "status": status, "paymentStatus": pay, "total": total, "createdAt": at, "billNo": billNo, "action": action})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	sessions := []map[string]any{}
	if t.Has("cash_register") {
		rs, err := s.namedList(ctx, `SELECT id, number::text AS name FROM register_sessions WHERE branch_id=$1 AND closed_at IS NULL AND opened_at < $2 ORDER BY opened_at`, branch, since)
		if err != nil {
			return err
		}
		sessions = rs
	}
	return ok(w, map[string]any{"branchId": branch, "since": since, "orders": orders, "registers": sessions})
}

// POST /day-close {branchId, complete: [ids], cancel: [ids]}: close yesterday's leftovers in one go.
func (s *Server) postDayClose(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID string   `json:"branchId"`
		Complete []string `json:"complete"`
		Cancel   []string `json:"cancel"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	since := dayStart(t.Timezone)
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// The same rules as the list: only paid orders complete, only untouched unpaid ones cancel.
	done, err := tx.Query(ctx, `UPDATE orders o SET status='completed', completed_at=now(), updated_at=now()
		WHERE o.branch_id=$1 AND o.id::text = ANY($2) AND o.created_at < $3 AND o.status NOT IN ('completed','cancelled') AND o.payment_status='paid' RETURNING o.id`, branch, b.Complete, since)
	if err != nil {
		return err
	}
	var completed []string
	for done.Next() {
		var id string
		if err := done.Scan(&id); err != nil {
			done.Close()
			return err
		}
		completed = append(completed, id)
	}
	done.Close()
	gone, err := tx.Query(ctx, `UPDATE orders o SET status='cancelled', cancel_reason='Left open, closed at end of day', updated_at=now()
		WHERE o.branch_id=$1 AND o.id::text = ANY($2) AND o.created_at < $3 AND o.status NOT IN ('completed','cancelled') AND o.payment_status='unpaid' AND o.bill_no IS NULL
		AND NOT (EXISTS (SELECT 1 FROM kots k WHERE k.order_id=o.id) OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.kot_id IS NOT NULL)) RETURNING o.id`, branch, b.Cancel, since)
	if err != nil {
		return err
	}
	var cancelled []string
	for gone.Next() {
		var id string
		if err := gone.Scan(&id); err != nil {
			gone.Close()
			return err
		}
		cancelled = append(cancelled, id)
	}
	gone.Close()
	for _, id := range completed {
		if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) VALUES ($1::uuid,'completed',$2)`, id, u.ID); err != nil {
			return err
		}
	}
	for _, id := range cancelled {
		if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) VALUES ($1::uuid,'cancelled',$2)`, id, u.ID); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "orders.day_closed", map[string]any{"branchId": branch, "completed": len(completed), "cancelled": len(cancelled)})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order"})
	return ok(w, map[string]any{"completed": len(completed), "cancelled": len(cancelled)})
}
