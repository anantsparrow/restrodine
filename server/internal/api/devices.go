package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"restrodine/server/internal/billing"
)

// Payment devices: card machines and auto-confirming UPI QR codes, connected with the restaurant's own
// Pine Labs or Razorpay account. The POS sends a bill's amount to one; when the provider says it's paid,
// the payment goes on the bill by itself (settleDevicePayment), from whichever check sees it first: the
// POS asking, or the minute job.

var deviceProviders = []string{"pinelabs", "razorpay_pos", "razorpay_qr", "test"}

type deviceOut struct {
	ID        string            `json:"id"`
	Provider  string            `json:"provider"`
	Kind      string            `json:"kind"` // card | qr
	Name      string            `json:"name"`
	BranchID  *string           `json:"branchId"`
	Branch    *string           `json:"branch"`
	Config    map[string]string `json:"config"`
	HasSecret bool              `json:"hasSecret"`
	Live      bool              `json:"live"`
	IsActive  bool              `json:"isActive"`
}

func deviceKind(provider string) string {
	if provider == "razorpay_qr" {
		return "qr"
	}
	return "card"
}

type deviceRow struct {
	deviceOut
	sealed []byte
}

const deviceCols = `d.id, d.provider, d.name, d.branch_id, b.name, d.config, d.secret, d.live, d.is_active`

func scanDevice(r pgx.Row) (*deviceRow, error) {
	var d deviceRow
	var cfg []byte
	if err := r.Scan(&d.ID, &d.Provider, &d.Name, &d.BranchID, &d.Branch, &cfg, &d.sealed, &d.Live, &d.IsActive); err != nil {
		return nil, err
	}
	d.Config = map[string]string{}
	_ = json.Unmarshal(cfg, &d.Config)
	d.HasSecret = len(d.sealed) > 0
	d.Kind = deviceKind(d.Provider)
	return &d, nil
}

