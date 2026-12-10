package api

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Allergens are the 14 the EU requires restaurants to declare; most other markets use the same list.
var Allergens = []string{"gluten", "crustaceans", "eggs", "fish", "peanuts", "soy", "milk", "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs"}

var diets = map[string]bool{"veg": true, "non_veg": true, "egg": true, "vegan": true}

type variantOut struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Price int64  `json:"price"`
}

type itemOut struct {
	ID          string       `json:"id"`
	CategoryID  string       `json:"categoryId"`
	Name        string       `json:"name"`
	Description string       `json:"description"`
	Price       int64        `json:"price"`
	Image       *string      `json:"image"`
	ImageURL    *string      `json:"imageUrl"`
	Diet        *string      `json:"diet"`
	Allergens   []string     `json:"allergens"`
	IsAvailable bool         `json:"isAvailable"`
	IsActive    bool         `json:"isActive"`
	Variants    []variantOut `json:"variants"`
	GroupIDs    []string     `json:"groupIds"`
	// GroupOptions: for a group this dish offers only some choices of, the ones it offers.
	GroupOptions map[string][]string `json:"groupOptions,omitempty"`
	TaxGroupID   *string             `json:"taxGroupId"`
	Code         *string             `json:"code"`
	Jain         bool                `json:"jain"`
	Packaging    int64               `json:"packaging"`
}

type categoryOut struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	Description   string     `json:"description"`
	IsActive      bool       `json:"isActive"`
	AvailableFrom *string    `json:"availableFrom"`
	AvailableTo   *string    `json:"availableTo"`
	Items         []*itemOut `json:"items"`
}

type optionOut struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Price       int64  `json:"price"`
	IsAvailable bool   `json:"isAvailable"`
}

type groupOut struct {
	ID      string      `json:"id"`
	Name    string      `json:"name"`
	Min     int         `json:"min"`
	Max     int         `json:"max"`
	Options []optionOut `json:"options"`
}

