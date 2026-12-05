package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Loyalty: guests with a phone number earn points on what they pay, and spend them as a payment.
// Earning happens in the database when an order completes (rd_loyalty_earn), so every way an
// order can finish counts once; refunds take back what that money earned (rd_loyalty_refund).

type loyaltySettings struct {
	Enabled     bool  `json:"enabled"`
	EarnSpend   int64 `json:"earnSpend"`
	EarnPoints  int   `json:"earnPoints"`
	PointValue  int64 `json:"pointValue"`
	MinRedeem   int   `json:"minRedeem"`
	MaxRedeemBp int   `json:"maxRedeemBp"`
}

func loadLoyalty(ctx context.Context, q dbtx, rid string) (loyaltySettings, error) {
	ls := loyaltySettings{EarnSpend: 10000, EarnPoints: 1, PointValue: 100, MinRedeem: 50, MaxRedeemBp: 5000}
	err := q.QueryRow(ctx, `SELECT enabled, earn_spend, earn_points, point_value, min_redeem, max_redeem_bp FROM loyalty_settings WHERE restaurant_id=$1`, rid).
		Scan(&ls.Enabled, &ls.EarnSpend, &ls.EarnPoints, &ls.PointValue, &ls.MinRedeem, &ls.MaxRedeemBp)
	if errors.Is(err, pgx.ErrNoRows) {
		return ls, nil
	}
	return ls, err
}

func (s *Server) getLoyalty(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	ls, err := loadLoyalty(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	var members, outstanding int
	var earned, redeemed int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE points > 0), coalesce(sum(points),0) FROM customers WHERE restaurant_id=$1 AND erased_at IS NULL`, t.RestaurantID).Scan(&members, &outstanding); err != nil {
		return err
	}
	if err := s.DB.QueryRow(ctx, `SELECT coalesce(sum(points) FILTER (WHERE kind='earn'),0), coalesce(-sum(points) FILTER (WHERE kind='redeem'),0) FROM loyalty_ledger
		WHERE restaurant_id=$1 AND created_at > now() - interval '30 days'`, t.RestaurantID).Scan(&earned, &redeemed); err != nil {
		return err
	}
	type topOut struct {
		ID     string  `json:"id"`
		Name   *string `json:"name"`
		Phone  *string `json:"phone"`
		Points int     `json:"points"`
	}
	rows, err := s.DB.Query(ctx, `SELECT id, name, phone, points FROM customers WHERE restaurant_id=$1 AND erased_at IS NULL AND points > 0 ORDER BY points DESC, name LIMIT 10`, t.RestaurantID)
	if err != nil {
		return err
	}
	top, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (topOut, error) {
		var x topOut
		return x, r.Scan(&x.ID, &x.Name, &x.Phone, &x.Points)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"settings": ls, "top": top, "stats": map[string]any{"members": members, "outstanding": outstanding, "liability": int64(outstanding) * ls.PointValue, "earned30": earned, "redeemed30": redeemed}})
}

func (s *Server) putLoyalty(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b loyaltySettings
	if err := decode(r, &b); err != nil {
		return err
	}
	switch {
	case b.EarnSpend <= 0 || b.EarnSpend > 1e10:
		return invalid("earnSpend", "Enter how much a guest spends to earn points.")
	case b.EarnPoints < 1 || b.EarnPoints > 10000:
		return invalid("earnPoints", "Enter between 1 and 10,000 points.")
	case b.PointValue <= 0 || b.PointValue > 1e8:
		return invalid("pointValue", "Enter what one point is worth.")
	case b.MinRedeem < 1 || b.MinRedeem > 1e6:
		return invalid("minRedeem", "Enter 1 or more.")
	case b.MaxRedeemBp < 100 || b.MaxRedeemBp > 10000:
		return invalid("maxRedeemBp", "Enter between 1% and 100%.")
	}
	// Earning back more than a point is worth turns every bill into a discount larger than intended.
	if b.EarnPoints > 0 && int64(b.EarnPoints)*b.PointValue*2 > b.EarnSpend {
		return invalid("pointValue", "With these numbers guests get more than half their spend back. Lower the point value or the points earned.")
	}
	_, err := s.DB.Exec(r.Context(), `INSERT INTO loyalty_settings (restaurant_id, enabled, earn_spend, earn_points, point_value, min_redeem, max_redeem_bp, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT (restaurant_id) DO UPDATE SET enabled=$2, earn_spend=$3, earn_points=$4, point_value=$5, min_redeem=$6, max_redeem_bp=$7, updated_at=now()`,
		t.RestaurantID, b.Enabled, b.EarnSpend, b.EarnPoints, b.PointValue, b.MinRedeem, b.MaxRedeemBp)
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "loyalty.settings", map[string]any{"enabled": b.Enabled, "earnSpend": b.EarnSpend, "earnPoints": b.EarnPoints, "pointValue": b.PointValue})
	return ok(w, map[string]any{"ok": true})
}

type ledgerOut struct {
	ID          int64     `json:"id"`
	Kind        string    `json:"kind"`
	Points      int       `json:"points"`
	Note        *string   `json:"note"`
	OrderID     *string   `json:"orderId"`
	OrderNumber *int      `json:"orderNumber"`
	By          *string   `json:"by"`
	At          time.Time `json:"at"`
}

func (s *Server) customerPoints(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var points int
	if err := s.DB.QueryRow(ctx, `SELECT points FROM customers WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&points); err != nil {
		return notFound("That customer")
	}
	rows, err := s.DB.Query(ctx, `SELECT l.id, l.kind, l.points, l.note, l.order_id, o.number, u.name, l.created_at FROM loyalty_ledger l
		LEFT JOIN orders o ON o.id=l.order_id LEFT JOIN users u ON u.id=l.created_by WHERE l.customer_id::text=$1 ORDER BY l.created_at DESC, l.id DESC LIMIT 100`, r.PathValue("id"))
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ledgerOut, error) {
		var l ledgerOut
		err := r.Scan(&l.ID, &l.Kind, &l.Points, &l.Note, &l.OrderID, &l.OrderNumber, &l.By, &l.At)
		return l, err
	})
	if err != nil {
		return err
	}
	ls, err := loadLoyalty(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"points": points, "value": int64(points) * ls.PointValue, "ledger": list})
}

