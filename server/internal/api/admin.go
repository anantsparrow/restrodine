package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// adminOverview is the platform admin's home: restaurants by status, revenue and recent activity.
func (s *Server) adminOverview(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	byStatus := map[string]int{"trialing": 0, "active": 0, "past_due": 0, "expired": 0, "suspended": 0}
	rows, err := s.DB.Query(ctx, `SELECT status, count(*) FROM restaurants GROUP BY status`)
	if err != nil {
		return err
	}
	total := 0
	for rows.Next() {
		var st string
		var n int
		if err := rows.Scan(&st, &n); err != nil {
			return err
		}
		byStatus[st] = n
		total += n
	}
	rows.Close()

	// Recurring revenue a month, per currency: monthly plans at their price, yearly plans at a twelfth.
	mrr := map[string]int64{}
	rows, err = s.DB.Query(ctx, `
		SELECT p.currency, sum(CASE re.billing_cycle WHEN 'monthly' THEN coalesce(p.price_monthly,0) WHEN 'yearly' THEN coalesce(p.price_yearly,0)/12 ELSE 0 END)
		FROM restaurants re JOIN plans p ON p.id=re.plan_id WHERE re.status IN ('active','past_due') GROUP BY p.currency`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var c string
		var v int64
		if err := rows.Scan(&c, &v); err != nil {
			return err
		}
		mrr[c] = v
	}
	rows.Close()

	revenue := map[string]int64{}
	rows, err = s.DB.Query(ctx, `SELECT currency, sum(amount) FROM payments WHERE status='paid' AND paid_at > now() - interval '30 days' GROUP BY currency`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var c string
		var v int64
		if err := rows.Scan(&c, &v); err != nil {
			return err
		}
		revenue[c] = v
	}
	rows.Close()

	// Sign-ups a day for the last 30 days, zero-filled.
	signups := []map[string]any{}
	rows, err = s.DB.Query(ctx, `
		SELECT d::date, (SELECT count(*) FROM restaurants WHERE created_at::date = d::date)
		FROM generate_series(current_date - 29, current_date, interval '1 day') d ORDER BY d`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var d time.Time
		var n int
		if err := rows.Scan(&d, &n); err != nil {
			return err
		}
		signups = append(signups, map[string]any{"date": d.Format("2006-01-02"), "count": n})
	}
	rows.Close()

	recent, err := s.adminRestaurantRows(r, "", nil, 8, 0)
	if err != nil {
		return err
	}
	payments, err := s.listPayments(ctx, `WHERE p.status='paid'`)
	if err != nil {
		return err
	}
	if len(payments) > 8 {
		payments = payments[:8]
	}
	return ok(w, map[string]any{"total": total, "byStatus": byStatus, "mrr": mrr, "revenue30d": revenue, "signups": signups, "recentRestaurants": recent, "recentPayments": payments})
}

type adminRestaurant struct {
	ID               string     `json:"id"`
	Name             string     `json:"name"`
	Slug             string     `json:"slug"`
	OwnerName        string     `json:"ownerName"`
	OwnerEmail       string     `json:"ownerEmail"`
	Plan             string     `json:"plan"`
	PlanID           string     `json:"planId"`
	Status           string     `json:"status"`
	BillingCycle     *string    `json:"billingCycle"`
	TrialEndsAt      *time.Time `json:"trialEndsAt"`
	CurrentPeriodEnd *time.Time `json:"currentPeriodEnd"`
	Country          string     `json:"country"`
	Currency         string     `json:"currency"`
	CreatedAt        time.Time  `json:"createdAt"`
}

