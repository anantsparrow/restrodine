package api

import (
	"context"
	"errors"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Inventory: stock items with a quantity per branch, recipes that use them up as dishes are ordered,
// and a movement for every change so the history always adds up to what is on the shelf.
// Sales take stock in the database (rd_consume_stock), so every way an order can be taken counts.

var stockUnits = map[string]string{"g": "grams", "kg": "kilograms", "ml": "millilitres", "l": "litres", "pc": "pieces"}

const maxQty = 1e9

// qty rounds to the three decimals stock is kept in.
func qty(v float64) float64 { return math.Round(v*1000) / 1000 }

type stockItemOut struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Unit         string   `json:"unit"`
	Category     string   `json:"category"`
	ReorderLevel float64  `json:"reorderLevel"`
	Cost         float64  `json:"cost"` // minor units for one unit
	IsActive     bool     `json:"isActive"`
	Qty          float64  `json:"qty"` // in the branch asked for
	Value        int64    `json:"value"`
	UsedIn       int      `json:"usedIn"`
	Status       string   `json:"status"` // ok, low, out
	LastMove     *string  `json:"lastMove"`
	Levels       []level  `json:"levels,omitempty"`
	Recipes      []recipe `json:"recipes,omitempty"`
}

type level struct {
	BranchID string  `json:"branchId"`
	Branch   string  `json:"branch"`
	Qty      float64 `json:"qty"`
}

type recipe struct {
	ItemID  string  `json:"itemId"`
	Item    string  `json:"item"`
	Variant *string `json:"variant"`
	Qty     float64 `json:"qty"`
}

func stockStatus(q, reorder float64) string {
	switch {
	case q <= 0:
		return "out"
	case q <= reorder:
		return "low"
	}
	return "ok"
}

