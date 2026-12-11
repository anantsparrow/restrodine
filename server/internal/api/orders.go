package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type orderItemOut struct {
	ID         string            `json:"id"`
	KotID      *string           `json:"kotId"`
	Name       string            `json:"name"`
	Variant    *string           `json:"variant"`
	Modifiers  []json.RawMessage `json:"modifiers"`
	Unit       int64             `json:"unitPrice"`
	Quantity   int               `json:"quantity"`
	Note       *string           `json:"note"`
	Total      int64             `json:"lineTotal"`
	Voided     bool              `json:"voided"`
	VoidReason *string           `json:"voidReason,omitempty"`
}

// queryItems reads order lines matching where ($1 is its argument), in the order they were added.
func (s *Server) queryItems(ctx context.Context, where string, includeVoided bool, arg any) ([]orderItemOut, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, kot_id, name, variant, modifiers, unit_price, quantity, note, line_total, voided_at IS NOT NULL, void_reason
		FROM order_items WHERE `+where+` AND ($2 OR voided_at IS NULL) ORDER BY sort, created_at`, arg, includeVoided)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []orderItemOut{}
	for rows.Next() {
		var it orderItemOut
		var mods []byte
		if err := rows.Scan(&it.ID, &it.KotID, &it.Name, &it.Variant, &mods, &it.Unit, &it.Quantity, &it.Note, &it.Total, &it.Voided, &it.VoidReason); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(mods, &it.Modifiers)
		if it.Modifiers == nil {
			it.Modifiers = []json.RawMessage{}
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *Server) orderItems(ctx context.Context, orderID string, includeVoided bool) ([]orderItemOut, error) {
	return s.queryItems(ctx, `order_id::text = $1`, includeVoided, orderID)
}

type staffOrder struct {
	Covers        *int    `json:"covers"`
	Complimentary bool    `json:"complimentary"`
	ID            string  `json:"id"`
	BranchID      string  `json:"branchId"`
	Number        int     `json:"number"`
	Source        string  `json:"source"`
	Type          string  `json:"type"`
	Status        string  `json:"status"`
	Table         *string `json:"table"`
	CustomerName  *string `json:"customerName"`
	CustomerPhone *string `json:"customerPhone"`
	Note          *string `json:"note"`
	Total         int64   `json:"total"`
	Currency      string  `json:"currency"`
	PaymentStatus string  `json:"paymentStatus"`
	PaymentMethod *string `json:"paymentMethod"`
	PayOnline     bool    `json:"payOnline"`
	// AwaitingPayment: the guest chose to pay online and the kitchen waits until they have.
	AwaitingPayment  bool           `json:"awaitingPayment"`
	TableID          *string        `json:"tableId"`
	CancelReason     *string        `json:"cancelReason"`
	CreatedAt        time.Time      `json:"createdAt"`
	UpdatedAt        time.Time      `json:"updatedAt"`
	Items            []orderItemOut `json:"items"`
	CustomerID       *string        `json:"customerId"`
	DeliveryStatus   *string        `json:"deliveryStatus"`
	DeliveryAddress  *string        `json:"deliveryAddress"`
	DeliveryLandmark *string        `json:"deliveryLandmark"`
	DriverID         *string        `json:"driverId"`
	Driver           *string        `json:"driver"`
}

// orderExtraCols are the customer and delivery columns every staff order view reads (needs "LEFT JOIN drivers d ON d.id=o.driver_id").
const orderExtraCols = `o.customer_id, o.delivery_status, o.delivery_address, o.delivery_landmark, o.driver_id, d.name, o.covers, o.complimentary`

func (o *staffOrder) extra() []any {
	return []any{&o.CustomerID, &o.DeliveryStatus, &o.DeliveryAddress, &o.DeliveryLandmark, &o.DriverID, &o.Driver, &o.Covers, &o.Complimentary}
}

// listOrders: view=active (still in progress), today (everything since local midnight), or a past day (date=YYYY-MM-DD).
func (s *Server) listOrders(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	q := r.URL.Query()
	where := `o.restaurant_id=$1 AND ($2::text[] IS NULL OR o.branch_id::text = ANY($2))`
	args := []any{t.RestaurantID, t.BranchIDs}
	if b := q.Get("branchId"); b != "" {
		if !t.CanBranch(b) {
			return notFound("That branch")
		}
		args = append(args, b)
		where += ` AND o.branch_id::text = $3`
	}
	loc := localNow(t.Timezone).Location()
	switch q.Get("view") {
	case "", "active":
		where += ` AND o.status NOT IN ('completed','cancelled')`
	default:
		day := localNow(t.Timezone)
		if d := q.Get("date"); d != "" {
			parsed, err := time.ParseInLocation("2006-01-02", d, loc)
			if err != nil {
				return invalid("date", "Use a date like 2026-12-04.")
			}
			day = parsed
		}
		start := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, loc)
		args = append(args, start, start.Add(24*time.Hour))
		where += ` AND o.created_at >= $` + itoa(len(args)-1) + ` AND o.created_at < $` + itoa(len(args))
		if q.Get("status") == "closed" {
			where += ` AND o.status IN ('completed','cancelled')`
		}
	}
	rows, err := s.DB.Query(ctx, `SELECT o.id, o.branch_id, o.number, o.source, o.type, o.status, o.table_name, o.customer_name, o.customer_phone, o.note, o.total, o.currency,
			o.payment_status, o.payment_method, o.pay_online, o.cancel_reason, o.created_at, o.updated_at, o.awaiting_payment, o.table_id, `+orderExtraCols+`
		FROM orders o LEFT JOIN drivers d ON d.id=o.driver_id WHERE `+where+` ORDER BY o.created_at DESC LIMIT 300`, args...)
	if err != nil {
		return err
	}
	list := []*staffOrder{}
	for rows.Next() {
		o := &staffOrder{}
		if err := rows.Scan(append([]any{&o.ID, &o.BranchID, &o.Number, &o.Source, &o.Type, &o.Status, &o.Table, &o.CustomerName, &o.CustomerPhone, &o.Note, &o.Total, &o.Currency,
			&o.PaymentStatus, &o.PaymentMethod, &o.PayOnline, &o.CancelReason, &o.CreatedAt, &o.UpdatedAt, &o.AwaitingPayment, &o.TableID}, o.extra()...)...); err != nil {
			rows.Close()
			return err
		}
		list = append(list, o)
	}
	rows.Close()
	for _, o := range list {
		if o.Items, err = s.orderItems(ctx, o.ID, false); err != nil {
			return err
		}
	}
	requests := []map[string]any{}
	rrows, err := s.DB.Query(ctx, `SELECT id, branch_id, table_name, kind, created_at FROM waiter_requests WHERE restaurant_id=$1 AND status='open' AND ($2::text[] IS NULL OR branch_id::text = ANY($2)) AND created_at > now() - interval '6 hours' ORDER BY created_at`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	defer rrows.Close()
	for rrows.Next() {
		var id, branch, table, kind string
		var at time.Time
		if err := rrows.Scan(&id, &branch, &table, &kind, &at); err != nil {
			return err
		}
		requests = append(requests, map[string]any{"id": id, "branchId": branch, "table": table, "kind": kind, "createdAt": at})
	}
	return ok(w, map[string]any{"orders": list, "requests": requests})
}

// The order of a ticket's life. Staff may also skip ahead (accepted straight to ready) on a quiet night.
var nextStatus = map[string][]string{
	"placed":    {"accepted", "preparing", "ready", "served", "completed", "cancelled"},
	"accepted":  {"preparing", "ready", "served", "completed", "cancelled"},
	"preparing": {"ready", "served", "completed", "cancelled"},
	"ready":     {"served", "completed", "cancelled"},
	"served":    {"completed", "cancelled"},
}

func (s *Server) setOrderStatus(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct{ Status, Reason string }
	if err := decode(r, &b); err != nil {
		return err
	}
	var cur, branch string
	if err := s.DB.QueryRow(ctx, `SELECT status, branch_id FROM orders WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&cur, &branch); err != nil {
		return err
	}
	if !t.CanBranch(branch) {
		return notFound("That order")
	}
	allowed := false
	for _, n := range nextStatus[cur] {
		if n == b.Status {
			allowed = true
		}
	}
	if !allowed {
		return Err(409, "bad_transition", "This order is already "+cur+".")
	}
	reason := strings.TrimSpace(b.Reason)
	if b.Status == "cancelled" && reason == "" {
		return invalid("reason", "Say why it's cancelled. The guest sees this.")
	}
	u := userOf(r)
	id := r.PathValue("id")
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var total, paid int64
	if err := tx.QueryRow(ctx, `SELECT total, paid_amount FROM orders WHERE id::text=$1 FOR UPDATE`, id).Scan(&total, &paid); err != nil {
		return err
	}
	if b.Status == "completed" && paid < total {
		return Err(409, "unpaid", "Take payment before closing the order.")
	}
	if b.Status == "cancelled" && paid > 0 {
		return Err(409, "has_payments", "Refund or void the payments on this order before cancelling it.")
	}
	if b.Status == "cancelled" && !t.Can("orders.cancel") {
		if committed, err := orderCommitted(ctx, tx, id); err != nil {
			return err
		} else if committed {
			return errNeedsManager
		}
	}
	tag, err := tx.Exec(ctx, `UPDATE orders SET status=$3, completed_at = CASE WHEN $3='completed' THEN now() ELSE completed_at END, awaiting_payment = CASE WHEN $2='placed' THEN false ELSE awaiting_payment END,
		cancel_reason=CASE WHEN $3='cancelled' THEN $4 ELSE cancel_reason END, updated_at=now() WHERE id::text=$1 AND status=$2`, id, cur, b.Status, truncate(reason, 200))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return Err(409, "changed", "Someone else just updated this order. Refresh and try again.")
	}
	// Keep the kitchen tickets in step with what staff did on the order.
	switch b.Status {
	case "cancelled":
		// A ticket also cooking for a split bill at the table keeps going.
		_, err = tx.Exec(ctx, `UPDATE kots SET status='cancelled' WHERE (order_id::text=$1 OR id IN (SELECT kot_id FROM order_items WHERE order_id::text=$1)) AND status IN ('new','preparing','ready')
			AND NOT EXISTS (SELECT 1 FROM order_items i JOIN orders o2 ON o2.id=i.order_id WHERE i.kot_id=kots.id AND i.voided_at IS NULL AND o2.status <> 'cancelled')`, id)
	case "ready":
		_, err = tx.Exec(ctx, `UPDATE kots SET status='ready', ready_at=now() WHERE (order_id::text=$1 OR id IN (SELECT kot_id FROM order_items WHERE order_id::text=$1)) AND status IN ('new','preparing')`, id)
		if err == nil {
			err = syncSharing(ctx, tx, id)
		}
	case "served", "completed":
		_, err = tx.Exec(ctx, `UPDATE kots SET status='served', ready_at=coalesce(ready_at, now()) WHERE (order_id::text=$1 OR id IN (SELECT kot_id FROM order_items WHERE order_id::text=$1)) AND status IN ('new','preparing','ready')`, id)
		if err == nil {
			err = syncSharing(ctx, tx, id)
		}
		if err == nil && b.Status == "served" {
			_, err = closeIfSettled(ctx, tx, id)
		}
	}
	if err != nil {
		return err
	}
	// A second round from a table that already has an open order joins it, so the table gets one bill.
	if cur == "placed" && b.Status == "accepted" {
		target, err := mergeIntoRunning(ctx, tx, id)
		if err != nil {
			return err
		}
		if target != "" {
			if t.Has("kot") {
				if _, err := sendKOT(ctx, tx, target, &u.ID); err != nil {
					return err
				}
			}
			if err := syncOrder(ctx, tx, target); err != nil {
				return err
			}
			if err := tx.Commit(ctx); err != nil {
				return err
			}
			s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: target})
			return ok(w, map[string]any{"ok": true, "mergedInto": target})
		}
	}
	// Accepting a guest's order sends it to the kitchen.
	if cur == "placed" && b.Status != "cancelled" && t.Has("kot") {
		if _, err := sendKOT(ctx, tx, id, &u.ID); err != nil {
			return err
		}
		if b.Status == "accepted" {
			if err := syncOrder(ctx, tx, id); err != nil {
				return err
			}
		}
	}
	if b.Status == "completed" {
		if _, err := assignBill(ctx, tx, id); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) VALUES ($1::uuid,$2,$3)`, id, b.Status, u.ID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) resolveRequest(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var branch string
	err := s.DB.QueryRow(r.Context(), `UPDATE waiter_requests SET status='done', resolved_by=$3, resolved_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND status='open' AND ($4::text[] IS NULL OR branch_id::text = ANY($4)) RETURNING branch_id`,
		r.PathValue("id"), t.RestaurantID, userOf(r).ID, t.BranchIDs).Scan(&branch)
	if err != nil {
		return Err(409, "done", "Someone already took care of this.")
	}
	s.notify(r.Context(), Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "waiter", ID: r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

// errNeedsManager is returned when a staff member without orders.cancel tries to undo work the kitchen or the guest has seen.
var errNeedsManager = Err(403, "needs_manager", "Ask a manager. Once the kitchen has the ticket or the bill is printed, only a manager can cancel or change it.")

// orderCommitted is true once the kitchen has a ticket for the order or its bill has a number.
func orderCommitted(ctx context.Context, q dbtx, orderID string) (bool, error) {
	var c bool
	err := q.QueryRow(ctx, `SELECT o.bill_no IS NOT NULL OR EXISTS (SELECT 1 FROM kots k WHERE k.order_id=o.id) OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.kot_id IS NOT NULL) FROM orders o WHERE o.id::text=$1`, orderID).Scan(&c)
	return c, err
}

// POST /orders/{id}/complimentary {on, reason}: on the house. The bill goes to zero and the order still counts in
// reports, marked complimentary. A manager's call, like a cancel.
func (s *Server) setComplimentary(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		On     bool   `json:"on"`
		Reason string `json:"reason"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	reason := strings.TrimSpace(b.Reason)
	if b.On && reason == "" {
		return invalid("reason", "Say why it's on the house, like \"Owner's guest\" or \"Long wait\".")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	id := r.PathValue("id")
	branch, status, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	if status == "completed" || status == "cancelled" {
		return Err(409, "closed", "This order is closed.")
	}
	var paid int64
	if err := tx.QueryRow(ctx, `SELECT paid_amount FROM orders WHERE id::text=$1`, id).Scan(&paid); err != nil {
		return err
	}
	if b.On && paid > 0 {
		return Err(409, "has_payments", "Void or refund the payments on this order first.")
	}
	if !b.On {
		reason = ""
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET complimentary=$2, comp_reason=$3, coupon_id=CASE WHEN $2 THEN NULL ELSE coupon_id END,
		discount_kind=CASE WHEN $2 THEN NULL ELSE discount_kind END, discount_value=CASE WHEN $2 THEN 0 ELSE discount_value END WHERE id::text=$1`, id, b.On, nullable(truncate(reason, 200))); err != nil {
		return err
	}
	if err := computeTotals(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.complimentary", map[string]any{"orderId": id, "on": b.On, "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return s.respondBill(w, ctx, id)
}

// POST /orders/{id}/covers {covers}: how many guests are at the table.
func (s *Server) setCovers(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Covers *int `json:"covers"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.Covers != nil && (*b.Covers < 1 || *b.Covers > 500) {
		return invalid("covers", "Enter the number of guests, from 1.")
	}
	tag, err := s.DB.Exec(ctx, `UPDATE orders SET covers=$3, updated_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND ($4::text[] IS NULL OR branch_id::text = ANY($4))`, r.PathValue("id"), t.RestaurantID, b.Covers, t.BranchIDs)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That order")
	}
	return ok(w, map[string]any{"ok": true, "covers": b.Covers})
}