// loadMenu reads a restaurant's whole menu: categories with items, variants and add-on groups.
// activeOnly drops hidden categories and items (for guests).
func (s *Server) loadMenu(ctx context.Context, restaurantID string, activeOnly bool) ([]*categoryOut, []*groupOut, error) {
	cats := []*categoryOut{}
	byCat := map[string]*categoryOut{}
	rows, err := s.DB.Query(ctx, `SELECT id, name, description, is_active, to_char(available_from,'HH24:MI'), to_char(available_to,'HH24:MI') FROM menu_categories WHERE restaurant_id=$1 AND ($2 = false OR is_active) ORDER BY sort, created_at`, restaurantID, activeOnly)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		c := &categoryOut{Items: []*itemOut{}}
		if err := rows.Scan(&c.ID, &c.Name, &c.Description, &c.IsActive, &c.AvailableFrom, &c.AvailableTo); err != nil {
			rows.Close()
			return nil, nil, err
		}
		cats = append(cats, c)
		byCat[c.ID] = c
	}
	rows.Close()

	byItem := map[string]*itemOut{}
	rows, err = s.DB.Query(ctx, `SELECT id, category_id, name, description, price, image, diet, allergens, is_available, is_active, tax_group_id, code, jain, packaging FROM menu_items WHERE restaurant_id=$1 AND ($2 = false OR is_active) ORDER BY sort, created_at`, restaurantID, activeOnly)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		it := &itemOut{Variants: []variantOut{}, GroupIDs: []string{}}
		if err := rows.Scan(&it.ID, &it.CategoryID, &it.Name, &it.Description, &it.Price, &it.Image, &it.Diet, &it.Allergens, &it.IsAvailable, &it.IsActive, &it.TaxGroupID, &it.Code, &it.Jain, &it.Packaging); err != nil {
			rows.Close()
			return nil, nil, err
		}
		it.ImageURL = mediaURL(it.Image)
		if c := byCat[it.CategoryID]; c != nil {
			c.Items = append(c.Items, it)
			byItem[it.ID] = it
		}
	}
	rows.Close()

	rows, err = s.DB.Query(ctx, `SELECT v.id, v.item_id, v.name, v.price FROM item_variants v JOIN menu_items i ON i.id=v.item_id WHERE i.restaurant_id=$1 ORDER BY v.sort, v.name`, restaurantID)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var v variantOut
		var itemID string
		if err := rows.Scan(&v.ID, &itemID, &v.Name, &v.Price); err != nil {
			rows.Close()
			return nil, nil, err
		}
		if it := byItem[itemID]; it != nil {
			it.Variants = append(it.Variants, v)
		}
	}
	rows.Close()

	// Only choices that still exist count; if none of a dish's picks are left, it offers the whole group.
	rows, err = s.DB.Query(ctx, `SELECT img.item_id, img.group_id,
		(SELECT array_agg(o.id::text ORDER BY o.sort, o.name) FROM modifier_options o WHERE o.group_id=img.group_id AND o.id = ANY(img.option_ids))
		FROM item_modifier_groups img JOIN menu_items i ON i.id=img.item_id WHERE i.restaurant_id=$1 ORDER BY img.sort`, restaurantID)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var itemID, groupID string
		var only []string
		if err := rows.Scan(&itemID, &groupID, &only); err != nil {
			rows.Close()
			return nil, nil, err
		}
		if it := byItem[itemID]; it != nil {
			it.GroupIDs = append(it.GroupIDs, groupID)
			if len(only) > 0 {
				if it.GroupOptions == nil {
					it.GroupOptions = map[string][]string{}
				}
				it.GroupOptions[groupID] = only
			}
		}
	}
	rows.Close()

	groups := []*groupOut{}
	byGroup := map[string]*groupOut{}
	rows, err = s.DB.Query(ctx, `SELECT id, name, min_select, max_select FROM modifier_groups WHERE restaurant_id=$1 ORDER BY name`, restaurantID)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		g := &groupOut{Options: []optionOut{}}
		if err := rows.Scan(&g.ID, &g.Name, &g.Min, &g.Max); err != nil {
			rows.Close()
			return nil, nil, err
		}
		groups = append(groups, g)
		byGroup[g.ID] = g
	}
	rows.Close()
	rows, err = s.DB.Query(ctx, `SELECT o.id, o.group_id, o.name, o.price, o.is_available FROM modifier_options o JOIN modifier_groups g ON g.id=o.group_id WHERE g.restaurant_id=$1 ORDER BY o.sort, o.name`, restaurantID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var o optionOut
		var gid string
		if err := rows.Scan(&o.ID, &gid, &o.Name, &o.Price, &o.IsAvailable); err != nil {
			return nil, nil, err
		}
		if g := byGroup[gid]; g != nil {
			g.Options = append(g.Options, o)
		}
	}
	return cats, groups, rows.Err()
}