func (s *Server) listPaymentDevices(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	_, branches, err := s.branchList(ctx, t, "")
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT `+deviceCols+` FROM payment_devices d LEFT JOIN branches b ON b.id=d.branch_id WHERE d.restaurant_id=$1 ORDER BY d.provider, b.name NULLS FIRST, d.name`, t.RestaurantID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []deviceOut{}
	for rows.Next() {
		d, err := scanDevice(rows)
		if err != nil {
			return err
		}
		if d.BranchID == nil || t.CanBranch(*d.BranchID) {
			list = append(list, d.deviceOut)
		}
	}
	return ok(w, map[string]any{"devices": list, "branches": branches, "testDevices": !s.Cfg.Production(), "currency": t.Currency})
}

func (s *Server) savePaymentDevice(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Provider string            `json:"provider"`
		Name     string            `json:"name"`
		BranchID string            `json:"branchId"`
		Config   map[string]string `json:"config"`
		Secret   string            `json:"secret"`
		Live     *bool             `json:"live"`
		IsActive *bool             `json:"isActive"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	id := r.PathValue("id")
	var existing *deviceRow
	if id != "" {
		d, err := scanDevice(s.DB.QueryRow(ctx, `SELECT `+deviceCols+` FROM payment_devices d LEFT JOIN branches b ON b.id=d.branch_id WHERE d.id::text=$1 AND d.restaurant_id=$2`, id, t.RestaurantID))
		if err != nil || (d.BranchID != nil && !t.CanBranch(*d.BranchID)) {
			return notFound("That device")
		}
		existing = d
		b.Provider = d.Provider
	}
	if !containsString(deviceProviders, b.Provider) || (b.Provider == "test" && s.Cfg.Production()) {
		return invalid("provider", "Choose what you're connecting.")
	}
	if t.Currency != "INR" {
		return invalid("provider", "Pine Labs and Razorpay devices take payments in Indian rupees only.")
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	cfg := map[string]string{}
	field := func(key, label string, digits bool, max int) error {
		v := strings.TrimSpace(b.Config[key])
		if v == "" {
			return invalid(key, "Enter the "+label+".")
		}
		if len(v) > max {
			return invalid(key, "That "+label+" is too long.")
		}
		if digits && strings.Trim(v, "0123456789") != "" {
			return invalid(key, "The "+label+" is numbers only.")
		}
		cfg[key] = v
		return nil
	}
	secret := strings.TrimSpace(b.Secret)
	needSecret := existing == nil || !existing.HasSecret
	secretLabel := ""
	switch b.Provider {
	case "pinelabs":
		if err := field("merchantId", "Merchant ID", true, 20); err != nil {
			return err
		}
		if err := field("storeId", "Store ID", true, 20); err != nil {
			return err
		}
		if v := strings.TrimSpace(b.Config["clientId"]); v != "" {
			if strings.Trim(v, "0123456789") != "" || len(v) > 20 {
				return invalid("clientId", "The Client ID is numbers only.")
			}
			cfg["clientId"] = v
		}
		secretLabel = "Security Token"
	case "razorpay_pos", "razorpay_qr":
		if err := field("keyId", "Key ID", false, 40); err != nil {
			return err
		}
		if !strings.HasPrefix(cfg["keyId"], "rzp_") {
			return invalid("keyId", "A Razorpay Key ID starts with rzp_live_ or rzp_test_.")
		}
		if b.Provider == "razorpay_pos" {
			if err := field("deviceId", "Device ID", false, 40); err != nil {
				return err
			}
		}
		secretLabel = "Key Secret"
	}
	if secretLabel != "" && secret == "" && needSecret {
		return invalid("secret", "Enter the "+secretLabel+".")
	}
	if len(secret) > 200 {
		return invalid("secret", "That's too long.")
	}
	// Razorpay keys are checked now, so a typo shows here rather than at the counter.
	if strings.HasPrefix(b.Provider, "razorpay") && (secret != "" || (existing != nil && existing.Config["keyId"] != cfg["keyId"])) {
		key := secret
		if key == "" {
			if key, err = s.open(existing.sealed); err != nil {
				return err
			}
		}
		if err := (&billing.RazorpayQR{KeyID: cfg["keyId"], KeySecret: key}).Check(ctx); err != nil {
			return invalid("secret", "Razorpay didn't accept these keys: "+strings.TrimPrefix(err.Error(), "razorpay: "))
		}
	}
	var branch *string
	if b.Provider == "razorpay_qr" && b.BranchID == "" {
		branch = nil // every branch
	} else {
		br, err := s.branchFor(ctx, t, b.BranchID)
		if err != nil {
			return err
		}
		branch = &br
	}
	live := b.Live == nil || *b.Live
	active := b.IsActive == nil || *b.IsActive
	cfgJSON, _ := json.Marshal(cfg)
	var sealed []byte
	if secret != "" {
		if sealed, err = s.seal(secret); err != nil {
			return err
		}
	}
	if existing == nil {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM payment_devices WHERE restaurant_id=$1`, t.RestaurantID).Scan(&n); err != nil {
			return err
		}
		if n >= 50 {
			return invalid("name", "You can connect up to 50 devices.")
		}
		err = s.DB.QueryRow(ctx, `INSERT INTO payment_devices (restaurant_id, branch_id, provider, name, config, secret, live, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
			t.RestaurantID, branch, b.Provider, name, cfgJSON, sealed, live, active).Scan(&id)
	} else {
		_, err = s.DB.Exec(ctx, `UPDATE payment_devices SET branch_id=$2, name=$3, config=$4, secret=coalesce($5, secret), live=$6, is_active=$7 WHERE id::text=$1`,
			id, branch, name, cfgJSON, sealed, live, active)
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "payment_device.saved", map[string]any{"id": id, "provider": b.Provider, "name": name, "keyChanged": secret != ""})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deletePaymentDevice(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var branch *string
	if err := s.DB.QueryRow(r.Context(), `SELECT branch_id FROM payment_devices WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&branch); err != nil || (branch != nil && !t.CanBranch(*branch)) {
		return notFound("That device")
	}
	var waiting bool
	_ = s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM device_payments WHERE device_id::text=$1 AND status='pending')`, r.PathValue("id")).Scan(&waiting)
	if waiting {
		return Err(409, "device_busy", "A payment is waiting on this device. Finish or cancel it first.")
	}
	if _, err := s.DB.Exec(r.Context(), `DELETE FROM payment_devices WHERE id::text=$1`, r.PathValue("id")); err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "payment_device.deleted", map[string]any{"id": r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- taking a payment on a device

type devicePaymentOut struct {
	ID         string  `json:"id"`
	OrderID    string  `json:"orderId"`
	DeviceID   *string `json:"deviceId"`
	DeviceName string  `json:"deviceName"`
	Provider   string  `json:"provider"`
	Kind       string  `json:"kind"`
	Amount     int64   `json:"amount"`
	Method     *string `json:"method"`
	Status     string  `json:"status"`
	Message    *string `json:"message"`
	QRImage    *string `json:"qrImage"`
	PaidRef    *string `json:"paidRef"`
}

const devicePaymentCols = `p.id, p.order_id, p.device_id, coalesce(d.name, 'Removed device'), p.provider, p.amount, p.method, p.status, p.message, p.qr_image, p.paid_ref`

func scanDevicePayment(r pgx.Row) (*devicePaymentOut, error) {
	var p devicePaymentOut
	err := r.Scan(&p.ID, &p.OrderID, &p.DeviceID, &p.DeviceName, &p.Provider, &p.Amount, &p.Method, &p.Status, &p.Message, &p.QRImage, &p.PaidRef)
	p.Kind = deviceKind(p.Provider)
	return &p, err
}

// orderPaymentDevices: the devices the POS can use for this order's branch, and a payment already waiting.
func (s *Server) orderPaymentDevices(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, _, _, err := s.orderInTenant(ctx, s.DB, t, r.PathValue("id"), false)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT `+deviceCols+` FROM payment_devices d LEFT JOIN branches b ON b.id=d.branch_id
		WHERE d.restaurant_id=$1 AND d.is_active AND (d.branch_id IS NULL OR d.branch_id=$2) AND ($3 OR d.provider<>'test') ORDER BY d.provider, d.name`, t.RestaurantID, branch, !s.Cfg.Production())
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []deviceOut{}
	for rows.Next() {
		d, err := scanDevice(rows)
		if err != nil {
			return err
		}
		d.Config = nil
		list = append(list, d.deviceOut)
	}
	rows.Close()
	var waiting any
	p, err := scanDevicePayment(s.DB.QueryRow(ctx, `SELECT `+devicePaymentCols+` FROM device_payments p LEFT JOIN payment_devices d ON d.id=p.device_id
		WHERE p.order_id::text=$1 AND p.status='pending' ORDER BY p.created_at DESC LIMIT 1`, r.PathValue("id")))
	if err == nil {
		waiting = p
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	return ok(w, map[string]any{"devices": list, "waiting": waiting})
}

// deviceClient opens a device's key and returns what talks to it.
func (s *Server) deviceClient(d *deviceRow) (pl *billing.PineLabs, rp *billing.RazorpayPOS, qr *billing.RazorpayQR, err error) {
	secret := ""
	if len(d.sealed) > 0 {
		if secret, err = s.open(d.sealed); err != nil {
			return nil, nil, nil, err
		}
	}
	switch d.Provider {
	case "pinelabs":
		pl = &billing.PineLabs{MerchantID: d.Config["merchantId"], SecurityToken: secret, StoreID: d.Config["storeId"], ClientID: d.Config["clientId"], Live: d.Live}
	case "razorpay_pos":
		rp = &billing.RazorpayPOS{KeyID: d.Config["keyId"], KeySecret: secret, DeviceID: d.Config["deviceId"]}
	case "razorpay_qr":
		qr = &billing.RazorpayQR{KeyID: d.Config["keyId"], KeySecret: secret}
	}
	return
}

func (s *Server) startDevicePayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	orderID := r.PathValue("id")
	var b struct {
		DeviceID string `json:"deviceId"`
		Amount   int64  `json:"amount"`
		Method   string `json:"method"` // card | upi | "" any
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, status, _, err := s.orderInTenant(ctx, s.DB, t, orderID, false)
	if err != nil {
		return err
	}
	if status == "cancelled" {
		return Err(409, "cancelled", "This order is cancelled.")
	}
	d, err := scanDevice(s.DB.QueryRow(ctx, `SELECT `+deviceCols+` FROM payment_devices d LEFT JOIN branches b ON b.id=d.branch_id
		WHERE d.id::text=$1 AND d.restaurant_id=$2 AND d.is_active AND (d.branch_id IS NULL OR d.branch_id=$3)`, b.DeviceID, t.RestaurantID, branch))
	if err != nil || (d.Provider == "test" && s.Cfg.Production()) {
		return invalid("deviceId", "That device isn't connected at this branch.")
	}
	var total, paid int64
	var number int
	if err := s.DB.QueryRow(ctx, `SELECT total, paid_amount, number FROM orders WHERE id::text=$1`, orderID).Scan(&total, &paid, &number); err != nil {
		return err
	}
	balance := total - paid
	amount := b.Amount
	if amount == 0 {
		amount = balance
	}
	if balance <= 0 {
		return Err(409, "paid", "This order is already paid.")
	}
	if amount < 100 || amount > balance {
		return invalid("amount", "Send between ₹1 and the amount still due.")
	}
	method := b.Method
	if method != "card" && method != "upi" {
		method = "any"
	}
	if d.Provider == "razorpay_qr" {
		method = "upi"
	}
	var busy bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM device_payments WHERE order_id::text=$1 AND status='pending')`, orderID).Scan(&busy); err != nil {
		return err
	}
	if busy {
		return Err(409, "device_busy", "A payment for this bill is already waiting. Finish or cancel it first.")
	}
	txn := "RD" + strings.ToUpper(randomToken(14))
	txn = strings.Map(func(c rune) rune {
		if (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') {
			return c
		}
		return -1
	}, txn)
	var id string
	if err := s.DB.QueryRow(ctx, `INSERT INTO device_payments (restaurant_id, branch_id, order_id, device_id, provider, amount, method, txn_number, created_by)
		VALUES ($1,$2,$3::uuid,$4,$5,$6,$7,$8,$9) RETURNING id`, t.RestaurantID, branch, orderID, d.ID, d.Provider, amount, method, txn, u.ID).Scan(&id); err != nil {
		return err
	}
	ref, qr, perr := "", "", error(nil)
	pl, rp, rq, err := s.deviceClient(d)
	if err != nil {
		return err
	}
	desc := t.Name + " · Order " + itoa(number)
	switch d.Provider {
	case "pinelabs":
		ref, perr = pl.Upload(ctx, txn, amount, method, truncate(u.Name, 20))
	case "razorpay_pos":
		ref, perr = rp.Start(ctx, amount, txn, t.Name, desc, method)
	case "razorpay_qr":
		ref, qr, perr = rq.Create(ctx, amount, t.Name, desc, map[string]string{"order": itoa(number), "restrodine": id})
	case "test":
		ref = txn
	}
	if perr != nil {
		msg := strings.TrimSpace(perr.Error())
		_, _ = s.DB.Exec(ctx, `UPDATE device_payments SET status='failed', message=$2, updated_at=now() WHERE id=$1`, id, truncate(msg, 300))
		log.Printf("device payment %s on %s: %v", id, d.Provider, perr)
		return Err(502, "device_error", "The device didn't take it: "+msg)
	}
	if _, err := s.DB.Exec(ctx, `UPDATE device_payments SET ref=$2, qr_image=$3, updated_at=now() WHERE id=$1`, id, ref, nullable(qr)); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "device_payment.started", map[string]any{"orderId": orderID, "device": d.Name, "amount": amount})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: orderID})
	return s.respondDevicePayment(w, ctx, t, id)
}

