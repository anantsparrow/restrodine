package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// adminCreateRestaurant makes a restaurant and its owner by hand, for accounts the platform sells itself
// (the hidden Digital menu plan, for one). The account starts active and paid until the date given, skips
// onboarding, and the owner chooses a password from a link that is emailed and shown to the admin.
func (s *Server) adminCreateRestaurant(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		RestaurantName string `json:"restaurantName"`
		OwnerName      string `json:"ownerName"`
		Email          string `json:"email"`
		Phone          string `json:"phone"`
		PlanID         string `json:"planId"`
		PaidUntil      string `json:"paidUntil"` // YYYY-MM-DD
		SendEmail      bool   `json:"sendEmail"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	rname, err := requireName("restaurantName", b.RestaurantName, 80)
	if err != nil {
		return err
	}
	oname, err := requireName("ownerName", b.OwnerName, 80)
	if err != nil {
		return err
	}
	email, err := normalizeEmail("email", b.Email)
	if err != nil {
		return err
	}
	phone := trim(&b.Phone)
	if len(phone) > 30 {
		return invalid("phone", "Check the phone number.")
	}
	p, err := s.getPlan(ctx, b.PlanID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("planId", "Choose a plan.")
		}
		return err
	}
	if p.ArchivedAt != nil {
		return invalid("planId", "That plan is archived.")
	}
	until, err := time.Parse("2006-01-02", strings.TrimSpace(b.PaidUntil))
	if err != nil {
		return invalid("paidUntil", "Enter the date it's paid until.")
	}
	until = until.Add(24*time.Hour - time.Second) // the end of that day
	if !until.After(time.Now()) {
		return invalid("paidUntil", "Pick a date in the future.")
	}
	res, err := s.createManagedRestaurant(ctx, managedRestaurant{Name: rname, OwnerName: oname, Email: email, Phone: phone, Plan: p, PaidUntil: until, SendEmail: b.SendEmail},
		userOf(r).ID, clientIP(r), "admin.restaurant_created")
	if err != nil {
		return err
	}
	return ok(w, res)
}

type managedRestaurant struct {
	Name, OwnerName, Email, Phone string
	Plan                          *Plan
	PaidUntil                     time.Time
	SendEmail                     bool
}

type managedResult struct {
	ID              string `json:"id"`
	Slug            string `json:"slug"`
	SetPasswordLink string `json:"setPasswordLink"`
	ExistingUser    bool   `json:"existingUser"`
	Emailed         bool   `json:"emailed"`
}

// createManagedRestaurant makes a restaurant and its owner for the platform's own staff (admin or sales):
// active and paid until the date given, onboarding skipped, and a set-password link for a new owner.
func (s *Server) createManagedRestaurant(ctx context.Context, in managedRestaurant, actorID, ip, action string) (*managedResult, error) {
	p, until, rname, oname, email, phone := in.Plan, in.PaidUntil, in.Name, in.OwnerName, in.Email, in.Phone
	cycle := "yearly"
	if p.PriceYearly == nil && p.PriceMonthly != nil {
		cycle = "monthly"
	}
	settings, err := s.loadSettings(ctx)
	if err != nil {
		return nil, err
	}

	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// An email that already has a login keeps it: the new restaurant is added to that person's account.
	var userID string
	existing := true
	err = tx.QueryRow(ctx, `SELECT id FROM users WHERE email=$1 AND disabled_at IS NULL`, email).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		existing = false
		// No one knows this password: the owner sets their own from the link.
		hash, herr := hashPassword(randomToken(24))
		if herr != nil {
			return nil, herr
		}
		err = tx.QueryRow(ctx, `INSERT INTO users (email, name, password_hash, email_verified_at) VALUES ($1,$2,$3, now()) ON CONFLICT (email) DO NOTHING RETURNING id`, email, oname, hash).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, invalid("email", "This email belongs to a disabled account.")
		}
	}
	if err != nil {
		return nil, err
	}
	rid, err := createRestaurant(ctx, tx, newRestaurant{Name: rname, OwnerID: userID, Email: email, Country: settings.DefaultCountry,
		Currency: orDefault(p.Currency, settings.DefaultCurrency), Timezone: settings.DefaultTimezone, PlanID: p.ID})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE restaurants SET status='active', trial_ends_at=NULL, billing_cycle=$2, current_period_end=$3, phone=$4, onboarded_at=now() WHERE id=$1`,
		rid, cycle, until, nullable(phone)); err != nil {
		return nil, err
	}
	link := ""
	if !existing {
		token := randomToken(32)
		if _, err := tx.Exec(ctx, `INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '7 days')`, sha256hex(token), userID); err != nil {
			return nil, err
		}
		link = s.Cfg.WebURL + "/reset?welcome=1&token=" + token
	}
	var slug string
	if err := tx.QueryRow(ctx, `SELECT slug FROM restaurants WHERE id=$1`, rid).Scan(&slug); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.audit(ctx, &rid, &actorID, ip, action, map[string]any{"name": rname, "planId": p.ID, "paidUntil": until.Format("2006-01-02"), "existingUser": existing})

	emailed := false
	if in.SendEmail {
		body := "Hi " + oname + ",\n\nYour Restrodine account for " + rname + " is ready.\n\n"
		if link != "" {
			body += "Choose your password with this link (it works for 7 days):\n" + link + "\n\n"
		} else {
			body += "Sign in with your existing Restrodine login at " + s.Cfg.WebURL + "/login\n\n"
		}
		body += "Your guest menu: " + s.Cfg.WebURL + "/r/" + slug + "\n"
		if err := s.Mail.Send(email, "Your Restrodine account for "+rname, body); err != nil {
			log.Printf("managed restaurant: email to %s: %v", email, err)
		} else {
			emailed = true
		}
	}
	return &managedResult{ID: rid, Slug: slug, SetPasswordLink: link, ExistingUser: existing, Emailed: emailed}, nil
}

func orDefault(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}

// adminAsOwner runs a restaurant handler for the platform admin as if the restaurant's owner called it,
// so the admin can set up a menu before handing the account over. The audit log still names the admin.
func (s *Server) adminAsOwner(fn handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var owner string
		if err := s.DB.QueryRow(r.Context(), `SELECT owner_id FROM restaurants WHERE id::text=$1`, r.PathValue("id")).Scan(&owner); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Err(404, "not_found", "No such restaurant.")
			}
			return err
		}
		t, err := s.loadTenant(r.Context(), owner, r.PathValue("id"))
		if err != nil {
			return err
		}
		return fn(w, r.WithContext(context.WithValue(r.Context(), tenantKey, t)))
	}
}
