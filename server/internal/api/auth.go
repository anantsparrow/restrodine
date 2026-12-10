package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"

	"restrodine/server/internal/catalog"
)

const (
	SessionCookie = "rd_session"
	sessionTTL    = 30 * 24 * time.Hour
)

type ctxKey int

const (
	userKey ctxKey = iota
	sessionKey
	tenantKey
)

type User struct {
	ID            string `json:"id"`
	Email         string `json:"email"`
	Name          string `json:"name"`
	IsSuperadmin  bool   `json:"isSuperadmin"`
	IsSales       bool   `json:"isSales"`
	EmailVerified bool   `json:"emailVerified"`
	TwoFactor     bool   `json:"twoFactor"`
	Phone         string `json:"phone,omitempty"`
}

type session struct {
	ID           string
	RestaurantID *string
}

func userOf(r *http.Request) *User       { return r.Context().Value(userKey).(*User) }
func sessionOf(r *http.Request) *session { return r.Context().Value(sessionKey).(*session) }

// ---------------------------------------------------------------- passwords

func hashPassword(p string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(p), 12)
	return string(b), err
}

// A dummy hash so a login for an unknown email takes as long as one for a real account.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("not-a-real-password"), 12)

func checkPassword(hash, p string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(p)) == nil
}

func validatePassword(field, p string) error {
	if utf8.RuneCountInString(p) < 8 {
		return invalid(field, "Use at least 8 characters.")
	}
	if len(p) > 72 { // bcrypt reads only the first 72 bytes
		return invalid(field, "Use at most 72 characters.")
	}
	return nil
}

func normalizeEmail(field, e string) (string, error) {
	e = strings.ToLower(strings.TrimSpace(e))
	a, err := mail.ParseAddress(e)
	if err != nil || a.Address != e || !strings.Contains(e[strings.LastIndex(e, "@"):], ".") {
		return "", invalid(field, "Enter a valid email address.")
	}
	return e, nil
}

func requireName(field, v string, max int) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return "", invalid(field, "This can't be empty.")
	}
	if utf8.RuneCountInString(v) > max {
		return "", invalid(field, "Keep this under "+itoa(max)+" characters.")
	}
	return v, nil
}

// ---------------------------------------------------------------- sessions

func (s *Server) startSession(ctx context.Context, w http.ResponseWriter, r *http.Request, userID string, restaurantID *string) error {
	token := randomToken(32)
	_, err := s.DB.Exec(ctx, `INSERT INTO sessions (id, user_id, restaurant_id, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4,$5,$6)`,
		sha256hex(token), userID, restaurantID, clientIP(r), truncate(r.UserAgent(), 300), time.Now().Add(sessionTTL))
	if err != nil {
		return err
	}
	_, _ = s.DB.Exec(ctx, `UPDATE users SET last_login_at=now() WHERE id=$1`, userID)
	http.SetCookie(w, &http.Cookie{Name: SessionCookie, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: s.Cfg.Production(), MaxAge: int(sessionTTL.Seconds())})
	return nil
}

func (s *Server) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: SessionCookie, Value: "", Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: s.Cfg.Production(), MaxAge: -1})
}

// requireUser loads the signed-in user from the session cookie.
func (s *Server) requireUser(fn handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		c, err := r.Cookie(SessionCookie)
		if err != nil || c.Value == "" {
			return Err(401, "unauthenticated", "Sign in to continue.")
		}
		var u User
		var sess session
		err = s.DB.QueryRow(r.Context(), `
			SELECT s.id, s.restaurant_id, u.id, u.email, u.name, u.is_superadmin, u.is_sales,
			       u.email_verified_at IS NOT NULL, u.totp_enabled_at IS NOT NULL, coalesce(u.phone,'')
			FROM sessions s JOIN users u ON u.id = s.user_id
			WHERE s.id=$1 AND s.expires_at > now() AND u.disabled_at IS NULL`, sha256hex(c.Value)).
			Scan(&sess.ID, &sess.RestaurantID, &u.ID, &u.Email, &u.Name, &u.IsSuperadmin, &u.IsSales, &u.EmailVerified, &u.TwoFactor, &u.Phone)
		if errors.Is(err, pgx.ErrNoRows) {
			s.clearCookie(w)
			return Err(401, "unauthenticated", "Your session has ended. Sign in again.")
		}
		if err != nil {
			return err
		}
		ctx := context.WithValue(r.Context(), userKey, &u)
		ctx = context.WithValue(ctx, sessionKey, &sess)
		return fn(w, r.WithContext(ctx))
	}
}

