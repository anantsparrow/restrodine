package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// dbtx is a pool or a transaction.
type dbtx interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// ---------------------------------------------------------------- pricing (guests and staff)

// priceLines checks every line against the live menu and prices it on the server; no browser sets a price.
// Guests only see categories open at this hour; staff can ring up anything on the menu.
func (s *Server) priceLines(ctx context.Context, restaurantID, branchID, tz string, lines []cartLine, respectTimes bool) ([]pricedLine, int64, error) {
	if len(lines) == 0 {
		return nil, 0, invalid("items", "The order is empty.")
	}
	if len(lines) > 50 {
		return nil, 0, invalid("items", "That's a big order. Split it into two.")
	}
	cats, groups, err := s.branchMenu(ctx, restaurantID, branchID)
	if err != nil {
		return nil, 0, err
	}
	now := localNow(tz)
	items := map[string]*itemOut{}
	for _, c := range cats {
		if respectTimes && !openNow(c.AvailableFrom, c.AvailableTo, now) {
			continue
		}
		for _, it := range c.Items {
			items[it.ID] = it
		}
	}
	byGroup := map[string]*groupOut{}
	for _, gr := range groups {
		byGroup[gr.ID] = gr
	}
	out := []pricedLine{}
	var subtotal int64
	for _, l := range lines {
		it := items[l.ItemID]
		if it == nil {
			return nil, 0, Err(409, "menu_changed", "Something in this order is no longer on the menu. Check the order and try again.")
		}
		if !it.IsAvailable {
			return nil, 0, Err(409, "sold_out", it.Name+" is sold out. Remove it from the order.")
		}
		if l.Quantity < 1 || l.Quantity > 99 {
			return nil, 0, invalid("items", "Choose a quantity from 1 to 99.")
		}
		p := pricedLine{ItemID: it.ID, Name: it.Name, Unit: it.Price, Quantity: l.Quantity, Modifiers: []map[string]any{}, Packaging: it.Packaging}
		if len(it.Variants) > 0 {
			found := false
			for _, v := range it.Variants {
				if v.ID == l.VariantID {
					name := v.Name
					p.Unit, p.Variant, found = v.Price, &name, true
				}
			}
			if !found {
				return nil, 0, Err(409, "menu_changed", "Choose a size for "+it.Name+".")
			}
		}
		picked := map[string]int{}
		seen := map[string]bool{}
		for _, optID := range l.Options {
			if seen[optID] {
				continue
			}
			seen[optID] = true
			var opt *optionOut
			var gid string
			for _, g2 := range it.GroupIDs {
				if gr := byGroup[g2]; gr != nil {
					for i := range gr.Options {
						if gr.Options[i].ID == optID && offers(it, g2, optID) {
							opt, gid = &gr.Options[i], g2
						}
					}
				}
			}
			if opt == nil || !opt.IsAvailable {
				return nil, 0, Err(409, "menu_changed", "One of the choices for "+it.Name+" is no longer available.")
			}
			picked[gid]++
			p.Unit += opt.Price
			p.Modifiers = append(p.Modifiers, map[string]any{"name": opt.Name, "price": opt.Price})
		}
		for _, g2 := range it.GroupIDs {
			gr := byGroup[g2]
			if gr == nil || len(gr.Options) == 0 {
				continue
			}
			if picked[g2] < min(gr.Min, offered(it, gr)) || picked[g2] > gr.Max {
				return nil, 0, Err(409, "menu_changed", "Check the choices for "+it.Name+": "+gr.Name+".")
			}
		}
		if n := strings.TrimSpace(l.Note); n != "" {
			p.Note = &[]string{truncate(n, 200)}[0]
		}
		p.Total = p.Unit * int64(p.Quantity)
		subtotal += p.Total
		out = append(out, p)
	}
	return out, subtotal, nil
}

