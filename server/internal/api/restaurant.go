package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"restrodine/server/internal/catalog"
)

// ---------------------------------------------------------------- restaurant profile

func (s *Server) getRestaurant(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var email, phone, address, taxID *string
	var createdAt time.Time
	err := s.DB.QueryRow(r.Context(), `SELECT email, phone, address, tax_id, created_at FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&email, &phone, &address, &taxID, &createdAt)
	if err != nil {
		return err
	}
	out := t.public()
	out["email"], out["phone"], out["address"], out["taxId"], out["createdAt"] = email, phone, address, taxID, createdAt
	var used bool
	_ = s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM orders WHERE restaurant_id=$1)`, t.RestaurantID).Scan(&used)
	out["currencyLocked"] = used
	logo := s.restaurantLogo(r.Context(), t.RestaurantID)
	out["logo"], out["logoUrl"] = logo, mediaURL(logo)
	return ok(w, map[string]any{"restaurant": out, "checklist": s.checklist(r.Context(), t, phone, address)})
}

// restaurantLogo is the restaurant's one logo, kept with the guest-page settings where it started.
// The app shell, bills and guest pages all read it from there. Nil when there is none.
func (s *Server) restaurantLogo(ctx context.Context, restaurantID string) *string {
	var logo *string
	_ = s.DB.QueryRow(ctx, `SELECT logo FROM ordering_settings WHERE restaurant_id=$1`, restaurantID).Scan(&logo)
	if logo != nil && *logo == "" {
		return nil
	}
	return logo
}