func (s *Server) listStock(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, branches, err := s.branchList(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT si.id, si.name, si.unit, si.category, si.reorder_level::float8, si.cost::float8, si.is_active,
			coalesce(sl.qty, 0)::float8, (SELECT count(DISTINCT item_id) FROM recipe_lines WHERE stock_item_id=si.id),
			(SELECT to_char(max(created_at) AT TIME ZONE $3, 'YYYY-MM-DD') FROM stock_movements WHERE stock_item_id=si.id AND branch_id=$2)
		FROM stock_items si LEFT JOIN stock_levels sl ON sl.stock_item_id=si.id AND sl.branch_id=$2
		WHERE si.restaurant_id=$1 ORDER BY si.is_active DESC, si.category, si.name`, t.RestaurantID, branch, safeZone(t.Timezone))
	if err != nil {
		return err
	}
	defer rows.Close()
	items := []stockItemOut{}
	var value int64
	low, out := 0, 0
	cats := map[string]bool{}
	for rows.Next() {
		var it stockItemOut
		if err := rows.Scan(&it.ID, &it.Name, &it.Unit, &it.Category, &it.ReorderLevel, &it.Cost, &it.IsActive, &it.Qty, &it.UsedIn, &it.LastMove); err != nil {
			return err
		}
		it.Status = stockStatus(it.Qty, it.ReorderLevel)
		if it.Qty > 0 {
			it.Value = int64(math.Round(it.Qty * it.Cost))
		}
		if it.IsActive {
			value += it.Value
			switch it.Status {
			case "low":
				low++
			case "out":
				out++
			}
		}
		if it.Category != "" {
			cats[it.Category] = true
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	catList := []string{}
	for c := range cats {
		catList = append(catList, c)
	}
	slices.Sort(catList)
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "items": items, "categories": catList,
		"summary": map[string]any{"value": value, "low": low, "out": out}})
}

// safeZone is the restaurant's zone when it is a real IANA name; it goes into SQL as a parameter, never as text.
func safeZone(tz string) string {
	if _, err := time.LoadLocation(tz); err != nil || tz == "" {
		return "UTC"
	}
	return tz
}

type stockBody struct {
	Name         string   `json:"name"`
	Unit         string   `json:"unit"`
	Category     string   `json:"category"`
	ReorderLevel float64  `json:"reorderLevel"`
	Cost         *float64 `json:"cost"`
	IsActive     *bool    `json:"isActive"`
}

func (s *Server) saveStock(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b stockBody
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	if stockUnits[b.Unit] == "" {
		return invalid("unit", "Choose a unit.")
	}
	b.Category = strings.TrimSpace(b.Category)
	if len(b.Category) > 40 {
		return invalid("category", "Keep the group name under 40 characters.")
	}
	if b.ReorderLevel < 0 || b.ReorderLevel > maxQty {
		return invalid("reorderLevel", "Enter zero or more.")
	}
	cost := 0.0
	if b.Cost != nil {
		if *b.Cost < 0 || *b.Cost > 1e12 {
			return invalid("cost", "Enter a cost of zero or more.")
		}
		cost = *b.Cost
	}
	active := b.IsActive == nil || *b.IsActive
	id := r.PathValue("id")
	if id == "" {
		err = s.DB.QueryRow(ctx, `INSERT INTO stock_items (restaurant_id, name, unit, category, reorder_level, cost) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			t.RestaurantID, name, b.Unit, b.Category, qty(b.ReorderLevel), cost).Scan(&id)
	} else {
		var curUnit string
		var moves int
		if err := s.DB.QueryRow(ctx, `SELECT unit, (SELECT count(*) FROM stock_movements WHERE stock_item_id=si.id) FROM stock_items si WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&curUnit, &moves); err != nil {
			return notFound("That stock item")
		}
		if curUnit != b.Unit && moves > 0 {
			return invalid("unit", "The unit can't change once stock has moved. Add a new item instead.")
		}
		// Cost is kept by purchases; it is only set by hand while nothing has been bought yet.
		_, err = s.DB.Exec(ctx, `UPDATE stock_items SET name=$3, unit=$4, category=$5, reorder_level=$6, is_active=$7,
			cost = CASE WHEN $8::numeric IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stock_movements WHERE stock_item_id=stock_items.id AND kind='purchase') THEN $8 ELSE cost END
			WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, name, b.Unit, b.Category, qty(b.ReorderLevel), active, b.Cost)
	}
	if isUnique(err) {
		return invalid("name", "There is already a stock item called "+name+".")
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "stock.item_saved", map[string]any{"id": id, "name": name})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) getStock(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var it stockItemOut
	if err := s.DB.QueryRow(ctx, `SELECT id, name, unit, category, reorder_level::float8, cost::float8, is_active FROM stock_items WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).
		Scan(&it.ID, &it.Name, &it.Unit, &it.Category, &it.ReorderLevel, &it.Cost, &it.IsActive); err != nil {
		return notFound("That stock item")
	}
	rows, err := s.DB.Query(ctx, `SELECT b.id, b.name, coalesce(sl.qty,0)::float8 FROM branches b LEFT JOIN stock_levels sl ON sl.branch_id=b.id AND sl.stock_item_id=$2
		WHERE b.restaurant_id=$1 AND ($3::text[] IS NULL OR b.id::text = ANY($3)) ORDER BY b.is_default DESC, b.name`, t.RestaurantID, it.ID, t.BranchIDs)
	if err != nil {
		return err
	}
	it.Levels, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (level, error) {
		var l level
		err := r.Scan(&l.BranchID, &l.Branch, &l.Qty)
		return l, err
	})
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT mi.id, mi.name, rl.variant, rl.qty::float8 FROM recipe_lines rl JOIN menu_items mi ON mi.id=rl.item_id WHERE rl.stock_item_id=$1 ORDER BY mi.name, rl.variant NULLS FIRST`, it.ID)
	if err != nil {
		return err
	}
	it.Recipes, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (recipe, error) {
		var x recipe
		err := r.Scan(&x.ItemID, &x.Item, &x.Variant, &x.Qty)
		return x, err
	})
	if err != nil {
		return err
	}
	moves, err := s.movements(ctx, t, `m.stock_item_id=$2`, it.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"item": it, "movements": moves})
}