func (s *Server) adminRestaurantRows(r *http.Request, where string, args []any, limit, offset int) ([]adminRestaurant, error) {
	args = append(args, limit, offset)
	n := len(args)
	rows, err := s.DB.Query(r.Context(), `
		SELECT re.id, re.name, re.slug, u.name, u.email, p.name, p.id, re.status, re.billing_cycle, re.trial_ends_at, re.current_period_end, re.country, re.currency, re.created_at
		FROM restaurants re JOIN users u ON u.id=re.owner_id JOIN plans p ON p.id=re.plan_id `+where+`
		ORDER BY re.created_at DESC LIMIT $`+strconv.Itoa(n-1)+` OFFSET $`+strconv.Itoa(n), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []adminRestaurant{}
	for rows.Next() {
		var a adminRestaurant
		if err := rows.Scan(&a.ID, &a.Name, &a.Slug, &a.OwnerName, &a.OwnerEmail, &a.Plan, &a.PlanID, &a.Status, &a.BillingCycle, &a.TrialEndsAt, &a.CurrentPeriodEnd, &a.Country, &a.Currency, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Server) adminListRestaurants(w http.ResponseWriter, r *http.Request) error {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	status := r.URL.Query().Get("status")
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	conds, args := []string{}, []any{}
	if q != "" {
		args = append(args, "%"+strings.NewReplacer("%", `\%`, "_", `\_`).Replace(q)+"%")
		conds = append(conds, "(re.name ILIKE $1 OR u.email ILIKE $1 OR re.slug ILIKE $1)")
	}
	if status != "" {
		args = append(args, status)
		conds = append(conds, "re.status = $"+strconv.Itoa(len(args)))
	}
	where := ""
	if len(conds) > 0 {
		where = "WHERE " + strings.Join(conds, " AND ")
	}
	const per = 50
	list, err := s.adminRestaurantRows(r, where, args, per+1, (page-1)*per)
	if err != nil {
		return err
	}
	more := len(list) > per
	if more {
		list = list[:per]
	}
	return ok(w, map[string]any{"restaurants": list, "page": page, "hasMore": more})
}

func (s *Server) adminGetRestaurant(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	list, err := s.adminRestaurantRows(r, "WHERE re.id::text=$1", []any{id}, 1, 0)
	if err != nil {
		return err
	}
	if len(list) == 0 {
		return notFound("That restaurant")
	}
	var email, phone, address, taxID, reason *string
	var onboarded *time.Time
	_ = s.DB.QueryRow(ctx, `SELECT email, phone, address, tax_id, suspended_reason, onboarded_at FROM restaurants WHERE id::text=$1`, id).Scan(&email, &phone, &address, &taxID, &reason, &onboarded)
	usage, err := s.usage(ctx, list[0].ID)
	if err != nil {
		return err
	}
	var menuItems int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM menu_items WHERE restaurant_id::text=$1`, id).Scan(&menuItems)
	usage["menuItems"] = menuItems
	payments, err := s.listPayments(ctx, `WHERE p.restaurant_id::text=$1`, id)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT a.action, a.detail, a.ip, a.created_at, u.email FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.restaurant_id::text=$1 ORDER BY a.created_at DESC LIMIT 50`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	activity := []map[string]any{}
	for rows.Next() {
		var action string
		var detail []byte
		var ip, who *string
		var at time.Time
		if err := rows.Scan(&action, &detail, &ip, &at, &who); err != nil {
			return err
		}
		activity = append(activity, map[string]any{"action": action, "detail": json.RawMessage(detail), "ip": ip, "at": at, "by": who})
	}
	return ok(w, map[string]any{"restaurant": list[0], "contact": map[string]any{"email": email, "phone": phone, "address": address, "taxId": taxID}, "suspendedReason": reason, "onboarded": onboarded != nil, "usage": usage, "payments": payments, "activity": activity})
}

// adminUpdateRestaurant lets the platform admin move a restaurant to a plan, extend a trial or period, or suspend it.
func (s *Server) adminUpdateRestaurant(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		PlanID           *string `json:"planId"`
		Status           *string `json:"status"`
		BillingCycle     *string `json:"billingCycle"`
		TrialEndsAt      *string `json:"trialEndsAt"`
		CurrentPeriodEnd *string `json:"currentPeriodEnd"`
		SuspendedReason  *string `json:"suspendedReason"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var cur struct {
		plan, status string
		cycle        *string
		trial, end   *time.Time
	}
	if err := s.DB.QueryRow(ctx, `SELECT plan_id, status, billing_cycle, trial_ends_at, current_period_end FROM restaurants WHERE id::text=$1`, id).Scan(&cur.plan, &cur.status, &cur.cycle, &cur.trial, &cur.end); err != nil {
		return err
	}
	if b.PlanID != nil && *b.PlanID != cur.plan {
		p, err := s.getPlan(ctx, *b.PlanID)
		if err != nil {
			return err
		}
		if err := s.fits(ctx, id, p); err != nil {
			return err
		}
		cur.plan = p.ID
	}
	if b.Status != nil {
		switch *b.Status {
		case "trialing", "active", "past_due", "expired", "suspended":
			cur.status = *b.Status
		default:
			return invalid("status", "Unknown status.")
		}
	}
	if b.BillingCycle != nil {
		switch *b.BillingCycle {
		case "monthly", "yearly":
			cur.cycle = b.BillingCycle
		case "":
			cur.cycle = nil
		default:
			return invalid("billingCycle", "Unknown billing cycle.")
		}
	}
	parse := func(field string, v *string, dst **time.Time) error {
		if v == nil {
			return nil
		}
		if *v == "" {
			*dst = nil
			return nil
		}
		t, err := time.Parse(time.RFC3339, *v)
		if err != nil {
			if t, err = time.Parse("2006-01-02", *v); err != nil {
				return invalid(field, "Enter a date.")
			}
			t = t.Add(24*time.Hour - time.Second) // the end of that day
		}
		*dst = &t
		return nil
	}
	if err := parse("trialEndsAt", b.TrialEndsAt, &cur.trial); err != nil {
		return err
	}
	if err := parse("currentPeriodEnd", b.CurrentPeriodEnd, &cur.end); err != nil {
		return err
	}
	if cur.status == "suspended" && trim(b.SuspendedReason) == "" {
		return invalid("suspendedReason", "Say why, so the restaurant knows what to fix.")
	}
	reason := nullable(trim(b.SuspendedReason))
	if cur.status != "suspended" {
		reason = nil
	}
	if _, err := s.DB.Exec(ctx, `UPDATE restaurants SET plan_id=$2, status=$3, billing_cycle=$4, trial_ends_at=$5, current_period_end=$6, suspended_reason=$7 WHERE id::text=$1`,
		id, cur.plan, cur.status, cur.cycle, cur.trial, cur.end, reason); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &id, &u.ID, clientIP(r), "admin.restaurant_updated", map[string]any{"planId": cur.plan, "status": cur.status, "reason": reason})
	return ok(w, map[string]any{"ok": true})
}

// adminRecordPayment records money received outside the gateways (bank transfer, cash) and applies it.
func (s *Server) adminRecordPayment(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		PlanID string `json:"planId"`
		Cycle  string `json:"cycle"`
		Amount *int64 `json:"amount"`
		Note   string `json:"note"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	p, err := s.getPlan(ctx, b.PlanID)
	if err != nil {
		return err
	}
	if b.Cycle != "monthly" && b.Cycle != "yearly" {
		return invalid("cycle", "Choose a billing cycle.")
	}
	amount := p.Price(b.Cycle)
	if b.Amount != nil {
		amount = b.Amount
	}
	if amount == nil || *amount < 0 {
		return invalid("amount", "Enter the amount received.")
	}
	if strings.TrimSpace(b.Note) == "" {
		return invalid("note", "Add a note, such as the bank reference.")
	}
	if err := s.fits(ctx, id, p); err != nil {
		return err
	}
	u := userOf(r)
	// The plan price gets GST on top; an amount the admin typed is what arrived, GST included.
	var tax planTax
	if b.Amount != nil {
		tax, err = s.taxFromTotal(ctx, id, *amount)
	} else {
		tax, err = s.taxOn(ctx, id, *amount)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That restaurant")
	}
	if err != nil {
		return err
	}
	note := truncate(strings.TrimSpace(b.Note), 300)
	var paymentID string
	err = s.DB.QueryRow(ctx, insertPaymentSQL, paymentArgs(id, p.ID, b.Cycle, p.Currency, "manual", u.ID, &note, tax)...).Scan(&paymentID)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That restaurant")
	}
	if err != nil {
		return err
	}
	if err := s.settle(ctx, paymentID, "manual"); err != nil {
		return err
	}
	s.audit(ctx, &id, &u.ID, clientIP(r), "admin.payment_recorded", map[string]any{"paymentId": paymentID, "amount": *amount})
	return ok(w, map[string]any{"id": paymentID})
}

func (s *Server) adminListPayments(w http.ResponseWriter, r *http.Request) error {
	status := r.URL.Query().Get("status")
	var list []paymentRow
	var err error
	if status != "" {
		list, err = s.listPayments(r.Context(), `WHERE p.status=$1`, status)
	} else {
		list, err = s.listPayments(r.Context(), ``)
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"payments": list})
}
