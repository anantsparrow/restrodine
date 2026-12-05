package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// Self-order kiosks: a tablet or touch screen at the counter, opened at /kiosk/{token}.
// The token is the kiosk's only credential, so it is long, random, and can be replaced.

type kioskInfo struct {
	ID        string
	Token     string
	Name      string
	DineIn    bool
	PayOnline bool
	Active    bool
}

type kioskOut struct {
	ID        string     `json:"id"`
	BranchID  string     `json:"branchId"`
	Branch    string     `json:"branch"`
	Name      string     `json:"name"`
	Token     string     `json:"token"`
	DineIn    bool       `json:"dineIn"`
	PayOnline bool       `json:"payOnline"`
	IsActive  bool       `json:"isActive"`
	LastSeen  *time.Time `json:"lastSeenAt"`
	Orders7   int        `json:"orders7"`
}

// findKiosk resolves a kiosk token to the place it orders for: its restaurant and branch.
func (s *Server) findKiosk(ctx context.Context, token string) (*guestPlace, error) {
	if len(token) < 20 {
		return nil, Err(404, "not_found", "This kiosk link isn't valid. Open it again from Devices.")
	}
	var g guestPlace
	k := &kioskInfo{Token: token}
	err := s.DB.QueryRow(ctx, `SELECT re.id, re.name, re.slug, re.currency, re.timezone, re.status, re.address, re.phone, p.features, k.branch_id,
			k.id, k.name, k.dine_in, k.pay_online, k.is_active
		FROM kiosks k JOIN restaurants re ON re.id=k.restaurant_id JOIN plans p ON p.id=re.plan_id WHERE k.token=$1`, token).
		Scan(&g.RestaurantID, &g.Name, &g.Slug, &g.Currency, &g.Timezone, &g.Status, &g.Address, &g.Phone, &g.Features, &g.BranchID,
			&k.ID, &k.Name, &k.DineIn, &k.PayOnline, &k.Active)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, Err(404, "not_found", "This kiosk link isn't valid. It may have been replaced. Open it again from Devices.")
	}
	if err != nil {
		return nil, err
	}
	g.Kiosk = k
	if g.Settings, err = s.loadOrdering(ctx, g.RestaurantID); err != nil {
		return nil, err
	}
	return &g, nil
}

