package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

/*
Per-branch menus. Every branch shares the restaurant's menu; a branch can hide a dish it doesn't serve, mark a dish
sold out for itself, and charge its own price (a mall outlet charging more). The menu's own "available" switch still
applies everywhere. Guests, the POS, the captain app and the kiosk all read the menu through branchMenu.
*/

type branchItem struct {
	Hidden        bool             `json:"hidden"`
	SoldOut       bool             `json:"soldOut"`
	Price         *int64           `json:"price"`
	VariantPrices map[string]int64 `json:"variantPrices"`
}

func (s *Server) branchOverrides(ctx context.Context, q dbtx, branchID string) (map[string]branchItem, error) {
	out := map[string]branchItem{}
	if branchID == "" {
		return out, nil
	}
	rows, err := q.Query(ctx, `SELECT item_id::text, hidden, sold_out, price, variant_prices FROM menu_item_branches WHERE branch_id::text=$1`, branchID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var b branchItem
		var raw []byte
		if err := rows.Scan(&id, &b.Hidden, &b.SoldOut, &b.Price, &raw); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(raw, &b.VariantPrices)
		out[id] = b
	}
	return out, rows.Err()
}

// branchMenu is the menu as one branch sells it: hidden dishes gone, its sold-out dishes unavailable, its prices.
func (s *Server) branchMenu(ctx context.Context, restaurantID, branchID string) ([]*categoryOut, []*groupOut, error) {
	cats, groups, err := s.loadMenu(ctx, restaurantID, true)
	if err != nil || branchID == "" {
		return cats, groups, err
	}
	ov, err := s.branchOverrides(ctx, s.DB, branchID)
	if err != nil || len(ov) == 0 {
		return cats, groups, err
	}
	for _, c := range cats {
		kept := c.Items[:0]
		for _, it := range c.Items {
			o, has := ov[it.ID]
			if !has {
				kept = append(kept, it)
				continue
			}
			if o.Hidden {
				continue
			}
			if o.SoldOut {
				it.IsAvailable = false
			}
			if o.Price != nil {
				it.Price = *o.Price
			}
			for i := range it.Variants {
				if p, ok := o.VariantPrices[it.Variants[i].ID]; ok {
					it.Variants[i].Price = p
				}
			}
			kept = append(kept, it)
		}
		c.Items = kept
	}
	return cats, groups, nil
}

func (s *Server) branchCount(ctx context.Context, rid string) int {
	var n int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM branches WHERE restaurant_id=$1`, rid).Scan(&n)
	return n
}

// GET /menu/items/{id}/branches: the dish in each branch the staff member can see.
func (s *Server) getItemBranches(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var exists bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM menu_items WHERE id::text=$1 AND restaurant_id=$2)`, id, t.RestaurantID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return notFound("That dish")
	}
	rows, err := s.DB.Query(ctx, `SELECT b.id::text, b.name, coalesce(m.hidden,false), coalesce(m.sold_out,false), m.price, coalesce(m.variant_prices,'{}')
		FROM branches b LEFT JOIN menu_item_branches m ON m.branch_id=b.id AND m.item_id::text=$2
		WHERE b.restaurant_id=$1 ORDER BY b.is_default DESC, b.name`, t.RestaurantID, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var bid, name string
		var bi branchItem
		var raw []byte
		if err := rows.Scan(&bid, &name, &bi.Hidden, &bi.SoldOut, &bi.Price, &raw); err != nil {
			return err
		}
		if !t.CanBranch(bid) {
			continue
		}
		bi.VariantPrices = map[string]int64{}
		_ = json.Unmarshal(raw, &bi.VariantPrices)
		list = append(list, map[string]any{"branchId": bid, "name": name, "hidden": bi.Hidden, "soldOut": bi.SoldOut, "price": bi.Price, "variantPrices": bi.VariantPrices})
	}
	return ok(w, map[string]any{"branches": list})
}

