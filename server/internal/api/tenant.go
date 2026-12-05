package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"restrodine/server/internal/catalog"
)

// Tenant is the restaurant a request works in, with the caller's role there and the restaurant's plan.
// It is loaded fresh on every request, so a plan change or a role change applies immediately.
type Tenant struct {
	RestaurantID     string
	Name             string
	Slug             string
	Status           string
	Currency         string
	Country          string
	Timezone         string
	BillingCycle     *string
	TrialEndsAt      *time.Time
	CurrentPeriodEnd *time.Time
	SuspendedReason  *string
	OnboardedAt      *time.Time
	OwnerID          string
	Domain           *string // the restaurant's own verified domain, if any

	PlanID       string
	PlanName     string
	PlanFeatures []string
	PlanLimits   map[string]int

	RoleID      string
	RoleName    string
	IsOwner     bool
	Permissions []string
	BranchIDs   []string // nil: every branch
	// MaxDiscountBp caps the discounts this role gives, as a share of the bill. nil: no cap.
	MaxDiscountBp *int
}

func tenantOf(r *http.Request) *Tenant { return r.Context().Value(tenantKey).(*Tenant) }

func (s *Server) loadTenant(ctx context.Context, userID, restaurantID string) (*Tenant, error) {
	var t Tenant
	var limits []byte
	err := s.DB.QueryRow(ctx, `
		SELECT re.id, re.name, re.slug, re.status, re.currency, re.country, re.timezone, re.billing_cycle, re.trial_ends_at,
		       re.current_period_end, re.suspended_reason, re.onboarded_at, re.owner_id,
		       (SELECT d.hostname FROM custom_domains d WHERE d.restaurant_id=re.id AND d.verified_at IS NOT NULL LIMIT 1),
		       p.id, p.name, p.features, p.limits,
		       ro.id, ro.name, ro.is_owner, ro.permissions, m.branch_ids::text[], ro.max_discount_bp
		FROM memberships m
		JOIN restaurants re ON re.id = m.restaurant_id
		JOIN plans p ON p.id = re.plan_id
		JOIN roles ro ON ro.id = m.role_id
		WHERE m.user_id=$1 AND m.restaurant_id=$2 AND m.disabled_at IS NULL`, userID, restaurantID).
		Scan(&t.RestaurantID, &t.Name, &t.Slug, &t.Status, &t.Currency, &t.Country, &t.Timezone, &t.BillingCycle, &t.TrialEndsAt,
			&t.CurrentPeriodEnd, &t.SuspendedReason, &t.OnboardedAt, &t.OwnerID, &t.Domain,
			&t.PlanID, &t.PlanName, &t.PlanFeatures, &limits,
			&t.RoleID, &t.RoleName, &t.IsOwner, &t.Permissions, &t.BranchIDs, &t.MaxDiscountBp)
	if err != nil {
		return nil, err
	}
	t.PlanLimits = map[string]int{}
	_ = json.Unmarshal(limits, &t.PlanLimits)
	return &t, nil
}

// Can takes one permission, or "a|b" for either.
func (t *Tenant) Can(perm string) bool {
	if t.IsOwner {
		return true
	}
	for _, p := range strings.Split(perm, "|") {
		if slices.Contains(t.Permissions, p) {
			return true
		}
	}
	return false
}
func (t *Tenant) Has(feature string) bool { return slices.Contains(t.PlanFeatures, feature) }

// HasAny takes "a|b": true when the plan includes either feature.
func (t *Tenant) HasAny(features string) bool {
	for _, f := range strings.Split(features, "|") {
		if t.Has(f) {
			return true
		}
	}
	return false
}

// CanBranch reports whether the member may work in a branch (nil BranchIDs: every branch).
func (t *Tenant) CanBranch(id string) bool {
	return t.BranchIDs == nil || slices.Contains(t.BranchIDs, id)
}

// Limit returns the plan's cap for key and whether there is one.
func (t *Tenant) Limit(key string) (int, bool) {
	n, ok := t.PlanLimits[key]
	return n, ok
}

func (t *Tenant) permissionList() []string {
	if t.IsOwner {
		all := make([]string, 0, len(catalog.Permissions))
		for _, p := range catalog.Permissions {
			all = append(all, p.Key)
		}
		return all
	}
	return t.Permissions
}

// Locked reports whether the restaurant can only reach billing: the trial or paid period ran out.
func (t *Tenant) Locked() bool { return t.Status == "expired" }

func (t *Tenant) public() map[string]any {
	return map[string]any{
		"id": t.RestaurantID, "name": t.Name, "slug": t.Slug, "status": t.Status, "currency": t.Currency, "country": t.Country, "timezone": t.Timezone,
		"billingCycle": t.BillingCycle, "trialEndsAt": t.TrialEndsAt, "currentPeriodEnd": t.CurrentPeriodEnd, "suspendedReason": t.SuspendedReason,
		"onboarded": t.OnboardedAt != nil,
		"domain":    t.publicDomain(),
		"plan":      map[string]any{"id": t.PlanID, "name": t.PlanName, "features": t.PlanFeatures, "limits": t.PlanLimits},
	}
}

// publicDomain is the restaurant's own domain for guest links, when its plan still includes one.
func (t *Tenant) publicDomain() *string {
	if t.Domain == nil || !t.Has("custom_domain") {
		return nil
	}
	return t.Domain
}

// access summarises what the app should show: locked to billing, suspended, or in the past-due grace period.
func (t *Tenant) access() map[string]any {
	return map[string]any{"locked": t.Locked(), "suspended": t.Status == "suspended", "pastDue": t.Status == "past_due"}
}

type tenantOpts struct {
	perm      string // required permission; empty: any member
	feature   string // required plan feature; empty: none
	allowLock bool   // reachable when the subscription has expired (billing, profile)
}

// requireTenant loads the session's restaurant and checks, in order: membership, suspension,
// subscription, plan feature, role permission. Every check runs on the server on every request.
func (s *Server) requireTenant(o tenantOpts, fn handler) handler {
	return s.requireUser(func(w http.ResponseWriter, r *http.Request) error {
		sess := sessionOf(r)
		if !userOf(r).EmailVerified {
			return Err(403, "email_unverified", "Confirm your email address first. We sent you a link.")
		}
		if sess.RestaurantID == nil {
			return Err(409, "no_restaurant", "You're not working in a restaurant yet. Choose one or create one.")
		}
		t, err := s.loadTenant(r.Context(), userOf(r).ID, *sess.RestaurantID)
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(403, "not_a_member", "You no longer have access to this restaurant.")
		}
		if err != nil {
			return err
		}
		if t.Status == "suspended" {
			return Err(403, "suspended", "This restaurant's account is suspended. Contact support.")
		}
		if t.Locked() && !o.allowLock {
			return Err(402, "subscription_required", "Your subscription has ended. Choose a plan to keep using Restrodine.")
		}
		if o.feature != "" && !t.HasAny(o.feature) {
			return Err(403, "feature_unavailable", "Your plan doesn't include this. Upgrade to use it.")
		}
		if o.perm != "" && !t.Can(o.perm) {
			return errForbidden
		}
		return fn(w, r.WithContext(context.WithValue(r.Context(), tenantKey, t)))
	})
}