// insertLines adds priced lines to an order, after the ones already there.
func insertLines(ctx context.Context, q dbtx, orderID string, lines []pricedLine) error {
	var start int
	if err := q.QueryRow(ctx, `SELECT coalesce(max(sort)+1, 0) FROM order_items WHERE order_id=$1`, orderID).Scan(&start); err != nil {
		return err
	}
	for i, l := range lines {
		mods, _ := json.Marshal(l.Modifiers)
		// The line keeps the taxes of its item's group (or the default group) as they are now.
		if _, err := q.Exec(ctx, `INSERT INTO order_items (order_id, item_id, name, variant, modifiers, unit_price, quantity, note, line_total, sort, taxes)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, (
				SELECT coalesce(jsonb_agg(jsonb_build_object('name', tc.name, 'rateBp', tc.rate_bp) ORDER BY tc.sort), '[]')
				FROM tax_components tc
				WHERE tc.group_id = coalesce(
					(SELECT mi.tax_group_id FROM menu_items mi WHERE mi.id = $2::uuid),
					(SELECT g.id FROM tax_groups g JOIN orders o ON o.restaurant_id = g.restaurant_id WHERE o.id = $1::uuid AND g.is_default))))`,
			orderID, l.ItemID, l.Name, l.Variant, mods, l.Unit, l.Quantity, l.Note, l.Total, start+i); err != nil {
			return err
		}
	}
	return computeTotals(ctx, q, orderID)
}

func nextNumber(ctx context.Context, q dbtx, counter, restaurantID, tz string) (int, error) {
	var n int
	day := localNow(tz).Format("2006-01-02")
	err := q.QueryRow(ctx, `INSERT INTO `+counter+` (restaurant_id, day, n) VALUES ($1,$2,1) ON CONFLICT (restaurant_id, day) DO UPDATE SET n = `+counter+`.n + 1 RETURNING n`, restaurantID, day).Scan(&n)
	return n, err
}

