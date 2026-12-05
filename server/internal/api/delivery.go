package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type deliverySettings struct {
	Enabled    bool   `json:"enabled"`
	Fee        int64  `json:"fee"`
	FreeAbove  *int64 `json:"freeAbove"`
	MinOrder   int64  `json:"minOrder"`
	FeeTaxable bool   `json:"feeTaxable"`
	AreaNote   string `json:"areaNote"`
	EtaMinutes int    `json:"etaMinutes"`
}

func loadDelivery(ctx context.Context, q dbtx, restaurantID string) (*deliverySettings, error) {
	d := &deliverySettings{}
	err := q.QueryRow(ctx, `SELECT enabled, fee, free_above, min_order, fee_taxable, area_note, eta_minutes FROM delivery_settings WHERE restaurant_id=$1`, restaurantID).
		Scan(&d.Enabled, &d.Fee, &d.FreeAbove, &d.MinOrder, &d.FeeTaxable, &d.AreaNote, &d.EtaMinutes)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := q.Exec(ctx, `SELECT rd_seed_phase4($1)`, restaurantID); err != nil {
			return nil, err
		}
		return loadDelivery(ctx, q, restaurantID)
	}
	return d, err
}

func (s *Server) getDeliverySettings(w http.ResponseWriter, r *http.Request) error {
	d, err := loadDelivery(r.Context(), s.DB, tenantOf(r).RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, d)
}

func (s *Server) putDeliverySettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b deliverySettings
	if err := decode(r, &b); err != nil {
		return err
	}
	switch {
	case b.Fee < 0 || b.Fee > 100_000_00:
		return invalid("fee", "Enter a delivery fee.")
	case b.FreeAbove != nil && *b.FreeAbove < 0:
		return invalid("freeAbove", "Enter an amount, or leave it empty.")
	case b.MinOrder < 0:
		return invalid("minOrder", "Enter a minimum order.")
	case b.EtaMinutes < 5 || b.EtaMinutes > 240:
		return invalid("etaMinutes", "From 5 to 240 minutes.")
	case len(b.AreaNote) > 200:
		return invalid("areaNote", "Keep it under 200 characters.")
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE delivery_settings SET enabled=$2, fee=$3, free_above=$4, min_order=$5, fee_taxable=$6, area_note=$7, eta_minutes=$8, updated_at=now() WHERE restaurant_id=$1`,
		t.RestaurantID, b.Enabled, b.Fee, b.FreeAbove, b.MinOrder, b.FeeTaxable, strings.TrimSpace(b.AreaNote), b.EtaMinutes); err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "delivery.settings", map[string]any{"enabled": b.Enabled, "fee": b.Fee})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- drivers

type driverOut struct {
	ID       string  `json:"id"`
	BranchID *string `json:"branchId"`
	Name     string  `json:"name"`
	Phone    string  `json:"phone"`
	Vehicle  *string `json:"vehicle"`
	Active   bool    `json:"active"`
	OnTrip   int     `json:"onTrip"`
	Today    int     `json:"today"`
}

func (s *Server) drivers(ctx context.Context, restaurantID, branch, tz string) ([]driverOut, error) {
	start := localNow(tz)
	start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, start.Location())
	rows, err := s.DB.Query(ctx, `SELECT d.id, d.branch_id, d.name, d.phone, d.vehicle, d.is_active,
			(SELECT count(*) FROM orders o WHERE o.driver_id=d.id AND o.delivery_status IN ('assigned','picked_up')),
			(SELECT count(*) FROM orders o WHERE o.driver_id=d.id AND o.delivery_status='delivered' AND o.delivered_at >= $3)
		FROM drivers d WHERE d.restaurant_id=$1 AND ($2 = '' OR d.branch_id IS NULL OR d.branch_id::text=$2) ORDER BY d.is_active DESC, lower(d.name)`, restaurantID, branch, start)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (driverOut, error) {
		var d driverOut
		return d, r.Scan(&d.ID, &d.BranchID, &d.Name, &d.Phone, &d.Vehicle, &d.Active, &d.OnTrip, &d.Today)
	})
}

func (s *Server) listDrivers(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	list, err := s.drivers(r.Context(), t.RestaurantID, "", t.Timezone)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"drivers": list})
}

func (s *Server) saveDriver(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID string `json:"branchId"`
		Name     string `json:"name"`
		Phone    string `json:"phone"`
		Vehicle  string `json:"vehicle"`
		Active   *bool  `json:"active"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Name, b.Vehicle = strings.TrimSpace(b.Name), strings.TrimSpace(b.Vehicle)
	if b.Name == "" || len(b.Name) > 60 {
		return invalid("name", "Enter the driver's name.")
	}
	if normPhone(b.Phone) == "" {
		return invalid("phone", "Enter a phone number with 6 to 15 digits.")
	}
	if len(b.Vehicle) > 40 {
		return invalid("vehicle", "Keep it short, like the number plate.")
	}
	var branch *string
	if b.BranchID != "" {
		var id string
		if err := s.DB.QueryRow(ctx, `SELECT id FROM branches WHERE id::text=$1 AND restaurant_id=$2`, b.BranchID, t.RestaurantID).Scan(&id); err != nil {
			return invalid("branchId", "Choose a branch.")
		}
		branch = &id
	}
	active := b.Active == nil || *b.Active
	id := r.PathValue("id")
	if id == "" {
		if err := s.DB.QueryRow(ctx, `INSERT INTO drivers (restaurant_id, branch_id, name, phone, vehicle, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			t.RestaurantID, branch, b.Name, normPhone(b.Phone), nullable(b.Vehicle), active).Scan(&id); err != nil {
			return err
		}
	} else {
		if !active {
			var busy int
			_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM orders WHERE driver_id::text=$1 AND delivery_status IN ('assigned','picked_up')`, id).Scan(&busy)
			if busy > 0 {
				return Err(409, "driver_busy", "This driver is out on a delivery. Finish or reassign it first.")
			}
		}
		tag, err := s.DB.Exec(ctx, `UPDATE drivers SET branch_id=$3, name=$4, phone=$5, vehicle=$6, is_active=$7 WHERE id::text=$1 AND restaurant_id=$2`,
			id, t.RestaurantID, branch, b.Name, normPhone(b.Phone), nullable(b.Vehicle), active)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound("That driver")
		}
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "driver.saved", map[string]any{"driverId": id})
	return ok(w, map[string]any{"id": id})
}