// checklist is the first-week list on the home page: each step is done when the data says so, never by ticking.
func (s *Server) checklist(ctx context.Context, t *Tenant, phone, address *string) []map[string]any {
	var staff, invites, items, tables, orders int
	var taxes bool
	_ = s.DB.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM memberships WHERE restaurant_id=$1),
		(SELECT count(*) FROM invites WHERE restaurant_id=$1),
		(SELECT count(*) FROM menu_items WHERE restaurant_id=$1),
		(SELECT count(*) FROM tables WHERE restaurant_id=$1),
		(SELECT count(*) FROM orders WHERE restaurant_id=$1 AND status <> 'cancelled'),
		EXISTS (SELECT 1 FROM restaurants re JOIN billing_settings b ON b.restaurant_id=re.id
		        WHERE re.id=$1 AND (re.tax_id IS NOT NULL OR b.updated_at > re.created_at + interval '1 minute'))`,
		t.RestaurantID).Scan(&staff, &invites, &items, &tables, &orders, &taxes)
	step := func(key, label, hint, href string, done bool) map[string]any {
		return map[string]any{"key": key, "label": label, "hint": hint, "href": href, "done": done}
	}
	list := []map[string]any{
		step("profile", "Add your address and phone", "They print on every bill.", "/app/settings", phone != nil && address != nil),
	}
	if t.Has("menu") {
		list = append(list, step("menu", "Add your menu", "At least a few dishes with prices. Give best sellers a short code for fast billing.", "/app/menu", items >= 3))
	}
	list = append(list, step("taxes", "Check taxes and bill details", "Your GSTIN or VAT number, tax rates, bill footer.", "/app/taxes", taxes))
	if t.HasAny("tables|qr_ordering") {
		list = append(list, step("tables", "Add tables and print QR codes", "Guests scan to see the menu and order.", "/app/tables", tables > 0))
	}
	if t.Has("pos") {
		list = append(list, step("order", "Ring up a test order", "Try the POS: add items, send to the kitchen, take payment.", "/app/pos", orders > 0))
	}
	list = append(list,
		step("staff", "Invite your team", "Each person gets their own sign-in and role.", "/app/staff", staff > 1 || invites > 0),
		step("plan", "Choose a plan", "Keep everything when the trial ends.", "/app/billing", t.Status == "active"),
	)
	return list
}

func (s *Server) updateRestaurant(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		Name, Email, Phone, Address, Country, Currency, Timezone, TaxID *string
		// Logo is left alone when absent; null or "" removes it. Raw, because *string can't tell those apart.
		Logo json.RawMessage
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	setLogo := len(b.Logo) > 0
	var logo *string
	if setLogo && string(b.Logo) != "null" {
		if err := json.Unmarshal(b.Logo, &logo); err != nil {
			return invalid("logo", "Upload the image again.")
		}
		var err error
		if logo, err = s.checkMedia("logo", logo); err != nil {
			return err
		}
	}
	name := t.Name
	if b.Name != nil {
		n, err := requireName("name", *b.Name, 80)
		if err != nil {
			return err
		}
		name = n
	}
	var email *string
	if v := trim(b.Email); v != "" {
		e, err := normalizeEmail("email", v)
		if err != nil {
			return err
		}
		email = &e
	}
	if len(trim(b.Phone)) > 30 {
		return invalid("phone", "Keep the phone number under 30 characters.")
	}
	if len(trim(b.Address)) > 400 {
		return invalid("address", "Keep the address under 400 characters.")
	}
	if len(trim(b.TaxID)) > 40 {
		return invalid("taxId", "Keep the tax number under 40 characters.")
	}
	taxID := trim(b.TaxID)
	if (t.Country == "IN" || strings.ToUpper(trim(b.Country)) == "IN") && taxID != "" {
		g, err := checkGSTIN("taxId", taxID)
		if err != nil {
			return err
		}
		taxID = g
	}
	country, currency, tz := t.Country, t.Currency, t.Timezone
	if v := strings.ToUpper(trim(b.Country)); v != "" {
		if !countryRe.MatchString(v) {
			return invalid("country", "Choose a country.")
		}
		country = v
	}
	if v := strings.ToUpper(trim(b.Currency)); v != "" {
		if _, ok := catalog.Currencies[v]; !ok {
			return invalid("currency", "Choose a supported currency.")
		}
		if v != t.Currency {
			// Prices and bills are stored as amounts in the currency's smallest unit, so switching would silently reprice
			// the menu and mix currencies in past reports.
			var used bool
			if err := s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM orders WHERE restaurant_id=$1)`, t.RestaurantID).Scan(&used); err != nil {
				return err
			}
			if used {
				return invalid("currency", "The currency can't change once you've taken orders: every price and past bill is in "+t.Currency+".")
			}
		}
		currency = v
	}
	if v := trim(b.Timezone); v != "" {
		if _, err := time.LoadLocation(v); err != nil {
			return invalid("timezone", "Choose a valid time zone.")
		}
		tz = v
	}
	_, err := s.DB.Exec(r.Context(), `UPDATE restaurants SET name=$2, email=$3, phone=$4, address=$5, country=$6, currency=$7, timezone=$8, tax_id=$9 WHERE id=$1`,
		t.RestaurantID, name, email, nullable(trim(b.Phone)), nullable(trim(b.Address)), country, currency, tz, nullable(taxID))
	if err != nil {
		return err
	}
	if setLogo {
		// The same column the QR-ordering page edits, so there is only ever one logo.
		if _, err := s.DB.Exec(r.Context(), `INSERT INTO ordering_settings (restaurant_id, logo) VALUES ($1, $2)
			ON CONFLICT (restaurant_id) DO UPDATE SET logo=EXCLUDED.logo, updated_at=now()`, t.RestaurantID, logo); err != nil {
			return err
		}
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "restaurant.updated", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) completeOnboarding(w http.ResponseWriter, r *http.Request) error {
	_, err := s.DB.Exec(r.Context(), `UPDATE restaurants SET onboarded_at=coalesce(onboarded_at, now()) WHERE id=$1`, tenantOf(r).RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- branches

func (s *Server) listBranches(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rows, err := s.DB.Query(r.Context(), `SELECT id, name, address, phone, is_default, created_at FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, t.RestaurantID)
	if err != nil {
		return err
	}
	list := []map[string]any{}
	for rows.Next() {
		var id, name string
		var address, phone *string
		var def bool
		var created time.Time
		if err := rows.Scan(&id, &name, &address, &phone, &def, &created); err != nil {
			return err
		}
		list = append(list, map[string]any{"id": id, "name": name, "address": address, "phone": phone, "isDefault": def, "createdAt": created})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	limit, has := t.Limit("branches")
	if !t.Has("multi_branch") {
		limit, has = 1, true
	}
	var lim any
	if has {
		lim = limit
	}
	return ok(w, map[string]any{"branches": list, "limit": lim, "multiBranch": t.Has("multi_branch")})
}

type branchBody struct{ Name, Address, Phone *string }

func (b branchBody) validate() (string, error) {
	name, err := requireName("name", trim(b.Name), 60)
	if err != nil {
		return "", err
	}
	if len(trim(b.Address)) > 400 {
		return "", invalid("address", "Keep the address under 400 characters.")
	}
	if len(trim(b.Phone)) > 30 {
		return "", invalid("phone", "Keep the phone number under 30 characters.")
	}
	return name, nil
}

func (s *Server) createBranch(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b branchBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := b.validate()
	if err != nil {
		return err
	}
	var count int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM branches WHERE restaurant_id=$1`, t.RestaurantID).Scan(&count); err != nil {
		return err
	}
	if !t.Has("multi_branch") && count >= 1 {
		return Err(403, "feature_unavailable", "Your plan has one branch. Upgrade to add more.")
	}
	if lim, ok := t.Limit("branches"); ok && count >= lim {
		return Err(403, "limit_reached", "Your plan allows "+itoa(lim)+" branches. Upgrade to add more.")
	}
	var id string
	err = s.DB.QueryRow(r.Context(), `INSERT INTO branches (restaurant_id, name, address, phone) VALUES ($1,$2,$3,$4) RETURNING id`, t.RestaurantID, name, nullable(trim(b.Address)), nullable(trim(b.Phone))).Scan(&id)
	if isUnique(err) {
		return invalid("name", "A branch with this name already exists.")
	}
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "branch.created", map[string]any{"name": name})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) updateBranch(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b branchBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := b.validate()
	if err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE branches SET name=$3, address=$4, phone=$5 WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID, name, nullable(trim(b.Address)), nullable(trim(b.Phone)))
	if isUnique(err) {
		return invalid("name", "A branch with this name already exists.")
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That branch")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteBranch(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var def bool
	err := s.DB.QueryRow(r.Context(), `SELECT is_default FROM branches WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&def)
	if err != nil {
		return err
	}
	if def {
		return Err(400, "default_branch", "The main branch can't be deleted.")
	}
	// Staff limited to this branch lose it; staff left with no branch fall back to every branch.
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE memberships SET branch_ids = nullif(array_remove(branch_ids, $1::uuid), '{}') WHERE restaurant_id=$2 AND $1::uuid = ANY(branch_ids)`, r.PathValue("id"), t.RestaurantID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM branches WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "branch.deleted", map[string]any{"id": r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- roles

func (s *Server) listRoles(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rows, err := s.DB.Query(r.Context(), `
		SELECT ro.id, ro.name, ro.permissions, ro.is_owner, (SELECT count(*) FROM memberships m WHERE m.role_id = ro.id), ro.max_discount_bp
		FROM roles ro WHERE ro.restaurant_id=$1 ORDER BY ro.is_owner DESC, ro.name`, t.RestaurantID)
	if err != nil {
		return err
	}
	list := []map[string]any{}
	for rows.Next() {
		var id, name string
		var perms []string
		var owner bool
		var members int
		var capBp *int
		if err := rows.Scan(&id, &name, &perms, &owner, &members, &capBp); err != nil {
			return err
		}
		list = append(list, map[string]any{"id": id, "name": name, "permissions": perms, "isOwner": owner, "members": members, "maxDiscountBp": capBp})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"roles": list, "permissions": catalog.Permissions})
}

type roleBody struct {
	Name          string   `json:"name"`
	Permissions   []string `json:"permissions"`
	MaxDiscountBp *int     `json:"maxDiscountBp"`
}

// discountCap checks a role's discount cap: 0 to 100%, and no higher than the cap of whoever sets it.
func (b roleBody) discountCap(t *Tenant) (*int, error) {
	c := b.MaxDiscountBp
	if c != nil && (*c < 0 || *c > 10000) {
		return nil, invalid("maxDiscountBp", "Choose a percentage from 0 to 100, or no limit.")
	}
	if !t.IsOwner && t.MaxDiscountBp != nil && (c == nil || *c > *t.MaxDiscountBp) {
		return nil, Err(403, "forbidden", "You can't give a role a bigger discount limit than your own ("+formatBp(*t.MaxDiscountBp)+").")
	}
	return c, nil
}

// validate also stops privilege escalation: a non-owner can only hand out permissions they hold themselves.
func (b roleBody) validate(t *Tenant) (string, []string, error) {
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return "", nil, err
	}
	if strings.EqualFold(name, "owner") {
		return "", nil, invalid("name", "Owner is reserved. Choose another name.")
	}
	seen := map[string]bool{}
	perms := []string{}
	for _, p := range b.Permissions {
		if !catalog.IsPermission(p) {
			return "", nil, invalid("permissions", "Unknown permission: "+p)
		}
		if !t.Can(p) {
			return "", nil, Err(403, "forbidden", "You can't give a role a permission you don't have yourself.")
		}
		if !seen[p] {
			seen[p] = true
			perms = append(perms, p)
		}
	}
	return name, perms, nil
}

func (s *Server) createRole(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b roleBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, perms, err := b.validate(t)
	if err != nil {
		return err
	}
	capBp, err := b.discountCap(t)
	if err != nil {
		return err
	}
	var id string
	err = s.DB.QueryRow(r.Context(), `INSERT INTO roles (restaurant_id, name, permissions, max_discount_bp) VALUES ($1,$2,$3,$4) RETURNING id`, t.RestaurantID, name, perms, capBp).Scan(&id)
	if isUnique(err) {
		return invalid("name", "A role with this name already exists.")
	}
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "role.created", map[string]any{"name": name, "permissions": perms})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) updateRole(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b roleBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, perms, err := b.validate(t)
	if err != nil {
		return err
	}
	if !t.IsOwner && r.PathValue("id") == t.RoleID {
		return Err(403, "forbidden", "You can't edit your own role.")
	}
	capBp, err := b.discountCap(t)
	if err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE roles SET name=$3, permissions=$4, max_discount_bp=$5 WHERE id::text=$1 AND restaurant_id=$2 AND NOT is_owner`, r.PathValue("id"), t.RestaurantID, name, perms, capBp)
	if isUnique(err) {
		return invalid("name", "A role with this name already exists.")
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That role")
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "role.updated", map[string]any{"name": name, "permissions": perms})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteRole(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var owner bool
	var members int
	err := s.DB.QueryRow(r.Context(), `SELECT is_owner, (SELECT count(*) FROM memberships m WHERE m.role_id=ro.id) + (SELECT count(*) FROM invites i WHERE i.role_id=ro.id AND i.accepted_at IS NULL) FROM roles ro WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&owner, &members)
	if err != nil {
		return err
	}
	if owner {
		return Err(400, "owner_role", "The owner role can't be deleted.")
	}
	if members > 0 {
		return Err(400, "role_in_use", "Move everyone off this role first, including pending invites.")
	}
	if _, err := s.DB.Exec(r.Context(), `DELETE FROM roles WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- helpers

func isUnique(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

// branchIDsFor checks that every id belongs to the restaurant. An empty list means every branch.
func (s *Server) branchIDsFor(ctx context.Context, restaurantID string, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM branches WHERE restaurant_id=$1 AND id::text = ANY($2)`, restaurantID, ids).Scan(&n); err != nil {
		return nil, err
	}
	if n != len(ids) {
		return nil, invalid("branchIds", "One of the branches doesn't exist.")
	}
	return ids, nil
}

// roleInRestaurant returns the role's permissions and owner flag, or not-found.
func (s *Server) roleInRestaurant(ctx context.Context, restaurantID, roleID string) (perms []string, owner bool, err error) {
	err = s.DB.QueryRow(ctx, `SELECT permissions, is_owner FROM roles WHERE id::text=$1 AND restaurant_id=$2`, roleID, restaurantID).Scan(&perms, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, invalid("roleId", "Choose a role.")
	}
	return
}
