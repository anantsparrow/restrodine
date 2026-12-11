package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- settings

type taxRate struct {
	Name   string `json:"name"`
	RateBp int    `json:"rateBp"`
}

type billingSettings struct {
	PricesIncludeTax     bool     `json:"pricesIncludeTax"`
	ServiceChargeBp      int      `json:"serviceChargeBp"`
	ServiceChargeTypes   []string `json:"serviceChargeTypes"`
	ServiceChargeTaxable bool     `json:"serviceChargeTaxable"`
	RoundTotal           bool     `json:"roundTotal"`
	BillPrefix           string   `json:"billPrefix"`
	FYStartMonth         int      `json:"fyStartMonth"`
	BillHeader           string   `json:"billHeader"`
	BillFooter           string   `json:"billFooter"`
	RequireRegister      bool     `json:"requireRegister"`
	UpiID                string   `json:"upiId"`
	PayAtTable           bool     `json:"payAtTable"` // guests can pay the bill from their phone (bill QR, WhatsApp link)
	AutoClose            bool     `json:"autoClose"`  // a table order paid in full online is closed
	PrintLogo            bool     `json:"printLogo"`  // the restaurant's logo tops the printed bill
	BillQR               string   `json:"billQr"`     // none, order (pay and rate), review (Google), menu, upi, custom
	BillQRLabel          string   `json:"billQrLabel"`
	BillQRURL            string   `json:"billQrUrl"`
	ShowCashier          bool     `json:"showCashier"`
	ShowGuest            bool     `json:"showGuest"`
	ShowTaxBase          bool     `json:"showTaxBase"`
	ShowSAC              bool     `json:"showSac"`
}

func loadBillingSettings(ctx context.Context, q dbtx, restaurantID string) (*billingSettings, error) {
	b := &billingSettings{}
	err := q.QueryRow(ctx, `SELECT prices_include_tax, service_charge_bp, service_charge_types, service_charge_taxable, round_total, bill_prefix, fy_start_month, bill_header, bill_footer, require_register, coalesce(upi_id,''), pay_at_table, auto_close, print_logo,
			bill_qr, bill_qr_label, bill_qr_url, bill_show_cashier, bill_show_guest, bill_show_tax_base, bill_show_sac
		FROM billing_settings WHERE restaurant_id=$1`, restaurantID).
		Scan(&b.PricesIncludeTax, &b.ServiceChargeBp, &b.ServiceChargeTypes, &b.ServiceChargeTaxable, &b.RoundTotal, &b.BillPrefix, &b.FYStartMonth, &b.BillHeader, &b.BillFooter, &b.RequireRegister, &b.UpiID, &b.PayAtTable, &b.AutoClose, &b.PrintLogo,
			&b.BillQR, &b.BillQRLabel, &b.BillQRURL, &b.ShowCashier, &b.ShowGuest, &b.ShowTaxBase, &b.ShowSAC)
	if errors.Is(err, pgx.ErrNoRows) {
		// Every restaurant gets a row at signup; this only covers a race with a brand-new one.
		if _, err := q.Exec(ctx, `SELECT rd_seed_billing($1)`, restaurantID); err != nil {
			return nil, err
		}
		return loadBillingSettings(ctx, q, restaurantID)
	}
	return b, err
}

// ---------------------------------------------------------------- the arithmetic

// divRound divides and rounds half away from zero.
func divRound(a, b int64) int64 {
	if b == 0 {
		return 0
	}
	if (a < 0) != (b < 0) {
		return -((-a*2 + b) / (2 * b))
	}
	return (a*2 + b) / (2 * b)
}

type taxKey struct {
	Name   string
	RateBp int
}

type taxLine struct {
	Name   string `json:"name"`
	RateBp int    `json:"rateBp"`
	Base   int64  `json:"base"`
	Amount int64  `json:"amount"`
}

type billLine struct {
	Gross int64
	Taxes []taxRate
}

type billMath struct {
	Subtotal, Discount, Service, Delivery, Packaging, TaxTotal, Rounding, Total int64
	Taxes                                                                       []taxLine
}

// computeBill works out an order's bill from its live lines. Pure, so it can be tested on its own.
//
// Discount comes off first, spread over the lines by value. Service charge is a rate on the amount before tax.
// With tax-inclusive prices the tax is taken out of each line; otherwise it is added on top.
// A delivery fee is a flat charge on top, taxed at feeTaxes when the restaurant taxes it. Packaging (takeaway and
// delivery) is a charge on top too, taxed at packTaxes: GST on packing follows the food it packs.
func computeBill(lines []billLine, discountKind string, discountValue int64, serviceBp int, serviceTaxes []taxRate, inclusive, round bool, fee int64, feeTaxes []taxRate, pack int64, packTaxes []taxRate) billMath {
	var m billMath
	for _, l := range lines {
		m.Subtotal += l.Gross
	}
	switch discountKind {
	case "percent":
		m.Discount = divRound(m.Subtotal*discountValue, 10000)
	case "amount":
		m.Discount = discountValue
	}
	m.Discount = max(0, min(m.Discount, m.Subtotal))

	// Spread the discount; the largest line takes the remainder so the parts add up exactly.
	after := make([]int64, len(lines))
	var given int64
	largest := -1
	for i, l := range lines {
		d := int64(0)
		if m.Subtotal > 0 {
			d = m.Discount * l.Gross / m.Subtotal
		}
		after[i] = l.Gross - d
		given += d
		if largest < 0 || l.Gross > lines[largest].Gross {
			largest = i
		}
	}
	if largest >= 0 {
		after[largest] -= m.Discount - given
	}

	order := []taxKey{}
	base := map[taxKey]int64{}
	amount := map[taxKey]int64{}
	add := func(k taxKey, b, a int64) {
		if _, seen := base[k]; !seen {
			order = append(order, k)
		}
		base[k] += b
		amount[k] += a
	}
	var preTax int64
	for i, l := range lines {
		a := after[i]
		total := 0
		for _, t := range l.Taxes {
			total += t.RateBp
		}
		if inclusive {
			net := divRound(a*10000, int64(10000+total))
			preTax += net
			tax := a - net
			var shared int64
			for j, t := range l.Taxes {
				part := int64(0)
				if total > 0 {
					part = tax * int64(t.RateBp) / int64(total)
				}
				if j == len(l.Taxes)-1 {
					part = tax - shared
				}
				shared += part
				add(taxKey{t.Name, t.RateBp}, net, part)
			}
		} else {
			preTax += a
			for _, t := range l.Taxes {
				add(taxKey{t.Name, t.RateBp}, a, 0)
			}
		}
	}
	if !inclusive {
		// Added tax is rounded once per tax line, not per dish.
		for _, k := range order {
			amount[k] = divRound(base[k]*int64(k.RateBp), 10000)
		}
	}
	m.Service = divRound(preTax*int64(serviceBp), 10000)
	var serviceTax int64
	if m.Service > 0 {
		for _, t := range serviceTaxes {
			k := taxKey{t.Name, t.RateBp}
			part := divRound(m.Service*int64(t.RateBp), 10000)
			add(k, m.Service, part)
			serviceTax += part
		}
	}
	m.Delivery = max(0, fee)
	if m.Delivery > 0 {
		for _, t := range feeTaxes {
			part := divRound(m.Delivery*int64(t.RateBp), 10000)
			add(taxKey{t.Name, t.RateBp}, m.Delivery, part)
			serviceTax += part
		}
	}
	m.Packaging = max(0, pack)
	if m.Packaging > 0 {
		for _, t := range packTaxes {
			part := divRound(m.Packaging*int64(t.RateBp), 10000)
			add(taxKey{t.Name, t.RateBp}, m.Packaging, part)
			serviceTax += part
		}
	}
	for _, k := range order {
		if k.RateBp == 0 && amount[k] == 0 {
			continue
		}
		m.Taxes = append(m.Taxes, taxLine{k.Name, k.RateBp, base[k], amount[k]})
		m.TaxTotal += amount[k]
	}
	raw := m.Subtotal - m.Discount + m.Service + m.Delivery + m.Packaging + serviceTax
	if !inclusive {
		raw = m.Subtotal - m.Discount + m.Service + m.Delivery + m.Packaging + m.TaxTotal
	}
	if round {
		m.Rounding = divRound(raw, 100)*100 - raw
	}
	m.Total = raw + m.Rounding
	return m
}

