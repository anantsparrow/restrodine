package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Many waiters have no email address. The owner or a manager can instead create their sign-in with a phone number
// and a password, and set a new password when they forget it. Such an account still has a row in users.email (the
// Windows apps need one): an internal address on the reserved .invalid domain that never receives mail.
const phoneOnlyMail = "@phone.restrodine.invalid"

// shownEmail hides the internal address of a phone-only account.
func shownEmail(e string) string {
	if strings.HasSuffix(e, phoneOnlyMail) {
		return ""
	}
	return e
}

// staffPhone turns what the owner typed into +<code><number>, using the restaurant's country for a national number.
func staffPhone(field, raw, country string) (string, error) {
	p := e164(raw, country)
	if p == "" {
		return "", invalid(field, "Enter a valid mobile number.")
	}
	return p, nil
}

func (s *Server) createStaffAccount(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Name      string   `json:"name"`
		Phone     string   `json:"phone"`
		Password  string   `json:"password"`
		RoleID    string   `json:"roleId"`
		BranchIDs []string `json:"branchIds"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	phone, err := staffPhone("phone", b.Phone, t.Country)
	if err != nil {
		return err
	}
	if err := validatePassword("password", b.Password); err != nil {
		return err
	}
	if err := s.checkAssignable(ctx, t, b.RoleID); err != nil {
		return err
	}
	branches, err := s.branchIDsFor(ctx, t.RestaurantID, b.BranchIDs)
	if err != nil {
		return err
	}
	if lim, ok := t.Limit("staff"); ok {
		n, err := s.staffCount(ctx, t.RestaurantID)
		if err != nil {
			return err
		}
		if n >= lim {
			return Err(403, "limit_reached", "Your plan allows "+itoa(lim)+" staff accounts. Upgrade to add more.")
		}
	}
	hash, err := hashPassword(b.Password)
	if err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var userID string
	err = tx.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash, email_verified_at, phone, managed_by)
		VALUES ('staff-' || replace(gen_random_uuid()::text, '-', '') || $1, $2, $3, now(), $4, $5)
		ON CONFLICT (phone) WHERE phone IS NOT NULL DO NOTHING RETURNING id`,
		phoneOnlyMail, name, hash, phone, t.RestaurantID).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("phone", "This number already signs in to Restrodine. Use another number, or invite them by email.")
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO memberships (user_id, restaurant_id, role_id, branch_ids) VALUES ($1,$2,$3,$4)`, userID, t.RestaurantID, b.RoleID, branches); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "staff.created", map[string]any{"userId": userID, "phone": phone})
	return ok(w, map[string]any{"userId": userID, "phone": phone})
}

// setStaffPassword lets the owner or a manager give a phone-only staff member a new password. Only accounts this
// restaurant created, with no real email and no other restaurant, so nobody can take over someone else's account.
func (s *Server) setStaffPassword(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	target := r.PathValue("userId")
	var b struct{ Password string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := validatePassword("password", b.Password); err != nil {
		return err
	}
	var roleID, email string
	var managedBy *string
	var others int
	err := s.DB.QueryRow(ctx, `
		SELECT m.role_id, u.email, u.managed_by::text,
		       (SELECT count(*) FROM memberships o WHERE o.user_id=u.id AND o.restaurant_id<>$2)
		FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.user_id::text=$1 AND m.restaurant_id=$2`,
		target, t.RestaurantID).Scan(&roleID, &email, &managedBy, &others)
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(404, "not_found", "This person isn't on your team.")
	}
	if err != nil {
		return err
	}
	if target == userOf(r).ID || target == t.OwnerID {
		return Err(400, "self", "Change your own password under Your account.")
	}
	if managedBy == nil || *managedBy != t.RestaurantID || shownEmail(email) != "" || others > 0 {
		return Err(403, "not_managed", "Only sign-ins you created with a phone number can get a new password here. Others reset theirs with Forgot password.")
	}
	if err := s.checkAssignable(ctx, t, roleID); err != nil {
		return err
	}
	hash, err := hashPassword(b.Password)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE users SET password_hash=$2 WHERE id::text=$1`, target, hash); err != nil {
		return err
	}
	// Signed-in phones keep working only with the new password.
	_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id::text=$1`, target)
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "staff.password_set", map[string]any{"userId": target, "at": time.Now().UTC()})
	return ok(w, map[string]any{"ok": true})
}