// orderRoom checks the plan's monthly order cap.
func (s *Server) orderRoom(ctx context.Context, restaurantID string) (bool, error) {
	var raw []byte
	if err := s.DB.QueryRow(ctx, `SELECT p.limits FROM restaurants re JOIN plans p ON p.id=re.plan_id WHERE re.id=$1`, restaurantID).Scan(&raw); err != nil {
		return false, err
	}
	m := map[string]int{}
	_ = json.Unmarshal(raw, &m)
	lim, capped := m["orders_per_month"]
	if !capped {
		return true, nil
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM orders WHERE restaurant_id=$1 AND created_at >= date_trunc('month', now())`, restaurantID).Scan(&n); err != nil {
		return false, err
	}
	return n < lim, nil
}

// ---------------------------------------------------------------- KOTs

// sendKOT puts every line not yet sent onto a new kitchen ticket. Returns "" when there was nothing to send.
func sendKOT(ctx context.Context, q dbtx, orderID string, userID *string) (string, error) {
	ids, err := sendKOTs(ctx, q, orderID, userID)
	if err != nil || len(ids) == 0 {
		return "", err
	}
	return ids[0], nil
}

// sendKOTs puts the order's unsent lines on tickets: one per kitchen station when the restaurant
// routes by station (an item's own station, else its category's), else one for the whole kitchen.
func sendKOTs(ctx context.Context, q dbtx, orderID string, userID *string) ([]string, error) {
	var restaurantID, branchID, tz string
	var routed bool
	if err := q.QueryRow(ctx, `SELECT o.restaurant_id, o.branch_id, re.timezone, rd_has_feature(o.restaurant_id, 'multi_kitchen')
		FROM orders o JOIN restaurants re ON re.id=o.restaurant_id WHERE o.id::text=$1`, orderID).Scan(&restaurantID, &branchID, &tz, &routed); err != nil {
		return nil, err
	}
	type group struct {
		station, name *string
		items         []string
	}
	rows, err := q.Query(ctx, `SELECT i.id, ks.id, ks.name FROM order_items i
		LEFT JOIN menu_items mi ON mi.id=i.item_id LEFT JOIN menu_categories mc ON mc.id=mi.category_id
		LEFT JOIN kitchen_stations ks ON $2 AND ks.id = coalesce(mi.station_id, mc.station_id)
		WHERE i.order_id::text=$1 AND i.kot_id IS NULL AND i.voided_at IS NULL
		ORDER BY ks.sort NULLS FIRST, ks.name NULLS FIRST, i.id`, orderID, routed)
	if err != nil {
		return nil, err
	}
	groups := []*group{}
	byStation := map[string]*group{}
	for rows.Next() {
		var id string
		var st, name *string
		if err := rows.Scan(&id, &st, &name); err != nil {
			rows.Close()
			return nil, err
		}
		key := ""
		if st != nil {
			key = *st
		}
		g := byStation[key]
		if g == nil {
			g = &group{station: st, name: name}
			byStation[key] = g
			groups = append(groups, g)
		}
		g.items = append(g.items, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	ids := []string{}
	for _, g := range groups {
		n, err := nextNumber(ctx, q, "kot_counters", restaurantID, tz)
		if err != nil {
			return nil, err
		}
		var id string
		if err := q.QueryRow(ctx, `INSERT INTO kots (restaurant_id, branch_id, order_id, number, created_by, station_id, station_name) VALUES ($1,$2,$3::uuid,$4,$5,$6,$7) RETURNING id`,
			restaurantID, branchID, orderID, n, userID, g.station, g.name).Scan(&id); err != nil {
			return nil, err
		}
		if _, err := q.Exec(ctx, `UPDATE order_items SET kot_id=$2 WHERE id::text = ANY($1)`, g.items, id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// syncOrder recomputes an order's totals from its live lines and, while the kitchen is working on it,
// derives its status from its tickets: any ticket cooking means preparing, all ready means ready.
// A new ticket on a served order (dessert) puts it back in the kitchen.
func syncOrder(ctx context.Context, q dbtx, orderID string) error {
	if err := computeTotals(ctx, q, orderID); err != nil {
		return err
	}
	// A ticket whose every line was voided is cancelled.
	if _, err := q.Exec(ctx, `UPDATE kots k SET status='cancelled' WHERE k.order_id::text=$1 AND k.status IN ('new','preparing','ready')
		AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.kot_id=k.id AND i.voided_at IS NULL)`, orderID); err != nil {
		return err
	}
	var status string
	var newN, prepN, readyN, servedN int
	if err := q.QueryRow(ctx, `SELECT o.status,
			count(*) FILTER (WHERE k.status='new'), count(*) FILTER (WHERE k.status='preparing'),
			count(*) FILTER (WHERE k.status='ready'), count(*) FILTER (WHERE k.status='served')
		FROM orders o LEFT JOIN kots k ON k.order_id=o.id OR k.id IN (SELECT i.kot_id FROM order_items i WHERE i.order_id=o.id)
		WHERE o.id::text=$1 GROUP BY o.status`, orderID).Scan(&status, &newN, &prepN, &readyN, &servedN); err != nil {
		return err
	}
	if status != "accepted" && status != "preparing" && status != "ready" && status != "served" {
		return nil
	}
	next := status
	switch {
	case prepN > 0:
		next = "preparing"
	case newN > 0:
		next = "accepted"
	case readyN > 0:
		next = "ready"
	case servedN > 0 && status != "served":
		next = "served"
	}
	if next != status {
		if _, err := q.Exec(ctx, `UPDATE orders SET status=$2 WHERE id::text=$1`, orderID, next); err != nil {
			return err
		}
		if _, err := q.Exec(ctx, `INSERT INTO order_events (order_id, status) VALUES ($1::uuid,$2)`, orderID, next); err != nil {
			return err
		}
		if next == "served" {
			_, err := closeIfSettled(ctx, q, orderID)
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------- POS

type posOrder struct {
	ID            string    `json:"id"`
	TableID       *string   `json:"tableId"`
	Number        int       `json:"number"`
	Type          string    `json:"type"`
	Status        string    `json:"status"`
	CustomerName  *string   `json:"customerName"`
	Total         int64     `json:"total"`
	PaymentStatus string    `json:"paymentStatus"`
	Source        string    `json:"source"`
	CreatedAt     time.Time `json:"createdAt"`
}

// posBootstrap is everything the POS needs to start: the floor with what's open on each table, and the menu.
func (s *Server) posBootstrap(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	branches := []map[string]string{}
	rows, err := s.DB.Query(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return err
		}
		branches = append(branches, map[string]string{"id": id, "name": name})
	}
	rows.Close()
	areas := []map[string]string{}
	rows, err = s.DB.Query(ctx, `SELECT id, name FROM areas WHERE branch_id=$1 ORDER BY sort, name`, branch)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return err
		}
		areas = append(areas, map[string]string{"id": id, "name": name})
	}
	rows.Close()
	type tbl struct {
		ID     string  `json:"id"`
		AreaID *string `json:"areaId"`
		Name   string  `json:"name"`
		Seats  int     `json:"seats"`
	}
	tables := []tbl{}
	rows, err = s.DB.Query(ctx, `SELECT id, area_id, name, seats FROM tables WHERE branch_id=$1 ORDER BY sort, length(name), name`, branch)
	if err != nil {
		return err
	}
	for rows.Next() {
		var x tbl
		if err := rows.Scan(&x.ID, &x.AreaID, &x.Name, &x.Seats); err != nil {
			rows.Close()
			return err
		}
		tables = append(tables, x)
	}
	rows.Close()
	open := []posOrder{}
	rows, err = s.DB.Query(ctx, `SELECT id, table_id, number, type, status, customer_name, total, payment_status, source, created_at FROM orders
		WHERE branch_id=$1 AND status NOT IN ('completed','cancelled') AND created_at > now() - interval '2 days' ORDER BY created_at`, branch)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var o posOrder
		if err := rows.Scan(&o.ID, &o.TableID, &o.Number, &o.Type, &o.Status, &o.CustomerName, &o.Total, &o.PaymentStatus, &o.Source, &o.CreatedAt); err != nil {
			return err
		}
		open = append(open, o)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	cats, groups, err := s.branchMenu(ctx, t.RestaurantID, branch)
	if err != nil {
		return err
	}
	terminals, err := s.terminalList(ctx, t, branch)
	if err != nil {
		return err
	}
	// null when the plan has no cash register: cash is taken without one.
	var registerOpen *bool
	if t.Has("cash_register") {
		terminal, err := s.terminalFor(ctx, s.DB, t, branch, r.URL.Query().Get("terminalId"))
		if err != nil {
			return err
		}
		sid, err := openSession(ctx, s.DB, branch, terminal)
		if err != nil {
			return err
		}
		v := sid != nil
		registerOpen = &v
	}
	billing, err := s.offlineBilling(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "areas": areas, "tables": tables, "open": open,
		"categories": cats, "groups": groups, "currency": t.Currency, "kitchen": t.Has("kot"), "registerOpen": registerOpen, "terminals": terminals,
		"billing": billing, "pairings": s.tenantPairings(ctx, t)})
}

func (s *Server) posCreateOrder(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID      string     `json:"branchId"`
		Type          string     `json:"type"`
		TableID       string     `json:"tableId"`
		CustomerName  string     `json:"customerName"`
		CustomerPhone string     `json:"customerPhone"`
		Note          string     `json:"note"`
		Items         []cartLine `json:"items"`
		Address       string     `json:"address"`
		Landmark      string     `json:"landmark"`
		ClientRef     string     `json:"clientRef"` // a POS that made the order offline sends its own id
		OfflineAt     *time.Time `json:"offlineAt"` // when it was taken on the device
		Covers        *int       `json:"covers"`    // guests at the table
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	b.ClientRef = strings.TrimSpace(b.ClientRef)
	if len(b.ClientRef) > 64 {
		return invalid("clientRef", "That reference is too long.")
	}
	if b.ClientRef != "" {
		if out, err := s.orderByRef(ctx, t.RestaurantID, b.ClientRef); err == nil {
			return ok(w, out)
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	if b.Covers != nil && (*b.Covers < 1 || *b.Covers > 500) {
		b.Covers = nil
	}
	if b.OfflineAt != nil && (b.OfflineAt.After(time.Now().Add(5*time.Minute)) || b.OfflineAt.Before(time.Now().Add(-7*24*time.Hour))) {
		b.OfflineAt = nil
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	switch b.Type {
	case "dine_in", "takeaway":
	case "delivery":
		if !t.Has("delivery") {
			return Err(403, "feature_locked", "Delivery isn't on your plan.")
		}
		b.Address, b.Landmark = strings.TrimSpace(b.Address), strings.TrimSpace(b.Landmark)
		if strings.TrimSpace(b.CustomerName) == "" {
			return invalid("customerName", "Enter the customer's name.")
		}
		if normPhone(b.CustomerPhone) == "" {
			return invalid("customerPhone", "Enter a phone number for the driver.")
		}
		if len(b.Address) < 5 || len(b.Address) > 300 || len(b.Landmark) > 120 {
			return invalid("address", "Enter the delivery address.")
		}
	default:
		return invalid("type", "Choose dine-in, takeaway or delivery.")
	}
	var tableID, tableName *string
	if b.Type == "dine_in" {
		var id, name string
		if err := s.DB.QueryRow(ctx, `SELECT id, name FROM tables WHERE id::text=$1 AND branch_id=$2`, b.TableID, branch).Scan(&id, &name); err != nil {
			return invalid("tableId", "Choose a table.")
		}
		tableID, tableName = &id, &name
	}
	if len(b.CustomerName) > 60 || len(b.CustomerPhone) > 20 || len(b.Note) > 300 {
		return invalid("note", "Keep it shorter.")
	}
	lines, subtotal, err := s.priceLines(ctx, t.RestaurantID, branch, t.Timezone, b.Items, false)
	if err != nil {
		return err
	}
	if room, err := s.orderRoom(ctx, t.RestaurantID); err != nil {
		return err
	} else if !room {
		return Err(403, "limit_reached", "Your plan's orders for this month are used up. Upgrade to keep taking orders.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	number, err := nextNumber(ctx, tx, "order_counters", t.RestaurantID, t.Timezone)
	if err != nil {
		return err
	}
	status := "accepted"
	if !t.Has("kot") {
		status = "ready" // no kitchen tickets on this plan: the order is handed over directly
	}
	var orderID string
	var cust *string
	if t.Has("customers") || b.Type == "delivery" {
		if cust, err = linkCustomer(ctx, tx, t.RestaurantID, b.CustomerName, b.CustomerPhone); err != nil {
			return err
		}
	}
	var dstatus *string
	if b.Type == "delivery" {
		p := "pending"
		dstatus = &p
		if err := rememberAddress(ctx, tx, cust, b.Address, b.Landmark); err != nil {
			return err
		}
	}
	if err := tx.QueryRow(ctx, `INSERT INTO orders (restaurant_id, branch_id, table_id, table_name, number, source, type, status, customer_name, customer_phone, note, subtotal, total, currency, guest_token, created_by,
			customer_id, delivery_status, delivery_address, delivery_landmark, client_ref, offline_at, covers)
		VALUES ($1,$2,$3,$4,$5,$19,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,$16,$17,$18,$20,$21,$22) RETURNING id`,
		t.RestaurantID, branch, tableID, tableName, number, b.Type, status, nullable(b.CustomerName), nullable(b.CustomerPhone), nullable(b.Note), subtotal, t.Currency, randomToken(18), u.ID,
		cust, dstatus, nullable(b.Address), nullable(b.Landmark), orderSource(r), nullable(b.ClientRef), b.OfflineAt, b.Covers).Scan(&orderID); err != nil {
		if isUnique(err) && b.ClientRef != "" {
			// Two copies raced: the other one won.
			tx.Rollback(ctx)
			out, err := s.orderByRef(ctx, t.RestaurantID, b.ClientRef)
			if err != nil {
				return err
			}
			return ok(w, out)
		}
		return err
	}
	if err := insertLines(ctx, tx, orderID, lines); err != nil {
		return err
	}
	var kot string
	if t.Has("kot") {
		if kot, err = sendKOT(ctx, tx, orderID, &u.ID); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id) VALUES ($1,$2,$3)`, orderID, status, u.ID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: orderID})
	return ok(w, map[string]any{"id": orderID, "number": number, "kotId": nullable(kot)})
}