// computeTotals rewrites an open order's bill from its lines, then its payment state.
func computeTotals(ctx context.Context, q dbtx, orderID string) error {
	var rid, typ, status string
	var dk, couponID *string
	var dv int64
	var comp bool
	if err := q.QueryRow(ctx, `SELECT restaurant_id, type, status, discount_kind, discount_value, complimentary, coupon_id FROM orders WHERE id::text=$1`, orderID).Scan(&rid, &typ, &status, &dk, &dv, &comp, &couponID); err != nil {
		return err
	}
	if status == "completed" || status == "cancelled" {
		return refreshPayment(ctx, q, orderID)
	}
	bs, err := loadBillingSettings(ctx, q, rid)
	if err != nil {
		return err
	}
	rows, err := q.Query(ctx, `SELECT oi.line_total, oi.taxes, oi.quantity * coalesce(mi.packaging, 0) FROM order_items oi LEFT JOIN menu_items mi ON mi.id=oi.item_id
		WHERE oi.order_id::text=$1 AND oi.voided_at IS NULL ORDER BY oi.sort`, orderID)
	if err != nil {
		return err
	}
	lines := []billLine{}
	var pack int64
	for rows.Next() {
		var l billLine
		var raw []byte
		var p int64
		if err := rows.Scan(&l.Gross, &raw, &p); err != nil {
			rows.Close()
			return err
		}
		pack += p
		_ = json.Unmarshal(raw, &l.Taxes)
		lines = append(lines, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	serviceBp := 0
	if slices.Contains(bs.ServiceChargeTypes, typ) {
		serviceBp = bs.ServiceChargeBp
	}
	var serviceTaxes []taxRate
	if serviceBp > 0 && bs.ServiceChargeTaxable {
		if serviceTaxes, err = defaultTaxes(ctx, q, rid); err != nil {
			return err
		}
	}
	kind := ""
	if dk != nil {
		kind = *dk
	}
	fee, feeTaxes, err := deliveryFee(ctx, q, rid, typ, lines)
	if err != nil {
		return err
	}
	// Packaging only for food that leaves: takeaway and delivery.
	var packTaxes []taxRate
	if typ != "takeaway" && typ != "delivery" {
		pack = 0
	}
	if pack > 0 {
		if packTaxes, err = defaultTaxes(ctx, q, rid); err != nil {
			return err
		}
	}
	// A coupon is worked out on the bill as it stands, so it stays right as items are added or removed.
	if couponID != nil {
		var subtotal int64
		for _, l := range lines {
			subtotal += l.Gross
		}
		off, err := couponDiscount(ctx, q, *couponID, subtotal)
		if err != nil {
			return err
		}
		kind, dv = "amount", off
	}
	// On the house: nothing to pay, nothing charged on top.
	if comp {
		kind, dv, fee, pack, serviceBp = "percent", 10000, 0, 0, 0
	}
	m := computeBill(lines, kind, dv, serviceBp, serviceTaxes, bs.PricesIncludeTax, bs.RoundTotal, fee, feeTaxes, pack, packTaxes)
	if _, err := q.Exec(ctx, `UPDATE orders SET subtotal=$2, discount_amount=$3, service_charge=$4, tax_total=$5, tax_inclusive=$6, rounding=$7, total=$8, delivery_fee=$9, packaging=$10, updated_at=now() WHERE id::text=$1`,
		orderID, m.Subtotal, m.Discount, m.Service, m.TaxTotal, bs.PricesIncludeTax, m.Rounding, m.Total, m.Delivery, m.Packaging); err != nil {
		return err
	}
	if _, err := q.Exec(ctx, `DELETE FROM order_taxes WHERE order_id::text=$1`, orderID); err != nil {
		return err
	}
	for _, t := range m.Taxes {
		if _, err := q.Exec(ctx, `INSERT INTO order_taxes (order_id, name, rate_bp, base, amount) VALUES ($1::uuid,$2,$3,$4,$5)`, orderID, t.Name, t.RateBp, t.Base, t.Amount); err != nil {
			return err
		}
	}
	return refreshPayment(ctx, q, orderID)
}

// deliveryFee is the restaurant's fee for a delivery order, waived once the items reach the free-delivery amount.
func deliveryFee(ctx context.Context, q dbtx, restaurantID, typ string, lines []billLine) (int64, []taxRate, error) {
	if typ != "delivery" {
		return 0, nil, nil
	}
	var fee int64
	var freeAbove *int64
	var taxable bool
	err := q.QueryRow(ctx, `SELECT fee, free_above, fee_taxable FROM delivery_settings WHERE restaurant_id=$1`, restaurantID).Scan(&fee, &freeAbove, &taxable)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil, nil
	}
	if err != nil {
		return 0, nil, err
	}
	var items int64
	for _, l := range lines {
		items += l.Gross
	}
	if freeAbove != nil && items >= *freeAbove {
		fee = 0
	}
	var taxes []taxRate
	if fee > 0 && taxable {
		if taxes, err = defaultTaxes(ctx, q, restaurantID); err != nil {
			return 0, nil, err
		}
	}
	return fee, taxes, nil
}

func defaultTaxes(ctx context.Context, q dbtx, restaurantID string) ([]taxRate, error) {
	rows, err := q.Query(ctx, `SELECT tc.name, tc.rate_bp FROM tax_components tc JOIN tax_groups g ON g.id=tc.group_id WHERE g.restaurant_id=$1 AND g.is_default ORDER BY tc.sort`, restaurantID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (taxRate, error) {
		var t taxRate
		return t, r.Scan(&t.Name, &t.RateBp)
	})
}

// refreshPayment sets what has been paid and the payment state from the payments on record.
func refreshPayment(ctx context.Context, q dbtx, orderID string) error {
	var total, paid int64
	var cur string
	var refunds, methods int
	var method *string
	if err := q.QueryRow(ctx, `SELECT o.total, o.payment_status,
			coalesce((SELECT sum(amount) FROM order_payments WHERE order_id=o.id AND voided_at IS NULL),0),
			(SELECT count(*) FROM order_payments WHERE order_id=o.id AND voided_at IS NULL AND kind='refund'),
			(SELECT count(DISTINCT method) FROM order_payments WHERE order_id=o.id AND voided_at IS NULL AND kind='payment'),
			(SELECT max(method) FROM order_payments WHERE order_id=o.id AND voided_at IS NULL AND kind='payment')
		FROM orders o WHERE o.id::text=$1`, orderID).Scan(&total, &cur, &paid, &refunds, &methods, &method); err != nil {
		return err
	}
	next := "unpaid"
	switch {
	case refunds > 0 && paid < total:
		next = "refunded"
	case total > 0 && paid >= total:
		next = "paid"
	case paid > 0:
		next = "partial"
	case cur == "pending":
		next = "pending"
	}
	if methods > 1 {
		split := "split"
		method = &split
	}
	if _, err := q.Exec(ctx, `UPDATE orders SET paid_amount=$2, payment_status=$3, payment_method=$4, awaiting_payment = CASE WHEN $3='paid' THEN false ELSE awaiting_payment END WHERE id::text=$1`,
		orderID, paid, next, method); err != nil {
		return err
	}
	if next == "paid" && cur != "paid" {
		_, err := assignBill(ctx, q, orderID)
		return err
	}
	return nil
}

// assignBill gives the order its bill number, once. Numbers run without gaps within a financial year.
func assignBill(ctx context.Context, q dbtx, orderID string) (string, error) {
	var rid, tz string
	var existing *string
	if err := q.QueryRow(ctx, `SELECT o.restaurant_id, re.timezone, o.bill_no FROM orders o JOIN restaurants re ON re.id=o.restaurant_id WHERE o.id::text=$1 FOR UPDATE OF o`, orderID).Scan(&rid, &tz, &existing); err != nil {
		return "", err
	}
	if existing != nil {
		return *existing, nil
	}
	bs, err := loadBillingSettings(ctx, q, rid)
	if err != nil {
		return "", err
	}
	// The seller is the branch's own GST registration when it has one, else the restaurant's.
	var branchID, scheme string
	var branchGSTIN, branchPrefix, restGSTIN *string
	if err := q.QueryRow(ctx, `SELECT b.id, b.gstin, b.bill_prefix, re.tax_id, re.gst_scheme FROM orders o JOIN branches b ON b.id=o.branch_id JOIN restaurants re ON re.id=o.restaurant_id WHERE o.id::text=$1`, orderID).
		Scan(&branchID, &branchGSTIN, &branchPrefix, &restGSTIN, &scheme); err != nil {
		return "", err
	}
	fy := billSeries(localNow(tz), bs.FYStartMonth)
	series, prefix, seller := fy, bs.BillPrefix, restGSTIN
	if branchGSTIN != nil {
		// A separate registration keeps its own numbering, from 1 each financial year.
		series, seller = fy+"@"+branchID, branchGSTIN
		if branchPrefix != nil {
			prefix = *branchPrefix
		}
	}
	if EdgeDeviceCode != "" {
		// Billed offline on a Restrodine for Windows computer: its own series, so it never clashes with
		// bills made online or on another computer at the same time.
		series += "@desk:" + EdgeDeviceCode
		prefix += EdgeDeviceCode + "-"
	}
	var n int
	if err := q.QueryRow(ctx, `INSERT INTO bill_counters (restaurant_id, series, n) VALUES ($1,$2,1) ON CONFLICT (restaurant_id, series) DO UPDATE SET n = bill_counters.n + 1 RETURNING n`, rid, series).Scan(&n); err != nil {
		return "", err
	}
	no := fmt.Sprintf("%s%s/%05d", prefix, fy, n)
	_, err = q.Exec(ctx, `UPDATE orders SET bill_no=$2, billed_at=now(), seller_gstin=$3, gst_scheme=$4 WHERE id::text=$1`, orderID, no, seller, scheme)
	return no, err
}

// billSeries names the financial year: "25-26" when it starts in April, "2026" when it starts in January.
func billSeries(now time.Time, startMonth int) string {
	y := now.Year()
	if startMonth <= 1 {
		return fmt.Sprint(y)
	}
	if int(now.Month()) < startMonth {
		y--
	}
	return fmt.Sprintf("%02d-%02d", y%100, (y+1)%100)
}

// ---------------------------------------------------------------- reading a bill

type paymentOut struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	Method     string    `json:"method"`
	Amount     int64     `json:"amount"`
	Tendered   *int64    `json:"tendered"`
	Reference  *string   `json:"reference"`
	Reason     *string   `json:"reason"`
	Voided     bool      `json:"voided"`
	VoidReason *string   `json:"voidReason"`
	By         *string   `json:"by"`
	CreatedAt  time.Time `json:"createdAt"`
}