// PUT /menu/items/{id}/branches: hide, price and sold-out per branch (menu.manage).
func (s *Server) putItemBranches(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Branches []struct {
			BranchID      string           `json:"branchId"`
			Hidden        bool             `json:"hidden"`
			SoldOut       bool             `json:"soldOut"`
			Price         *int64           `json:"price"`
			VariantPrices map[string]int64 `json:"variantPrices"`
		} `json:"branches"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	variants := map[string]bool{}
	rows, err := s.DB.Query(ctx, `SELECT v.id::text FROM item_variants v JOIN menu_items i ON i.id=v.item_id WHERE i.id::text=$1 AND i.restaurant_id=$2`, id, t.RestaurantID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			rows.Close()
			return err
		}
		variants[v] = true
	}
	rows.Close()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM menu_items WHERE id::text=$1 AND restaurant_id=$2)`, id, t.RestaurantID).Scan(&exists); err != nil || !exists {
		return notFound("That dish")
	}
	for i, br := range b.Branches {
		if !t.CanBranch(br.BranchID) {
			return notFound("That branch")
		}
		if br.Price != nil && (*br.Price < 0 || *br.Price > 100_000_000) {
			return invalid("branches."+itoa(i)+".price", "Enter a price.")
		}
		vp := map[string]int64{}
		for vid, p := range br.VariantPrices {
			if !variants[vid] || p < 0 || p > 100_000_000 {
				return invalid("branches."+itoa(i)+".price", "Enter a price for each size.")
			}
			vp[vid] = p
		}
		raw, _ := json.Marshal(vp)
		if !br.Hidden && !br.SoldOut && br.Price == nil && len(vp) == 0 {
			_, err = tx.Exec(ctx, `DELETE FROM menu_item_branches WHERE item_id::text=$1 AND branch_id::text=$2`, id, br.BranchID)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO menu_item_branches (item_id, branch_id, restaurant_id, hidden, sold_out, price, variant_prices)
				SELECT $1::uuid, b.id, $3, $4, $5, $6, $7 FROM branches b WHERE b.id::text=$2 AND b.restaurant_id=$3
				ON CONFLICT (item_id, branch_id) DO UPDATE SET hidden=$4, sold_out=$5, price=$6, variant_prices=$7, updated_at=now()`,
				id, br.BranchID, t.RestaurantID, br.Hidden, br.SoldOut, br.Price, raw)
		}
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, Kind: "menu", ID: id})
	return s.getItemBranches(w, r)
}

// POST /menu/items/{id}/sold-out {soldOut, branchId}: the quick switch for the kitchen, the counter and waiters.
// With more than one branch it marks the dish for the staff member's branch; with one, for the whole menu.
func (s *Server) setSoldOut(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		SoldOut  bool   `json:"soldOut"`
		BranchID string `json:"branchId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var name string
	if err := s.DB.QueryRow(ctx, `SELECT name FROM menu_items WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&name); err != nil {
		return notFound("That dish")
	}
	scope, evBranch := "menu", ""
	if s.branchCount(ctx, t.RestaurantID) > 1 {
		branch, err := s.branchFor(ctx, t, b.BranchID)
		if err != nil {
			return err
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO menu_item_branches (item_id, branch_id, restaurant_id, sold_out) VALUES ($1::uuid, $2::uuid, $3, $4)
			ON CONFLICT (item_id, branch_id) DO UPDATE SET sold_out=$4, updated_at=now()`, id, branch, t.RestaurantID, b.SoldOut); err != nil {
			return err
		}
		// A row that changes nothing any more is dropped, so the branch follows the menu again.
		_, _ = s.DB.Exec(ctx, `DELETE FROM menu_item_branches WHERE item_id::text=$1 AND branch_id::text=$2 AND NOT hidden AND NOT sold_out AND price IS NULL AND variant_prices='{}'::jsonb`, id, branch)
		scope, evBranch = "branch", branch
	} else if _, err := s.DB.Exec(ctx, `UPDATE menu_items SET is_available=$3, updated_at=now() WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, !b.SoldOut); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "menu.sold_out", map[string]any{"itemId": id, "soldOut": b.SoldOut, "scope": scope})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: evBranch, Kind: "menu", ID: id})
	return ok(w, map[string]any{"ok": true, "scope": scope, "name": strings.TrimSpace(name)})
}

// GET /sold-out?branchId=: every dish with whether it can be sold in the branch, for the sold-out switchboard.
func (s *Server) soldOutBoard(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch := ""
	if s.branchCount(ctx, t.RestaurantID) > 1 {
		b, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
		if err != nil {
			return err
		}
		branch = b
	}
	cats, _, err := s.branchMenu(ctx, t.RestaurantID, branch)
	if err != nil {
		return err
	}
	out := []map[string]any{}
	for _, c := range cats {
		items := []map[string]any{}
		for _, it := range c.Items {
			items = append(items, map[string]any{"id": it.ID, "name": it.Name, "diet": it.Diet, "available": it.IsAvailable, "code": it.Code})
		}
		if len(items) > 0 {
			out = append(out, map[string]any{"id": c.ID, "name": c.Name, "items": items})
		}
	}
	branches, err := s.namedList(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"categories": out, "branchId": branch, "branches": branches})
}
