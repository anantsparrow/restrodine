package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

const inviteTTL = 7 * 24 * time.Hour

func (s *Server) listStaff(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `
		SELECT u.id, u.name, u.email, coalesce(u.phone,''), u.managed_by IS NOT NULL AND u.managed_by=m.restaurant_id, ro.id, ro.name, ro.is_owner, m.branch_ids::text[], m.disabled_at, m.created_at, u.last_login_at, m.pin_hash IS NOT NULL
		FROM memberships m JOIN users u ON u.id=m.user_id JOIN roles ro ON ro.id=m.role_id
		WHERE m.restaurant_id=$1 ORDER BY ro.is_owner DESC, u.name`, t.RestaurantID)
	if err != nil {
		return err
	}
	members := []map[string]any{}
	for rows.Next() {
		var id, name, email, phone, roleID, roleName string
		var owner, managed bool
		var branches []string
		var disabled, lastLogin *time.Time
		var joined time.Time
		var hasPin bool
		if err := rows.Scan(&id, &name, &email, &phone, &managed, &roleID, &roleName, &owner, &branches, &disabled, &joined, &lastLogin, &hasPin); err != nil {
			return err
		}
		members = append(members, map[string]any{"userId": id, "name": name, "email": shownEmail(email), "phone": phone, "phoneLogin": managed && shownEmail(email) == "", "roleId": roleID, "role": roleName, "isOwner": owner, "branchIds": branches, "disabled": disabled != nil, "joinedAt": joined, "lastLoginAt": lastLogin, "isYou": id == userOf(r).ID, "hasPin": hasPin})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	irows, err := s.DB.Query(ctx, `
		SELECT i.id, i.name, i.email, ro.name, i.expires_at, i.created_at FROM invites i JOIN roles ro ON ro.id=i.role_id
		WHERE i.restaurant_id=$1 AND i.accepted_at IS NULL ORDER BY i.created_at DESC`, t.RestaurantID)
	if err != nil {
		return err
	}
	invites := []map[string]any{}
	for irows.Next() {
		var id, name, email, role string
		var exp, created time.Time
		if err := irows.Scan(&id, &name, &email, &role, &exp, &created); err != nil {
			return err
		}
		invites = append(invites, map[string]any{"id": id, "name": name, "email": email, "role": role, "expiresAt": exp, "expired": exp.Before(time.Now()), "createdAt": created})
	}
	if err := irows.Err(); err != nil {
		return err
	}
	var lim any
	if n, ok := t.Limit("staff"); ok {
		lim = n
	}
	return ok(w, map[string]any{"members": members, "invites": invites, "limit": lim, "mailLive": s.Mail.Live()})
}