type billOut struct {
	BillNo         *string      `json:"billNo"`
	BilledAt       *time.Time   `json:"billedAt"`
	Subtotal       int64        `json:"subtotal"`
	DiscountKind   *string      `json:"discountKind"`
	DiscountValue  int64        `json:"discountValue"`
	DiscountAmount int64        `json:"discountAmount"`
	DiscountReason *string      `json:"discountReason"`
	ServiceCharge  int64        `json:"serviceCharge"`
	ServiceBp      int          `json:"serviceBp"`
	DeliveryFee    int64        `json:"deliveryFee"`
	TaxInclusive   bool         `json:"taxInclusive"`
	Taxes          []taxLine    `json:"taxes"`
	TaxTotal       int64        `json:"taxTotal"`
	Rounding       int64        `json:"rounding"`
	Total          int64        `json:"total"`
	Paid           int64        `json:"paid"`
	Balance        int64        `json:"balance"`
	Payments       []paymentOut `json:"payments"`
	Loyalty        *billLoyalty `json:"loyalty"` // set when the guest on the order can pay with points
	CustomerGSTIN  *string      `json:"customerGstin"`
	CustomerCo     *string      `json:"customerCompany"`
	Packaging      int64        `json:"packaging"`
	Complimentary  bool         `json:"complimentary"`
	CompReason     *string      `json:"compReason"`
	Coupon         *string      `json:"coupon"`
	Covers         *int         `json:"covers"`
}