type stockMoveOut struct {
	ID        int64     `json:"id"`
	Kind      string    `json:"kind"`
	Item      string    `json:"item"`
	ItemID    string    `json:"itemId"`
	Unit      string    `json:"unit"`
	Qty       float64   `json:"qty"`
	UnitCost  float64   `json:"unitCost"`
	Branch    string    `json:"branch"`
	Order     *int      `json:"orderNumber"`
	OrderID   *string   `json:"orderId"`
	Supplier  *string   `json:"supplier"`
	Reference *string   `json:"reference"`
	Note      *string   `json:"note"`
	By        *string   `json:"by"`
	At        time.Time `json:"at"`
}

// movements lists the latest 200 movements matching where ($1 is the restaurant, then args).
func (s *Server) movements(ctx context.Context, t *Tenant, where string, args ...any) ([]stockMoveOut, error) {
	all := append([]any{t.RestaurantID}, args...)
	all = append(all, t.BranchIDs)
	n := len(all)
	rows, err := s.DB.Query(ctx, `SELECT m.id, m.kind, si.name, si.id, si.unit, m.qty::float8, m.unit_cost::float8, b.name, o.number, m.order_id, m.supplier, m.reference, m.note, u.name, m.created_at
		FROM stock_movements m JOIN stock_items si ON si.id=m.stock_item_id JOIN branches b ON b.id=m.branch_id
		LEFT JOIN orders o ON o.id=m.order_id LEFT JOIN users u ON u.id=m.created_by
		WHERE m.restaurant_id=$1 AND `+where+` AND ($`+itoa(n)+`::text[] IS NULL OR m.branch_id::text = ANY($`+itoa(n)+`))
		ORDER BY m.created_at DESC, m.id DESC LIMIT 200`, all...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (stockMoveOut, error) {
		var m stockMoveOut
		err := r.Scan(&m.ID, &m.Kind, &m.Item, &m.ItemID, &m.Unit, &m.Qty, &m.UnitCost, &m.Branch, &m.Order, &m.OrderID, &m.Supplier, &m.Reference, &m.Note, &m.By, &m.At)
		return m, err
	})
}

func (s *Server) listMovements(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, _, err := s.branchList(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	kind := r.URL.Query().Get("kind")
	moves, err := s.movements(ctx, t, `m.branch_id=$2 AND ($3 = '' OR m.kind = $3 OR ($3 = 'transfer' AND m.kind LIKE 'transfer%'))`, branch, kind)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"movements": moves})
}

