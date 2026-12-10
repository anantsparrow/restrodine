package api

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

/*
Coupons: a code guests type when ordering from their phone, or staff apply at the POS. A coupon takes a percentage
(with an optional most-it-saves) or a fixed amount off the food, above a minimum order, between two dates, for a number
of uses. It is worked out again whenever the order changes, so the saving always matches the bill.
*/

var couponCodeRe = regexp.MustCompile(`^[A-Z0-9_-]{3,20}$`)

type couponRow struct {
	ID          string    `json:"id"`
	Code        string    `json:"code"`
	Kind        string    `json:"kind"`
	Value       int64     `json:"value"`
	MaxDiscount *int64    `json:"maxDiscount"`
	MinOrder    int64     `json:"minOrder"`
	StartsOn    *string   `json:"startsOn"`
	EndsOn      *string   `json:"endsOn"`
	MaxUses     *int      `json:"maxUses"`
	Guests      bool      `json:"guests"`
	Active      bool      `json:"active"`
	Used        int       `json:"used"`
	CreatedAt   time.Time `json:"createdAt"`
	tz          string
}

const couponCols = `c.id, c.code, c.kind, c.value, c.max_discount, c.min_order, to_char(c.starts_on,'YYYY-MM-DD'), to_char(c.ends_on,'YYYY-MM-DD'), c.max_uses, c.guests, c.active,
	(SELECT count(*) FROM orders o WHERE o.coupon_id=c.id AND o.status <> 'cancelled'), c.created_at, re.timezone`

func scanCoupon(row pgx.Row) (*couponRow, error) {
	var c couponRow
	err := row.Scan(&c.ID, &c.Code, &c.Kind, &c.Value, &c.MaxDiscount, &c.MinOrder, &c.StartsOn, &c.EndsOn, &c.MaxUses, &c.Guests, &c.Active, &c.Used, &c.CreatedAt, &c.tz)
	return &c, err
}

// saving is what the coupon takes off food worth subtotal, ignoring whether it may be used.
func (c *couponRow) saving(subtotal int64) int64 {
	if subtotal < c.MinOrder {
		return 0
	}
	off := c.Value
	if c.Kind == "percent" {
		off = divRound(subtotal*c.Value, 10000)
		if c.MaxDiscount != nil && off > *c.MaxDiscount {
			off = *c.MaxDiscount
		}
	}
	return min(off, subtotal)
}

// usable says why a coupon can't be used now, or nil. alreadyOn: the order already holds it (doesn't count again).
func (c *couponRow) usable(subtotal int64, alreadyOn bool) error {
	today := localNow(c.tz).Format("2006-01-02")
	switch {
	case !c.Active:
		return invalid("coupon", "That coupon isn't active.")
	case c.StartsOn != nil && today < *c.StartsOn:
		return invalid("coupon", "That coupon starts on "+*c.StartsOn+".")
	case c.EndsOn != nil && today > *c.EndsOn:
		return invalid("coupon", "That coupon has expired.")
	case c.MaxUses != nil && !alreadyOn && c.Used >= *c.MaxUses:
		return invalid("coupon", "That coupon has been used up.")
	case subtotal < c.MinOrder:
		return invalid("coupon", "That coupon needs an order of "+formatMinor(c.MinOrder, "")+" or more.")
	}
	return nil
}

// findCoupon checks a typed code and returns its id and saving on food worth subtotal.
// q is the open transaction when there is one: the Android app has a single database session, so a second
// connection would wait on the transaction forever.
func (s *Server) findCoupon(ctx context.Context, q dbtx, restaurantID, code string, subtotal int64, guest bool) (string, int64, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	c, err := scanCoupon(q.QueryRow(ctx, `SELECT `+couponCols+` FROM coupons c JOIN restaurants re ON re.id=c.restaurant_id WHERE c.restaurant_id=$1 AND c.code=$2`, restaurantID, code))
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && guest && !c.Guests) {
		return "", 0, invalid("coupon", "That coupon code isn't valid here.")
	}
	if err != nil {
		return "", 0, err
	}
	if err := c.usable(subtotal, false); err != nil {
		return "", 0, err
	}
	return c.ID, c.saving(subtotal), nil
}

// couponDiscount is a coupon's saving on an order's food now. A coupon that stopped applying (the order dropped below
// the minimum) saves nothing rather than failing the order.
func couponDiscount(ctx context.Context, q dbtx, couponID string, subtotal int64) (int64, error) {
	c, err := scanCoupon(q.QueryRow(ctx, `SELECT `+couponCols+` FROM coupons c JOIN restaurants re ON re.id=c.restaurant_id WHERE c.id::text=$1`, couponID))
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return c.saving(subtotal), nil
}

func errMessage(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Message
	}
	return "That coupon can't be used right now."
}

// ---------------------------------------------------------------- settings

