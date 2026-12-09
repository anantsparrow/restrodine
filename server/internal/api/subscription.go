package api

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"restrodine/server/internal/billing"
	"restrodine/server/internal/catalog"
)

// gateways lists the ways a restaurant can pay for its plan. The simulator exists only outside production.
func (s *Server) gateways() []map[string]any {
	out := []map[string]any{}
	if s.PayU != nil {
		label := "UPI, cards, netbanking and wallets (PayU)"
		if s.Cfg.PayUSimulator {
			label += " · test mode"
		}
		out = append(out, map[string]any{"id": "payu", "label": label})
	}
	if s.Razorpay != nil {
		out = append(out, map[string]any{"id": "razorpay", "label": "UPI, cards and netbanking (Razorpay)"})
	}
	if s.Stripe != nil {
		out = append(out, map[string]any{"id": "stripe", "label": "Card (Stripe)"})
	}
	if !s.Cfg.Production() {
		out = append(out, map[string]any{"id": "simulator", "label": "Test payment (simulator)"})
	}
	return out
}

func (s *Server) getBilling(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	plans, err := s.publicPlans(ctx)
	if err != nil {
		return err
	}
	current, err := s.getPlan(ctx, t.PlanID)
	if err != nil {
		return err
	}
	// A hidden plan given by hand (like Digital menu) is still the restaurant's to renew, so it's listed first.
	if !current.IsPublic && current.ArchivedAt == nil {
		plans = append([]*Plan{current}, plans...)
	}
	usage, err := s.usage(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	payments, err := s.listPayments(ctx, `WHERE p.restaurant_id=$1`, t.RestaurantID)
	if err != nil {
		return err
	}
	st, _ := s.loadSettings(ctx)
	return ok(w, map[string]any{
		"restaurant": t.public(), "currentPlan": current, "plans": plans, "usage": usage, "payments": payments,
		"gateways": s.gateways(), "features": catalog.Features, "limits": catalog.Limits, "graceDays": st.GraceDays,
		"taxRateBp": s.gstRateBP(t.Country),
	})
}

// usage counts what a plan limit applies to. Later phases add menu items, tables and orders.
func (s *Server) usage(ctx context.Context, restaurantID string) (map[string]int, error) {
	var branches, staff int
	err := s.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM branches WHERE restaurant_id=$1), (SELECT count(*) FROM memberships WHERE restaurant_id=$1)`, restaurantID).Scan(&branches, &staff)
	return map[string]int{"branches": branches, "staff": staff}, err
}

// fits explains why a restaurant can't move to a plan: it uses more than the plan allows.
func (s *Server) fits(ctx context.Context, restaurantID string, p *Plan) error {
	u, err := s.usage(ctx, restaurantID)
	if err != nil {
		return err
	}
	multi := false
	for _, f := range p.Features {
		if f == "multi_branch" {
			multi = true
		}
	}
	if !multi && u["branches"] > 1 {
		return Err(409, "over_limit", "The "+p.Name+" plan has one branch and you have "+itoa(u["branches"])+". Delete the extra branches first.")
	}
	for _, l := range catalog.Limits {
		if lim, ok := p.Limits[l.Key]; ok && u[l.Key] > lim {
			return Err(409, "over_limit", "The "+p.Name+" plan allows "+itoa(lim)+" "+lower(l.Label)+" and you have "+itoa(u[l.Key])+". Remove some first.")
		}
	}
	return nil
}

func lower(s string) string {
	b := []byte(s)
	if len(b) > 0 && b[0] >= 'A' && b[0] <= 'Z' {
		b[0] += 'a' - 'A'
	}
	return string(b)
}

func (s *Server) checkout(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct{ PlanID, Cycle, Gateway string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("checkout:"+t.RestaurantID, 20, time.Hour); err != nil {
		return err
	}
	p, err := s.getPlan(ctx, b.PlanID)
	if err != nil {
		return err
	}
	if p.ArchivedAt != nil || (!p.IsPublic && p.ID != t.PlanID) {
		return invalid("planId", "This plan isn't available.")
	}
	price := p.Price(b.Cycle)
	if price == nil {
		return invalid("cycle", "This plan isn't sold "+b.Cycle+".")
	}
	if err := s.fits(ctx, t.RestaurantID, p); err != nil {
		return err
	}

	// Free plans switch over right away.
	if *price == 0 {
		var id string
		if err := s.DB.QueryRow(ctx, insertPaymentSQL, paymentArgs(t.RestaurantID, p.ID, b.Cycle, p.Currency, "manual", u.ID, nil, planTax{})...).Scan(&id); err != nil {
			return err
		}
		if err := s.settle(ctx, id, "free"); err != nil {
			return err
		}
		return ok(w, map[string]any{"gateway": "none", "paid": true, "paymentId": id})
	}

	gw := b.Gateway
	available := map[string]bool{}
	for _, g := range s.gateways() {
		available[g["id"].(string)] = true
	}
	if !available[gw] {
		return invalid("gateway", "Choose how to pay.")
	}
	// PayU needs a phone number on every payment: the restaurant's own.
	var phone string
	if gw == "payu" {
		var raw *string
		if err := s.DB.QueryRow(ctx, `SELECT phone FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&raw); err != nil {
			return err
		}
		if raw != nil {
			phone = payuPhone(*raw)
		}
		if len(phone) < 10 {
			return invalid("gateway", "PayU needs your restaurant's phone number. Add it in Settings, then pay.")
		}
		if p.Currency != "INR" {
			return invalid("gateway", "PayU takes payments in rupees only.")
		}
	}
	tax, err := s.taxOn(ctx, t.RestaurantID, *price)
	if err != nil {
		return err
	}
	var paymentID string
	if err := s.DB.QueryRow(ctx, insertPaymentSQL, paymentArgs(t.RestaurantID, p.ID, b.Cycle, p.Currency, gw, u.ID, nil, tax)...).Scan(&paymentID); err != nil {
		return err
	}
	req := billing.Request{
		PaymentID: paymentID, Amount: tax.Total(), Currency: p.Currency, Email: u.Email,
		Description: "Restrodine " + p.Name + " (" + b.Cycle + ") for " + t.Name,
		SuccessURL:  s.Cfg.WebURL + "/app/billing?payment=" + paymentID,
		CancelURL:   s.Cfg.WebURL + "/app/billing?canceled=1",
	}
	var co *billing.Checkout
	switch gw {
	case "stripe":
		co, err = s.Stripe.Checkout(ctx, req)
	case "razorpay":
		co, err = s.Razorpay.Checkout(ctx, req)
	case "payu":
		txn := billing.PayUTxnID(randomToken(12))
		name := strings.TrimSpace(u.Name)
		if name == "" {
			name = t.Name
		}
		form := s.PayU.Form(txn, tax.Total(), truncate("Restrodine "+p.Name+" "+b.Cycle, 100), truncate(name, 60), u.Email, phone, s.Cfg.WebURL+"/api/billing/payu/return", paymentID)
		co = &billing.Checkout{Gateway: "payu", PayU: &form, Ref: txn}
	case "simulator":
		co = &billing.Checkout{Gateway: "simulator", URL: s.Cfg.WebURL + "/app/billing/simulator/" + paymentID, Ref: "sim_" + paymentID}
	}
	if err != nil {
		log.Printf("checkout %s: %v", gw, err)
		_, _ = s.DB.Exec(ctx, `UPDATE payments SET status='failed', note=$2 WHERE id=$1`, paymentID, truncate(err.Error(), 300))
		return Err(502, "gateway_error", "The payment provider didn't respond. Try again, or pick another way to pay.")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE payments SET gateway_ref=$2 WHERE id=$1`, paymentID, co.Ref); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "billing.checkout", map[string]any{"paymentId": paymentID, "plan": p.Name, "cycle": b.Cycle, "gateway": gw})
	return ok(w, map[string]any{"gateway": co.Gateway, "url": co.URL, "razorpay": co.Razorpay, "payu": co.PayU, "paymentId": paymentID})
}

// settle marks a payment paid and moves the restaurant onto the plan. It is safe to call twice:
// a webhook and the browser's return can both arrive.
func (s *Server) settle(ctx context.Context, paymentID, gatewayPayment string) error {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var restaurantID, planID, cycle, status string
	if err := tx.QueryRow(ctx, `SELECT restaurant_id, plan_id, cycle, status FROM payments WHERE id::text=$1 FOR UPDATE`, paymentID).Scan(&restaurantID, &planID, &cycle, &status); err != nil {
		return err
	}
	if status == "paid" {
		return nil
	}
	var curPlan, curStatus string
	var curCycle *string
	var curEnd *time.Time
	if err := tx.QueryRow(ctx, `SELECT plan_id, status, billing_cycle, current_period_end FROM restaurants WHERE id=$1 FOR UPDATE`, restaurantID).Scan(&curPlan, &curStatus, &curCycle, &curEnd); err != nil {
		return err
	}
	// Renewing the same plan early extends from the end of the current period. A new plan starts today.
	start := time.Now()
	if curPlan == planID && curCycle != nil && *curCycle == cycle && curEnd != nil && curEnd.After(start) && (curStatus == "active" || curStatus == "past_due") {
		start = *curEnd
	}
	end := billing.PeriodEnd(start, cycle)
	if _, err := tx.Exec(ctx, `UPDATE payments SET status='paid', paid_at=now(), gateway_payment=$2, period_start=$3, period_end=$4, invoice_no='RD-'||nextval('invoice_seq') WHERE id::text=$1`,
		paymentID, gatewayPayment, start, end); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE restaurants SET plan_id=$2, billing_cycle=$3, current_period_end=$4, status=CASE WHEN status='suspended' THEN status ELSE 'active' END WHERE id=$1`,
		restaurantID, planID, cycle, end); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &restaurantID, nil, "", "billing.paid", map[string]any{"paymentId": paymentID, "planId": planID, "cycle": cycle})
	go s.receiptMail(context.WithoutCancel(ctx), paymentID)
	return nil
}