func (s *Server) requireSuperadmin(fn handler) handler {
	return s.requireUser(func(w http.ResponseWriter, r *http.Request) error {
		u := userOf(r)
		if !u.IsSuperadmin {
			return Err(403, "forbidden", "This page is for platform admins.")
		}
		if s.adminNeeds2FA() && !u.TwoFactor {
			return Err(403, "two_factor_required", "Turn on two-step sign-in to use the admin panel.")
		}
		return fn(w, r)
	})
}

// ---------------------------------------------------------------- handlers

type signupBody struct {
	Name           string `json:"name"`
	Email          string `json:"email"`
	Password       string `json:"password"`
	RestaurantName string `json:"restaurantName"`
	Country        string `json:"country"`
	Currency       string `json:"currency"`
	Timezone       string `json:"timezone"`
	Captcha        string `json:"captcha"`
}

func (s *Server) signup(w http.ResponseWriter, r *http.Request) error {
	if err := s.rateLimit("signup:"+clientIP(r), 5, time.Hour); err != nil {
		return err
	}
	var b signupBody
	if err := decode(r, &b); err != nil {
		return err
	}
	settings, err := s.loadSettings(r.Context())
	if err != nil {
		return err
	}
	if !settings.SignupsOpen {
		return Err(403, "signups_closed", "New sign-ups are paused right now.")
	}
	if err := s.checkHuman(r, b.Captcha); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	email, err := normalizeEmail("email", b.Email)
	if err != nil {
		return err
	}
	if err := validatePassword("password", b.Password); err != nil {
		return err
	}
	rname, err := requireName("restaurantName", b.RestaurantName, 80)
	if err != nil {
		return err
	}
	country := strings.ToUpper(strings.TrimSpace(b.Country))
	if country == "" {
		country = settings.DefaultCountry
	}
	if !countryRe.MatchString(country) {
		return invalid("country", "Choose a country.")
	}
	currency := strings.ToUpper(strings.TrimSpace(b.Currency))
	if currency == "" {
		currency = settings.DefaultCurrency
	}
	if _, ok := catalog.Currencies[currency]; !ok {
		return invalid("currency", "Choose a supported currency.")
	}
	tz := strings.TrimSpace(b.Timezone)
	if tz == "" {
		tz = settings.DefaultTimezone
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return invalid("timezone", "Choose a valid time zone.")
	}
	hash, err := hashPassword(b.Password)
	if err != nil {
		return err
	}

	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var planID string
	var trialDays int
	if err := tx.QueryRow(ctx, `SELECT id, trial_days FROM plans WHERE is_default AND archived_at IS NULL`).Scan(&planID, &trialDays); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(503, "no_default_plan", "Sign-ups aren't set up yet: the platform has no starting plan.")
		}
		return err
	}
	var userID string
	err = tx.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id`, email, name, hash).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("email", "An account with this email already exists. Sign in instead.")
	}
	if err != nil {
		return err
	}
	restaurantID, err := createRestaurant(ctx, tx, newRestaurant{Name: rname, OwnerID: userID, Email: email, Country: country, Currency: currency, Timezone: tz, PlanID: planID, TrialDays: trialDays})
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &restaurantID, &userID, clientIP(r), "restaurant.signup", map[string]any{"name": rname})
	if err := s.sendVerification(ctx, userID, email, name); err != nil {
		log.Printf("signup: verification email to %s: %v", email, err)
	}
	if err := s.startSession(ctx, w, r, userID, &restaurantID); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true, "restaurantId": restaurantID})
}

var countryRe = regexp.MustCompile(`^[A-Z]{2}$`)

type newRestaurant struct {
	Name, OwnerID, Email, Country, Currency, Timezone, PlanID string
	TrialDays                                                 int
}

// createRestaurant makes the restaurant, its first branch, the owner and default roles, and the owner's membership.
func createRestaurant(ctx context.Context, tx pgx.Tx, n newRestaurant) (string, error) {
	base := slugify(n.Name)
	var id string
	for i := 0; ; i++ {
		slug := base
		if i > 0 {
			slug = base + "-" + strings.ToLower(randomToken(3))
		}
		err := tx.QueryRow(ctx, `
			INSERT INTO restaurants (name, slug, owner_id, email, country, currency, timezone, plan_id, status, trial_ends_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'trialing', now() + make_interval(days => $9))
			ON CONFLICT (slug) DO NOTHING RETURNING id`,
			n.Name, slug, n.OwnerID, n.Email, n.Country, n.Currency, n.Timezone, n.PlanID, n.TrialDays).Scan(&id)
		if err == nil {
			break
		}
		if !errors.Is(err, pgx.ErrNoRows) || i > 5 {
			return "", err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO branches (restaurant_id, name, is_default) VALUES ($1, 'Main', true)`, id); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO ordering_settings (restaurant_id) VALUES ($1)`, id); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `SELECT rd_seed_billing($1), rd_seed_phase4($1)`, id); err != nil {
		return "", err
	}
	var ownerRole string
	if err := tx.QueryRow(ctx, `INSERT INTO roles (restaurant_id, name, is_owner) VALUES ($1,'Owner',true) RETURNING id`, id).Scan(&ownerRole); err != nil {
		return "", err
	}
	for _, dr := range catalog.DefaultRoles {
		if _, err := tx.Exec(ctx, `INSERT INTO roles (restaurant_id, name, permissions) VALUES ($1,$2,$3)`, id, dr.Name, dr.Perms); err != nil {
			return "", err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO memberships (user_id, restaurant_id, role_id) VALUES ($1,$2,$3)`, n.OwnerID, id, ownerRole); err != nil {
		return "", err
	}
	return id, nil
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