func (s *Server) respondDevicePayment(w http.ResponseWriter, ctx context.Context, t *Tenant, id string) error {
	p, err := scanDevicePayment(s.DB.QueryRow(ctx, `SELECT `+devicePaymentCols+` FROM device_payments p LEFT JOIN payment_devices d ON d.id=p.device_id WHERE p.id::text=$1 AND p.restaurant_id=$2`, id, t.RestaurantID))
	if err != nil {
		return notFound("That payment")
	}
	out := map[string]any{"payment": p}
	if p.Status == "paid" {
		if bill, err := loadBill(ctx, s.DB, p.OrderID); err == nil {
			out["bill"] = bill
		}
	}
	return ok(w, out)
}

// getDevicePayment asks the provider (when still waiting) and answers with where it stands.
func (s *Server) getDevicePayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM device_payments WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch); err != nil || !t.CanBranch(branch) {
		return notFound("That payment")
	}
	if err := s.refreshDevicePayment(ctx, id); err != nil {
		log.Printf("device payment %s: %v", id, err)
	}
	return s.respondDevicePayment(w, ctx, t, id)
}

type pendingDevicePayment struct {
	id, restaurant, branch, order, provider, txn string
	ref, createdBy                               *string
	amount                                       int64
	method                                       *string
	details                                      []byte
	device                                       *deviceRow
}