// orderSource is "api" for an order sent by the restaurant's own systems, otherwise "pos".
func orderSource(r *http.Request) string {
	if apiKeyOf(r) != nil {
		return "api"
	}
	return "pos"
}

// orderInTenant loads an order's branch and status and checks the member may work on it.
func (s *Server) orderInTenant(ctx context.Context, q dbtx, t *Tenant, id string, lock bool) (branch, status, payment string, err error) {
	sql := `SELECT branch_id, status, payment_status FROM orders WHERE id::text=$1 AND restaurant_id=$2`
	if lock {
		sql += ` FOR UPDATE`
	}
	err = q.QueryRow(ctx, sql, id, t.RestaurantID).Scan(&branch, &status, &payment)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !t.CanBranch(branch)) {
		return "", "", "", notFound("That order")
	}
	return
}

// addItems puts more items on an open order (a second round of drinks) and sends them to the kitchen,
// unless the order still waits for staff to accept it, in which case accepting sends everything.
func (s *Server) addItems(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Items []cartLine `json:"items"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var orderBranch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM orders WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&orderBranch); err != nil {
		return notFound("That order")
	}
	lines, _, err := s.priceLines(ctx, t.RestaurantID, orderBranch, t.Timezone, b.Items, false)
	if err != nil {
		return err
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
		return Err(409, "closed", "This order is closed. Start a new one.")
	}
	if err := insertLines(ctx, tx, id, lines); err != nil {
		return err
	}
	var kot string
	if status != "placed" && t.Has("kot") {
		if kot, err = sendKOT(ctx, tx, id, &u.ID); err != nil {
			return err
		}
	}
	if err := syncOrder(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"kotId": nullable(kot)})
}

func (s *Server) voidItem(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct{ Reason string }
	if err := decode(r, &b); err != nil {
		return err
	}
	reason := strings.TrimSpace(b.Reason)
	if reason == "" {
		return invalid("reason", "Say why the item is removed.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var orderID, name string
	var sent, billed bool
	if err := tx.QueryRow(ctx, `SELECT i.order_id, i.name, i.kot_id IS NOT NULL, o.bill_no IS NOT NULL FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.id::text=$1 AND o.restaurant_id=$2 AND i.voided_at IS NULL`, r.PathValue("id"), t.RestaurantID).Scan(&orderID, &name, &sent, &billed); err != nil {
		return notFound("That item")
	}
	// Taking back something the kitchen is cooking, or that is on a printed bill, is a manager's call.
	if (sent || billed) && !t.Can("orders.cancel") {
		return errNeedsManager
	}
	branch, status, payment, err := s.orderInTenant(ctx, tx, t, orderID, true)
	if err != nil {
		return err
	}
	if status == "completed" || status == "cancelled" {
		return Err(409, "closed", "This order is closed.")
	}
	if payment == "paid" {
		return Err(409, "paid", "This order is already paid, so its items can't be removed.")
	}
	var live int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM order_items WHERE order_id=$1 AND voided_at IS NULL`, orderID).Scan(&live); err != nil {
		return err
	}
	if live <= 1 {
		return Err(409, "last_item", "This is the last item. Cancel the order instead.")
	}
	if _, err := tx.Exec(ctx, `UPDATE order_items SET voided_at=now(), void_reason=$2, voided_by=$3 WHERE id::text=$1`, r.PathValue("id"), truncate(reason, 200), u.ID); err != nil {
		return err
	}
	if err := syncOrder(ctx, tx, orderID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.item_voided", map[string]any{"orderId": orderID, "item": name, "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: orderID})
	return ok(w, map[string]any{"ok": true})
}