func slugify(s string) string {
	s = strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(s), "-"), "-")
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	if s == "" {
		s = "restaurant"
	}
	return s
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Email, Password string }
	if err := decode(r, &b); err != nil {
		return err
	}
	// Staff without email sign in with the phone number the owner gave them.
	email := strings.ToLower(strings.TrimSpace(b.Email))
	byPhone := email != "" && !strings.Contains(email, "@")
	if byPhone {
		email = strings.TrimLeft(nonDigit.ReplaceAllString(email, ""), "0")
	}
	if err := s.rateLimit("login:"+clientIP(r), 30, 15*time.Minute); err != nil {
		return err
	}
	if err := s.rateLimit("login:"+email, 10, 15*time.Minute); err != nil {
		return err
	}
	var id, hash string
	var disabled *time.Time
	var twoFactor bool
	var err error
	if byPhone {
		// The full number with its country code, or the local number when only one account ends with it.
		err = s.DB.QueryRow(r.Context(), `
			SELECT id, password_hash, disabled_at, totp_enabled_at IS NOT NULL FROM users
			WHERE length($1) >= 8 AND (phone = '+' || $1 OR (phone LIKE '%' || $1 AND (SELECT count(*) FROM users WHERE phone LIKE '%' || $1) = 1))
			ORDER BY phone = '+' || $1 DESC LIMIT 1`, email).Scan(&id, &hash, &disabled, &twoFactor)
	} else {
		err = s.DB.QueryRow(r.Context(), `SELECT id, password_hash, disabled_at, totp_enabled_at IS NOT NULL FROM users WHERE email=$1`, email).Scan(&id, &hash, &disabled, &twoFactor)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		checkPassword(string(dummyHash), b.Password)
		return Err(401, "invalid_credentials", "That sign-in and password don't match.")
	}
	if err != nil {
		return err
	}
	if !checkPassword(hash, b.Password) {
		return Err(401, "invalid_credentials", "That sign-in and password don't match.")
	}
	if disabled != nil {
		return Err(403, "account_disabled", "This account is disabled. Contact support.")
	}
	if twoFactor {
		token := randomToken(32)
		if _, err := s.DB.Exec(r.Context(), `INSERT INTO login_challenges (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '5 minutes')`, sha256hex(token), id); err != nil {
			return err
		}
		return ok(w, map[string]any{"ok": false, "twoFactor": true, "challenge": token})
	}
	var restaurantID *string
	_ = s.DB.QueryRow(r.Context(), `SELECT restaurant_id FROM memberships WHERE user_id=$1 AND disabled_at IS NULL ORDER BY created_at LIMIT 1`, id).Scan(&restaurantID)
	if err := s.startSession(r.Context(), w, r, id, restaurantID); err != nil {
		return err
	}
	s.audit(r.Context(), restaurantID, &id, clientIP(r), "user.login", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) error {
	if c, err := r.Cookie(SessionCookie); err == nil {
		_, _ = s.DB.Exec(r.Context(), `DELETE FROM sessions WHERE id=$1`, sha256hex(c.Value))
	}
	s.clearCookie(w)
	return ok(w, map[string]any{"ok": true})
}