func (s *Server) itemCount(ctx context.Context, restaurantID string) (int, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM menu_items WHERE restaurant_id=$1`, restaurantID).Scan(&n)
	return n, err
}

func (s *Server) getMenu(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	cats, groups, err := s.loadMenu(r.Context(), t.RestaurantID, false)
	if err != nil {
		return err
	}
	n, err := s.itemCount(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	var lim any
	if l, ok := t.Limit("menu_items"); ok {
		lim = l
	}
	taxGroups, err := s.taxGroups(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"categories": cats, "groups": groups, "allergens": Allergens, "currency": t.Currency, "itemCount": n, "itemLimit": lim, "taxGroups": taxGroups, "ai": s.aiEnabled(), "library": len(s.lib().dishes)})
}

// ---------------------------------------------------------------- categories

var hhmm = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

type categoryBody struct {
	Name          string  `json:"name"`
	Description   string  `json:"description"`
	IsActive      *bool   `json:"isActive"`
	AvailableFrom *string `json:"availableFrom"`
	AvailableTo   *string `json:"availableTo"`
}

func (b *categoryBody) validate() error {
	var err error
	if b.Name, err = requireName("name", b.Name, 60); err != nil {
		return err
	}
	if len(b.Description) > 300 {
		return invalid("description", "Keep the description under 300 characters.")
	}
	from, to := trim(b.AvailableFrom), trim(b.AvailableTo)
	if (from == "") != (to == "") {
		return invalid("availableFrom", "Set both times, or neither.")
	}
	if from != "" && (!hhmm.MatchString(from) || !hhmm.MatchString(to)) {
		return invalid("availableFrom", "Use times like 07:30.")
	}
	if from != "" && from == to {
		return invalid("availableTo", "The end time must differ from the start.")
	}
	b.AvailableFrom, b.AvailableTo = nullable(from), nullable(to)
	return nil
}

func (s *Server) createCategory(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b categoryBody
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := b.validate(); err != nil {
		return err
	}
	var id string
	err := s.DB.QueryRow(r.Context(), `INSERT INTO menu_categories (restaurant_id, name, description, available_from, available_to, sort)
		VALUES ($1,$2,$3,$4::time,$5::time, coalesce((SELECT max(sort)+1 FROM menu_categories WHERE restaurant_id=$1), 0)) RETURNING id`,
		t.RestaurantID, b.Name, strings.TrimSpace(b.Description), b.AvailableFrom, b.AvailableTo).Scan(&id)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) updateCategory(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b categoryBody
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := b.validate(); err != nil {
		return err
	}
	active := true
	if b.IsActive != nil {
		active = *b.IsActive
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE menu_categories SET name=$3, description=$4, is_active=$5, available_from=$6::time, available_to=$7::time WHERE id::text=$1 AND restaurant_id=$2`,
		r.PathValue("id"), t.RestaurantID, b.Name, strings.TrimSpace(b.Description), active, b.AvailableFrom, b.AvailableTo)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That category")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteCategory(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var items int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM menu_items WHERE category_id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&items); err != nil {
		return err
	}
	if items > 0 {
		return Err(400, "not_empty", "Move or delete the "+itoa(items)+" items in this category first.")
	}
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM menu_categories WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That category")
	}
	return ok(w, map[string]any{"ok": true})
}

// reorder sets sort = position for ids that belong to the restaurant, in one statement.
func (s *Server) reorder(ctx context.Context, table, restaurantID string, ids []string) error {
	if len(ids) > 1000 {
		return invalid("ids", "Too many items.")
	}
	_, err := s.DB.Exec(ctx, `UPDATE `+table+` x SET sort = o.pos FROM unnest($2::text[]) WITH ORDINALITY AS o(id, pos) WHERE x.id::text = o.id AND x.restaurant_id = $1`, restaurantID, ids)
	return err
}