func (s *Server) loadPendingDevicePayment(ctx context.Context, id string) (*pendingDevicePayment, error) {
	var p pendingDevicePayment
	var deviceID *string
	err := s.DB.QueryRow(ctx, `SELECT id, restaurant_id, branch_id, order_id, provider, txn_number, ref, created_by, amount, method, details, device_id FROM device_payments WHERE id::text=$1 AND status='pending'`, id).
		Scan(&p.id, &p.restaurant, &p.branch, &p.order, &p.provider, &p.txn, &p.ref, &p.createdBy, &p.amount, &p.method, &p.details, &deviceID)
	if err != nil {
		return nil, err
	}
	if deviceID != nil {
		if p.device, err = scanDevice(s.DB.QueryRow(ctx, `SELECT `+deviceCols+` FROM payment_devices d LEFT JOIN branches b ON b.id=d.branch_id WHERE d.id=$1`, *deviceID)); err != nil {
			p.device = nil
		}
	}
	return &p, nil
}

// refreshDevicePayment asks the provider about a waiting payment and settles it when it's paid.
func (s *Server) refreshDevicePayment(ctx context.Context, id string) error {
	p, err := s.loadPendingDevicePayment(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // already decided
	}
	if err != nil {
		return err
	}
	res, err := s.askDevice(ctx, p)
	if err != nil {
		_, _ = s.DB.Exec(ctx, `UPDATE device_payments SET message=$2, updated_at=now() WHERE id=$1 AND status='pending'`, p.id, truncate("Couldn't reach "+providerName(p.provider)+": "+err.Error(), 300))
		return err
	}
	details, _ := json.Marshal(res.Data)
	switch res.Status {
	case "paid":
		return s.settleDevicePayment(ctx, p, res)
	case "failed", "cancelled":
		_, err = s.DB.Exec(ctx, `UPDATE device_payments SET status=$2, message=$3, details=$4, updated_at=now() WHERE id=$1 AND status='pending'`, p.id, res.Status, nullable(truncate(res.Message, 300)), details)
	default:
		if res.Message != "" {
			_, err = s.DB.Exec(ctx, `UPDATE device_payments SET message=$2, updated_at=now() WHERE id=$1 AND status='pending'`, p.id, truncate(res.Message, 300))
		}
	}
	return err
}