// billLoyalty is what the payment screen needs to offer points: how many the guest has and how many this bill can take now.
type billLoyalty struct {
	Customer   string `json:"customer"`
	Points     int    `json:"points"`
	PointValue int64  `json:"pointValue"`
	MinRedeem  int    `json:"minRedeem"`
	MaxPoints  int    `json:"maxPoints"`
}

func loadBill(ctx context.Context, q dbtx, orderID string) (*billOut, error) {
	b := &billOut{Taxes: []taxLine{}, Payments: []paymentOut{}}
	var rid, typ string
	if err := q.QueryRow(ctx, `SELECT restaurant_id, type, bill_no, billed_at, subtotal, discount_kind, discount_value, discount_amount, discount_reason, service_charge, tax_inclusive, tax_total, rounding, total, paid_amount, delivery_fee, customer_gstin, customer_company,
			packaging, complimentary, comp_reason, (SELECT c.code FROM coupons c WHERE c.id=orders.coupon_id), covers
		FROM orders WHERE id::text=$1`, orderID).Scan(&rid, &typ, &b.BillNo, &b.BilledAt, &b.Subtotal, &b.DiscountKind, &b.DiscountValue, &b.DiscountAmount, &b.DiscountReason,
		&b.ServiceCharge, &b.TaxInclusive, &b.TaxTotal, &b.Rounding, &b.Total, &b.Paid, &b.DeliveryFee, &b.CustomerGSTIN, &b.CustomerCo,
		&b.Packaging, &b.Complimentary, &b.CompReason, &b.Coupon, &b.Covers); err != nil {
		return nil, err
	}
	b.Balance = b.Total - b.Paid
	if b.ServiceCharge > 0 {
		_ = q.QueryRow(ctx, `SELECT service_charge_bp FROM billing_settings WHERE restaurant_id=$1`, rid).Scan(&b.ServiceBp)
	}
	rows, err := q.Query(ctx, `SELECT name, rate_bp, base, amount FROM order_taxes WHERE order_id::text=$1 ORDER BY rate_bp DESC, name`, orderID)
	if err != nil {
		return nil, err
	}
	if b.Taxes, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (taxLine, error) {
		var t taxLine
		return t, r.Scan(&t.Name, &t.RateBp, &t.Base, &t.Amount)
	}); err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `SELECT p.id, p.kind, p.method, p.amount, p.tendered, p.reference, p.reason, p.voided_at IS NOT NULL, p.void_reason, u.name, p.created_at
		FROM order_payments p LEFT JOIN users u ON u.id=p.created_by WHERE p.order_id::text=$1 ORDER BY p.created_at`, orderID)
	if err != nil {
		return nil, err
	}
	b.Payments, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (paymentOut, error) {
		var p paymentOut
		return p, r.Scan(&p.ID, &p.Kind, &p.Method, &p.Amount, &p.Tendered, &p.Reference, &p.Reason, &p.Voided, &p.VoidReason, &p.By, &p.CreatedAt)
	})
	if err != nil {
		return nil, err
	}
	if b.Loyalty, err = billPoints(ctx, q, rid, orderID, b); err != nil {
		return nil, err
	}
	return b, nil
}

// billPoints works out whether the order's guest can pay with points, using the same limits planRedemption enforces.
func billPoints(ctx context.Context, q dbtx, rid, orderID string, b *billOut) (*billLoyalty, error) {
	if b.Balance <= 0 {
		return nil, nil
	}
	var on bool
	if err := q.QueryRow(ctx, `SELECT rd_has_feature($1,'loyalty')`, rid).Scan(&on); err != nil || !on {
		return nil, err
	}
	ls, err := loadLoyalty(ctx, q, rid)
	if err != nil || !ls.Enabled || ls.PointValue <= 0 {
		return nil, err
	}
	var name *string
	var have int
	err = q.QueryRow(ctx, `SELECT c.name, c.points FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id::text=$1 AND c.erased_at IS NULL`, orderID).Scan(&name, &have)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var already int64
	for _, p := range b.Payments {
		if p.Method == "points" && p.Kind == "payment" && !p.Voided {
			already += p.Amount
		}
	}
	room := min(b.Balance, b.Total*int64(ls.MaxRedeemBp)/10000-already)
	most := min(int64(have), max(room, 0)/ls.PointValue)
	out := &billLoyalty{Points: have, PointValue: ls.PointValue, MinRedeem: ls.MinRedeem, MaxPoints: int(most)}
	if name != nil {
		out.Customer = *name
	}
	if out.MaxPoints < ls.MinRedeem {
		out.MaxPoints = 0
	}
	return out, nil
}