// staffCount counts members and open invites, so invites can't be used to get past the plan's staff limit.
func (s *Server) staffCount(ctx context.Context, restaurantID string) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT (SELECT count(*) FROM memberships WHERE restaurant_id=$1) + (SELECT count(*) FROM invites WHERE restaurant_id=$1 AND accepted_at IS NULL AND expires_at > now())`, restaurantID).Scan(&n)
	return n, err
}

// checkAssignable stops a manager from handing out the owner role or permissions they don't hold.
func (s *Server) checkAssignable(ctx context.Context, t *Tenant, roleID string) error {
	perms, owner, err := s.roleInRestaurant(ctx, t.RestaurantID, roleID)
	if err != nil {
		return err
	}
	if owner {
		return invalid("roleId", "A restaurant has one owner. Choose another role.")
	}
	for _, p := range perms {
		if !t.Can(p) {
			return Err(403, "forbidden", "You can't give someone a role with more access than yours.")
		}
	}
	return nil
}

func (s *Server) createInvite(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Name      string   `json:"name"`
		Email     string   `json:"email"`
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
	email, err := normalizeEmail("email", b.Email)
	if err != nil {
		return err
	}
	if err := s.checkAssignable(ctx, t, b.RoleID); err != nil {
		return err
	}
	branches, err := s.branchIDsFor(ctx, t.RestaurantID, b.BranchIDs)
	if err != nil {
		return err
	}
	var member bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.restaurant_id=$1 AND u.email=$2)`, t.RestaurantID, email).Scan(&member); err != nil {
		return err
	}
	if member {
		return invalid("email", "This person is already on your team.")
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
	token := randomToken(32)
	u := userOf(r)
	// A new invite to the same email replaces the old one, so the latest link is the one that works.
	_, err = s.DB.Exec(ctx, `
		INSERT INTO invites (restaurant_id, email, name, role_id, branch_ids, token_hash, invited_by, expires_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		ON CONFLICT (restaurant_id, email) WHERE accepted_at IS NULL
		DO UPDATE SET name=EXCLUDED.name, role_id=EXCLUDED.role_id, branch_ids=EXCLUDED.branch_ids, token_hash=EXCLUDED.token_hash, invited_by=EXCLUDED.invited_by, expires_at=EXCLUDED.expires_at, created_at=now()`,
		t.RestaurantID, email, name, b.RoleID, branches, sha256hex(token), u.ID, time.Now().Add(inviteTTL))
	if err != nil {
		return err
	}
	link := s.Cfg.WebURL + "/invite/" + token
	if err := s.Mail.Send(email, u.Name+" invited you to "+t.Name+" on Restrodine", "Hi "+name+",\n\n"+u.Name+" added you to "+t.Name+" on Restrodine.\n\nSet up your account within 7 days:\n"+link+"\n"); err != nil {
		return Err(502, "mail_failed", "The invite was saved but the email couldn't be sent. Copy the link and share it yourself.")
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "staff.invited", map[string]any{"email": email, "roleId": b.RoleID})
	// The link is returned so the inviter can share it by hand (WhatsApp, in person) even when email works.
	return ok(w, map[string]any{"ok": true, "link": link, "emailed": s.Mail.Live()})
}

func (s *Server) revokeInvite(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM invites WHERE id::text=$1 AND restaurant_id=$2 AND accepted_at IS NULL`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That invite")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) updateMember(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	target := r.PathValue("userId")
	if target == userOf(r).ID {
		return Err(400, "self", "You can't change your own access. Ask the owner.")
	}
	if target == t.OwnerID {
		return Err(400, "owner", "The owner's access can't be changed.")
	}
	var cur string
	if err := s.DB.QueryRow(ctx, `SELECT role_id FROM memberships WHERE user_id::text=$1 AND restaurant_id=$2`, target, t.RestaurantID).Scan(&cur); err != nil {
		return err
	}
	// Changing someone who has more access than you would let you take it away from above.
	if err := s.checkAssignable(ctx, t, cur); err != nil {
		return err
	}
	var b struct {
		RoleID    *string  `json:"roleId"`
		BranchIDs []string `json:"branchIds"`
		Disabled  *bool    `json:"disabled"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	role := cur
	if b.RoleID != nil {
		if err := s.checkAssignable(ctx, t, *b.RoleID); err != nil {
			return err
		}
		role = *b.RoleID
	}
	branches, err := s.branchIDsFor(ctx, t.RestaurantID, b.BranchIDs)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `UPDATE memberships SET role_id=$3, branch_ids=$4, disabled_at = CASE WHEN $5::bool IS NULL THEN disabled_at WHEN $5 THEN coalesce(disabled_at, now()) ELSE NULL END WHERE user_id::text=$1 AND restaurant_id=$2`,
		target, t.RestaurantID, role, branches, b.Disabled)
	if err != nil {
		return err
	}
	if b.Disabled != nil && *b.Disabled {
		// End their sessions in this restaurant right away.
		_, _ = s.DB.Exec(ctx, `UPDATE sessions SET restaurant_id=NULL WHERE user_id::text=$1 AND restaurant_id=$2`, target, t.RestaurantID)
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "staff.updated", map[string]any{"userId": target, "roleId": role, "disabled": b.Disabled})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) removeMember(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	target := r.PathValue("userId")
	if target == userOf(r).ID || target == t.OwnerID {
		return Err(400, "self", "This person can't be removed.")
	}
	var cur string
	if err := s.DB.QueryRow(ctx, `SELECT role_id FROM memberships WHERE user_id::text=$1 AND restaurant_id=$2`, target, t.RestaurantID).Scan(&cur); err != nil {
		return err
	}
	if err := s.checkAssignable(ctx, t, cur); err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM memberships WHERE user_id::text=$1 AND restaurant_id=$2`, target, t.RestaurantID); err != nil {
		return err
	}
	_, _ = s.DB.Exec(ctx, `UPDATE sessions SET restaurant_id=NULL WHERE user_id::text=$1 AND restaurant_id=$2`, target, t.RestaurantID)
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "staff.removed", map[string]any{"userId": target})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- accepting an invite (no session needed)

type inviteRow struct {
	ID, RestaurantID, RestaurantName, Email, Name, RoleID, RoleName string
	BranchIDs                                                       []string
}

func (s *Server) findInvite(ctx context.Context, token string) (*inviteRow, error) {
	var i inviteRow
	err := s.DB.QueryRow(ctx, `
		SELECT i.id, i.restaurant_id, re.name, i.email, i.name, i.role_id, ro.name, i.branch_ids::text[]
		FROM invites i JOIN restaurants re ON re.id=i.restaurant_id JOIN roles ro ON ro.id=i.role_id
		WHERE i.token_hash=$1 AND i.accepted_at IS NULL AND i.expires_at > now()`, sha256hex(token)).
		Scan(&i.ID, &i.RestaurantID, &i.RestaurantName, &i.Email, &i.Name, &i.RoleID, &i.RoleName, &i.BranchIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, Err(404, "invalid_invite", "This invite has expired or was already used. Ask for a new one.")
	}
	return &i, err
}

func (s *Server) getInvite(w http.ResponseWriter, r *http.Request) error {
	inv, err := s.findInvite(r.Context(), r.PathValue("token"))
	if err != nil {
		return err
	}
	var exists bool
	_ = s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM users WHERE email=$1)`, inv.Email).Scan(&exists)
	return ok(w, map[string]any{"restaurant": inv.RestaurantName, "email": inv.Email, "name": inv.Name, "role": inv.RoleName, "hasAccount": exists})
}