func providerName(p string) string {
	switch p {
	case "pinelabs":
		return "Pine Labs"
	case "razorpay_pos", "razorpay_qr":
		return "Razorpay"
	}
	return "the test machine"
}

func (s *Server) askDevice(ctx context.Context, p *pendingDevicePayment) (*billing.DeviceResult, error) {
	if p.provider == "test" {
		var d struct {
			Sim string `json:"sim"`
		}
		_ = json.Unmarshal(p.details, &d)
		switch d.Sim {
		case "paid":
			m := "card"
			if p.method != nil && *p.method == "upi" {
				m = "upi"
			}
			return &billing.DeviceResult{Status: "paid", Method: m, Amount: p.amount, Ref: "TEST" + p.txn[len(p.txn)-6:], Data: map[string]string{"sim": "paid"}}, nil
		case "failed":
			return &billing.DeviceResult{Status: "failed", Message: "Declined on the test machine", Data: map[string]string{"sim": "failed"}}, nil
		}
		return &billing.DeviceResult{Status: "pending"}, nil
	}
	if p.device == nil {
		return nil, errors.New("the device was removed")
	}
	if p.ref == nil {
		return &billing.DeviceResult{Status: "pending"}, nil
	}
	pl, rp, qr, err := s.deviceClient(p.device)
	if err != nil {
		return nil, err
	}
	switch p.provider {
	case "pinelabs":
		return pl.Status(ctx, *p.ref, p.txn)
	case "razorpay_pos":
		return rp.Status(ctx, *p.ref)
	case "razorpay_qr":
		return qr.Status(ctx, *p.ref)
	}
	return nil, errors.New("unknown device")
}