// kioskMenu is what the kiosk screen loads, and reloads every few minutes. Each load marks the kiosk as seen.
func (s *Server) kioskMenu(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	g, err := s.findKiosk(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	_, _ = s.DB.Exec(ctx, `UPDATE kiosks SET last_seen_at=now() WHERE id=$1`, g.Kiosk.ID)
	open, reason := g.orderingOpen()
	var shown []*categoryOut
	var groups any = []any{}
	if open {
		cats, gr, err := s.branchMenu(ctx, g.RestaurantID, g.BranchID)
		if err != nil {
			return err
		}
		groups = gr
		now := localNow(g.Timezone)
		for _, c := range cats {
			if openNow(c.AvailableFrom, c.AvailableTo, now) && len(c.Items) > 0 {
				shown = append(shown, c)
			}
		}
	}
	if shown == nil {
		shown = []*categoryOut{}
	}
	_, _, _, online := s.guestGateway(g.Settings)
	return ok(w, map[string]any{
		"restaurant": map[string]any{"name": g.Name, "currency": g.Currency, "logoUrl": mediaURL(g.Settings.Logo), "accent": g.Settings.Accent},
		"kiosk":      map[string]any{"name": g.Kiosk.Name, "dineIn": g.Kiosk.DineIn, "payOnline": g.Kiosk.PayOnline && online && g.has("online_payments"), "askPhone": g.Settings.AskPhone},
		"open":       open, "reason": reason,
		"categories": shown, "groups": groups, "pairings": s.guestPairings(ctx, g),
	})
}

// ---------------------------------------------------------------- staff: managing kiosks

func (s *Server) listKiosks(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	_, branches, err := s.branchList(ctx, t, "")
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT k.id, k.branch_id, b.name, k.name, k.token, k.dine_in, k.pay_online, k.is_active, k.last_seen_at,
			(SELECT count(*) FROM orders o WHERE o.kiosk_id=k.id AND o.created_at > now() - interval '7 days')
		FROM kiosks k JOIN branches b ON b.id=k.branch_id WHERE k.restaurant_id=$1 ORDER BY b.name, k.name`, t.RestaurantID)
	if err != nil {
		return err
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (kioskOut, error) {
		var k kioskOut
		return k, r.Scan(&k.ID, &k.BranchID, &k.Branch, &k.Name, &k.Token, &k.DineIn, &k.PayOnline, &k.IsActive, &k.LastSeen, &k.Orders7)
	})
	if err != nil {
		return err
	}
	list := []kioskOut{}
	for _, k := range all {
		if t.CanBranch(k.BranchID) {
			list = append(list, k)
		}
	}
	o, err := s.loadOrdering(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	_, _, _, online := s.guestGateway(o)
	return ok(w, map[string]any{"kiosks": list, "branches": branches, "onlinePayments": online && t.Has("online_payments")})
}

func (s *Server) saveKiosk(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID  string `json:"branchId"`
		Name      string `json:"name"`
		DineIn    *bool  `json:"dineIn"`
		PayOnline bool   `json:"payOnline"`
		IsActive  *bool  `json:"isActive"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	var clash bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM kiosks WHERE restaurant_id=$1 AND lower(name)=lower($2) AND id::text<>$3)`, t.RestaurantID, name, r.PathValue("id")).Scan(&clash); err != nil {
		return err
	}
	if clash {
		return invalid("name", "You already have a kiosk called "+name+".")
	}
	dineIn := b.DineIn == nil || *b.DineIn
	active := b.IsActive == nil || *b.IsActive
	if b.PayOnline && !t.Has("online_payments") {
		return invalid("payOnline", "Online payments aren't on your plan. Guests will pay at the counter.")
	}
	id := r.PathValue("id")
	if id == "" {
		branch, err := s.branchFor(ctx, t, b.BranchID)
		if err != nil {
			return err
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM kiosks WHERE branch_id=$1`, branch).Scan(&n); err != nil {
			return err
		}
		if n >= 20 {
			return invalid("name", "A branch can have up to 20 kiosks.")
		}
		err = s.DB.QueryRow(ctx, `INSERT INTO kiosks (restaurant_id, branch_id, name, token, dine_in, pay_online, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
			t.RestaurantID, branch, name, randomToken(24), dineIn, b.PayOnline, active).Scan(&id)
		if isUnique(err) {
			return invalid("name", "You already have a kiosk called "+name+".")
		}
		if err != nil {
			return err
		}
	} else {
		var branch string
		if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM kiosks WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch); err != nil || !t.CanBranch(branch) {
			return notFound("That kiosk")
		}
		_, err := s.DB.Exec(ctx, `UPDATE kiosks SET name=$2, dine_in=$3, pay_online=$4, is_active=$5 WHERE id::text=$1`, id, name, dineIn, b.PayOnline, active)
		if isUnique(err) {
			return invalid("name", "You already have a kiosk called "+name+".")
		}
		if err != nil {
			return err
		}
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "kiosk.saved", map[string]any{"id": id, "name": name, "active": active})
	return ok(w, map[string]any{"id": id})
}

// resetKiosk gives a kiosk a new link. The old link stops working at once, e.g. after a tablet is lost.
func (s *Server) resetKiosk(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM kiosks WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch); err != nil || !t.CanBranch(branch) {
		return notFound("That kiosk")
	}
	token := randomToken(24)
	if _, err := s.DB.Exec(ctx, `UPDATE kiosks SET token=$2, last_seen_at=NULL WHERE id::text=$1`, id, token); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "kiosk.link_reset", map[string]any{"id": id})
	return ok(w, map[string]any{"token": token})
}

func (s *Server) deleteKiosk(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var branch, name string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id, name FROM kiosks WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch, &name); err != nil || !t.CanBranch(branch) {
		return notFound("That kiosk")
	}
	// Orders keep their figures; kiosk_id is cleared by the foreign key.
	if _, err := s.DB.Exec(ctx, `DELETE FROM kiosks WHERE id::text=$1`, id); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "kiosk.deleted", map[string]any{"id": id, "name": name})
	return ok(w, map[string]any{})
}