func (s *Server) acceptInvite(w http.ResponseWriter, r *http.Request) error {
	if err := s.rateLimit("invite:"+clientIP(r), 20, 15*time.Minute); err != nil {
		return err
	}
	ctx := r.Context()
	inv, err := s.findInvite(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	var b struct{ Name, Password string }
	if err := decode(r, &b); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var userID, hash string
	err = tx.QueryRow(ctx, `SELECT id, password_hash FROM users WHERE email=$1`, inv.Email).Scan(&userID, &hash)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		name, err := requireName("name", b.Name, 80)
		if err != nil {
			return err
		}
		if err := validatePassword("password", b.Password); err != nil {
			return err
		}
		h, err := hashPassword(b.Password)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO users (email, name, password_hash, email_verified_at) VALUES ($1,$2,$3, now()) RETURNING id`, inv.Email, name, h).Scan(&userID); err != nil {
			return err
		}
	case err != nil:
		return err
	default:
		// An existing account proves it's them with their password.
		if !checkPassword(hash, b.Password) {
			return invalid("password", "That password doesn't match your Restrodine account.")
		}
		// The invite went to this address, so opening it proves they own it.
		if _, err := tx.Exec(ctx, `UPDATE users SET email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1`, userID); err != nil {
			return err
		}
	}
	tag, err := tx.Exec(ctx, `UPDATE invites SET accepted_at=now() WHERE id=$1 AND accepted_at IS NULL`, inv.ID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return Err(409, "invalid_invite", "This invite was just used.")
	}
	if _, err := tx.Exec(ctx, `INSERT INTO memberships (user_id, restaurant_id, role_id, branch_ids) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, userID, inv.RestaurantID, inv.RoleID, inv.BranchIDs); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &inv.RestaurantID, &userID, clientIP(r), "staff.joined", map[string]any{"email": inv.Email})
	if err := s.startSession(ctx, w, r, userID, &inv.RestaurantID); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}