func (s *Server) reorderCategories(w http.ResponseWriter, r *http.Request) error {
	var b struct{ IDs []string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.reorder(r.Context(), "menu_categories", tenantOf(r).RestaurantID, b.IDs); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) reorderItems(w http.ResponseWriter, r *http.Request) error {
	var b struct{ IDs []string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.reorder(r.Context(), "menu_items", tenantOf(r).RestaurantID, b.IDs); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- items

type itemBody struct {
	CategoryID  string   `json:"categoryId"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Price       int64    `json:"price"`
	Image       *string  `json:"image"`
	Diet        *string  `json:"diet"`
	Allergens   []string `json:"allergens"`
	IsAvailable *bool    `json:"isAvailable"`
	IsActive    *bool    `json:"isActive"`
	TaxGroupID  *string  `json:"taxGroupId"`
	Code        *string  `json:"code"`
	Jain        bool     `json:"jain"`
	Packaging   int64    `json:"packaging"`
	Variants    []struct {
		ID    *string `json:"id"`
		Name  string  `json:"name"`
		Price int64   `json:"price"`
	} `json:"variants"`
	GroupIDs []string `json:"groupIds"`
	// GroupOptions limits a group to some of its choices for this dish; a group left out offers them all.
	GroupOptions map[string][]string `json:"groupOptions"`
}

const maxPrice = 100_000_000_00

var itemCodeRe = regexp.MustCompile(`^[A-Z0-9]+$`)

func (s *Server) validateItem(ctx context.Context, restaurantID string, b *itemBody) error {
	var err error
	if b.Name, err = requireName("name", b.Name, 80); err != nil {
		return err
	}
	b.Description = strings.TrimSpace(b.Description)
	if len(b.Description) > 500 {
		return invalid("description", "Keep the description under 500 characters.")
	}
	if b.Price < 0 || b.Price > maxPrice {
		return invalid("price", "Enter a price.")
	}
	if b.Code != nil {
		c := strings.ToUpper(strings.TrimSpace(*b.Code))
		switch {
		case c == "":
			b.Code = nil
		case len(c) > 12 || !itemCodeRe.MatchString(c):
			return invalid("code", "Use up to 12 letters or numbers.")
		default:
			b.Code = &c
		}
	}
	if b.Diet != nil && *b.Diet == "" {
		b.Diet = nil
	}
	if b.Diet != nil && !diets[*b.Diet] {
		return invalid("diet", "Choose a food type.")
	}
	allowed := map[string]bool{}
	for _, a := range Allergens {
		allowed[a] = true
	}
	clean := []string{}
	for _, a := range b.Allergens {
		if !allowed[a] {
			return invalid("allergens", "Unknown allergen: "+a)
		}
		clean = append(clean, a)
	}
	b.Allergens = clean
	if len(b.Variants) > 20 {
		return invalid("variants", "Use at most 20 sizes or variants.")
	}
	seen := map[string]bool{}
	for i := range b.Variants {
		v := &b.Variants[i]
		if v.Name, err = requireName("variants", v.Name, 40); err != nil {
			return invalid("variants", "Give every variant a name.")
		}
		if seen[strings.ToLower(v.Name)] {
			return invalid("variants", "Two variants are called "+v.Name+".")
		}
		seen[strings.ToLower(v.Name)] = true
		if v.Price < 0 || v.Price > maxPrice {
			return invalid("variants", "Enter a price for "+v.Name+".")
		}
	}
	if b.Image, err = s.checkMedia("image", b.Image); err != nil {
		return err
	}
	var ok bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM menu_categories WHERE id::text=$1 AND restaurant_id=$2)`, b.CategoryID, restaurantID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid("categoryId", "Choose a category.")
	}
	if b.TaxGroupID != nil && *b.TaxGroupID == "" {
		b.TaxGroupID = nil
	}
	if b.TaxGroupID != nil {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tax_groups WHERE restaurant_id=$1 AND id::text=$2`, restaurantID, *b.TaxGroupID).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return invalid("taxGroupId", "That tax group no longer exists.")
		}
	}
	if len(b.GroupIDs) > 0 {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM modifier_groups WHERE restaurant_id=$1 AND id::text = ANY($2)`, restaurantID, b.GroupIDs).Scan(&n); err != nil {
			return err
		}
		if n != len(b.GroupIDs) {
			return invalid("groupIds", "One of the add-on groups no longer exists.")
		}
	}
	for gid, opts := range b.GroupOptions {
		if !slices.Contains(b.GroupIDs, gid) || len(opts) == 0 {
			delete(b.GroupOptions, gid)
			continue
		}
		var name string
		var min, total, valid int
		if err := s.DB.QueryRow(ctx, `SELECT g.name, g.min_select, (SELECT count(*) FROM modifier_options WHERE group_id=g.id),
			(SELECT count(*) FROM modifier_options WHERE group_id=g.id AND id::text = ANY($3)) FROM modifier_groups g WHERE g.id::text=$1 AND g.restaurant_id=$2`,
			gid, restaurantID, opts).Scan(&name, &min, &total, &valid); err != nil {
			return invalid("groupIds", "One of the add-on groups no longer exists.")
		}
		if valid != len(opts) {
			return invalid("groupIds", "One of the choices in "+name+" no longer exists.")
		}
		if valid < min {
			return invalid("groupIds", fmt.Sprintf("%s needs at least %d choices, because guests must pick %d.", name, min, min))
		}
		if valid == total {
			delete(b.GroupOptions, gid) // all of them: no limit to store
		}
	}
	return nil
}

// saveItem creates (id == "") or replaces an item with its variants and add-on groups in one transaction.
func (s *Server) saveItem(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b itemBody
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.validateItem(ctx, t.RestaurantID, &b); err != nil {
		return err
	}
	if b.Packaging < 0 || b.Packaging > maxPrice {
		return invalid("packaging", "Enter a packaging charge, or 0.")
	}
	id := r.PathValue("id")
	if id == "" {
		if lim, ok := t.Limit("menu_items"); ok {
			n, err := s.itemCount(ctx, t.RestaurantID)
			if err != nil {
				return err
			}
			if n >= lim {
				return Err(403, "limit_reached", "Your plan allows "+itoa(lim)+" menu items. Upgrade to add more.")
			}
		}
	}
	avail, active := true, true
	if b.IsAvailable != nil {
		avail = *b.IsAvailable
	}
	if b.IsActive != nil {
		active = *b.IsActive
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if id == "" {
		err = tx.QueryRow(ctx, `INSERT INTO menu_items (restaurant_id, category_id, name, description, price, image, diet, allergens, is_available, is_active, tax_group_id, code, jain, packaging, sort)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::uuid,$12,$13,$14, coalesce((SELECT max(sort)+1 FROM menu_items WHERE category_id=$2::uuid), 0)) RETURNING id`,
			t.RestaurantID, b.CategoryID, b.Name, b.Description, b.Price, b.Image, b.Diet, b.Allergens, avail, active, b.TaxGroupID, b.Code, b.Jain, b.Packaging).Scan(&id)
		if isUnique(err) {
			return invalid("code", "Another item already uses this code.")
		}
		if err != nil {
			return err
		}
	} else {
		tag, err := tx.Exec(ctx, `UPDATE menu_items SET category_id=$3, name=$4, description=$5, price=$6, image=$7, diet=$8, allergens=$9, is_available=$10, is_active=$11, tax_group_id=$12::uuid, code=$13, jain=$14, packaging=$15, updated_at=now()
			WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, b.CategoryID, b.Name, b.Description, b.Price, b.Image, b.Diet, b.Allergens, avail, active, b.TaxGroupID, b.Code, b.Jain, b.Packaging)
		if isUnique(err) {
			return invalid("code", "Another item already uses this code.")
		}
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound("That item")
		}
	}
	// Variants keep their ids when edited, so a guest's open cart still matches.
	keep := []string{}
	for _, v := range b.Variants {
		if v.ID != nil && *v.ID != "" {
			keep = append(keep, *v.ID)
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM item_variants WHERE item_id=$1::uuid AND NOT (id::text = ANY($2))`, id, keep); err != nil {
		return err
	}
	for i, v := range b.Variants {
		if v.ID != nil && *v.ID != "" {
			if _, err := tx.Exec(ctx, `UPDATE item_variants SET name=$3, price=$4, sort=$5 WHERE id::text=$1 AND item_id=$2::uuid`, *v.ID, id, v.Name, v.Price, i); err != nil {
				return err
			}
		} else if _, err := tx.Exec(ctx, `INSERT INTO item_variants (item_id, name, price, sort) VALUES ($1,$2,$3,$4)`, id, v.Name, v.Price, i); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM item_modifier_groups WHERE item_id=$1::uuid`, id); err != nil {
		return err
	}
	for i, g := range b.GroupIDs {
		var only []string
		if opts, ok := b.GroupOptions[g]; ok {
			only = opts
		}
		if _, err := tx.Exec(ctx, `INSERT INTO item_modifier_groups (item_id, group_id, sort, option_ids) VALUES ($1,$2,$3,$4::uuid[]) ON CONFLICT DO NOTHING`, id, g, i, only); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

// setItemFlags flips "sold out" or "hidden" without sending the whole item: the busy-service action.
func (s *Server) setItemFlags(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		IsAvailable *bool `json:"isAvailable"`
		IsActive    *bool `json:"isActive"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE menu_items SET is_available=coalesce($3, is_available), is_active=coalesce($4, is_active), updated_at=now() WHERE id::text=$1 AND restaurant_id=$2`,
		r.PathValue("id"), t.RestaurantID, b.IsAvailable, b.IsActive)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That item")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteItem(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM menu_items WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That item")
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- add-on groups

type groupBody struct {
	Name    string `json:"name"`
	Min     int    `json:"min"`
	Max     int    `json:"max"`
	Options []struct {
		ID          *string `json:"id"`
		Name        string  `json:"name"`
		Price       int64   `json:"price"`
		IsAvailable *bool   `json:"isAvailable"`
	} `json:"options"`
}

func (b *groupBody) validate() error {
	var err error
	if b.Name, err = requireName("name", b.Name, 60); err != nil {
		return err
	}
	if len(b.Options) == 0 {
		return invalid("options", "Add at least one choice.")
	}
	if len(b.Options) > 50 {
		return invalid("options", "Use at most 50 choices.")
	}
	if b.Max < 1 {
		b.Max = 1
	}
	if b.Min < 0 || b.Min > b.Max {
		return invalid("min", "The minimum can't be more than the maximum.")
	}
	if b.Max > len(b.Options) {
		return invalid("max", "The maximum can't be more than the number of choices.")
	}
	for i := range b.Options {
		o := &b.Options[i]
		if o.Name, err = requireName("options", o.Name, 60); err != nil {
			return invalid("options", "Give every choice a name.")
		}
		if o.Price < 0 || o.Price > maxPrice {
			return invalid("options", "Enter a price for "+o.Name+".")
		}
	}
	return nil
}

func (s *Server) saveGroup(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b groupBody
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := b.validate(); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	id := r.PathValue("id")
	if id == "" {
		if err := tx.QueryRow(ctx, `INSERT INTO modifier_groups (restaurant_id, name, min_select, max_select) VALUES ($1,$2,$3,$4) RETURNING id`, t.RestaurantID, b.Name, b.Min, b.Max).Scan(&id); err != nil {
			return err
		}
	} else {
		tag, err := tx.Exec(ctx, `UPDATE modifier_groups SET name=$3, min_select=$4, max_select=$5 WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, b.Name, b.Min, b.Max)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound("That add-on group")
		}
	}
	keep := []string{}
	for _, o := range b.Options {
		if o.ID != nil && *o.ID != "" {
			keep = append(keep, *o.ID)
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM modifier_options WHERE group_id=$1::uuid AND NOT (id::text = ANY($2))`, id, keep); err != nil {
		return err
	}
	for i, o := range b.Options {
		avail := o.IsAvailable == nil || *o.IsAvailable
		if o.ID != nil && *o.ID != "" {
			_, err = tx.Exec(ctx, `UPDATE modifier_options SET name=$3, price=$4, is_available=$5, sort=$6 WHERE id::text=$1 AND group_id=$2::uuid`, *o.ID, id, o.Name, o.Price, avail, i)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO modifier_options (group_id, name, price, is_available, sort) VALUES ($1,$2,$3,$4,$5)`, id, o.Name, o.Price, avail, i)
		}
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deleteGroup(w http.ResponseWriter, r *http.Request) error {
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM modifier_groups WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), tenantOf(r).RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That add-on group")
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- time windows

// openNow reports whether a category with an optional time window is showing at t (the restaurant's local time).
// A window that crosses midnight (22:00–02:00) is handled.
func openNow(from, to *string, t time.Time) bool {
	if from == nil || to == nil {
		return true
	}
	now := t.Format("15:04")
	if *from < *to {
		return now >= *from && now < *to
	}
	return now >= *from || now < *to
}

func localNow(tz string) time.Time {
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return time.Now()
	}
	return time.Now().In(loc)
}
