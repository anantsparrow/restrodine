package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Moving a party to another table, putting two tables on one bill, and splitting a bill by dishes.
// The kitchen keeps working from its tickets throughout: a ticket follows its dishes, whichever bill they are on.

// tableOrder is what these actions need to know about an open order, read under a row lock.
type tableOrder struct {
	ID, Branch, Status, Type, PayStatus string
	Number                              int
	TableID, TableName                  *string
	BillNo                              *string
	Prints                              int
	Awaiting, Comp                      bool
	Paid                                int64
}

func lockTableOrder(ctx context.Context, q dbtx, t *Tenant, id string) (*tableOrder, error) {
	o := &tableOrder{ID: id}
	err := q.QueryRow(ctx, `SELECT branch_id, status, type, payment_status, number, table_id::text, table_name, bill_no, bill_prints, awaiting_payment, complimentary,
			coalesce((SELECT sum(amount) FROM order_payments p WHERE p.order_id=o.id AND p.voided_at IS NULL),0)
		FROM orders o WHERE id::text=$1 AND restaurant_id=$2 FOR UPDATE`, id, t.RestaurantID).
		Scan(&o.Branch, &o.Status, &o.Type, &o.PayStatus, &o.Number, &o.TableID, &o.TableName, &o.BillNo, &o.Prints, &o.Awaiting, &o.Comp, &o.Paid)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !t.CanBranch(o.Branch)) {
		return nil, notFound("That order")
	}
	if err != nil {
		return nil, err
	}
	if o.Status == "completed" || o.Status == "cancelled" {
		return nil, Err(409, "closed", "Order #"+strconv.Itoa(o.Number)+" is already closed.")
	}
	return o, nil
}

func (o *tableOrder) label() string {
	if o.TableName != nil {
		return "Table " + *o.TableName + " (#" + strconv.Itoa(o.Number) + ")"
	}
	return "Order #" + strconv.Itoa(o.Number)
}

// printed: a bill went out on paper or has a number, so changing it is a manager's call.
func (o *tableOrder) printed() bool { return o.BillNo != nil || o.Prints > 0 }