// getOrder is one order in full, for the POS ticket.
func (s *Server) getOrder(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	if _, _, _, err := s.orderInTenant(ctx, s.DB, t, id, false); err != nil {
		return err
	}
	o := &staffOrder{}
	if err := s.DB.QueryRow(ctx, `SELECT o.id, o.branch_id, o.number, o.source, o.type, o.status, o.table_name, o.customer_name, o.customer_phone, o.note, o.total, o.currency,
			o.payment_status, o.payment_method, o.pay_online, o.awaiting_payment, o.cancel_reason, o.created_at, o.updated_at, o.table_id, `+orderExtraCols+`
		FROM orders o LEFT JOIN drivers d ON d.id=o.driver_id WHERE o.id::text=$1`, id).Scan(append([]any{&o.ID, &o.BranchID, &o.Number, &o.Source, &o.Type, &o.Status, &o.Table, &o.CustomerName, &o.CustomerPhone, &o.Note, &o.Total, &o.Currency,
		&o.PaymentStatus, &o.PaymentMethod, &o.PayOnline, &o.AwaitingPayment, &o.CancelReason, &o.CreatedAt, &o.UpdatedAt, &o.TableID}, o.extra()...)...); err != nil {
		return err
	}
	var err error
	if o.Items, err = s.orderItems(ctx, id, true); err != nil {
		return err
	}
	// Tickets created on this order, and tickets holding its dishes after a split.
	kots, err := s.kotsFor(ctx, `(k.order_id::text=$1 OR k.id IN (SELECT i.kot_id FROM order_items i WHERE i.order_id::text=$1))`, id)
	if err != nil {
		return err
	}
	bill, err := loadBill(ctx, s.DB, id)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"order": o, "kots": kots, "bill": bill})
}

