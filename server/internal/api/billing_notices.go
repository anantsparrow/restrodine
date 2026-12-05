package api

import (
	"context"
	"fmt"
	"log"
	"time"
)

// billingNotices emails the restaurant owner about the plan: before it renews, when the trial is ending,
// when a period runs out, the day before the account locks, and when it locks. billing_notices makes sure
// each one goes out once per period.
func (s *Server) billingNotices(ctx context.Context) {
	st, err := s.loadSettings(ctx)
	if err != nil {
		return
	}
	grace := time.Duration(st.GraceDays) * 24 * time.Hour
	rows, err := s.DB.Query(ctx, `
		SELECT re.id, re.name, re.status, re.trial_ends_at, re.current_period_end, re.timezone, u.name, u.email, re.email, p.name,
		       coalesce(CASE WHEN re.billing_cycle='yearly' THEN p.price_yearly ELSE p.price_monthly END, 0), p.currency
		FROM restaurants re JOIN users u ON u.id=re.owner_id JOIN plans p ON p.id=re.plan_id
		WHERE (re.status='trialing' AND re.trial_ends_at < now() + interval '3 days')
		   OR (re.status='active' AND re.current_period_end < now() + interval '7 days')
		   OR re.status IN ('past_due','expired')`)
	if err != nil {
		log.Printf("billing notices: %v", err)
		return
	}
	type rec struct {
		id, name, status, tz, owner, ownerEmail, plan, currency string
		trialEnd, periodEnd                                     *time.Time
		restEmail                                               *string
		price                                                   int64
	}
	var list []rec
	for rows.Next() {
		var r rec
		if rows.Scan(&r.id, &r.name, &r.status, &r.trialEnd, &r.periodEnd, &r.tz, &r.owner, &r.ownerEmail, &r.restEmail, &r.plan, &r.price, &r.currency) == nil {
			list = append(list, r)
		}
	}
	rows.Close()
	now := time.Now()
	link := s.Cfg.WebURL + "/app/billing"
	for _, r := range list {
		loc, err := time.LoadLocation(r.tz)
		if err != nil {
			loc = time.UTC
		}
		day := func(t time.Time) string { return t.In(loc).Format("2 Jan 2006") }
		amount := ""
		if r.price > 0 {
			due := r.price
			if t, err := s.taxOn(ctx, r.id, r.price); err == nil {
				due = t.Total()
			}
			amount = " (" + formatMoney(due, r.currency) + ")"
			if due != r.price {
				amount = " (" + formatMoney(due, r.currency) + " with GST)"
			}
		}
		var kind, subject, body string
		var ref time.Time
		switch {
		case r.status == "trialing" && r.trialEnd != nil:
			ref = *r.trialEnd
			kind = "trial_ending"
			subject = "Your Restrodine trial ends on " + day(ref)
			body = fmt.Sprintf("Your free trial for %s ends on %s. Choose a plan before then to keep taking orders without a break:\n%s\n", r.name, day(ref), link)
		case r.status == "active" && r.periodEnd != nil && r.price > 0:
			ref = *r.periodEnd
			kind = "renew_7"
			if ref.Sub(now) < 24*time.Hour {
				kind = "renew_1"
			}
			subject = "Your Restrodine plan runs out on " + day(ref)
			body = fmt.Sprintf("The %s plan%s for %s is paid until %s. Renew to keep it running:\n%s\n\nRenewing early adds the new period after the current one, so you lose nothing.\n", r.plan, amount, r.name, day(ref), link)
		case r.status == "past_due" && r.periodEnd != nil:
			ref = *r.periodEnd
			lock := ref.Add(grace)
			kind = "past_due"
			if lock.Sub(now) < 24*time.Hour {
				kind = "locks_tomorrow"
			}
			subject = "Payment due: " + r.name + " locks on " + day(lock)
			body = fmt.Sprintf("The %s plan for %s ran out on %s. Everything keeps working until %s; after that the account is locked until it's paid.\n\nPay now%s:\n%s\n", r.plan, r.name, day(ref), day(lock), amount, link)
		case r.status == "expired":
			ref = now
			if r.periodEnd != nil {
				ref = *r.periodEnd
			} else if r.trialEnd != nil {
				ref = *r.trialEnd
			}
			kind = "locked"
			subject = r.name + " is locked until the plan is paid"
			body = fmt.Sprintf("%s's Restrodine account is locked because the plan wasn't renewed. Your menu, orders and data are safe. Pay to unlock it straight away:\n%s\n", r.name, link)
		default:
			continue
		}
		tag, err := s.DB.Exec(ctx, `INSERT INTO billing_notices (restaurant_id, kind, ref) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, r.id, kind, ref.UTC().Format(time.RFC3339))
		if err != nil || tag.RowsAffected() == 0 {
			continue
		}
		s.mailBilling(r.ownerEmail, r.restEmail, r.owner, subject, body)
		s.audit(ctx, &r.id, nil, "", "billing.notice", map[string]any{"kind": kind})
	}
}

// mailBilling sends to the owner, and to the restaurant's own email when it is a different address.
func (s *Server) mailBilling(ownerEmail string, restEmail *string, name, subject, body string) {
	text := "Hi " + name + ",\n\n" + body + "\n- Restrodine\n"
	if err := s.Mail.Send(ownerEmail, subject, text); err != nil {
		log.Printf("billing mail to owner: %v", err)
	}
	if restEmail != nil && *restEmail != "" && *restEmail != ownerEmail {
		_ = s.Mail.Send(*restEmail, subject, text)
	}
}

// receiptMail tells the owner a plan payment went through.
func (s *Server) receiptMail(ctx context.Context, paymentID string) {
	var restaurantID, name, owner, ownerEmail, plan, cycle, currency, invoice string
	var restEmail *string
	var amount int64
	var end time.Time
	var tz string
	err := s.DB.QueryRow(ctx, `SELECT re.id, re.name, u.name, u.email, re.email, p.name, pay.cycle, pay.amount, pay.currency, coalesce(pay.invoice_no,''), pay.period_end, re.timezone
		FROM payments pay JOIN restaurants re ON re.id=pay.restaurant_id JOIN users u ON u.id=re.owner_id JOIN plans p ON p.id=pay.plan_id
		WHERE pay.id::text=$1 AND pay.status='paid' AND pay.amount > 0`, paymentID).Scan(&restaurantID, &name, &owner, &ownerEmail, &restEmail, &plan, &cycle, &amount, &currency, &invoice, &end, &tz)
	if err != nil {
		return
	}
	tag, err := s.DB.Exec(ctx, `INSERT INTO billing_notices (restaurant_id, kind, ref) VALUES ($1,'receipt',$2) ON CONFLICT DO NOTHING`, restaurantID, paymentID)
	if err != nil || tag.RowsAffected() == 0 {
		return
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	gst := ""
	var tax int64
	_ = s.DB.QueryRow(ctx, `SELECT tax FROM payments WHERE id::text=$1`, paymentID).Scan(&tax)
	if tax > 0 {
		gst = " including " + formatMoney(tax, currency) + " GST"
	}
	body := fmt.Sprintf("We received %s%s for the %s plan (%s) for %s. It's paid until %s.\n\nInvoice %s: %s/app/billing/invoices/%s\n",
		formatMoney(amount, currency), gst, plan, cycle, name, end.In(loc).Format("2 Jan 2006"), invoice, s.Cfg.WebURL, paymentID)
	s.mailBilling(ownerEmail, restEmail, owner, "Payment received: invoice "+invoice, body)
}

// reconcilePayU settles PayU payments whose return and webhook never reached us (tab closed, webhook
// pointed elsewhere). Every 5 minutes; payments still unpaid after 3 days are closed.
var lastPayUReconcile time.Time

func (s *Server) reconcilePayU(ctx context.Context) {
	if s.PayU == nil || time.Since(lastPayUReconcile) < 5*time.Minute {
		return
	}
	lastPayUReconcile = time.Now()
	rows, err := s.DB.Query(ctx, `SELECT id::text FROM payments WHERE gateway='payu' AND status='pending' AND gateway_ref IS NOT NULL
		AND created_at < now() - interval '3 minutes' AND created_at > now() - interval '3 days' ORDER BY created_at LIMIT 50`)
	if err != nil {
		log.Printf("payu reconcile: %v", err)
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	for _, id := range ids {
		if st, err := s.settlePayU(ctx, id); err != nil {
			log.Printf("payu reconcile %s: %v", id, err)
		} else if st == "paid" {
			log.Printf("payu reconcile: payment %s settled", id)
		}
	}
	_, _ = s.DB.Exec(ctx, `UPDATE payments SET status='canceled', note=coalesce(note,'Never completed at PayU') WHERE gateway='payu' AND status='pending' AND created_at < now() - interval '3 days'`)
}

// formatMoney writes a plan price for an email: "₹3,999.00" or "USD 49.00".
func formatMoney(minor int64, currency string) string {
	if currency == "INR" {
		return inr(minor)
	}
	return currency + " " + money2(minor)
}