func (s *Server) listCoupons(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rows, err := s.DB.Query(r.Context(), `SELECT `+couponCols+` FROM coupons c JOIN restaurants re ON re.id=c.restaurant_id WHERE c.restaurant_id=$1 ORDER BY c.active DESC, c.created_at DESC`, t.RestaurantID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []*couponRow{}
	for rows.Next() {
		c, err := scanCoupon(rows)
		if err != nil {
			return err
		}
		list = append(list, c)
	}
	return ok(w, map[string]any{"coupons": list})
}

// POST /coupons, PUT /coupons/{id}
func (s *Server) saveCoupon(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b couponRow
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Code = strings.ToUpper(strings.TrimSpace(b.Code))
	empty := func(p *string) *string {
		if p == nil || strings.TrimSpace(*p) == "" {
			return nil
		}
		return p
	}
	b.StartsOn, b.EndsOn = empty(b.StartsOn), empty(b.EndsOn)
	switch {
	case !couponCodeRe.MatchString(b.Code):
		return invalid("code", "Use 3 to 20 letters and numbers, like DIWALI20.")
	case b.Kind != "percent" && b.Kind != "amount":
		return invalid("kind", "Choose a percentage or an amount off.")
	case b.Kind == "percent" && (b.Value < 1 || b.Value > 10000):
		return invalid("value", "Choose a percentage from 0.01 to 100.")
	case b.Kind == "amount" && (b.Value < 1 || b.Value > maxPrice):
		return invalid("value", "Enter the amount off.")
	case b.MaxDiscount != nil && (*b.MaxDiscount < 1 || *b.MaxDiscount > maxPrice):
		return invalid("maxDiscount", "Enter the most it can save, or leave it empty.")
	case b.MinOrder < 0 || b.MinOrder > maxPrice:
		return invalid("minOrder", "Enter a minimum order, or 0.")
	case b.MaxUses != nil && (*b.MaxUses < 1 || *b.MaxUses > 1_000_000):
		return invalid("maxUses", "Enter how many times it can be used, or leave it empty.")
	}
	for _, d := range []*string{b.StartsOn, b.EndsOn} {
		if d != nil {
			if _, err := time.Parse("2006-01-02", *d); err != nil {
				return invalid("endsOn", "Check the dates.")
			}
		}
	}
	if b.StartsOn != nil && b.EndsOn != nil && *b.EndsOn < *b.StartsOn {
		return invalid("endsOn", "The end date is before the start date.")
	}
	if b.Kind == "amount" {
		b.MaxDiscount = nil
	}
	id := r.PathValue("id")
	var err error
	if id == "" {
		err = s.DB.QueryRow(ctx, `INSERT INTO coupons (restaurant_id, code, kind, value, max_discount, min_order, starts_on, ends_on, max_uses, guests, active)
			VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10,$11) RETURNING id`, t.RestaurantID, b.Code, b.Kind, b.Value, b.MaxDiscount, b.MinOrder, b.StartsOn, b.EndsOn, b.MaxUses, b.Guests, b.Active).Scan(&id)
	} else {
		var tag interface{ RowsAffected() int64 }
		tag, err = s.DB.Exec(ctx, `UPDATE coupons SET code=$3, kind=$4, value=$5, max_discount=$6, min_order=$7, starts_on=$8::date, ends_on=$9::date, max_uses=$10, guests=$11, active=$12
			WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, b.Code, b.Kind, b.Value, b.MaxDiscount, b.MinOrder, b.StartsOn, b.EndsOn, b.MaxUses, b.Guests, b.Active)
		if err == nil && tag.RowsAffected() == 0 {
			return notFound("That coupon")
		}
	}
	if isUnique(err) {
		return invalid("code", "You already have a coupon with this code.")
	}
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "coupon.saved", map[string]any{"code": b.Code})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deleteCoupon(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	// A coupon that was used stays, switched off, so past bills still say which coupon they had.
	var used bool
	if err := s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM orders WHERE coupon_id::text=$1)`, r.PathValue("id")).Scan(&used); err != nil {
		return err
	}
	q := `DELETE FROM coupons WHERE id::text=$1 AND restaurant_id=$2`
	if used {
		q = `UPDATE coupons SET active=false WHERE id::text=$1 AND restaurant_id=$2`
	}
	tag, err := s.DB.Exec(r.Context(), q, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That coupon")
	}
	return ok(w, map[string]any{"ok": true, "archived": used})
}

// POST /orders/{id}/coupon {code}: staff apply a coupon; an empty code takes it off. It replaces a manual discount.
func (s *Server) setOrderCoupon(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Code string `json:"code"`
	}
	if err := decode(r, &b); err != nil {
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
		return Err(409, "closed", "This order is closed.")
	}
	var billed bool
	var subtotal int64
	if err := tx.QueryRow(ctx, `SELECT bill_no IS NOT NULL, subtotal FROM orders WHERE id::text=$1`, id).Scan(&billed, &subtotal); err != nil {
		return err
	}
	if billed && !t.Can("orders.cancel") {
		return errNeedsManager
	}
	var couponID *string
	if strings.TrimSpace(b.Code) != "" {
		cid, _, err := s.findCoupon(ctx, tx, t.RestaurantID, b.Code, subtotal, false)
		if err != nil {
			return err
		}
		couponID = &cid
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET coupon_id=$2::uuid, discount_kind=NULL, discount_value=0, discount_reason=CASE WHEN $2::uuid IS NULL THEN NULL ELSE 'Coupon '||$3 END WHERE id::text=$1`,
		id, couponID, strings.ToUpper(strings.TrimSpace(b.Code))); err != nil {
		return err
	}
	if err := computeTotals(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.coupon", map[string]any{"orderId": id, "code": b.Code})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return s.respondBill(w, ctx, id)
}