// settleDevicePayment puts the money on the bill, once. It runs as the person who sent the amount.
func (s *Server) settleDevicePayment(ctx context.Context, p *pendingDevicePayment, res *billing.DeviceResult) error {
	if p.createdBy == nil {
		return errors.New("no one to record the payment as")
	}
	t, err := s.loadTenant(ctx, *p.createdBy, p.restaurant)
	if err != nil {
		t, err = s.loadTenant(ctx, s.ownerOf(ctx, p.restaurant), p.restaurant)
		if err != nil {
			return err
		}
	}
	amount := res.Amount
	if amount <= 0 {
		amount = p.amount
	}
	method := res.Method
	if method != "upi" {
		method = "card"
	}
	details, _ := json.Marshal(res.Data)
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var still string
	if err := tx.QueryRow(ctx, `SELECT status FROM device_payments WHERE id=$1 FOR UPDATE`, p.id).Scan(&still); err != nil || still != "pending" {
		return err // someone else settled it
	}
	sp, err := tx.Begin(ctx) // a savepoint, so a bill that can't take it doesn't lose the record of the money
	if err != nil {
		return err
	}
	_, _, perr := s.payOrder(ctx, sp, t, &User{ID: *p.createdBy}, p.order, paymentIn{Method: method, Amount: amount, Reference: truncate(map[string]string{"pinelabs": "Pine Labs", "razorpay_pos": "Razorpay POS", "razorpay_qr": "Razorpay UPI QR", "test": "Test machine"}[p.provider]+" "+res.Ref, 80)})
	var orderPayment *string
	msg := res.Message
	if perr != nil {
		_ = sp.Rollback(ctx)
		msg = "Paid on the device, but the bill couldn't take it (" + perr.Error() + "). Check the bill and refund or record it by hand."
		log.Printf("device payment %s paid but not recorded: %v", p.id, perr)
	} else {
		if err := sp.Commit(ctx); err != nil {
			return err
		}
		var op string
		if err := tx.QueryRow(ctx, `SELECT id FROM order_payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1`, p.order).Scan(&op); err == nil {
			orderPayment = &op
		}
		msg = ""
	}
	if _, err := tx.Exec(ctx, `UPDATE device_payments SET status='paid', method=$2, amount=$3, paid_ref=$4, details=$5, message=$6, order_payment_id=$7, updated_at=now() WHERE id=$1`,
		p.id, method, amount, nullable(res.Ref), details, nullable(truncate(msg, 400)), orderPayment); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if perr == nil {
		if bill, err := loadBill(ctx, s.DB, p.order); err == nil {
			s.afterPayment(ctx, p.restaurant, p.branch, p.order, method, bill)
		}
	}
	s.notify(ctx, Event{RestaurantID: p.restaurant, BranchID: p.branch, Kind: "order", ID: p.order})
	return nil
}