// paymentForTenant loads a payment that belongs to the caller's restaurant.
func (s *Server) paymentForTenant(ctx context.Context, t *Tenant, id string) (gateway, status string, ref *string, err error) {
	err = s.DB.QueryRow(ctx, `SELECT gateway, status, gateway_ref FROM payments WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&gateway, &status, &ref)
	if errors.Is(err, pgx.ErrNoRows) {
		err = notFound("That payment")
	}
	return
}

// paymentStatus is polled by the billing page after returning from a gateway. For Stripe it also asks
// Stripe directly, so a payment completes even when the webhook hasn't arrived (or isn't set up locally).
func (s *Server) paymentStatus(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	gw, status, ref, err := s.paymentForTenant(ctx, t, r.PathValue("id"))
	if err != nil {
		return err
	}
	if status == "pending" && gw == "stripe" && s.Stripe != nil && ref != nil {
		if paid, intent, err := s.Stripe.SessionPaid(ctx, *ref); err == nil && paid {
			if err := s.settle(ctx, r.PathValue("id"), intent); err != nil {
				return err
			}
			status = "paid"
		}
	}
	// PayU: ask PayU itself, so the plan is active even if its webhook is late or never configured.
	if status == "pending" && gw == "payu" {
		if st, err := s.settlePayU(ctx, r.PathValue("id")); err == nil {
			status = st
		} else {
			log.Printf("payu: status check for %s: %v", r.PathValue("id"), err)
		}
	}
	return ok(w, map[string]any{"status": status})
}

func (s *Server) verifyRazorpay(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct{ PaymentID, OrderID, RazorpayPaymentID, Signature string }
	if err := decode(r, &b); err != nil {
		return err
	}
	gw, _, ref, err := s.paymentForTenant(ctx, t, b.PaymentID)
	if err != nil {
		return err
	}
	if gw != "razorpay" || s.Razorpay == nil || ref == nil || *ref != b.OrderID || !s.Razorpay.VerifyPayment(b.OrderID, b.RazorpayPaymentID, b.Signature) {
		return Err(400, "invalid_signature", "We couldn't confirm this payment. If money left your account, contact support with the payment id.")
	}
	if err := s.settle(ctx, b.PaymentID, b.RazorpayPaymentID); err != nil {
		return err
	}
	return ok(w, map[string]any{"status": "paid"})
}

// ---------------------------------------------------------------- simulator (development only)

func (s *Server) simulatorGet(w http.ResponseWriter, r *http.Request) error {
	if s.Cfg.Production() {
		return notFound("That page")
	}
	t := tenantOf(r)
	var amount int64
	var currency, status, cycle, plan string
	err := s.DB.QueryRow(r.Context(), `SELECT p.amount, p.currency, p.status, p.cycle, pl.name FROM payments p JOIN plans pl ON pl.id=p.plan_id WHERE p.id::text=$1 AND p.restaurant_id=$2 AND p.gateway='simulator'`, r.PathValue("id"), t.RestaurantID).
		Scan(&amount, &currency, &status, &cycle, &plan)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"amount": amount, "currency": currency, "status": status, "cycle": cycle, "plan": plan, "restaurant": t.Name})
}

func (s *Server) simulatorComplete(w http.ResponseWriter, r *http.Request) error {
	if s.Cfg.Production() {
		return notFound("That page")
	}
	t := tenantOf(r)
	var b struct{ Outcome string }
	if err := decode(r, &b); err != nil {
		return err
	}
	gw, status, _, err := s.paymentForTenant(r.Context(), t, r.PathValue("id"))
	if err != nil {
		return err
	}
	if gw != "simulator" || status != "pending" {
		return Err(409, "not_pending", "This test payment is already finished.")
	}
	if b.Outcome == "paid" {
		if err := s.settle(r.Context(), r.PathValue("id"), "sim_pay_"+randomToken(6)); err != nil {
			return err
		}
	} else {
		if _, err := s.DB.Exec(r.Context(), `UPDATE payments SET status='failed', note='Declined in the simulator' WHERE id::text=$1`, r.PathValue("id")); err != nil {
			return err
		}
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- webhooks

func (s *Server) stripeWebhook(w http.ResponseWriter, r *http.Request) error {
	if s.Stripe == nil || s.Stripe.WebhookSecret == "" {
		return notFound("That endpoint")
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return err
	}
	ev, err := s.Stripe.VerifyWebhook(body, r.Header.Get("Stripe-Signature"))
	if err != nil {
		return Err(400, "invalid_signature", err.Error())
	}
	if ev.Type == "checkout.session.completed" || ev.Type == "checkout.session.async_payment_succeeded" {
		o := ev.Data.Object
		if o.PaymentStatus == "paid" && o.ClientReferenceID != "" {
			if err := s.settleChecked(r.Context(), o.ClientReferenceID, "stripe", o.ID, o.AmountTotal, o.PaymentIntent); err != nil {
				return err
			}
		}
	}
	return ok(w, map[string]any{"received": true})
}

func (s *Server) razorpayWebhook(w http.ResponseWriter, r *http.Request) error {
	if s.Razorpay == nil || s.Razorpay.WebhookSecret == "" {
		return notFound("That endpoint")
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return err
	}
	ev, err := s.Razorpay.VerifyWebhook(body, r.Header.Get("X-Razorpay-Signature"))
	if err != nil {
		return Err(400, "invalid_signature", err.Error())
	}
	if ev.Event == "payment.captured" || ev.Event == "order.paid" {
		p := ev.Payload.Payment.Entity
		var id string
		err := s.DB.QueryRow(r.Context(), `SELECT id FROM payments WHERE gateway='razorpay' AND gateway_ref=$1`, p.OrderID).Scan(&id)
		if err == nil {
			if err := s.settle(r.Context(), id, p.ID); err != nil {
				return err
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return ok(w, map[string]any{"received": true})
}

// settleChecked settles only when the gateway's reference and amount match what we created.
func (s *Server) settleChecked(ctx context.Context, paymentID, gateway, ref string, amount int64, gatewayPayment string) error {
	var g string
	var r *string
	var a int64
	err := s.DB.QueryRow(ctx, `SELECT gateway, gateway_ref, amount FROM payments WHERE id::text=$1`, paymentID).Scan(&g, &r, &a)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if g != gateway || r == nil || *r != ref || a != amount {
		log.Printf("webhook mismatch for payment %s: gateway=%s ref=%v amount=%d", paymentID, g, r, amount)
		return nil
	}
	return s.settle(ctx, paymentID, gatewayPayment)
}

// ---------------------------------------------------------------- payments list and invoice

type paymentRow struct {
	ID             string     `json:"id"`
	RestaurantID   string     `json:"restaurantId"`
	RestaurantName string     `json:"restaurantName"`
	Plan           string     `json:"plan"`
	Cycle          string     `json:"cycle"`
	Amount         int64      `json:"amount"`
	Currency       string     `json:"currency"`
	Gateway        string     `json:"gateway"`
	Status         string     `json:"status"`
	InvoiceNo      *string    `json:"invoiceNo"`
	PeriodStart    *time.Time `json:"periodStart"`
	PeriodEnd      *time.Time `json:"periodEnd"`
	Note           *string    `json:"note"`
	CreatedAt      time.Time  `json:"createdAt"`
	PaidAt         *time.Time `json:"paidAt"`
	Subtotal       int64      `json:"subtotal"`
	Tax            int64      `json:"tax"`
	TaxRateBP      int        `json:"taxRateBp"`
	CGST           int64      `json:"cgst"`
	SGST           int64      `json:"sgst"`
	IGST           int64      `json:"igst"`
	PlaceOfSupply  *string    `json:"placeOfSupply"`
	BuyerGSTIN     *string    `json:"buyerGstin"`
	BuyerLegalName *string    `json:"buyerLegalName"`
}

func (s *Server) listPayments(ctx context.Context, where string, args ...any) ([]paymentRow, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT p.id, p.restaurant_id, re.name, pl.name, p.cycle, p.amount, p.currency, p.gateway, p.status, p.invoice_no, p.period_start, p.period_end, p.note, p.created_at, p.paid_at,
		       p.subtotal, p.tax, p.tax_rate_bp, p.cgst, p.sgst, p.igst, p.place_of_supply, p.buyer_gstin, p.buyer_legal_name
		FROM payments p JOIN restaurants re ON re.id=p.restaurant_id JOIN plans pl ON pl.id=p.plan_id `+where+` ORDER BY p.created_at DESC LIMIT 200`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []paymentRow{}
	for rows.Next() {
		var p paymentRow
		if err := rows.Scan(&p.ID, &p.RestaurantID, &p.RestaurantName, &p.Plan, &p.Cycle, &p.Amount, &p.Currency, &p.Gateway, &p.Status, &p.InvoiceNo, &p.PeriodStart, &p.PeriodEnd, &p.Note, &p.CreatedAt, &p.PaidAt,
			&p.Subtotal, &p.Tax, &p.TaxRateBP, &p.CGST, &p.SGST, &p.IGST, &p.PlaceOfSupply, &p.BuyerGSTIN, &p.BuyerLegalName); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Server) invoice(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	list, err := s.listPayments(ctx, `WHERE p.id::text=$1 AND p.restaurant_id=$2 AND p.status='paid'`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if len(list) == 0 {
		return notFound("That invoice")
	}
	var email, address, taxID *string
	_ = s.DB.QueryRow(ctx, `SELECT email, address, tax_id FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&email, &address, &taxID)
	st, _ := s.loadSettings(ctx)
	pay := list[0]
	seller := map[string]any{"name": st.PlatformName, "email": st.SupportEmail, "legalName": s.Cfg.SellerLegalName, "gstin": s.Cfg.SellerGSTIN, "address": s.Cfg.SellerAddress, "stateCode": s.Cfg.SellerStateCode, "state": gstStates[s.Cfg.SellerStateCode], "sac": s.Cfg.InvoiceSAC}
	if s.Cfg.SellerEmail != "" {
		seller["email"] = s.Cfg.SellerEmail
	}
	pos := ""
	if pay.PlaceOfSupply != nil {
		pos = gstStates[*pay.PlaceOfSupply] + " (" + *pay.PlaceOfSupply + ")"
	}
	// The buyer's GSTIN and legal name are as they were when paid.
	gstin := pay.BuyerGSTIN
	if gstin == nil {
		gstin = taxID
	}
	return ok(w, map[string]any{"payment": pay, "placeOfSupply": pos,
		"billTo": map[string]any{"name": t.Name, "legalName": pay.BuyerLegalName, "email": email, "address": address, "taxId": gstin}, "seller": seller})
}
