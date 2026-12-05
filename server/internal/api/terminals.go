package api

import (
	"context"
	"net/http"
)

// POS terminals: several tills at one branch, each with its own cash drawer and Z report.
// Without terminals a branch has one register, as before.

type terminalOut struct {
	ID       string `json:"id"`
	BranchID string `json:"branchId"`
	Name     string `json:"name"`
	IsActive bool   `json:"isActive"`
	Open     bool   `json:"registerOpen"`
}

// terminalFor checks a terminal asked for by a POS. "" means the branch's own register.
func (s *Server) terminalFor(ctx context.Context, q dbtx, t *Tenant, branch, asked string) (*string, error) {
	if asked == "" {
		return nil, nil
	}
	if !t.Has("multi_pos") {
		return nil, Err(403, "feature", "Multiple POS terminals aren't on your plan.")
	}
	var active bool
	if err := q.QueryRow(ctx, `SELECT is_active FROM pos_terminals WHERE id::text=$1 AND branch_id::text=$2 AND restaurant_id=$3`, asked, branch, t.RestaurantID).Scan(&active); err != nil {
		return nil, Err(409, "terminal_gone", "This POS terminal no longer exists at this branch. Choose another one.")
	}
	if !active {
		return nil, Err(409, "terminal_off", "This POS terminal is switched off. Choose another one.")
	}
	return &asked, nil
}

func (s *Server) terminalList(ctx context.Context, t *Tenant, branch string) ([]terminalOut, error) {
	out := []terminalOut{}
	if !t.Has("multi_pos") {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT pt.id, pt.branch_id, pt.name, pt.is_active, EXISTS (SELECT 1 FROM register_sessions rs WHERE rs.terminal_id=pt.id AND rs.closed_at IS NULL)
		FROM pos_terminals pt WHERE pt.restaurant_id=$1 AND ($2 = '' OR pt.branch_id::text=$2) ORDER BY pt.name`, t.RestaurantID, branch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var x terminalOut
		if err := rows.Scan(&x.ID, &x.BranchID, &x.Name, &x.IsActive, &x.Open); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func (s *Server) listTerminals(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	_, branches, err := s.branchList(ctx, t, "")
	if err != nil {
		return err
	}
	all, err := s.terminalList(ctx, t, "")
	if err != nil {
		return err
	}
	list := []terminalOut{}
	for _, x := range all {
		if t.CanBranch(x.BranchID) {
			list = append(list, x)
		}
	}
	return ok(w, map[string]any{"terminals": list, "branches": branches})
}

func (s *Server) saveTerminal(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID string `json:"branchId"`
		Name     string `json:"name"`
		IsActive *bool  `json:"isActive"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	id := r.PathValue("id")
	// Names are compared without case, so "Till 2" and "till 2" can't both exist at a branch.
	var clash bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pos_terminals x WHERE x.restaurant_id=$1 AND lower(x.name)=lower($2) AND x.id::text<>$3
		AND x.branch_id = coalesce((SELECT branch_id FROM pos_terminals WHERE id::text=$3), (SELECT id FROM branches WHERE id::text=$4 AND restaurant_id=$1), (SELECT id FROM branches WHERE restaurant_id=$1 AND is_default)))`,
		t.RestaurantID, name, id, b.BranchID).Scan(&clash); err != nil {
		return err
	}
	if clash {
		return invalid("name", "This branch already has a terminal called "+name+".")
	}
	if id == "" {
		branch, err := s.branchFor(ctx, t, b.BranchID)
		if err != nil {
			return err
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM pos_terminals WHERE branch_id=$1`, branch).Scan(&n); err != nil {
			return err
		}
		if n >= 30 {
			return invalid("name", "A branch can have up to 30 terminals.")
		}
		err = s.DB.QueryRow(ctx, `INSERT INTO pos_terminals (restaurant_id, branch_id, name) VALUES ($1,$2,$3) RETURNING id`, t.RestaurantID, branch, name).Scan(&id)
		if isUnique(err) {
			return invalid("name", "This branch already has a terminal called "+name+".")
		}
		if err != nil {
			return err
		}
	} else {
		var branch string
		var open bool
		if err := s.DB.QueryRow(ctx, `SELECT branch_id, EXISTS (SELECT 1 FROM register_sessions WHERE terminal_id=pt.id AND closed_at IS NULL) FROM pos_terminals pt WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch, &open); err != nil || !t.CanBranch(branch) {
			return notFound("That terminal")
		}
		active := b.IsActive == nil || *b.IsActive
		if !active && open {
			return Err(409, "register_open", "Close this terminal's register before switching it off.")
		}
		_, err := s.DB.Exec(ctx, `UPDATE pos_terminals SET name=$2, is_active=$3 WHERE id::text=$1`, id, name, active)
		if isUnique(err) {
			return invalid("name", "This branch already has a terminal called "+name+".")
		}
		if err != nil {
			return err
		}
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "terminal.saved", map[string]any{"id": id, "name": name})
	return ok(w, map[string]any{"id": id})
}