// ---------------------------------------------------------------- kitchen display

type kotOut struct {
	ID          string         `json:"id"`
	OrderID     string         `json:"orderId"`
	BranchID    string         `json:"branchId"`
	Number      int            `json:"number"`
	OrderNumber int            `json:"orderNumber"`
	Status      string         `json:"status"`
	StationID   *string        `json:"stationId"`
	Station     *string        `json:"station"`
	Table       *string        `json:"table"`
	Type        string         `json:"type"`
	Source      string         `json:"source"`
	Customer    *string        `json:"customerName"`
	OrderNote   *string        `json:"orderNote"`
	CreatedAt   time.Time      `json:"createdAt"`
	StartedAt   *time.Time     `json:"startedAt"`
	ReadyAt     *time.Time     `json:"readyAt"`
	Items       []orderItemOut `json:"items"`
}

func (s *Server) kotsFor(ctx context.Context, where string, args ...any) ([]*kotOut, error) {
	rows, err := s.DB.Query(ctx, `SELECT k.id, k.order_id, k.branch_id, k.number, o.number, k.status, k.station_id, k.station_name, o.table_name, o.type, o.source, o.customer_name, o.note, k.created_at, k.started_at, k.ready_at
		FROM kots k JOIN orders o ON o.id=k.order_id WHERE `+where+` ORDER BY k.created_at LIMIT 200`, args...)
	if err != nil {
		return nil, err
	}
	list := []*kotOut{}
	byID := map[string]*kotOut{}
	ids := []string{}
	for rows.Next() {
		k := &kotOut{Items: []orderItemOut{}}
		if err := rows.Scan(&k.ID, &k.OrderID, &k.BranchID, &k.Number, &k.OrderNumber, &k.Status, &k.StationID, &k.Station, &k.Table, &k.Type, &k.Source, &k.Customer, &k.OrderNote, &k.CreatedAt, &k.StartedAt, &k.ReadyAt); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, k)
		byID[k.ID] = k
		ids = append(ids, k.ID)
	}
	rows.Close()
	if len(ids) == 0 {
		return list, nil
	}
	// A ticket shared with a split bill drops the dishes of a bill that was cancelled since.
	items, err := s.queryItems(ctx, `kot_id::text = ANY($1) AND (NOT EXISTS (SELECT 1 FROM orders xo WHERE xo.id=order_items.order_id AND xo.status='cancelled')
		OR NOT EXISTS (SELECT 1 FROM order_items y JOIN orders yo ON yo.id=y.order_id WHERE y.kot_id=order_items.kot_id AND yo.status <> 'cancelled'))`, true, ids)
	if err != nil {
		return nil, err
	}
	for _, it := range items {
		if it.KotID != nil && byID[*it.KotID] != nil {
			byID[*it.KotID].Items = append(byID[*it.KotID].Items, it)
		}
	}
	return list, nil
}