// adjustPoints adds or takes away points by hand, with a reason, e.g. a goodwill gesture.
func (s *Server) adjustPoints(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Points int    `json:"points"`
		Note   string `json:"note"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	note := strings.TrimSpace(b.Note)
	if b.Points == 0 || b.Points > 100000 || b.Points < -100000 {
		return invalid("points", "Enter the points to add, or a minus number to take away.")
	}
	if note == "" {
		return invalid("note", "Say why. It shows in the customer's history.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var cur int
	var erased bool
	if err := tx.QueryRow(ctx, `SELECT points, erased_at IS NOT NULL FROM customers WHERE id::text=$1 AND restaurant_id=$2 FOR UPDATE`, r.PathValue("id"), t.RestaurantID).Scan(&cur, &erased); err != nil {
		return notFound("That customer")
	}
	if erased {
		return Err(409, "erased", "This customer's data was erased.")
	}
	if cur+b.Points < 0 {
		return invalid("points", fmt.Sprintf("They only have %d points.", cur))
	}
	if _, err := tx.Exec(ctx, `INSERT INTO loyalty_ledger (restaurant_id, customer_id, kind, points, note, created_by) VALUES ($1,$2::uuid,'adjust',$3,$4,$5)`,
		t.RestaurantID, r.PathValue("id"), b.Points, truncate(note, 200), u.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE customers SET points = points + $2 WHERE id::text=$1`, r.PathValue("id"), b.Points); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "loyalty.adjust", map[string]any{"customerId": r.PathValue("id"), "points": b.Points, "note": note})
	return ok(w, map[string]any{"points": cur + b.Points})
}