func (s *Server) ownerOf(ctx context.Context, restaurant string) string {
	var id string
	_ = s.DB.QueryRow(ctx, `SELECT owner_id FROM restaurants WHERE id=$1`, restaurant).Scan(&id)
	return id
}

func (s *Server) cancelDevicePayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM device_payments WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch); err != nil || !t.CanBranch(branch) {
		return notFound("That payment")
	}
	// It may have been paid a moment ago: ask first.
	_ = s.refreshDevicePayment(ctx, id)
	p, err := s.loadPendingDevicePayment(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.respondDevicePayment(w, ctx, t, id)
	}
	if err != nil {
		return err
	}
	if p.device != nil && p.ref != nil {
		pl, rp, qr, err := s.deviceClient(p.device)
		if err != nil {
			return err
		}
		var cerr error
		switch p.provider {
		case "pinelabs":
			cerr = pl.Cancel(ctx, *p.ref, p.amount)
		case "razorpay_pos":
			cerr = rp.Cancel(ctx)
		case "razorpay_qr":
			cerr = qr.Close(ctx, *p.ref)
		}
		if cerr != nil {
			_ = s.refreshDevicePayment(ctx, id)
			return Err(409, "cancel_failed", "Couldn't cancel on the device: "+cerr.Error()+". If the guest has already paid, wait for it to show here.")
		}
	}
	if _, err := s.DB.Exec(ctx, `UPDATE device_payments SET status='cancelled', message='Cancelled at the POS', updated_at=now() WHERE id::text=$1 AND status='pending'`, id); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "device_payment.cancelled", map[string]any{"id": id})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: p.order})
	return s.respondDevicePayment(w, ctx, t, id)
}

// simulateDevicePayment answers for the test machine, outside production only.
func (s *Server) simulateDevicePayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Outcome string `json:"outcome"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.Outcome != "paid" {
		b.Outcome = "failed"
	}
	tag, err := s.DB.Exec(ctx, `UPDATE device_payments SET details=jsonb_build_object('sim', $3::text) WHERE id::text=$1 AND restaurant_id=$2 AND provider='test' AND status='pending'`, r.PathValue("id"), t.RestaurantID, b.Outcome)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That test payment")
	}
	if err := s.refreshDevicePayment(ctx, r.PathValue("id")); err != nil {
		return err
	}
	return s.respondDevicePayment(w, ctx, t, r.PathValue("id"))
}

// reconcileDevicePayments (minute job): settles what the POS stopped watching, and gives up on old ones.
func (s *Server) reconcileDevicePayments(ctx context.Context) {
	rows, err := s.DB.Query(ctx, `SELECT id::text FROM device_payments WHERE status='pending' AND created_at < now() - interval '20 seconds' ORDER BY created_at LIMIT 100`)
	if err != nil {
		log.Printf("device payments: %v", err)
		return
	}
	ids, _ := pgx.CollectRows(rows, pgx.RowTo[string])
	for _, id := range ids {
		if err := s.refreshDevicePayment(ctx, id); err != nil {
			log.Printf("device payment %s: %v", id, err)
		}
	}
	if _, err := s.DB.Exec(ctx, `UPDATE device_payments SET status='failed', message='No answer from the device in two hours.', updated_at=now() WHERE status='pending' AND created_at < now() - interval '2 hours'`); err != nil {
		log.Printf("device payments: %v", err)
	}
}
