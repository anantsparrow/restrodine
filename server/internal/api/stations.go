package api

import (
	"context"
	"net/http"
	"strings"
)

// Kitchen stations: where each dish is cooked, so tickets go to the right screen and printer.

func (s *Server) stationList(ctx context.Context, rid string) ([]map[string]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, name FROM kitchen_stations WHERE restaurant_id=$1 ORDER BY sort, name`, rid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out = append(out, map[string]string{"id": id, "name": name})
	}
	return out, rows.Err()
}

// listStations returns the stations and the menu with where each category and item is cooked.
func (s *Server) listStations(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	stations, err := s.stationList(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	type item struct {
		ID        string  `json:"id"`
		Name      string  `json:"name"`
		StationID *string `json:"stationId"`
	}
	type cat struct {
		ID        string  `json:"id"`
		Name      string  `json:"name"`
		StationID *string `json:"stationId"`
		Items     []item  `json:"items"`
	}
	cats := []*cat{}
	byID := map[string]*cat{}
	rows, err := s.DB.Query(ctx, `SELECT id, name, station_id FROM menu_categories WHERE restaurant_id=$1 ORDER BY sort, created_at`, t.RestaurantID)
	if err != nil {
		return err
	}
	for rows.Next() {
		c := &cat{Items: []item{}}
		if err := rows.Scan(&c.ID, &c.Name, &c.StationID); err != nil {
			rows.Close()
			return err
		}
		cats = append(cats, c)
		byID[c.ID] = c
	}
	rows.Close()
	rows, err = s.DB.Query(ctx, `SELECT id, category_id, name, station_id FROM menu_items WHERE restaurant_id=$1 ORDER BY sort, created_at`, t.RestaurantID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var it item
		var cid string
		if err := rows.Scan(&it.ID, &cid, &it.Name, &it.StationID); err != nil {
			return err
		}
		if c := byID[cid]; c != nil {
			c.Items = append(c.Items, it)
		}
	}
	return ok(w, map[string]any{"stations": stations, "categories": cats})
}

func (s *Server) saveStation(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct{ Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	if strings.EqualFold(name, "main kitchen") {
		return invalid("name", "Main kitchen is where anything without a station goes. Pick another name.")
	}
	id := r.PathValue("id")
	var clash bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM kitchen_stations WHERE restaurant_id=$1 AND lower(name)=lower($2) AND id::text <> $3)`, t.RestaurantID, name, id).Scan(&clash); err != nil {
		return err
	}
	if clash {
		return invalid("name", "There is already a station called "+name+".")
	}
	if id == "" {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM kitchen_stations WHERE restaurant_id=$1`, t.RestaurantID).Scan(&n); err != nil {
			return err
		}
		if n >= 20 {
			return invalid("name", "You can have up to 20 stations.")
		}
		err = s.DB.QueryRow(ctx, `INSERT INTO kitchen_stations (restaurant_id, name, sort) VALUES ($1,$2,$3) RETURNING id`, t.RestaurantID, name, n).Scan(&id)
	} else {
		var tag interface{ RowsAffected() int64 }
		tag, err = s.DB.Exec(ctx, `UPDATE kitchen_stations SET name=$3 WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, name)
		if err == nil && tag.RowsAffected() == 0 {
			return notFound("That station")
		}
	}
	if isUnique(err) {
		return invalid("name", "There is already a station called "+name+".")
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "station.saved", map[string]any{"id": id, "name": name})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deleteStation(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var name string
	if err := s.DB.QueryRow(ctx, `DELETE FROM kitchen_stations WHERE id::text=$1 AND restaurant_id=$2 RETURNING name`, r.PathValue("id"), t.RestaurantID).Scan(&name); err != nil {
		return notFound("That station")
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "station.deleted", map[string]any{"name": name})
	return ok(w, map[string]any{"ok": true})
}

// setRouting saves where categories and items are cooked. A null item station follows its category.
func (s *Server) setRouting(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Categories map[string]*string `json:"categories"`
		Items      map[string]*string `json:"items"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.Categories)+len(b.Items) > 5000 {
		return invalid("items", "Too many changes at once.")
	}
	valid := map[string]bool{}
	list, err := s.stationList(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	for _, st := range list {
		valid[st["id"]] = true
	}
	clean := func(v *string) (*string, error) {
		if v == nil || *v == "" {
			return nil, nil
		}
		if !valid[*v] {
			return nil, invalid("stationId", "One of those stations no longer exists. Refresh and try again.")
		}
		return v, nil
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	for id, st := range b.Categories {
		v, err := clean(st)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE menu_categories SET station_id=$3::uuid WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, v); err != nil {
			return err
		}
	}
	for id, st := range b.Items {
		v, err := clean(st)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE menu_items SET station_id=$3::uuid WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, v); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "station.routing", map[string]any{"categories": len(b.Categories), "items": len(b.Items)})
	return ok(w, map[string]any{"ok": true})
}
