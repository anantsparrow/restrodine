package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
)

// branchFor picks the branch a floor request is about: the one asked for, or the member's first branch.
func (s *Server) branchFor(ctx context.Context, t *Tenant, asked string) (string, error) {
	if asked != "" {
		var ok bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM branches WHERE id::text=$1 AND restaurant_id=$2)`, asked, t.RestaurantID).Scan(&ok); err != nil {
			return "", err
		}
		if !ok || !t.CanBranch(asked) {
			return "", notFound("That branch")
		}
		return asked, nil
	}
	var id string
	err := s.DB.QueryRow(ctx, `SELECT id FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name LIMIT 1`, t.RestaurantID, t.BranchIDs).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", Err(403, "no_branch", "You don't have access to any branch.")
	}
	return id, err
}

type tableOut struct {
	ID       string  `json:"id"`
	AreaID   *string `json:"areaId"`
	Name     string  `json:"name"`
	Seats    int     `json:"seats"`
	QRToken  string  `json:"qrToken"`
	IsActive bool    `json:"isActive"`
}

func (s *Server) listTables(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	branches := []map[string]any{}
	rows, err := s.DB.Query(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return err
		}
		branches = append(branches, map[string]any{"id": id, "name": name})
	}
	rows.Close()
	areas := []map[string]any{}
	rows, err = s.DB.Query(ctx, `SELECT id, name FROM areas WHERE branch_id=$1 ORDER BY sort, name`, branch)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return err
		}
		areas = append(areas, map[string]any{"id": id, "name": name})
	}
	rows.Close()
	tables := []tableOut{}
	rows, err = s.DB.Query(ctx, `SELECT id, area_id, name, seats, qr_token, is_active FROM tables WHERE branch_id=$1 ORDER BY sort, length(name), name`, branch)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var x tableOut
		if err := rows.Scan(&x.ID, &x.AreaID, &x.Name, &x.Seats, &x.QRToken, &x.IsActive); err != nil {
			return err
		}
		tables = append(tables, x)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var total int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM tables WHERE restaurant_id=$1`, t.RestaurantID).Scan(&total)
	var lim any
	if l, ok := t.Limit("tables"); ok {
		lim = l
	}
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "areas": areas, "tables": tables, "slug": t.Slug, "total": total, "limit": lim})
}

func (s *Server) checkTableRoom(ctx context.Context, t *Tenant, adding int) error {
	lim, ok := t.Limit("tables")
	if !ok {
		return nil
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tables WHERE restaurant_id=$1`, t.RestaurantID).Scan(&n); err != nil {
		return err
	}
	if n+adding > lim {
		return Err(403, "limit_reached", "Your plan allows "+itoa(lim)+" tables and you have "+itoa(n)+". Upgrade to add more.")
	}
	return nil
}

// areaIn checks that an area (optional) belongs to the branch.
func (s *Server) areaIn(ctx context.Context, branch string, area *string) (*string, error) {
	if area == nil || *area == "" {
		return nil, nil
	}
	var ok bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM areas WHERE id::text=$1 AND branch_id::text=$2)`, *area, branch).Scan(&ok); err != nil {
		return nil, err
	}
	if !ok {
		return nil, invalid("areaId", "Choose an area in this branch.")
	}
	return area, nil
}