// printBill gives the order a bill number if it has none, and returns everything a printed bill shows.
func (s *Server) printBill(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	_, status, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	if status == "cancelled" {
		return Err(409, "cancelled", "A cancelled order has no bill.")
	}
	if _, err := assignBill(ctx, tx, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET bill_prints = bill_prints + 1 WHERE id::text=$1`, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	out, err := s.billDocument(ctx, t.RestaurantID, id)
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "bill.printed", map[string]any{"orderId": id})
	return ok(w, out)
}

func (s *Server) billDocument(ctx context.Context, restaurantID, orderID string) (map[string]any, error) {
	bill, err := loadBill(ctx, s.DB, orderID)
	if err != nil {
		return nil, err
	}
	items, err := s.orderItems(ctx, orderID, false)
	if err != nil {
		return nil, err
	}
	bs, err := loadBillingSettings(ctx, s.DB, restaurantID)
	if err != nil {
		return nil, err
	}
	var o struct {
		Number                          int
		Type, Status                    string
		Table, Customer, Phone, Cashier *string
		Address, Landmark, Driver       *string
		CreatedAt                       time.Time
	}
	var re struct {
		Name                         string
		Address, Phone, TaxID, Email *string
		Branch                       string
		BranchAddress, BranchPhone   *string
		Currency, Country, Timezone  string
	}
	var g struct {
		Legal, BranchLegal, FSSAI, BranchFSSAI, BranchGSTIN, SellerGSTIN, Scheme, CustGSTIN, CustCompany *string
		RestScheme                                                                                       string
		Prints                                                                                           int
	}
	if err := s.DB.QueryRow(ctx, `SELECT re.legal_name, b.legal_name, re.fssai, b.fssai, b.gstin, o.seller_gstin, o.gst_scheme, o.customer_gstin, o.customer_company, re.gst_scheme, o.bill_prints
		FROM orders o JOIN restaurants re ON re.id=o.restaurant_id JOIN branches b ON b.id=o.branch_id WHERE o.id::text=$1`, orderID).
		Scan(&g.Legal, &g.BranchLegal, &g.FSSAI, &g.BranchFSSAI, &g.BranchGSTIN, &g.SellerGSTIN, &g.Scheme, &g.CustGSTIN, &g.CustCompany, &g.RestScheme, &g.Prints); err != nil {
		return nil, err
	}
	if err := s.DB.QueryRow(ctx, `SELECT o.number, o.type, o.status, o.table_name, o.customer_name, o.customer_phone, u.name, o.created_at,
			o.delivery_address, o.delivery_landmark, (SELECT d.name FROM drivers d WHERE d.id=o.driver_id), re.name, re.address, re.phone, re.tax_id, re.email, b.name, b.address, b.phone, re.currency, re.country, re.timezone
		FROM orders o JOIN restaurants re ON re.id=o.restaurant_id JOIN branches b ON b.id=o.branch_id LEFT JOIN users u ON u.id=o.created_by
		WHERE o.id::text=$1`, orderID).Scan(&o.Number, &o.Type, &o.Status, &o.Table, &o.Customer, &o.Phone, &o.Cashier, &o.CreatedAt,
		&o.Address, &o.Landmark, &o.Driver, &re.Name, &re.Address, &re.Phone, &re.TaxID, &re.Email, &re.Branch, &re.BranchAddress, &re.BranchPhone, &re.Currency, &re.Country, &re.Timezone); err != nil {
		return nil, err
	}
	address := re.BranchAddress
	if address == nil {
		address = re.Address
	}
	phone := re.BranchPhone
	if phone == nil {
		phone = re.Phone
	}
	// A numbered bill shows the registration it was issued under; an open one shows today's.
	gstin := g.SellerGSTIN
	if bill.BillNo == nil {
		gstin = re.TaxID
		if g.BranchGSTIN != nil {
			gstin = g.BranchGSTIN
		}
	}
	scheme := g.RestScheme
	if g.Scheme != nil {
		scheme = *g.Scheme
	}
	legal, fssai := g.Legal, g.FSSAI
	if g.BranchGSTIN != nil && g.BranchLegal != nil {
		legal = g.BranchLegal
	}
	if g.BranchFSSAI != nil {
		fssai = g.BranchFSSAI
	}
	stateCode, stateName := stateOf(gstin)
	docType := "BILL"
	if re.Country == "IN" && scheme == "composition" {
		docType = "BILL OF SUPPLY"
	} else if gstin != nil {
		docType = "TAX INVOICE"
	}
	gst := map[string]any{"gstin": gstin, "legalName": legal, "fssai": fssai, "scheme": scheme, "sac": nil, "stateCode": stateCode, "state": stateName,
		"customerGstin": g.CustGSTIN, "customerCompany": g.CustCompany}
	if re.Country == "IN" && gstin != nil && bs.ShowSAC {
		gst["sac"] = restaurantSAC
	}
	if !bs.ShowCashier {
		o.Cashier = nil
	}
	if !bs.ShowGuest && o.Type != "delivery" { // a delivery bill always names who it goes to
		o.Customer, o.Phone = nil, nil
	}
	qrURL, qrLabel := s.billQR(ctx, restaurantID, orderID, bs, o.Status, bill.Balance, re.Name)
	// The bill design: the token (the order number, big) and the optional lines. The restaurant's phone
	// isn't required on a bill, so it can be left off; everything the law asks for stays.
	style := s.loadBillStyle(ctx, restaurantID)
	token := 0
	if tokenFor(style.Token, o.Table != nil) {
		token = o.Number
	}
	if !style.Phone {
		phone = nil
	}
	restaurant := map[string]any{"name": re.Name, "branch": re.Branch, "address": address, "phone": phone, "taxId": gstin, "country": re.Country, "timezone": re.Timezone}
	// logo is the media file name for the thermal printer; the browser bill uses logoUrl. Both empty when the
	// owner turned the logo off for bills or has none.
	logo := ""
	if bs.PrintLogo {
		if l := s.restaurantLogo(ctx, restaurantID); l != nil {
			logo = *l
			restaurant["logoUrl"] = mediaURL(l)
		}
	}
	return map[string]any{
		"docType": docType, "token": token, "style": style, "gst": gst, "printCount": g.Prints, "duplicate": g.Prints > 1, "logo": logo,
		"restaurant": restaurant,
		"order": map[string]any{"number": o.Number, "type": o.Type, "status": o.Status, "table": o.Table, "customerName": o.Customer, "customerPhone": o.Phone, "cashier": o.Cashier, "createdAt": o.CreatedAt,
			"deliveryAddress": o.Address, "deliveryLandmark": o.Landmark, "driver": o.Driver},
		"items": items, "bill": bill, "currency": re.Currency,
		"header": bs.BillHeader, "footer": bs.BillFooter, "payUrl": qrURL, "qrLabel": qrLabel, "taxBase": bs.ShowTaxBase,
	}, nil
}

// ---------------------------------------------------------------- discounts

func (s *Server) setDiscount(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Kind   string `json:"kind"` // "", percent, amount
		Value  int64  `json:"value"`
		Reason string `json:"reason"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	reason := strings.TrimSpace(b.Reason)
	switch b.Kind {
	case "":
	case "percent":
		if b.Value <= 0 || b.Value > 10000 {
			return invalid("value", "Enter a percentage from 0.01 to 100.")
		}
	case "amount":
		if b.Value <= 0 {
			return invalid("value", "Enter an amount.")
		}
	default:
		return invalid("kind", "Choose a percentage or an amount.")
	}
	if b.Kind != "" && reason == "" {
		return invalid("reason", "Say why. Discounts show on the day's report.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	branch, status, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	if !t.Can("orders.cancel") {
		var billed bool
		if err := tx.QueryRow(ctx, `SELECT bill_no IS NOT NULL FROM orders WHERE id::text=$1`, id).Scan(&billed); err != nil {
			return err
		}
		if billed {
			return Err(403, "needs_manager", "The bill is already printed. Ask a manager to change the discount.")
		}
	}
	if status == "completed" || status == "cancelled" {
		return Err(409, "closed", "This order is closed.")
	}
	var paid, subtotal int64
	if err := tx.QueryRow(ctx, `SELECT paid_amount, subtotal FROM orders WHERE id::text=$1`, id).Scan(&paid, &subtotal); err != nil {
		return err
	}
	if paid > 0 {
		return Err(409, "has_payments", "Give discounts before taking payment. Void the payment first to change the bill.")
	}
	if b.Kind == "amount" && b.Value > subtotal {
		return invalid("value", "The discount can't be more than the order.")
	}
	// A role's discount cap: above it, a manager (or the owner) gives the discount.
	if capBp := t.MaxDiscountBp; capBp != nil && !t.IsOwner && b.Kind != "" {
		over := (b.Kind == "percent" && b.Value > int64(*capBp)) || (b.Kind == "amount" && b.Value*10000 > int64(*capBp)*subtotal)
		if over {
			return Err(403, "needs_manager", "Your role can give up to "+formatBp(*capBp)+" off. Ask a manager for a bigger discount.")
		}
	}
	var kind *string
	if b.Kind != "" {
		kind = &b.Kind
	} else {
		b.Value, reason = 0, ""
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET discount_kind=$2, discount_value=$3, discount_reason=$4, discount_by=$5, coupon_id=NULL WHERE id::text=$1`, id, kind, b.Value, nullable(truncate(reason, 200)), u.ID); err != nil {
		return err
	}
	if err := computeTotals(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.discount", map[string]any{"orderId": id, "kind": b.Kind, "value": b.Value, "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return s.respondBill(w, ctx, id)
}

func (s *Server) respondBill(w http.ResponseWriter, ctx context.Context, id string) error {
	bill, err := loadBill(ctx, s.DB, id)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"bill": bill})
}

// ---------------------------------------------------------------- payments and refunds

var payMethods = []string{"cash", "card", "upi", "other"}

// openSession is the branch's open cash register, if there is one.
func openSession(ctx context.Context, q dbtx, branchID string, terminal *string) (*string, error) {
	var id string
	err := q.QueryRow(ctx, `SELECT id FROM register_sessions WHERE branch_id=$1 AND terminal_id IS NOT DISTINCT FROM $2::uuid AND closed_at IS NULL`, branchID, terminal).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &id, nil
}

// needsRegister: cash can only change hands with the drawer open, when the restaurant works that way.
func (s *Server) needsRegister(ctx context.Context, q dbtx, t *Tenant, method string, session *string) error {
	if method != "cash" || session != nil || !t.Has("cash_register") {
		return nil
	}
	bs, err := loadBillingSettings(ctx, q, t.RestaurantID)
	if err != nil {
		return err
	}
	if bs.RequireRegister {
		return Err(409, "register_closed", "Open the cash register before taking cash.")
	}
	return nil
}

type paymentIn struct {
	Method    string `json:"method"`
	Amount    int64  `json:"amount"`   // 0: the whole balance
	Tendered  int64  `json:"tendered"` // cash handed over
	Reference string `json:"reference"`
	Points    int    `json:"points"`     // method points: how many to use
	Terminal  string `json:"terminalId"` // the POS terminal taking it, when there are several
	ClientRef string `json:"clientRef"`  // set by a POS that took the payment offline; a repeat is ignored
}

func (s *Server) takePayment(ctx context.Context, t *Tenant, u *User, id string, in paymentIn) (*billOut, int64, string, error) {
	if !slices.Contains(payMethods, in.Method) && in.Method != "points" {
		return nil, 0, "", invalid("method", "Choose how they paid.")
	}
	if in.Method == "points" && !t.Has("loyalty") {
		return nil, 0, "", Err(403, "feature", "Loyalty points aren't on your plan.")
	}
	in.ClientRef = strings.TrimSpace(in.ClientRef)
	if len(in.ClientRef) > 64 {
		return nil, 0, "", invalid("clientRef", "That reference is too long.")
	}
	if in.ClientRef != "" {
		// Sent again after a dropped connection: the payment is already on record.
		var branch string
		err := s.DB.QueryRow(ctx, `SELECT branch_id FROM order_payments WHERE restaurant_id=$1 AND client_ref=$2 AND order_id::text=$3`, t.RestaurantID, in.ClientRef, id).Scan(&branch)
		if err == nil {
			bill, err := loadBill(ctx, s.DB, id)
			return bill, 0, branch, err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, 0, "", err
		}
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, 0, "", err
	}
	defer tx.Rollback(ctx)
	branch, change, err := s.payOrder(ctx, tx, t, u, id, in)
	if err != nil {
		return nil, 0, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, 0, "", err
	}
	bill, err := loadBill(ctx, s.DB, id)
	return bill, change, branch, err
}

// payOrder records one payment on an order inside the caller's transaction and returns the branch and change due.
func (s *Server) payOrder(ctx context.Context, tx pgx.Tx, t *Tenant, u *User, id string, in paymentIn) (string, int64, error) {
	branch, status, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return "", 0, err
	}
	if status == "cancelled" {
		return "", 0, Err(409, "cancelled", "This order is cancelled.")
	}
	var total, paid int64
	if err := tx.QueryRow(ctx, `SELECT total, paid_amount FROM orders WHERE id::text=$1`, id).Scan(&total, &paid); err != nil {
		return "", 0, err
	}
	balance := total - paid
	if balance <= 0 {
		return "", 0, Err(409, "paid", "This order is already paid.")
	}
	amount := in.Amount
	if amount == 0 {
		amount = balance
	}
	var redeem *redemption
	if in.Method == "points" {
		if redeem, err = planRedemption(ctx, tx, t.RestaurantID, id, in.Points, total, balance); err != nil {
			return "", 0, err
		}
		amount = redeem.amount
	}
	if amount < 0 || amount > balance {
		return "", 0, invalid("amount", "Enter up to the amount still due.")
	}
	var tendered *int64
	var change int64
	if in.Method == "cash" && in.Tendered > 0 {
		if in.Tendered < amount {
			return "", 0, invalid("tendered", "That's less than the amount being paid.")
		}
		tendered = &in.Tendered
		change = in.Tendered - amount
	}
	terminal, err := s.terminalFor(ctx, tx, t, branch, in.Terminal)
	if err != nil {
		return "", 0, err
	}
	session, err := openSession(ctx, tx, branch, terminal)
	if err != nil {
		return "", 0, err
	}
	if err := s.needsRegister(ctx, tx, t, in.Method, session); err != nil {
		return "", 0, err
	}
	var paymentID string
	if err := tx.QueryRow(ctx, `INSERT INTO order_payments (restaurant_id, branch_id, order_id, session_id, kind, method, amount, tendered, reference, created_by, terminal_id, client_ref) VALUES ($1,$2,$3::uuid,$4,'payment',$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
		t.RestaurantID, branch, id, session, in.Method, amount, tendered, nullable(truncate(strings.TrimSpace(in.Reference), 80)), u.ID, terminal, nullable(in.ClientRef)).Scan(&paymentID); err != nil {
		return "", 0, err
	}
	if redeem != nil {
		if err := redeem.book(ctx, tx, t.RestaurantID, id, paymentID, u.ID); err != nil {
			return "", 0, err
		}
	}
	if err := refreshPayment(ctx, tx, id); err != nil {
		return "", 0, err
	}
	return branch, change, nil
}

func (s *Server) addPayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var in paymentIn
	if err := decode(r, &in); err != nil {
		return err
	}
	id := r.PathValue("id")
	bill, change, branch, err := s.takePayment(r.Context(), t, u, id, in)
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "order.payment", map[string]any{"orderId": id, "method": in.Method, "amount": in.Amount})
	s.afterPayment(r.Context(), t.RestaurantID, branch, id, in.Method, bill)
	s.notify(r.Context(), Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"bill": bill, "change": change})
}