// me is the signed-in user, the restaurant they're working in, and every restaurant they can switch to.
func (s *Server) me(w http.ResponseWriter, r *http.Request) error {
	u, sess := userOf(r), sessionOf(r)
	shown := *u
	shown.Email = shownEmail(u.Email)
	out := map[string]any{"user": &shown, "restaurant": nil, "role": nil}
	rows, err := s.DB.Query(r.Context(), `
		SELECT re.id, re.name, ro.name FROM memberships m
		JOIN restaurants re ON re.id = m.restaurant_id JOIN roles ro ON ro.id = m.role_id
		WHERE m.user_id=$1 AND m.disabled_at IS NULL ORDER BY re.name`, u.ID)
	if err != nil {
		return err
	}
	list := []map[string]any{}
	for rows.Next() {
		var id, name, role string
		if err := rows.Scan(&id, &name, &role); err != nil {
			return err
		}
		list = append(list, map[string]any{"id": id, "name": name, "role": role, "current": sess.RestaurantID != nil && *sess.RestaurantID == id})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	out["restaurants"] = list
	if sess.RestaurantID != nil {
		t, err := s.loadTenant(r.Context(), u.ID, *sess.RestaurantID)
		if err == nil {
			pub := t.public()
			pub["logoUrl"] = mediaURL(s.restaurantLogo(r.Context(), t.RestaurantID))
			out["restaurant"] = pub
			out["role"] = map[string]any{"name": t.RoleName, "isOwner": t.IsOwner, "permissions": t.permissionList(), "maxDiscountBp": t.MaxDiscountBp}
			out["access"] = t.access()
			var hasPin bool
			_ = s.DB.QueryRow(r.Context(), `SELECT pin_hash IS NOT NULL FROM memberships WHERE user_id=$1 AND restaurant_id=$2`, u.ID, t.RestaurantID).Scan(&hasPin)
			out["hasPin"] = hasPin
			// On a shared till the app shows Lock instead of Sign out.
			_, tillRestaurant, _, terr := s.tillOf(r)
			out["till"] = terr == nil && tillRestaurant == t.RestaurantID
		}
	}
	return ok(w, out)
}

func (s *Server) updateMe(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(r.Context(), `UPDATE users SET name=$2 WHERE id=$1`, userOf(r).ID, name)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Current, New string }
	if err := decode(r, &b); err != nil {
		return err
	}
	u := userOf(r)
	if err := s.rateLimit("pw:"+u.ID, 10, 15*time.Minute); err != nil {
		return err
	}
	var hash string
	if err := s.DB.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id=$1`, u.ID).Scan(&hash); err != nil {
		return err
	}
	if !checkPassword(hash, b.Current) {
		return invalid("current", "Your current password is wrong.")
	}
	if err := validatePassword("new", b.New); err != nil {
		return err
	}
	nh, err := hashPassword(b.New)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE users SET password_hash=$2 WHERE id=$1`, u.ID, nh); err != nil {
		return err
	}
	// Sign out everywhere else.
	_, _ = s.DB.Exec(r.Context(), `DELETE FROM sessions WHERE user_id=$1 AND id<>$2`, u.ID, sessionOf(r).ID)
	s.audit(r.Context(), sessionOf(r).RestaurantID, &u.ID, clientIP(r), "user.password_changed", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) switchRestaurant(w http.ResponseWriter, r *http.Request) error {
	var b struct{ RestaurantID string }
	if err := decode(r, &b); err != nil {
		return err
	}
	var exists bool
	if err := s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM memberships WHERE user_id=$1 AND restaurant_id::text=$2 AND disabled_at IS NULL)`, userOf(r).ID, b.RestaurantID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return notFound("That restaurant")
	}
	_, err := s.DB.Exec(r.Context(), `UPDATE sessions SET restaurant_id=$2 WHERE id=$1`, sessionOf(r).ID, b.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// forgotPassword always answers the same way so it can't be used to find out who has an account.
func (s *Server) forgotPassword(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Email, Captcha string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("forgot:"+clientIP(r), 5, 15*time.Minute); err != nil {
		return err
	}
	if err := s.checkHuman(r, b.Captcha); err != nil {
		return err
	}
	email := strings.ToLower(strings.TrimSpace(b.Email))
	var id, name string
	err := s.DB.QueryRow(r.Context(), `SELECT id, name FROM users WHERE email=$1 AND disabled_at IS NULL`, email).Scan(&id, &name)
	if err == nil {
		token := randomToken(32)
		if _, err := s.DB.Exec(r.Context(), `INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, sha256hex(token), id); err != nil {
			return err
		}
		link := s.Cfg.WebURL + "/reset?token=" + token
		_ = s.Mail.Send(email, "Reset your Restrodine password", "Hi "+name+",\n\nUse this link within an hour to choose a new password:\n"+link+"\n\nIf you didn't ask for this, ignore this email.\n")
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) resetPassword(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Token, Password string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := validatePassword("password", b.Password); err != nil {
		return err
	}
	hash, err := hashPassword(b.Password)
	if err != nil {
		return err
	}
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var userID string
	err = tx.QueryRow(ctx, `UPDATE password_resets SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, sha256hex(b.Token)).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(400, "invalid_token", "This reset link has expired or was already used. Ask for a new one.")
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash=$2 WHERE id=$1`, userID, hash); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, userID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- tiny helpers

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	if neg {
		b = append([]byte{'-'}, b...)
	}
	return string(b)
}