// sharedTicketOrders are the other orders with dishes on this order's kitchen tickets (after a split).
func sharedTicketOrders(ctx context.Context, q dbtx, orderID string) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT DISTINCT i.order_id::text FROM order_items i
		WHERE i.order_id::text <> $1 AND i.kot_id IN (SELECT k.id FROM kots k WHERE k.order_id::text=$1 UNION SELECT x.kot_id FROM order_items x WHERE x.order_id::text=$1 AND x.kot_id IS NOT NULL)`, orderID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// syncSharing brings every order that shares kitchen tickets with this one up to date with those tickets.
func syncSharing(ctx context.Context, q dbtx, orderID string) error {
	ids, err := sharedTicketOrders(ctx, q, orderID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := syncOrder(ctx, q, id); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------- move

// moveOrder seats an order at another table: the party moved. The bill, kitchen tickets and guest link go with it.
func (s *Server) moveOrder(w http.ResponseWriter, r *http.Request) error {
	t, u, ctx := tenantOf(r), userOf(r), r.Context()
	var b struct {
		TableID string `json:"tableId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	o, err := lockTableOrder(ctx, tx, t, r.PathValue("id"))
	if err != nil {
		return err
	}
	if o.Type != "dine_in" {
		return Err(409, "not_dine_in", "Only a table's order can move to another table.")
	}
	var tableID, tableName string
	if err := tx.QueryRow(ctx, `SELECT id::text, name FROM tables WHERE id::text=$1 AND branch_id=$2 AND is_active FOR UPDATE`, b.TableID, o.Branch).Scan(&tableID, &tableName); err != nil {
		return invalid("tableId", "Choose a table in this branch.")
	}
	if o.TableID != nil && *o.TableID == tableID {
		return invalid("tableId", "The order is already at "+tableName+".")
	}
	var busy string
	err = tx.QueryRow(ctx, `SELECT id::text FROM orders WHERE table_id::text=$1 AND status NOT IN ('completed','cancelled') ORDER BY created_at LIMIT 1`, tableID).Scan(&busy)
	if err == nil {
		// The caller offers to put both on one bill instead.
		return Err(409, "table_busy", tableName+" already has an open order. Merge the two instead?")
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	from := "no table"
	if o.TableName != nil {
		from = *o.TableName
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET table_id=$2::uuid, table_name=$3, updated_at=now() WHERE id::text=$1`, o.ID, tableID, tableName); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.moved", map[string]any{"orderId": o.ID, "from": from, "to": tableName})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: o.Branch, Kind: "order", ID: o.ID})
	return ok(w, map[string]any{"ok": true, "table": tableName})
}

// ---------------------------------------------------------------- merge

// mergeOrders puts another table's order on this one's bill: dishes, kitchen tickets and payments all move here,
// and the other order closes as merged (its guest link now shows this bill). The other table is free.
func (s *Server) mergeOrders(w http.ResponseWriter, r *http.Request) error {
	t, u, ctx := tenantOf(r), userOf(r), r.Context()
	var b struct {
		From string `json:"fromOrderId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	id := r.PathValue("id")
	if b.From == "" || b.From == id {
		return invalid("fromOrderId", "Choose the other table's order.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Lock both in a fixed order so two people merging the same pair the other way round can't deadlock.
	first, second := id, b.From
	if second < first {
		first, second = second, first
	}
	a, err := lockTableOrder(ctx, tx, t, first)
	if err != nil {
		return err
	}
	c, err := lockTableOrder(ctx, tx, t, second)
	if err != nil {
		return err
	}
	into, from := a, c
	if into.ID != id {
		into, from = c, a
	}
	if into.Branch != from.Branch {
		return Err(409, "other_branch", "Both orders must be in the same branch.")
	}
	if into.Type != "dine_in" || from.Type != "dine_in" {
		return Err(409, "not_dine_in", "Only table orders can be merged.")
	}
	if into.Status == "placed" || from.Status == "placed" {
		return Err(409, "not_accepted", "Accept the guest's order first, then merge.")
	}
	if into.Awaiting || from.Awaiting {
		return Err(409, "paying_online", "A guest is paying one of these online right now. Merge once that's done.")
	}
	if into.Comp != from.Comp {
		return Err(409, "complimentary", "One of these is on the house and the other isn't. Change that first.")
	}
	if (into.printed() || from.printed()) && !t.Can("orders.cancel") {
		return Err(403, "needs_manager", "A bill was already printed. Ask a manager to merge these.")
	}

	// Dishes and kitchen tickets.
	if _, err := tx.Exec(ctx, `UPDATE order_items SET order_id=$2::uuid, sort = sort + (SELECT coalesce(max(sort)+1, 0) FROM order_items WHERE order_id=$2::uuid) WHERE order_id::text=$1`, from.ID, into.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE kots SET order_id=$2::uuid WHERE order_id::text=$1`, from.ID, into.ID); err != nil {
		return err
	}
	// Money already taken counts towards the merged bill. Stock movements follow their order.
	if _, err := tx.Exec(ctx, `UPDATE order_payments SET order_id=$2::uuid WHERE order_id::text=$1`, from.ID, into.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE stock_movements SET order_id=$2::uuid WHERE order_id::text=$1`, from.ID, into.ID); err != nil {
		return err
	}
	// Guests add up; details the merged bill lacks come from the other one.
	if _, err := tx.Exec(ctx, `UPDATE orders t SET
			covers = CASE WHEN t.covers IS NULL AND f.covers IS NULL THEN NULL ELSE least(500, coalesce(t.covers,0) + coalesce(f.covers,0)) END,
			customer_id = coalesce(t.customer_id, f.customer_id), customer_name = coalesce(t.customer_name, f.customer_name), customer_phone = coalesce(t.customer_phone, f.customer_phone),
			customer_gstin = coalesce(t.customer_gstin, f.customer_gstin), customer_company = coalesce(t.customer_company, f.customer_company),
			note = CASE WHEN coalesce(f.note,'') = '' THEN t.note ELSE left(coalesce(t.note || ' / ', '') || f.note, 300) END,
			coupon_id = CASE WHEN t.coupon_id IS NULL AND t.discount_kind IS NULL THEN f.coupon_id ELSE t.coupon_id END,
			discount_kind = CASE WHEN t.coupon_id IS NULL AND t.discount_kind IS NULL THEN f.discount_kind ELSE t.discount_kind END,
			discount_value = CASE WHEN t.coupon_id IS NULL AND t.discount_kind IS NULL THEN f.discount_value ELSE t.discount_value END,
			discount_reason = CASE WHEN t.coupon_id IS NULL AND t.discount_kind IS NULL THEN f.discount_reason ELSE t.discount_reason END,
			discount_by = CASE WHEN t.coupon_id IS NULL AND t.discount_kind IS NULL THEN f.discount_by ELSE t.discount_by END,
			updated_at = now()
		FROM orders f WHERE t.id::text=$1 AND f.id::text=$2`, into.ID, from.ID); err != nil {
		return err
	}
	reason := "Merged into " + into.label()
	if _, err := tx.Exec(ctx, `UPDATE orders SET status='cancelled', merged_into=$2::uuid, cancel_reason=$3,
			subtotal=0, discount_amount=0, service_charge=0, tax_total=0, rounding=0, total=0, packaging=0, delivery_fee=0, paid_amount=0, payment_status='unpaid', updated_at=now()
		WHERE id::text=$1`, from.ID, into.ID, reason); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM order_taxes WHERE order_id::text=$1`, from.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) VALUES ($1::uuid,'cancelled',$2)`, from.ID, u.ID); err != nil {
		return err
	}
	if err := syncOrder(ctx, tx, into.ID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.merged", map[string]any{"orderId": into.ID, "from": from.ID, "fromLabel": from.label()})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: into.Branch, Kind: "order", ID: into.ID})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: into.Branch, Kind: "order", ID: from.ID})
	return ok(w, map[string]any{"ok": true, "id": into.ID})
}

// ---------------------------------------------------------------- split

// splitOrder moves the chosen dishes (all or part of a line's quantity) to a new bill at the same table, so each
// part is paid on its own. Payments already taken stay on this bill, which must still cover them.
func (s *Server) splitOrder(w http.ResponseWriter, r *http.Request) error {
	t, u, ctx := tenantOf(r), userOf(r), r.Context()
	var b struct {
		Lines []struct {
			ID       string `json:"id"`
			Quantity int    `json:"quantity"`
		} `json:"lines"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.Lines) == 0 {
		return invalid("lines", "Choose the dishes for the new bill.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	o, err := lockTableOrder(ctx, tx, t, r.PathValue("id"))
	if err != nil {
		return err
	}
	if o.Status == "placed" {
		return Err(409, "not_accepted", "Accept the order first, then split it.")
	}
	if o.Awaiting {
		return Err(409, "paying_online", "The guest is paying online right now. Split once that's done.")
	}
	if o.Comp {
		return Err(409, "complimentary", "This order is on the house, so there is nothing to split.")
	}
	if o.printed() && !t.Can("orders.cancel") {
		return Err(403, "needs_manager", "The bill is already printed. Ask a manager to split it.")
	}

	type line struct {
		qty      int
		unit     int64
		stockSet bool
	}
	have := map[string]line{}
	rows, err := tx.Query(ctx, `SELECT id::text, quantity, unit_price, stock_done FROM order_items WHERE order_id::text=$1 AND voided_at IS NULL FOR UPDATE`, o.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id string
		var l line
		if err := rows.Scan(&id, &l.qty, &l.unit, &l.stockSet); err != nil {
			rows.Close()
			return err
		}
		have[id] = l
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	moving, staying := 0, 0
	seen := map[string]bool{}
	for _, l := range b.Lines {
		cur, found := have[l.ID]
		if !found || seen[l.ID] {
			return invalid("lines", "One of those dishes isn't on this bill any more. Refresh and try again.")
		}
		seen[l.ID] = true
		if l.Quantity < 1 || l.Quantity > cur.qty {
			return invalid("lines", "Choose between 1 and "+strconv.Itoa(cur.qty)+" of a dish.")
		}
		moving += l.Quantity
	}
	for id, l := range have {
		staying += l.qty
		for _, m := range b.Lines {
			if m.ID == id {
				staying -= m.Quantity
			}
		}
	}
	if moving == 0 {
		return invalid("lines", "Choose the dishes for the new bill.")
	}
	if staying == 0 {
		return invalid("lines", "That's the whole bill. Leave at least one dish on this one.")
	}

	number, err := nextNumber(ctx, tx, "order_counters", t.RestaurantID, t.Timezone)
	if err != nil {
		return err
	}
	var newID string
	if err := tx.QueryRow(ctx, `INSERT INTO orders (restaurant_id, branch_id, table_id, table_name, number, source, type, status, subtotal, total, currency, guest_token, created_by, note)
		SELECT restaurant_id, branch_id, table_id, table_name, $2, 'pos', type, status, 0, 0, currency, $3, $4, 'Split from #'||number
		FROM orders WHERE id::text=$1 RETURNING id::text`, o.ID, number, randomToken(18), u.ID).Scan(&newID); err != nil {
		return err
	}
	for _, l := range b.Lines {
		cur := have[l.ID]
		if l.Quantity == cur.qty {
			if _, err := tx.Exec(ctx, `UPDATE order_items SET order_id=$2::uuid WHERE id::text=$1`, l.ID, newID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE stock_movements SET order_id=$2::uuid WHERE order_item_id::text=$1`, l.ID, newID); err != nil {
				return err
			}
			continue
		}
		// Part of a line: the new bill gets its own line for that many, on the same kitchen ticket. Its stock was
		// already taken with the original line, so the new line is marked as counted and takes its share of that.
		var part string
		if err := tx.QueryRow(ctx, `INSERT INTO order_items (order_id, item_id, name, variant, modifiers, unit_price, quantity, note, line_total, kot_id, sort, created_at, taxes, stock_done)
			SELECT $2::uuid, item_id, name, variant, modifiers, unit_price, $3::int, note, unit_price * $3::int, kot_id, sort, created_at, taxes, stock_done FROM order_items WHERE id::text=$1 RETURNING id::text`,
			l.ID, newID, l.Quantity).Scan(&part); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE order_items SET quantity = quantity - $2, line_total = unit_price * (quantity - $2) WHERE id::text=$1`, l.ID, l.Quantity); err != nil {
			return err
		}
		if cur.stockSet {
			if _, err := tx.Exec(ctx, `WITH m AS (
					INSERT INTO stock_movements (restaurant_id, branch_id, stock_item_id, kind, qty, unit_cost, order_id, order_item_id, created_at)
					SELECT restaurant_id, branch_id, stock_item_id, kind, round(qty * $3::numeric / $4, 3), unit_cost, $5::uuid, $2::uuid, created_at FROM stock_movements WHERE order_item_id::text=$1 RETURNING 1)
				UPDATE stock_movements SET qty = qty - round(qty * $3::numeric / $4, 3) WHERE order_item_id::text=$1`, l.ID, part, l.Quantity, cur.qty, newID); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) SELECT id, status, $2 FROM orders WHERE id::text=$1`, newID, u.ID); err != nil {
		return err
	}
	if err := computeTotals(ctx, tx, o.ID); err != nil {
		return err
	}
	if err := syncOrder(ctx, tx, newID); err != nil {
		return err
	}
	var total int64
	if err := tx.QueryRow(ctx, `SELECT total FROM orders WHERE id::text=$1`, o.ID).Scan(&total); err != nil {
		return err
	}
	if o.Paid > total {
		return Err(409, "paid_more", "More has already been paid on this bill than would be left on it. Move fewer dishes, or split before taking payment.")
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.split", map[string]any{"orderId": o.ID, "newOrderId": newID, "dishes": moving})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: o.Branch, Kind: "order", ID: o.ID})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: o.Branch, Kind: "order", ID: newID})
	return ok(w, map[string]any{"ok": true, "id": newID, "number": number, "label": strings.TrimSpace("#" + strconv.Itoa(number))})
}