// kitchen lists tickets still in the kitchen, and those finished in the last 30 minutes so a chef can recall one.
func (s *Server) kitchen(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	// station: "" every ticket, "main" tickets with no station, else that station's.
	station := r.URL.Query().Get("station")
	kots, err := s.kotsFor(ctx, `k.branch_id=$1 AND k.created_at > now() - interval '18 hours' AND (k.status IN ('new','preparing') OR (k.status='ready' AND k.ready_at > now() - interval '30 minutes'))
		AND ($2 = '' OR ($2 = 'main' AND k.station_id IS NULL) OR k.station_id::text = $2)`, branch, station)
	if err != nil {
		return err
	}
	branches := []map[string]string{}
	rows, err := s.DB.Query(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return err
		}
		branches = append(branches, map[string]string{"id": id, "name": name})
	}
	stations := []map[string]string{}
	if t.Has("multi_kitchen") {
		if stations, err = s.stationList(ctx, t.RestaurantID); err != nil {
			return err
		}
	}
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "kots": kots, "stations": stations})
}

func (s *Server) setKotStatus(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct{ Status string }
	if err := decode(r, &b); err != nil {
		return err
	}
	allowed := map[string][]string{"new": {"preparing", "ready"}, "preparing": {"ready", "new"}, "ready": {"preparing"}}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var cur, orderID, branch string
	if err := tx.QueryRow(ctx, `SELECT status, order_id, branch_id FROM kots WHERE id::text=$1 AND restaurant_id=$2 FOR UPDATE`, r.PathValue("id"), t.RestaurantID).Scan(&cur, &orderID, &branch); err != nil || !t.CanBranch(branch) {
		return notFound("That ticket")
	}
	ok2 := false
	for _, n := range allowed[cur] {
		ok2 = ok2 || n == b.Status
	}
	if !ok2 {
		return Err(409, "bad_transition", "This ticket is already "+cur+". Refresh the screen.")
	}
	if _, err := tx.Exec(ctx, `UPDATE kots SET status=$2,
			started_at = CASE WHEN $2='preparing' THEN coalesce(started_at, now()) WHEN $2='new' THEN NULL ELSE started_at END,
			ready_at = CASE WHEN $2='ready' THEN now() ELSE NULL END WHERE id::text=$1`, r.PathValue("id"), b.Status); err != nil {
		return err
	}
	// Recalling a ticket on an order already marked served brings the order back.
	if b.Status == "preparing" && cur == "ready" {
		if _, err := tx.Exec(ctx, `UPDATE orders SET status='preparing' WHERE id=$1 AND status='served'`, orderID); err != nil {
			return err
		}
	}
	if err := syncOrder(ctx, tx, orderID); err != nil {
		return err
	}
	// A split bill with dishes on this ticket moves along with it.
	others, err := sharedTicketOrders(ctx, tx, orderID)
	if err != nil {
		return err
	}
	for _, id := range others {
		if err := syncOrder(ctx, tx, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: orderID})
	for _, id := range others {
		s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	}
	return ok(w, map[string]any{"ok": true})
}