// ---------------------------------------------------------------- dispatch board

func (s *Server) deliveryBoard(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, branches, err := s.branchList(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	start := localNow(t.Timezone)
	start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, start.Location())
	rows, err := s.DB.Query(ctx, `SELECT o.id, o.branch_id, o.number, o.source, o.type, o.status, o.table_name, o.customer_name, o.customer_phone, o.note, o.total, o.currency,
			o.payment_status, o.payment_method, o.pay_online, o.cancel_reason, o.created_at, o.updated_at, o.awaiting_payment, o.table_id, `+orderExtraCols+`
		FROM orders o LEFT JOIN drivers d ON d.id=o.driver_id
		WHERE o.branch_id=$1 AND o.type='delivery' AND ((o.delivery_status IN ('pending','assigned','picked_up') AND o.status <> 'cancelled') OR o.updated_at >= $2)
		ORDER BY o.created_at`, branch, start)
	if err != nil {
		return err
	}
	list := []*staffOrder{}
	paid := map[string]int64{}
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
	if err := rows.Err(); err != nil {
		return err
	}
	for _, o := range list {
		var p int64
		if err := s.DB.QueryRow(ctx, `SELECT paid_amount FROM orders WHERE id=$1`, o.ID).Scan(&p); err != nil {
			return err
		}
		paid[o.ID] = p
		if o.Items, err = s.orderItems(ctx, o.ID, false); err != nil {
			return err
		}
	}
	drivers, err := s.drivers(ctx, t.RestaurantID, branch, t.Timezone)
	if err != nil {
		return err
	}
	settings, err := loadDelivery(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "orders": list, "paid": paid, "drivers": drivers, "settings": settings})
}

var deliveryNext = map[string][]string{
	"pending":   {"assigned"},
	"assigned":  {"assigned", "picked_up", "pending"},
	"picked_up": {"delivered", "failed"},
	"failed":    {"pending"},
}

