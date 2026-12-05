package api

import (
	"context"
	"log"
	"time"
)

// RunLifecycle moves restaurants through their subscription states once a minute:
// a finished trial expires, a lapsed paid period becomes past due, and past due expires after the grace days.
func (s *Server) RunLifecycle(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		s.lifecycleOnce(ctx)
		s.billingNotices(ctx)
		s.reconcilePayU(ctx)
		s.reconcileDevicePayments(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Server) lifecycleOnce(ctx context.Context) {
	st, err := s.loadSettings(ctx)
	if err != nil {
		log.Printf("lifecycle: %v", err)
		return
	}
	steps := []struct{ name, sql string }{
		{"trial ended", `UPDATE restaurants SET status='expired' WHERE status='trialing' AND trial_ends_at < now() RETURNING id`},
		{"period lapsed", `UPDATE restaurants SET status='past_due' WHERE status='active' AND current_period_end < now() RETURNING id`},
		{"grace over", `UPDATE restaurants SET status='expired' WHERE status='past_due' AND current_period_end + make_interval(days => $1) < now() RETURNING id`},
	}
	// A free plan never runs out.
	steps[1].sql = `UPDATE restaurants re SET status='past_due' FROM plans p WHERE p.id=re.plan_id AND re.status='active' AND re.current_period_end < now()
		AND coalesce(CASE WHEN re.billing_cycle='yearly' THEN p.price_yearly ELSE p.price_monthly END, 1) > 0 RETURNING re.id`
	for _, step := range steps {
		args := []any{}
		if step.name == "grace over" {
			args = append(args, st.GraceDays)
		}
		rows, err := s.DB.Query(ctx, step.sql, args...)
		if err != nil {
			log.Printf("lifecycle %s: %v", step.name, err)
			continue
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
			s.audit(ctx, &id, nil, "", "subscription."+map[string]string{"trial ended": "trial_ended", "period lapsed": "past_due", "grace over": "expired"}[step.name], nil)
		}
	}
}