// recordStock books purchases, waste, counts and transfers, several items at once, in one transaction.
func (s *Server) recordStock(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID   string `json:"branchId"`
		ToBranchID string `json:"toBranchId"`
		Kind       string `json:"kind"` // purchase, waste, count, transfer
		Supplier   string `json:"supplier"`
		Reference  string `json:"reference"`
		Note       string `json:"note"`
		Lines      []struct {
			StockItemID string  `json:"stockItemId"`
			Qty         float64 `json:"qty"`
			UnitCost    float64 `json:"unitCost"` // purchases: cost of one unit, minor units
		} `json:"lines"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	note := strings.TrimSpace(b.Note)
	switch b.Kind {
	case "purchase", "count":
	case "waste":
		if note == "" {
			return invalid("note", "Say what was thrown away and why.")
		}
	case "transfer":
		if b.ToBranchID == "" || b.ToBranchID == branch {
			return invalid("toBranchId", "Choose the branch the stock goes to.")
		}
		if !t.CanBranch(b.ToBranchID) {
			return notFound("That branch")
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM branches WHERE id::text=$1 AND restaurant_id=$2`, b.ToBranchID, t.RestaurantID).Scan(&n); err != nil || n == 0 {
			return notFound("That branch")
		}
	default:
		return invalid("kind", "Choose what you are recording.")
	}
	if len(b.Lines) == 0 {
		return invalid("lines", "Add at least one item.")
	}
	if len(b.Lines) > 200 {
		return invalid("lines", "Record up to 200 items at a time.")
	}
	seen := map[string]bool{}
	for i, l := range b.Lines {
		if seen[l.StockItemID] {
			return invalid("lines", "An item is listed twice. Put it on one line.")
		}
		seen[l.StockItemID] = true
		l.Qty = qty(l.Qty)
		b.Lines[i].Qty = l.Qty
		if l.Qty < 0 || l.Qty > maxQty || (b.Kind != "count" && l.Qty == 0) {
			return invalid("lines", "Enter a quantity above zero on every line.")
		}
		if l.UnitCost < 0 || l.UnitCost > 1e12 {
			return invalid("lines", "Enter a cost of zero or more.")
		}
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	supplier, ref := nullable(truncate(strings.TrimSpace(b.Supplier), 80)), nullable(truncate(strings.TrimSpace(b.Reference), 80))
	notep := nullable(truncate(note, 300))
	move := func(branchID, itemID, kind string, q, cost float64) error {
		if q == 0 {
			return nil
		}
		if _, err := tx.Exec(ctx, `INSERT INTO stock_movements (restaurant_id, branch_id, stock_item_id, kind, qty, unit_cost, supplier, reference, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			t.RestaurantID, branchID, itemID, kind, q, cost, supplier, ref, notep, u.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO stock_levels (stock_item_id, branch_id, qty) VALUES ($1,$2,$3) ON CONFLICT (stock_item_id, branch_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty`, itemID, branchID, q)
		return err
	}
	for _, l := range b.Lines {
		var cur, cost, total float64
		var name string
		err := tx.QueryRow(ctx, `SELECT si.name, si.cost::float8, coalesce((SELECT qty FROM stock_levels WHERE stock_item_id=si.id AND branch_id=$3),0)::float8,
				coalesce((SELECT sum(greatest(qty,0)) FROM stock_levels WHERE stock_item_id=si.id),0)::float8
			FROM stock_items si WHERE si.id::text=$1 AND si.restaurant_id=$2 FOR UPDATE`, l.StockItemID, t.RestaurantID, branch).Scan(&name, &cost, &cur, &total)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("lines", "One of the items no longer exists. Refresh and try again.")
		}
		if err != nil {
			return err
		}
		switch b.Kind {
		case "purchase":
			// Weighted average cost across everything on hand.
			newCost := l.UnitCost
			if total > 0 {
				newCost = (total*cost + l.Qty*l.UnitCost) / (total + l.Qty)
			}
			if _, err := tx.Exec(ctx, `UPDATE stock_items SET cost=$2 WHERE id::text=$1`, l.StockItemID, newCost); err != nil {
				return err
			}
			err = move(branch, l.StockItemID, "purchase", l.Qty, l.UnitCost)
		case "waste":
			err = move(branch, l.StockItemID, "waste", -l.Qty, cost)
		case "count":
			err = move(branch, l.StockItemID, "count", qty(l.Qty-cur), cost)
		case "transfer":
			if l.Qty > cur {
				return invalid("lines", "There isn't enough "+name+" here to send.")
			}
			if err = move(branch, l.StockItemID, "transfer_out", -l.Qty, cost); err == nil {
				err = move(b.ToBranchID, l.StockItemID, "transfer_in", l.Qty, cost)
			}
		}
		if err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "stock."+b.Kind, map[string]any{"branchId": branch, "lines": len(b.Lines), "supplier": b.Supplier, "reference": b.Reference})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- recipes

type recipeLine struct {
	Variant     *string `json:"variant"`
	StockItemID string  `json:"stockItemId"`
	Qty         float64 `json:"qty"`
}