// setDelivery moves a delivery along: assign a driver, out for delivery, delivered or failed.
// Delivered and fully paid closes the order; cash on delivery is taken as a payment first.
func (s *Server) setDelivery(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Status   string `json:"status"`
		DriverID string `json:"driverId"`
		Note     string `json:"note"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	branch, _, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	var cur *string
	var status string
	var total, paid int64
	if err := tx.QueryRow(ctx, `SELECT delivery_status, status, total, paid_amount FROM orders WHERE id::text=$1`, id).Scan(&cur, &status, &total, &paid); err != nil {
		return err
	}
	if cur == nil {
		return Err(409, "not_delivery", "This isn't a delivery order.")
	}
	if status == "cancelled" {
		return Err(409, "order_cancelled", "This order was cancelled.")
	}
	if !slices.Contains(deliveryNext[*cur], b.Status) {
		return Err(409, "bad_transition", "This delivery is "+strings.ReplaceAll(*cur, "_", " ")+", so it can't move to "+strings.ReplaceAll(b.Status, "_", " ")+". Refresh to see its latest state.")
	}
	note := nullable(truncate(strings.TrimSpace(b.Note), 200))
	switch b.Status {
	case "assigned":
		var driver string
		if err := tx.QueryRow(ctx, `SELECT id FROM drivers WHERE id::text=$1 AND restaurant_id=$2 AND is_active`, b.DriverID, t.RestaurantID).Scan(&driver); err != nil {
			return invalid("driverId", "Choose a driver.")
		}
		_, err = tx.Exec(ctx, `UPDATE orders SET delivery_status='assigned', driver_id=$2, updated_at=now() WHERE id::text=$1`, id, driver)
	case "pending":
		_, err = tx.Exec(ctx, `UPDATE orders SET delivery_status='pending', driver_id=NULL, dispatched_at=NULL, delivery_note=coalesce($2, delivery_note), updated_at=now() WHERE id::text=$1`, id, note)
	case "picked_up":
		_, err = tx.Exec(ctx, `UPDATE orders SET delivery_status='picked_up', dispatched_at=now(), updated_at=now() WHERE id::text=$1`, id)
		if err == nil && (status == "placed" || status == "accepted" || status == "preparing" || status == "ready") {
			// Out of the door: the kitchen is done with it.
			if _, err = tx.Exec(ctx, `UPDATE kots SET status='served', ready_at=coalesce(ready_at, now()) WHERE order_id::text=$1 AND status IN ('new','preparing','ready')`, id); err == nil {
				_, err = tx.Exec(ctx, `UPDATE orders SET status='served' WHERE id::text=$1`, id)
			}
		}
	case "delivered":
		_, err = tx.Exec(ctx, `UPDATE orders SET delivery_status='delivered', delivered_at=now(), delivery_note=coalesce($2, delivery_note), updated_at=now() WHERE id::text=$1`, id, note)
		if err == nil && paid >= total {
			if _, err = tx.Exec(ctx, `UPDATE orders SET status='completed', completed_at=now() WHERE id::text=$1`, id); err == nil {
				_, err = assignBill(ctx, tx, id)
			}
		}
	case "failed":
		if note == nil {
			return invalid("note", "Say what went wrong, for example no one at the address.")
		}
		_, err = tx.Exec(ctx, `UPDATE orders SET delivery_status='failed', delivery_note=$2, updated_at=now() WHERE id::text=$1`, id, note)
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id, note) VALUES ($1,$2,$3,$4)`, id, "delivery_"+b.Status, u.ID, note); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "delivery."+b.Status, map[string]any{"orderId": id})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"ok": true})
}

// setOrderCustomer attaches a guest to an open order from the POS, by phone.
func (s *Server) setOrderCustomer(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Name  string `json:"name"`
		Phone string `json:"phone"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Name = strings.TrimSpace(b.Name)
	if len(b.Name) > 60 {
		return invalid("name", "Keep the name shorter.")
	}
	if strings.TrimSpace(b.Phone) != "" && normPhone(b.Phone) == "" {
		return invalid("phone", "Enter a phone number with 6 to 15 digits.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	branch, _, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	var cust *string
	if t.Has("customers") {
		if cust, err = linkCustomer(ctx, tx, t.RestaurantID, b.Name, b.Phone); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET customer_name=$2, customer_phone=$3, customer_id=$4, updated_at=now() WHERE id::text=$1`,
		id, nullable(b.Name), nullable(normPhone(b.Phone)), cust); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"customerId": cust})
}