func (s *Server) createArea(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct{ BranchID, Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(r.Context(), t, b.BranchID)
	if err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	var id string
	err = s.DB.QueryRow(r.Context(), `INSERT INTO areas (restaurant_id, branch_id, name, sort) VALUES ($1,$2,$3, coalesce((SELECT max(sort)+1 FROM areas WHERE branch_id=$2),0)) RETURNING id`, t.RestaurantID, branch, name).Scan(&id)
	if isUnique(err) {
		return invalid("name", "This branch already has an area with that name.")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) updateArea(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct{ Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE areas SET name=$3 WHERE id::text=$1 AND restaurant_id=$2 AND ($4::text[] IS NULL OR branch_id::text = ANY($4))`, r.PathValue("id"), t.RestaurantID, name, t.BranchIDs)
	if isUnique(err) {
		return invalid("name", "This branch already has an area with that name.")
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That area")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteArea(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM areas WHERE id::text=$1 AND restaurant_id=$2 AND ($3::text[] IS NULL OR branch_id::text = ANY($3))`, r.PathValue("id"), t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That area")
	}
	return ok(w, map[string]any{"ok": true})
}

type tableBody struct {
	BranchID string  `json:"branchId"`
	AreaID   *string `json:"areaId"`
	Name     string  `json:"name"`
	Seats    int     `json:"seats"`
	IsActive *bool   `json:"isActive"`
	// Bulk: Prefix plus numbers From..To ("T" 1..12 makes T1 to T12).
	Prefix string `json:"prefix"`
	From   int    `json:"from"`
	To     int    `json:"to"`
}

func (s *Server) createTables(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b tableBody
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	area, err := s.areaIn(ctx, branch, b.AreaID)
	if err != nil {
		return err
	}
	if b.Seats == 0 {
		b.Seats = 4
	}
	if b.Seats < 1 || b.Seats > 100 {
		return invalid("seats", "Use 1 to 100 seats.")
	}
	names := []string{}
	if b.To > 0 {
		if b.From < 0 || b.To < b.From || b.To-b.From >= 200 {
			return invalid("to", "Make up to 200 tables at once.")
		}
		prefix := strings.TrimSpace(b.Prefix)
		if len(prefix) > 20 {
			return invalid("prefix", "Keep the prefix short.")
		}
		for i := b.From; i <= b.To; i++ {
			names = append(names, prefix+itoa(i))
		}
	} else {
		name, err := requireName("name", b.Name, 30)
		if err != nil {
			return err
		}
		names = append(names, name)
	}
	if err := s.checkTableRoom(ctx, t, len(names)); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	created := 0
	for _, n := range names {
		tag, err := tx.Exec(ctx, `INSERT INTO tables (restaurant_id, branch_id, area_id, name, seats, qr_token, sort)
			VALUES ($1,$2,$3,$4,$5,$6, coalesce((SELECT max(sort)+1 FROM tables WHERE branch_id=$2),0)) ON CONFLICT (branch_id, name) DO NOTHING`,
			t.RestaurantID, branch, area, n, b.Seats, randomToken(12))
		if err != nil {
			return err
		}
		created += int(tag.RowsAffected())
	}
	if created == 0 {
		return invalid("name", "This branch already has tables with those names.")
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"created": created, "skipped": len(names) - created})
}

func (s *Server) updateTable(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM tables WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&branch); err != nil {
		return err
	}
	if !t.CanBranch(branch) {
		return notFound("That table")
	}
	var b tableBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 30)
	if err != nil {
		return err
	}
	if b.Seats < 1 || b.Seats > 100 {
		return invalid("seats", "Use 1 to 100 seats.")
	}
	area, err := s.areaIn(ctx, branch, b.AreaID)
	if err != nil {
		return err
	}
	active := b.IsActive == nil || *b.IsActive
	_, err = s.DB.Exec(ctx, `UPDATE tables SET name=$2, seats=$3, area_id=$4, is_active=$5 WHERE id::text=$1`, r.PathValue("id"), name, b.Seats, area, active)
	if isUnique(err) {
		return invalid("name", "This branch already has a table with that name.")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteTable(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM tables WHERE id::text=$1 AND restaurant_id=$2 AND ($3::text[] IS NULL OR branch_id::text = ANY($3))`, r.PathValue("id"), t.RestaurantID, t.BranchIDs)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That table")
	}
	return ok(w, map[string]any{"ok": true})
}

// newQR retires a table's printed QR code (lost or photographed) by giving it a new link.
func (s *Server) newQR(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	token := randomToken(12)
	tag, err := s.DB.Exec(r.Context(), `UPDATE tables SET qr_token=$4 WHERE id::text=$1 AND restaurant_id=$2 AND ($3::text[] IS NULL OR branch_id::text = ANY($3))`, r.PathValue("id"), t.RestaurantID, t.BranchIDs, token)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That table")
	}
	// A new QR retires the printed one: the table's own /q/ code goes too, and a fresh one is made on demand.
	if _, err := s.DB.Exec(r.Context(), `UPDATE qr_codes SET disabled_at=now() WHERE own AND table_id::text=$1 AND restaurant_id=$2 AND disabled_at IS NULL`, r.PathValue("id"), t.RestaurantID); err != nil {
		return err
	}
	return ok(w, map[string]any{"qrToken": token})
}