// markPaid settles the whole balance in one method. Kept for simple flows; addPayment does splits.
func (s *Server) markPaid(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct{ Method string }
	if err := decode(r, &b); err != nil {
		return err
	}
	id := r.PathValue("id")
	bill, _, branch, err := s.takePayment(r.Context(), t, u, id, paymentIn{Method: b.Method})
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "order.paid", map[string]any{"orderId": id, "method": b.Method})
	s.afterPayment(r.Context(), t.RestaurantID, branch, id, b.Method, bill)
	s.notify(r.Context(), Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return ok(w, map[string]any{"ok": true, "bill": bill})
}

// voidPayment takes back a payment entered by mistake, while its register shift is still open.
func (s *Server) voidPayment(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct{ Reason string }
	if err := decode(r, &b); err != nil {
		return err
	}
	reason := strings.TrimSpace(b.Reason)
	if reason == "" {
		return invalid("reason", "Say why the payment is being voided.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var orderID, method string
	var voided, closedShift, ownRecent bool
	if err := tx.QueryRow(ctx, `SELECT p.order_id, p.method, p.voided_at IS NOT NULL, coalesce(rs.closed_at IS NOT NULL, false), p.created_by IS NOT DISTINCT FROM $3::uuid AND p.created_at > now() - interval '10 minutes'
		FROM order_payments p LEFT JOIN register_sessions rs ON rs.id=p.session_id
		WHERE p.id::text=$1 AND p.restaurant_id=$2`, r.PathValue("id"), t.RestaurantID, u.ID).Scan(&orderID, &method, &voided, &closedShift, &ownRecent); err != nil {
		return notFound("That payment")
	}
	// A cashier may undo their own mistake (wrong method, wrong amount) for ten minutes. Anything else needs a manager,
	// so money taken can't quietly disappear from the drawer.
	if !ownRecent && !t.Can("orders.cancel") {
		return Err(403, "needs_manager", "Ask a manager to void this payment. You can void your own payment within 10 minutes of taking it.")
	}
	branch, status, _, err := s.orderInTenant(ctx, tx, t, orderID, true)
	if err != nil {
		return err
	}
	switch {
	case voided:
		return Err(409, "voided", "This payment is already voided.")
	case status == "completed":
		return Err(409, "closed", "The order is closed. Give a refund instead.")
	case closedShift:
		return Err(409, "shift_closed", "That register shift is closed. Give a refund instead.")
	}
	if _, err := tx.Exec(ctx, `UPDATE order_payments SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id::text=$1`, r.PathValue("id"), u.ID, truncate(reason, 200)); err != nil {
		return err
	}
	if method == "points" {
		if err := returnRedeemed(ctx, tx, r.PathValue("id"), u.ID); err != nil {
			return err
		}
	}
	if err := refreshPayment(ctx, tx, orderID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "payment.voided", map[string]any{"orderId": orderID, "paymentId": r.PathValue("id"), "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: orderID})
	return s.respondBill(w, ctx, orderID)
}

func (s *Server) refund(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Amount int64  `json:"amount"`
		Method string `json:"method"`
		Reason string `json:"reason"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if !t.Can("orders.cancel") {
		return Err(403, "needs_manager", "Ask a manager to give a refund.")
	}
	reason := strings.TrimSpace(b.Reason)
	if !slices.Contains(payMethods, b.Method) && b.Method != "online" {
		return invalid("method", "Choose how the money goes back.")
	}
	terminalIn := r.URL.Query().Get("terminalId")
	if reason == "" {
		return invalid("reason", "Say why. Refunds show on the day's report.")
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
	var paid int64
	if err := tx.QueryRow(ctx, `SELECT paid_amount FROM orders WHERE id::text=$1`, id).Scan(&paid); err != nil {
		return err
	}
	if b.Amount <= 0 || b.Amount > paid {
		return invalid("amount", fmt.Sprintf("Enter an amount up to what was paid (%d).", paid))
	}
	terminal, err := s.terminalFor(ctx, tx, t, branch, terminalIn)
	if err != nil {
		return err
	}
	session, err := openSession(ctx, tx, branch, terminal)
	if err != nil {
		return err
	}
	if err := s.needsRegister(ctx, tx, t, b.Method, session); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_payments (restaurant_id, branch_id, order_id, session_id, kind, method, amount, reason, created_by, terminal_id) VALUES ($1,$2,$3::uuid,$4,'refund',$5,$6,$7,$8,$9)`,
		t.RestaurantID, branch, id, session, b.Method, -b.Amount, truncate(reason, 200), u.ID, terminal); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `SELECT rd_loyalty_refund($1::uuid)`, id); err != nil {
		return err
	}
	if err := refreshPayment(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.refund", map[string]any{"orderId": id, "amount": b.Amount, "method": b.Method, "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return s.respondBill(w, ctx, id)
}

// ---------------------------------------------------------------- guest quote

// itemTaxes is what an item is taxed at now: its group, or the restaurant's default group.
func itemTaxes(ctx context.Context, q dbtx, restaurantID, itemID string) ([]taxRate, error) {
	rows, err := q.Query(ctx, `SELECT tc.name, tc.rate_bp FROM tax_components tc
		WHERE tc.group_id = coalesce((SELECT tax_group_id FROM menu_items WHERE id::text=$2 AND restaurant_id=$1),
			(SELECT id FROM tax_groups WHERE restaurant_id=$1 AND is_default)) ORDER BY tc.sort`, restaurantID, itemID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (taxRate, error) {
		var t taxRate
		return t, r.Scan(&t.Name, &t.RateBp)
	})
}

// guestQuote prices a guest's cart the way the order will be billed, so the amount they pay matches.
func (s *Server) guestQuote(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	scope := r.PathValue("slug")
	if scope == "" {
		scope = "kiosk:" + r.PathValue("token")
	}
	if err := s.guestLimit(r, "quote", scope, 1500, 4000, 10*time.Minute); err != nil {
		return err
	}
	var b struct {
		Table    string     `json:"table"`
		Items    []cartLine `json:"items"`
		Delivery bool       `json:"delivery"`
		EatHere  bool       `json:"eatHere"`
		Coupon   string     `json:"coupon"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var g *guestPlace
	var err error
	if token := r.PathValue("token"); token != "" {
		g, err = s.findKiosk(ctx, token)
	} else {
		g, err = s.findPlace(ctx, r.PathValue("slug"), b.Table)
		if err == nil {
			err = s.atBranch(ctx, g, r.URL.Query().Get("b"))
		}
	}
	if err != nil {
		return err
	}
	lines, _, err := s.priceCart(ctx, g, b.Items)
	if err != nil {
		return err
	}
	bs, err := loadBillingSettings(ctx, s.DB, g.RestaurantID)
	if err != nil {
		return err
	}
	cache := map[string][]taxRate{}
	bl := make([]billLine, 0, len(lines))
	var pack int64
	for _, l := range lines {
		pack += l.Packaging * int64(l.Quantity)
		tx, seen := cache[l.ItemID]
		if !seen {
			if tx, err = itemTaxes(ctx, s.DB, g.RestaurantID, l.ItemID); err != nil {
				return err
			}
			cache[l.ItemID] = tx
		}
		bl = append(bl, billLine{Gross: l.Total, Taxes: tx})
	}
	typ := "takeaway"
	if g.TableID != nil || (g.Kiosk != nil && g.Kiosk.DineIn && b.EatHere) {
		typ = "dine_in"
	} else if b.Delivery && g.Kiosk == nil {
		typ = "delivery"
	}
	serviceBp := 0
	if slices.Contains(bs.ServiceChargeTypes, typ) {
		serviceBp = bs.ServiceChargeBp
	}
	var serviceTaxes []taxRate
	if serviceBp > 0 && bs.ServiceChargeTaxable {
		if serviceTaxes, err = defaultTaxes(ctx, s.DB, g.RestaurantID); err != nil {
			return err
		}
	}
	fee, feeTaxes, err := deliveryFee(ctx, s.DB, g.RestaurantID, typ, bl)
	if err != nil {
		return err
	}
	var packTaxes []taxRate
	if typ == "dine_in" {
		pack = 0
	}
	if pack > 0 {
		if packTaxes, err = defaultTaxes(ctx, s.DB, g.RestaurantID); err != nil {
			return err
		}
	}
	// A coupon the guest typed: its saving, or why it doesn't apply, without failing the quote.
	var off int64
	var coupon map[string]any
	if code := strings.TrimSpace(b.Coupon); code != "" && g.Kiosk == nil {
		var items int64
		for _, l := range bl {
			items += l.Gross
		}
		if _, d, cerr := s.findCoupon(ctx, s.DB, g.RestaurantID, code, items, true); cerr != nil {
			coupon = map[string]any{"ok": false, "message": errMessage(cerr)}
		} else {
			off = d
			coupon = map[string]any{"ok": true, "code": strings.ToUpper(code), "discount": d}
		}
	}
	m := computeBill(bl, "amount", off, serviceBp, serviceTaxes, bs.PricesIncludeTax, bs.RoundTotal, fee, feeTaxes, pack, packTaxes)
	if m.Taxes == nil {
		m.Taxes = []taxLine{}
	}
	return ok(w, map[string]any{"subtotal": m.Subtotal, "discount": m.Discount, "coupon": coupon, "packaging": m.Packaging, "serviceCharge": m.Service, "deliveryFee": m.Delivery, "serviceBp": serviceBp, "taxes": m.Taxes, "taxTotal": m.TaxTotal,
		"taxInclusive": bs.PricesIncludeTax, "rounding": m.Rounding, "total": m.Total})
}

// formatBp writes basis points as a percentage: 1050 → "10.5%".
func formatBp(bp int) string {
	whole, frac := bp/100, bp%100
	if frac == 0 {
		return itoa(whole) + "%"
	}
	if frac%10 == 0 {
		return itoa(whole) + "." + itoa(frac/10) + "%"
	}
	return itoa(whole) + "." + fmt.Sprintf("%02d", frac) + "%"
}