func (s *Server) getRecipe(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var name string
	var price int64
	if err := s.DB.QueryRow(ctx, `SELECT name, price FROM menu_items WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&name, &price); err != nil {
		return notFound("That item")
	}
	type variant struct {
		Name  string `json:"name"`
		Price int64  `json:"price"`
	}
	rows, err := s.DB.Query(ctx, `SELECT name, price FROM item_variants WHERE item_id::text=$1 ORDER BY sort, name`, id)
	if err != nil {
		return err
	}
	variants, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (variant, error) {
		var v variant
		err := r.Scan(&v.Name, &v.Price)
		return v, err
	})
	if err != nil {
		return err
	}
	type line struct {
		recipeLine
		Item string  `json:"item"`
		Unit string  `json:"unit"`
		Cost float64 `json:"cost"`
	}
	rows, err = s.DB.Query(ctx, `SELECT rl.variant, rl.stock_item_id, rl.qty::float8, si.name, si.unit, si.cost::float8 FROM recipe_lines rl JOIN stock_items si ON si.id=rl.stock_item_id
		WHERE rl.item_id::text=$1 ORDER BY rl.variant NULLS FIRST, si.name`, id)
	if err != nil {
		return err
	}
	lines, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (line, error) {
		var l line
		err := r.Scan(&l.Variant, &l.StockItemID, &l.Qty, &l.Item, &l.Unit, &l.Cost)
		return l, err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"item": map[string]any{"id": id, "name": name, "price": price}, "variants": variants, "lines": lines})
}

func (s *Server) saveRecipe(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Lines []recipeLine `json:"lines"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.Lines) > 60 {
		return invalid("lines", "A recipe can have up to 60 lines.")
	}
	var name string
	if err := s.DB.QueryRow(ctx, `SELECT name FROM menu_items WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&name); err != nil {
		return notFound("That item")
	}
	rows, err := s.DB.Query(ctx, `SELECT name FROM item_variants WHERE item_id::text=$1`, id)
	if err != nil {
		return err
	}
	variants, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for i, l := range b.Lines {
		if l.Variant != nil && *l.Variant == "" {
			b.Lines[i].Variant = nil
		}
		if v := b.Lines[i].Variant; v != nil && !containsString(variants, *v) {
			return invalid("lines", "The size "+*v+" no longer exists. Refresh and try again.")
		}
		key := l.StockItemID + "|" + trim(b.Lines[i].Variant)
		if seen[key] {
			return invalid("lines", "An ingredient is listed twice for the same size.")
		}
		seen[key] = true
		b.Lines[i].Qty = qty(l.Qty)
		if b.Lines[i].Qty <= 0 || b.Lines[i].Qty > 1e6 {
			return invalid("lines", "Enter how much of each ingredient one portion uses.")
		}
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `DELETE FROM recipe_lines WHERE item_id::text=$1`, id); err != nil {
		return err
	}
	for _, l := range b.Lines {
		tag, err := tx.Exec(ctx, `INSERT INTO recipe_lines (item_id, variant, stock_item_id, qty)
			SELECT $1::uuid, $2, si.id, $4 FROM stock_items si WHERE si.id::text=$3 AND si.restaurant_id=$5`, id, l.Variant, l.StockItemID, l.Qty, t.RestaurantID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return invalid("lines", "One of the ingredients no longer exists. Refresh and try again.")
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "recipe.saved", map[string]any{"itemId": id, "item": name, "lines": len(b.Lines)})
	return ok(w, map[string]any{"ok": true})
}

// recipeCosts lists every menu item with the cost of its ingredients, for the food cost view.
func (s *Server) recipeCosts(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `
		WITH sizes AS (
			SELECT mi.id, mi.name, mc.name AS category, mc.sort AS csort, mi.sort, NULL::text AS variant, mi.price, 0 AS vsort
			FROM menu_items mi JOIN menu_categories mc ON mc.id=mi.category_id
			WHERE mi.restaurant_id=$1 AND NOT EXISTS (SELECT 1 FROM item_variants v WHERE v.item_id=mi.id)
			UNION ALL
			SELECT mi.id, mi.name, mc.name, mc.sort, mi.sort, v.name, v.price, v.sort
			FROM menu_items mi JOIN menu_categories mc ON mc.id=mi.category_id JOIN item_variants v ON v.item_id=mi.id
			WHERE mi.restaurant_id=$1
		)
		SELECT s.id, s.name, s.category, s.variant, s.price,
			coalesce((SELECT sum(rl.qty * si.cost) FROM recipe_lines rl JOIN stock_items si ON si.id=rl.stock_item_id
				WHERE rl.item_id=s.id AND (rl.variant IS NULL OR rl.variant = s.variant)), 0)::float8,
			(SELECT count(*) FROM recipe_lines rl WHERE rl.item_id=s.id AND (rl.variant IS NULL OR rl.variant = s.variant))::int
		FROM sizes s ORDER BY s.csort, s.category, s.sort, s.name, s.vsort`, t.RestaurantID)
	if err != nil {
		return err
	}
	type row struct {
		ID       string  `json:"id"`
		Name     string  `json:"name"`
		Category string  `json:"category"`
		Variant  *string `json:"variant"`
		Price    int64   `json:"price"`
		Cost     int64   `json:"cost"`
		Lines    int     `json:"lines"`
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
		var x row
		var cost float64
		err := r.Scan(&x.ID, &x.Name, &x.Category, &x.Variant, &x.Price, &cost, &x.Lines)
		x.Cost = int64(math.Round(cost))
		return x, err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"items": list})
}

// stockUsage is the period view: what was used, wasted and bought, and food cost against sales.
func (s *Server) stockUsage(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	sc, _, err := s.scope(ctx, r)
	if err != nil {
		return err
	}
	from, to := sc.From, sc.To
	rows, err := s.DB.Query(ctx, `SELECT si.id, si.name, si.unit,
			coalesce(-sum(m.qty) FILTER (WHERE m.kind IN ('sale','return')),0)::float8,
			coalesce(-sum(m.qty * m.unit_cost) FILTER (WHERE m.kind IN ('sale','return')),0)::float8,
			coalesce(-sum(m.qty) FILTER (WHERE m.kind='waste'),0)::float8,
			coalesce(-sum(m.qty * m.unit_cost) FILTER (WHERE m.kind='waste'),0)::float8,
			coalesce(sum(m.qty) FILTER (WHERE m.kind='purchase'),0)::float8,
			coalesce(sum(m.qty * m.unit_cost) FILTER (WHERE m.kind='purchase'),0)::float8,
			coalesce(sum(m.qty) FILTER (WHERE m.kind='count'),0)::float8,
			coalesce(sum(m.qty * m.unit_cost) FILTER (WHERE m.kind='count'),0)::float8
		FROM stock_movements m JOIN stock_items si ON si.id=m.stock_item_id
		WHERE m.restaurant_id=$1 AND m.created_at >= $2 AND m.created_at < $3 AND ($4::uuid[] IS NULL OR m.branch_id = ANY($4))
		GROUP BY si.id, si.name, si.unit ORDER BY 5 DESC, si.name`, t.RestaurantID, from, to, sc.Branches)
	if err != nil {
		return err
	}
	type row struct {
		ID           string  `json:"id"`
		Name         string  `json:"name"`
		Unit         string  `json:"unit"`
		Used         float64 `json:"used"`
		UsedCost     int64   `json:"usedCost"`
		Wasted       float64 `json:"wasted"`
		WasteCost    int64   `json:"wasteCost"`
		Bought       float64 `json:"bought"`
		BoughtCost   int64   `json:"boughtCost"`
		Variance     float64 `json:"variance"`
		VarianceCost int64   `json:"varianceCost"`
	}
	var used, waste, bought, variance int64
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
		var x row
		var uc, wc, bc, vc float64
		err := r.Scan(&x.ID, &x.Name, &x.Unit, &x.Used, &uc, &x.Wasted, &wc, &x.Bought, &bc, &x.Variance, &vc)
		x.UsedCost, x.WasteCost, x.BoughtCost, x.VarianceCost = int64(math.Round(uc)), int64(math.Round(wc)), int64(math.Round(bc)), int64(math.Round(vc))
		used += x.UsedCost
		waste += x.WasteCost
		bought += x.BoughtCost
		variance += x.VarianceCost
		return x, err
	})
	if err != nil {
		return err
	}
	tot, err := s.totals(ctx, sc, from, to)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"from": sc.From.Format("2006-01-02"), "to": sc.To.AddDate(0, 0, -1).Format("2006-01-02"), "items": list,
		"totals": map[string]any{"used": used, "waste": waste, "bought": bought, "variance": variance, "sales": tot.Gross - tot.Discounts}})
}

func containsString(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