// getKot is one ticket, for printing.
func (s *Server) getKot(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	kots, err := s.kotsFor(r.Context(), `k.id::text=$1 AND k.restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if len(kots) == 0 || !t.CanBranch(kots[0].BranchID) {
		return notFound("That ticket")
	}
	// What the browser print page needs to draw the ticket in the restaurant's KOT style.
	var sentBy *string
	var covers *int
	_ = s.DB.QueryRow(r.Context(), `SELECT u.name, o.covers FROM kots k JOIN orders o ON o.id=k.order_id LEFT JOIN users u ON u.id=k.created_by WHERE k.id::text=$1`, kots[0].ID).Scan(&sentBy, &covers)
	return ok(w, map[string]any{"kot": kots[0], "restaurant": t.Name, "style": s.loadKotStyle(r.Context(), t.RestaurantID), "sentBy": sentBy, "covers": covers})
}

// orderByRef finds an order a POS already sent with its own reference.
func (s *Server) orderByRef(ctx context.Context, restaurantID, ref string) (map[string]any, error) {
	var id string
	var number int
	if err := s.DB.QueryRow(ctx, `SELECT id, number FROM orders WHERE restaurant_id=$1 AND client_ref=$2`, restaurantID, ref).Scan(&id, &number); err != nil {
		return nil, err
	}
	var kot *string
	_ = s.DB.QueryRow(ctx, `SELECT id::text FROM kots WHERE order_id=$1 ORDER BY created_at LIMIT 1`, id).Scan(&kot)
	return map[string]any{"id": id, "number": number, "kotId": kot, "repeat": true}, nil
}

// offlineBilling is what the POS needs to work out a bill itself while offline, with the same arithmetic as
// computeBill: the settings and every tax group's rates.
func (s *Server) offlineBilling(ctx context.Context, restaurantID string) (map[string]any, error) {
	bs, err := loadBillingSettings(ctx, s.DB, restaurantID)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, `SELECT g.id, g.is_default, tc.name, tc.rate_bp FROM tax_groups g LEFT JOIN tax_components tc ON tc.group_id=g.id
		WHERE g.restaurant_id=$1 ORDER BY g.id, tc.sort`, restaurantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := map[string][]taxRate{}
	var def *string
	for rows.Next() {
		var id string
		var isDefault bool
		var name *string
		var rate *int
		if err := rows.Scan(&id, &isDefault, &name, &rate); err != nil {
			return nil, err
		}
		if _, ok := groups[id]; !ok {
			groups[id] = []taxRate{}
		}
		if name != nil && rate != nil {
			groups[id] = append(groups[id], taxRate{Name: *name, RateBp: *rate})
		}
		if isDefault {
			d := id
			def = &d
		}
	}
	return map[string]any{"pricesIncludeTax": bs.PricesIncludeTax, "serviceChargeBp": bs.ServiceChargeBp, "serviceChargeTypes": bs.ServiceChargeTypes,
		"serviceChargeTaxable": bs.ServiceChargeTaxable, "roundTotal": bs.RoundTotal, "taxGroups": groups, "defaultTaxGroup": def,
		"header": bs.BillHeader, "footer": bs.BillFooter, "logoUrl": offlineLogo(s, ctx, restaurantID, bs)}, rows.Err()
}

// offlineLogo is the logo for slips printed while offline (nil when bills don't show it). The browser
// has usually cached the picture from the sidebar by then.
func offlineLogo(s *Server, ctx context.Context, restaurantID string, bs *billingSettings) *string {
	if !bs.PrintLogo {
		return nil
	}
	return mediaURL(s.restaurantLogo(ctx, restaurantID))
}

// captainCreateOrder is a POS order taken at a table by a waiter: dine-in only.
func (s *Server) captainCreateOrder(w http.ResponseWriter, r *http.Request) error {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return err
	}
	var peek struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(body, &peek)
	if peek.Type != "dine_in" {
		return invalid("type", "The captain app takes table orders only.")
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	return s.posCreateOrder(w, r)
}

// offers says whether a dish offers this choice of an add-on group (all of them unless limited).
func offers(it *itemOut, groupID, optionID string) bool {
	only, limited := it.GroupOptions[groupID]
	return !limited || slices.Contains(only, optionID)
}

// offered counts the choices of a group a dish offers.
func offered(it *itemOut, g *groupOut) int {
	if only, limited := it.GroupOptions[g.ID]; limited {
		return len(only)
	}
	return len(g.Options)
}