// redemption is a points payment checked and priced, waiting for its payment row.
type redemption struct {
	customer string
	points   int
	amount   int64
}

// planRedemption checks a guest can spend these points on this order now. The customer row is locked
// until the transaction ends, so two tills can't spend the same points.
func planRedemption(ctx context.Context, q dbtx, rid, orderID string, points int, total, balance int64) (*redemption, error) {
	ls, err := loadLoyalty(ctx, q, rid)
	if err != nil {
		return nil, err
	}
	if !ls.Enabled {
		return nil, Err(409, "loyalty_off", "Loyalty points are switched off. Turn them on under Loyalty.")
	}
	var customer *string
	if err := q.QueryRow(ctx, `SELECT customer_id FROM orders WHERE id::text=$1`, orderID).Scan(&customer); err != nil {
		return nil, err
	}
	if customer == nil {
		return nil, invalid("points", "Add the guest to the order first, so their points can be used.")
	}
	var have int
	if err := q.QueryRow(ctx, `SELECT points FROM customers WHERE id=$1 FOR UPDATE`, *customer).Scan(&have); err != nil {
		return nil, err
	}
	if points <= 0 {
		return nil, invalid("points", "Enter how many points to use.")
	}
	if points > have {
		return nil, invalid("points", fmt.Sprintf("They have %d points.", have))
	}
	if points < ls.MinRedeem {
		return nil, invalid("points", fmt.Sprintf("Use at least %d points at a time.", ls.MinRedeem))
	}
	var already int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(amount),0) FROM order_payments WHERE order_id::text=$1 AND method='points' AND voided_at IS NULL`, orderID).Scan(&already); err != nil {
		return nil, err
	}
	capAmount := total*int64(ls.MaxRedeemBp)/10000 - already
	amount := int64(points) * ls.PointValue
	if amount > balance {
		return nil, invalid("points", fmt.Sprintf("That's more than is due. Use up to %d points.", balance/ls.PointValue))
	}
	if amount > capAmount {
		if capAmount < ls.PointValue {
			return nil, invalid("points", "This bill has already had all the points it can take.")
		}
		return nil, invalid("points", fmt.Sprintf("Points can pay up to %d%% of a bill. Use up to %d points.", ls.MaxRedeemBp/100, capAmount/ls.PointValue))
	}
	return &redemption{customer: *customer, points: points, amount: amount}, nil
}

func (rd *redemption) book(ctx context.Context, q dbtx, rid, orderID, paymentID, userID string) error {
	if _, err := q.Exec(ctx, `INSERT INTO loyalty_ledger (restaurant_id, customer_id, order_id, payment_id, kind, points, created_by) VALUES ($1,$2,$3::uuid,$4::uuid,'redeem',$5,$6)`,
		rid, rd.customer, orderID, paymentID, -rd.points, userID); err != nil {
		return err
	}
	_, err := q.Exec(ctx, `UPDATE customers SET points = points - $2 WHERE id=$1`, rd.customer, rd.points)
	return err
}

// returnRedeemed gives back the points of a voided points payment.
func returnRedeemed(ctx context.Context, q dbtx, paymentID, userID string) error {
	var rid, customer string
	var points int
	err := q.QueryRow(ctx, `SELECT restaurant_id, customer_id, -points FROM loyalty_ledger WHERE payment_id::text=$1 AND kind='redeem'`, paymentID).Scan(&rid, &customer, &points)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := q.Exec(ctx, `INSERT INTO loyalty_ledger (restaurant_id, customer_id, order_id, payment_id, kind, points, note, created_by)
		SELECT restaurant_id, customer_id, order_id, payment_id, 'reverse', $2, 'Payment voided', $3 FROM loyalty_ledger WHERE payment_id::text=$1 AND kind='redeem'`, paymentID, points, userID); err != nil {
		return err
	}
	_, err = q.Exec(ctx, `UPDATE customers SET points = points + $2 WHERE id=$1`, customer, points)
	return err
}