// ---------------------------------------------------------------- customer display

// The POS tells the screen facing the guest which order to show; the screen follows over SSE.
func (s *Server) setDisplay(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		BranchID string `json:"branchId"`
		OrderID  string `json:"orderId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	var order *string
	if b.OrderID != "" {
		var id string
		if err := s.DB.QueryRow(ctx, `SELECT id FROM orders WHERE id::text=$1 AND branch_id=$2`, b.OrderID, branch).Scan(&id); err != nil {
			return notFound("That order")
		}
		order = &id
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO customer_displays (branch_id, order_id) VALUES ($1,$2)
		ON CONFLICT (branch_id) DO UPDATE SET order_id=EXCLUDED.order_id, updated_at=now()`, branch, order); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "display", ID: b.OrderID})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) getDisplay(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	var name string
	var logo, upi *string
	var accent string
	if err := s.DB.QueryRow(ctx, `SELECT re.name, coalesce(os.accent,'#0e7470'), os.logo, bs.upi_id FROM restaurants re
		LEFT JOIN ordering_settings os ON os.restaurant_id=re.id LEFT JOIN billing_settings bs ON bs.restaurant_id=re.id WHERE re.id=$1`, t.RestaurantID).Scan(&name, &accent, &logo, &upi); err != nil {
		return err
	}
	out := map[string]any{"branchId": branch, "restaurant": map[string]any{"name": name, "accent": accent, "logoUrl": mediaURL(logo), "currency": t.Currency}, "upiId": upi, "order": nil}
	var orderID *string
	var at time.Time
	err = s.DB.QueryRow(ctx, `SELECT order_id, updated_at FROM customer_displays WHERE branch_id=$1`, branch).Scan(&orderID, &at)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if orderID != nil {
		var number int
		var status, typ string
		var table *string
		if err := s.DB.QueryRow(ctx, `SELECT number, status, type, table_name FROM orders WHERE id=$1`, *orderID).Scan(&number, &status, &typ, &table); err != nil {
			return err
		}
		items, err := s.orderItems(ctx, *orderID, false)
		if err != nil {
			return err
		}
		bill, err := loadBill(ctx, s.DB, *orderID)
		if err != nil {
			return err
		}
		out["order"] = map[string]any{"id": *orderID, "number": number, "status": status, "type": typ, "table": table, "items": items, "bill": bill}
		// A Razorpay QR sent from the POS for this bill: the guest scans it here, and sees it go through.
		var dpStatus string
		var dpQR *string
		var dpAmount int64
		if err := s.DB.QueryRow(ctx, `SELECT status, qr_image, amount FROM device_payments WHERE order_id=$1 AND provider='razorpay_qr' AND (status='pending' OR (status='paid' AND updated_at > now() - interval '2 minutes')) ORDER BY created_at DESC LIMIT 1`, *orderID).Scan(&dpStatus, &dpQR, &dpAmount); err == nil {
			out["devicePayment"] = map[string]any{"status": dpStatus, "qrImage": dpQR, "amount": dpAmount}
		}
	}
	return ok(w, out)
}

// deliveryOut is what the guest menu needs to offer delivery, or nil.
func deliveryOut(g *guestPlace) map[string]any {
	if !g.deliveryOpen() {
		return nil
	}
	d := g.Delivery
	return map[string]any{"fee": d.Fee, "freeAbove": d.FreeAbove, "minOrder": d.MinOrder, "areaNote": d.AreaNote, "etaMinutes": d.EtaMinutes}
}

// formatMinor writes an amount for a message to a guest, like "INR 250.00".
func formatMinor(v int64, currency string) string {
	sign := ""
	if v < 0 {
		sign, v = "-", -v
	}
	return currency + " " + sign + strconv.FormatInt(v/100, 10) + "." + fmt.Sprintf("%02d", v%100)
}
