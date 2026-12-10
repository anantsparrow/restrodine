package api

// The cloud side of Restrodine for Windows. Each installed computer is registered once by a manager (online),
// then keeps a copy of the restaurant with GET /desktop/snapshot and /desktop/live, and sends the work it did
// offline with POST /desktop/push. Offline work is orders (with lines, kitchen tickets, taxes, payments),
// cash register shifts, expenses and new guests; settings only ever flow down.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"restrodine/server/internal/syncspec"
)

type desktopCtx struct {
	ID           string
	RestaurantID string
	Code         string
}

var installIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,80}$`)

// registerDesktop: POST /desktop/devices, from the app right after a manager signs in on a new computer.
// The same installation asking again gets a fresh token and keeps its code (its offline bill series).
func (s *Server) registerDesktop(w http.ResponseWriter, r *http.Request) error {
	t, u := tenantOf(r), userOf(r)
	var b struct {
		InstallID  string `json:"installId"`
		Name       string `json:"name"`
		AppVersion string `json:"appVersion"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if !installIDPattern.MatchString(b.InstallID) {
		return invalid("installId", "This installation's id is not valid. Reinstall the app.")
	}
	name := strings.TrimSpace(b.Name)
	if name == "" {
		name = "Windows computer"
	}
	name = truncate(name, 80)
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('desktop:' || $1))`, t.RestaurantID); err != nil {
		return err
	}
	token := "rdd_" + randomToken(32)
	var id, code string
	err = tx.QueryRow(ctx, `UPDATE desktop_devices SET token_hash=$3, name=$4, app_version=nullif($5,''), revoked_at=NULL, last_seen_at=now()
		WHERE restaurant_id=$1 AND install_id=$2 RETURNING id, code`, t.RestaurantID, b.InstallID, sha256hex(token), name, truncate(b.AppVersion, 40)).Scan(&id, &code)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `INSERT INTO desktop_devices (restaurant_id, code, name, install_id, token_hash, app_version, created_by, last_seen_at)
			VALUES ($1, 'D' || (SELECT coalesce(max(substring(code from 2)::int), 0) + 1 FROM desktop_devices WHERE restaurant_id=$1),
			        $3, $2, $4, nullif($5,''), $6, now())
			RETURNING id, code`, t.RestaurantID, b.InstallID, name, sha256hex(token), truncate(b.AppVersion, 40), u.ID).Scan(&id, &code)
	}
	if err != nil {
		return err
	}
	// The computer prints by itself: it is also the restaurant's print agent, made here so nobody has to
	// install or pair anything. Its branch is the first one the manager works in.
	var userID *string
	if u != nil {
		userID = &u.ID
	}
	printToken, err := desktopPrintAgent(ctx, tx, id, t.RestaurantID, name, userID, t.BranchIDs)
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id, "code": code, "token": token, "printToken": printToken, "restaurantId": t.RestaurantID, "restaurantName": t.Name})
}

// agentFound: POST /agent/printers, the printers a computer can see. The first time a computer finds any
// and its branch has no printer yet, the likeliest receipt printer is added for bills, so printing works
// without setting anything up.
func (s *Server) agentFound(w http.ResponseWriter, r *http.Request, a agentCtx) error {
	var b struct {
		Found []struct {
			Address string `json:"address"`
			Name    string `json:"name"`
			Kind    string `json:"kind"` // windows | network
		} `json:"found"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	type found struct {
		Address string `json:"address"`
		Name    string `json:"name"`
		Kind    string `json:"kind"`
	}
	var list []found
	for _, f := range b.Found {
		if len(list) == 50 {
			break
		}
		p := printerIn{Address: strings.TrimSpace(f.Address), AgentID: &a.ID}
		kind := "network"
		if addr, k, ok := deviceAddress(p.Address); ok {
			if addr == "" {
				continue
			}
			p.Address, kind = addr, k
		} else if strings.HasPrefix(p.Address, "windows:") {
			kind = "windows"
			if n := strings.TrimPrefix(p.Address, "windows:"); n == "" || len(n) > 200 || strings.ContainsAny(n, "\x00\r\n") {
				continue
			}
		} else if checkNetworkAddress(&p) != nil {
			continue
		}
		list = append(list, found{Address: p.Address, Name: truncate(strings.TrimSpace(f.Name), 60), Kind: kind})
	}
	// A Bluetooth printer added to Windows as well shows up twice: as itself and as a Windows printer of the
	// same name. Keep the direct Bluetooth one, which can cut paper and open the drawer.
	bt := map[string]bool{}
	for _, f := range list {
		if f.Kind == "bluetooth" {
			if n, _, ok := strings.Cut(f.Name, " (Bluetooth"); ok {
				bt[strings.ToLower(n)] = true
			}
		}
	}
	kept := list[:0]
	for _, f := range list {
		if !(f.Kind == "windows" && bt[strings.ToLower(f.Name)]) {
			kept = append(kept, f)
		}
	}
	list = kept
	if list == nil {
		list = []found{}
	}
	raw, _ := json.Marshal(list)
	ctx := r.Context()
	if err := adoptPrinters(ctx, s.DB, a.RestaurantID, a.BranchID, a.ID); err != nil {
		return err
	}
	var autoDone bool
	if err := s.DB.QueryRow(ctx, `UPDATE print_agents SET found=$2, found_at=now() WHERE id=$1 RETURNING auto_added`, a.ID, raw).Scan(&autoDone); err != nil {
		return err
	}
	added := ""
	// Offline, the computer only remembers what it found: printers are set up in the cloud.
	if !autoDone && len(list) > 0 && EdgeDeviceCode == "" {
		pick := list[0]
		for _, f := range list {
			if receiptLike(f.Name) {
				pick = f
				break
			}
		}
		name := pick.Name
		if name == "" {
			name = "Receipt printer"
		}
		// Most Bluetooth printers are 58 mm (32 characters a line); the name usually says so.
		width := 48
		if paper58.MatchString(pick.Name) || (pick.Kind == "bluetooth" && !paper80.MatchString(pick.Name)) {
			width = 32
		}
		tag, err := s.DB.Exec(ctx, `WITH mark AS (UPDATE print_agents SET auto_added=true WHERE id=$3 AND NOT auto_added RETURNING id)
			INSERT INTO printers (restaurant_id, branch_id, agent_id, name, role, address, width, auto_kot, auto_bill, open_drawer, copies)
			SELECT $1, $2, $3, $4, 'receipt', $5, $6, false, false, true, 1 FROM mark
			WHERE NOT EXISTS (SELECT 1 FROM printers WHERE restaurant_id=$1 AND branch_id=$2)`, a.RestaurantID, a.BranchID, a.ID, truncate(name, 60), pick.Address, width)
		if err != nil {
			return err
		}
		if tag.RowsAffected() > 0 {
			added = pick.Address
		}
	}
	return ok(w, map[string]any{"ok": true, "added": added})
}

// receiptLike guesses whether a printer's name is a receipt (thermal) printer.
func receiptLike(name string) bool {
	n := strings.ToLower(name)
	for _, k := range []string{"pos", "thermal", "receipt", "tm-", "tm ", "xp-", "rp", "tvs", "epson", "80mm", "58mm", "posiflex", "everycom", "bixolon", "star ", "citizen", "sewoo", "rongta", "hoin", "gprinter"} {
		if strings.Contains(n, k) {
			return true
		}
	}
	return strings.HasPrefix(n, "network printer")
}

func (s *Server) listDesktops(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rows, err := s.DB.Query(r.Context(), `SELECT d.id, d.code, d.name, d.app_version, d.last_seen_at, d.last_push_at, d.created_at, d.revoked_at, u.name
		FROM desktop_devices d LEFT JOIN users u ON u.id=d.created_by WHERE d.restaurant_id=$1 ORDER BY d.revoked_at IS NOT NULL, d.code`, t.RestaurantID)
	if err != nil {
		return err
	}
	type dev struct {
		ID         string     `json:"id"`
		Code       string     `json:"code"`
		Name       string     `json:"name"`
		AppVersion *string    `json:"appVersion"`
		LastSeenAt *time.Time `json:"lastSeenAt"`
		LastPushAt *time.Time `json:"lastPushAt"`
		CreatedAt  time.Time  `json:"createdAt"`
		RevokedAt  *time.Time `json:"revokedAt"`
		CreatedBy  *string    `json:"createdBy"`
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (dev, error) {
		var d dev
		err := row.Scan(&d.ID, &d.Code, &d.Name, &d.AppVersion, &d.LastSeenAt, &d.LastPushAt, &d.CreatedAt, &d.RevokedAt, &d.CreatedBy)
		return d, err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"devices": out})
}

func (s *Server) revokeDesktop(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `UPDATE desktop_devices SET revoked_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND revoked_at IS NULL`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That computer")
	}
	return ok(w, map[string]any{"ok": true})
}

// requireDesktop authenticates a registered computer by its rdd_ token.
func (s *Server) requireDesktop(fn func(w http.ResponseWriter, r *http.Request, d desktopCtx) error) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !strings.HasPrefix(tok, "rdd_") {
			return Err(401, "unauthenticated", "Send the computer's token as a Bearer token.")
		}
		if !s.allow("desktop:"+sha256hex(tok)[:16], 300, time.Minute) {
			return Err(429, "rate_limited", "Too many requests from this computer.")
		}
		var d desktopCtx
		var status string
		err := s.DB.QueryRow(r.Context(), `UPDATE desktop_devices d SET last_seen_at=now(), last_ip=$2, app_version=coalesce(nullif($3,''), d.app_version)
			FROM restaurants re WHERE re.id=d.restaurant_id AND d.token_hash=$1 AND d.revoked_at IS NULL
			RETURNING d.id, d.restaurant_id, d.code, re.status`, sha256hex(tok), clientIP(r), truncate(r.Header.Get("X-App-Version"), 40)).Scan(&d.ID, &d.RestaurantID, &d.Code, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(401, "unknown_device", "This computer was removed from the restaurant. Sign in again to set it up.")
		}
		if err != nil {
			return err
		}
		if status == "suspended" {
			return Err(403, "suspended", "This restaurant's account is suspended. Contact support.")
		}
		return fn(w, r, d)
	}
}

// ---------------------------------------------------------------- reading: snapshot, live, fetch

// schemaVersion is the sync contract this database meets: syncspec.Version once its migrations reach it
// (later ones that leave synced tables alone don't count), or its newest migration if it is older. A
// computer only syncs with a cloud on the same version, and asks to be updated otherwise. The cloud and
// the computer both call this, each on its own database.
func schemaVersion(ctx context.Context, q dbtx) (string, error) {
	var v string
	err := q.QueryRow(ctx, `SELECT coalesce(max(name), '') FROM schema_migrations WHERE name NOT LIKE 'edge\_%' AND name <= $1`, syncspec.Version).Scan(&v)
	return v, err
}

// SchemaVersion is schemaVersion for the edge package.
func SchemaVersion(ctx context.Context, q dbtx) (string, error) { return schemaVersion(ctx, q) }

func exportTable(ctx context.Context, q dbtx, t syncspec.Table, rid, code string) (json.RawMessage, error) {
	expr := "to_jsonb(t)"
	if len(t.Omit) > 0 {
		expr += " - ARRAY['" + strings.Join(t.Omit, "','") + "']::text[]"
	}
	if t.Set != "" {
		expr = "(" + expr + ") || " + t.Set
	}
	args := []any{rid}
	if strings.Contains(t.Where, "$2") {
		args = append(args, code)
	}
	var raw []byte
	err := q.QueryRow(ctx, fmt.Sprintf(`SELECT coalesce(jsonb_agg(%s), '[]'::jsonb) FROM (SELECT * FROM %s WHERE %s) t`, expr, pgx.Identifier{t.Name}.Sanitize(), t.Where), args...).Scan(&raw)
	return raw, err
}

// exportOrders writes orders and their families into tables, for the window (ids nil) or for the ids given.
func exportOrders(ctx context.Context, q dbtx, tables map[string]json.RawMessage, rid string, ids []string) error {
	where, args := syncspec.WindowOrders, []any{rid}
	if ids != nil {
		where, args = "restaurant_id=$1 AND id::text = ANY($2)", []any{rid, ids}
	}
	var raw []byte
	if err := q.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM (SELECT * FROM orders WHERE `+where+`) t`, args...).Scan(&raw); err != nil {
		return err
	}
	tables["orders"] = raw
	for _, name := range syncspec.OrderFamily {
		if err := q.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM (SELECT * FROM `+name+` WHERE order_id IN (SELECT id FROM orders WHERE `+where+`)) t`, args...).Scan(&raw); err != nil {
			return err
		}
		tables[name] = raw
	}
	return nil
}

func exportRegisters(ctx context.Context, q dbtx, tables map[string]json.RawMessage, rid string, ids []string) error {
	where, args := syncspec.WindowRegisters, []any{rid}
	if ids != nil {
		where, args = "restaurant_id=$1 AND id::text = ANY($2)", []any{rid, ids}
	}
	var raw []byte
	if err := q.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM (SELECT * FROM register_sessions WHERE `+where+`) t`, args...).Scan(&raw); err != nil {
		return err
	}
	tables["register_sessions"] = raw
	if err := q.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM (SELECT * FROM cash_movements WHERE session_id IN (SELECT id FROM register_sessions WHERE `+where+`)) t`, args...).Scan(&raw); err != nil {
		return err
	}
	tables["cash_movements"] = raw
	return nil
}

// versions fingerprints every order and register shift in the window, so a computer can ask only for the
// ones that changed since it last looked.
func versions(ctx context.Context, q dbtx, rid string) (map[string]string, map[string]string, error) {
	orders, regs := map[string]string{}, map[string]string{}
	rows, err := q.Query(ctx, `SELECT o.id::text, md5(concat_ws('|', o::text,
		  (SELECT string_agg(x::text, ',' ORDER BY x.id) FROM order_items x WHERE x.order_id=o.id),
		  (SELECT string_agg(x::text, ',' ORDER BY x.id) FROM kots x WHERE x.order_id=o.id),
		  (SELECT string_agg(x::text, ',' ORDER BY x.id) FROM order_payments x WHERE x.order_id=o.id),
		  (SELECT string_agg(x::text, ',' ORDER BY x.name, x.rate_bp) FROM order_taxes x WHERE x.order_id=o.id)))
		FROM orders o WHERE `+syncspec.WindowOrders, rid)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var id, v string
		if err := rows.Scan(&id, &v); err != nil {
			rows.Close()
			return nil, nil, err
		}
		orders[id] = v
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	rows, err = q.Query(ctx, `SELECT r.id::text, md5(concat_ws('|', r::text,
		  (SELECT string_agg(x::text, ',' ORDER BY x.id) FROM cash_movements x WHERE x.session_id=r.id)))
		FROM register_sessions r WHERE `+syncspec.WindowRegisters, rid)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, v string
		if err := rows.Scan(&id, &v); err != nil {
			return nil, nil, err
		}
		regs[id] = v
	}
	return orders, regs, rows.Err()
}

// readOnly runs fn in a read-only transaction that sees one moment, so a snapshot is consistent.
func (s *Server) readOnly(ctx context.Context, fn func(tx pgx.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	return fn(tx)
}

// desktopSnapshot: GET /desktop/snapshot, everything the computer needs to work on its own.
func (s *Server) desktopSnapshot(w http.ResponseWriter, r *http.Request, d desktopCtx) error {
	ctx := r.Context()
	out := map[string]any{"device": map[string]string{"id": d.ID, "code": d.Code}, "restaurantId": d.RestaurantID}
	err := s.readOnly(ctx, func(tx pgx.Tx) error {
		schema, err := schemaVersion(ctx, tx)
		if err != nil {
			return err
		}
		tables := map[string]json.RawMessage{}
		for _, t := range syncspec.Setup {
			raw, err := exportTable(ctx, tx, t, d.RestaurantID, d.Code)
			if err != nil {
				return fmt.Errorf("export %s: %w", t.Name, err)
			}
			tables[t.Name] = raw
		}
		if err := exportOrders(ctx, tx, tables, d.RestaurantID, nil); err != nil {
			return err
		}
		if err := exportRegisters(ctx, tx, tables, d.RestaurantID, nil); err != nil {
			return err
		}
		ov, rv, err := versions(ctx, tx, d.RestaurantID)
		if err != nil {
			return err
		}
		var at time.Time
		if err := tx.QueryRow(ctx, `SELECT now()`).Scan(&at); err != nil {
			return err
		}
		out["schema"], out["tables"], out["at"] = schema, tables, at
		out["versions"] = map[string]any{"orders": ov, "registers": rv}
		return nil
	})
	if err != nil {
		return err
	}
	return ok(w, out)
}

// desktopLive: GET /desktop/live, polled every few seconds while online: which orders and shifts exist
// (with fingerprints) and today's ticket counters. Cheap when nothing changed.
func (s *Server) desktopLive(w http.ResponseWriter, r *http.Request, d desktopCtx) error {
	ctx := r.Context()
	out := map[string]any{}
	err := s.readOnly(ctx, func(tx pgx.Tx) error {
		schema, err := schemaVersion(ctx, tx)
		if err != nil {
			return err
		}
		ov, rv, err := versions(ctx, tx, d.RestaurantID)
		if err != nil {
			return err
		}
		counters := map[string]json.RawMessage{}
		for _, t := range syncspec.Setup {
			if t.Merge == "counter" {
				raw, err := exportTable(ctx, tx, t, d.RestaurantID, d.Code)
				if err != nil {
					return err
				}
				counters[t.Name] = raw
			}
		}
		var setupAt time.Time
		// The newest settings change the computer can notice cheaply: menu, tables, staff, taxes.
		if err := tx.QueryRow(ctx, `SELECT greatest(
			  (SELECT coalesce(max(updated_at), 'epoch') FROM menu_items WHERE restaurant_id=$1),
			  (SELECT coalesce(max(updated_at), 'epoch') FROM menu_item_branches WHERE restaurant_id=$1),
			  (SELECT coalesce(max(updated_at), 'epoch') FROM billing_settings WHERE restaurant_id=$1),
			  (SELECT coalesce(max(created_at), 'epoch') FROM memberships WHERE restaurant_id=$1))`, d.RestaurantID).Scan(&setupAt); err != nil {
			return err
		}
		var at time.Time
		if err := tx.QueryRow(ctx, `SELECT now()`).Scan(&at); err != nil {
			return err
		}
		out["schema"], out["at"], out["setupAt"], out["counters"] = schema, at, setupAt, counters
		out["versions"] = map[string]any{"orders": ov, "registers": rv}
		return nil
	})
	if err != nil {
		return err
	}
	return ok(w, out)
}

// desktopFetch: POST /desktop/fetch {"orders": [...ids], "registers": [...ids]}, the ones /live showed changed.
func (s *Server) desktopFetch(w http.ResponseWriter, r *http.Request, d desktopCtx) error {
	var b struct {
		Orders    []string `json:"orders"`
		Registers []string `json:"registers"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.Orders) > 2000 || len(b.Registers) > 200 {
		return invalid("orders", "Ask for fewer orders at a time.")
	}
	if b.Orders == nil {
		b.Orders = []string{}
	}
	if b.Registers == nil {
		b.Registers = []string{}
	}
	ctx := r.Context()
	tables := map[string]json.RawMessage{}
	err := s.readOnly(ctx, func(tx pgx.Tx) error {
		if err := exportOrders(ctx, tx, tables, d.RestaurantID, b.Orders); err != nil {
			return err
		}
		return exportRegisters(ctx, tx, tables, d.RestaurantID, b.Registers)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"tables": tables})
}

// ---------------------------------------------------------------- writing: push

// Row is one table row as JSON (to_jsonb on the computer). Numbers stay json.Number so bigints survive.
type Row = map[string]any

type PushOrder struct {
	Order    Row   `json:"order"`
	Kots     []Row `json:"kots"`
	Items    []Row `json:"items"`
	Taxes    []Row `json:"taxes"`
	Payments []Row `json:"payments"`
	Events   []Row `json:"events"`
}

type PushRegister struct {
	Session   Row   `json:"session"`
	Movements []Row `json:"movements"`
}

type PushCustomer struct {
	Customer  Row   `json:"customer"`
	Addresses []Row `json:"addresses"`
}

type PushBody struct {
	Customers []PushCustomer   `json:"customers"`
	Registers []PushRegister   `json:"registers"`
	Expenses  []Row            `json:"expenses"`
	Orders    []PushOrder      `json:"orders"`
	Counters  map[string][]Row `json:"counters"`
}

type PushResult struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Note  string `json:"note,omitempty"`
}

func (s *Server) desktopPush(w http.ResponseWriter, r *http.Request, d desktopCtx) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 64<<20))
	dec.UseNumber()
	var b PushBody
	if err := dec.Decode(&b); err != nil {
		return Err(400, "invalid_json", "The sync data is not valid JSON.")
	}
	ctx := r.Context()
	p := &pusher{s: s, d: d, customerIDs: map[string]string{}}
	var results []PushResult
	add := func(kind, id string, note string, err error) {
		res := PushResult{Kind: kind, ID: id, OK: err == nil, Note: note}
		if err != nil {
			res.Error = pushMessage(err)
			log.Printf("desktop push %s %s %s: %v", d.Code, kind, id, err)
		}
		results = append(results, res)
	}
	for _, c := range b.Customers {
		add("customer", str(c.Customer["id"]), "", p.customer(ctx, c))
	}
	var links [][2]string // cash movement -> expense, set once both exist
	for _, reg := range b.Registers {
		note, err := p.register(ctx, reg, &links)
		add("register", str(reg.Session["id"]), note, err)
	}
	for _, e := range b.Expenses {
		add("expense", str(e["id"]), "", p.expense(ctx, e))
	}
	for _, l := range links {
		if _, err := s.DB.Exec(ctx, `UPDATE cash_movements m SET expense_id=e.id FROM expenses e, register_sessions rs
			WHERE m.id::text=$1 AND e.id::text=$2 AND e.restaurant_id=$3 AND rs.id=m.session_id AND rs.restaurant_id=$3`, l[0], l[1], d.RestaurantID); err != nil {
			log.Printf("desktop push link movement %s: %v", l[0], err)
		}
	}
	slices.SortStableFunc(b.Orders, func(a, c PushOrder) int {
		return strings.Compare(str(a.Order["created_at"]), str(c.Order["created_at"]))
	})
	var merges [][2]string
	branches := map[string]bool{}
	for _, o := range b.Orders {
		note, err := p.order(ctx, o, &merges)
		add("order", str(o.Order["id"]), note, err)
		if err == nil {
			branches[str(o.Order["branch_id"])] = true
			s.notify(ctx, Event{RestaurantID: d.RestaurantID, BranchID: str(o.Order["branch_id"]), Kind: "order", ID: str(o.Order["id"])})
		}
	}
	for _, m := range merges {
		if _, err := s.DB.Exec(ctx, `UPDATE orders o SET merged_into=t.id FROM orders t
			WHERE o.id::text=$1 AND t.id::text=$2 AND o.restaurant_id=$3 AND t.restaurant_id=$3`, m[0], m[1], d.RestaurantID); err != nil {
			log.Printf("desktop push merge %s: %v", m[0], err)
		}
	}
	if err := p.counters(ctx, b.Counters); err != nil {
		log.Printf("desktop push counters %s: %v", d.Code, err)
	}
	if len(b.Orders)+len(b.Registers)+len(b.Expenses)+len(b.Customers) > 0 {
		_, _ = s.DB.Exec(ctx, `UPDATE desktop_devices SET last_push_at=now() WHERE id=$1`, d.ID)
	}
	if results == nil {
		results = []PushResult{}
	}
	return ok(w, map[string]any{"results": results})
}

// pushMessage turns a refusal into a sentence for the sync panel.
func pushMessage(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Message
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.ConstraintName {
		case "register_one_open":
			return "Another cash register shift is already open for this counter. Close one of them."
		}
		if pg.Code == "23503" {
			return "It refers to something that was deleted online (a dish, table or staff member)."
		}
	}
	return "The cloud couldn't save this. It will be tried again."
}

type pusher struct {
	s           *Server
	d           desktopCtx
	customerIDs map[string]string // a guest added offline who already existed online (same phone)
	mu          sync.Mutex
}

var colCache sync.Map // table -> []string

// columns lists a table's writable columns.
func (s *Server) columns(ctx context.Context, table string) ([]string, error) {
	if v, ok := colCache.Load(table); ok {
		return v.([]string), nil
	}
	rows, err := s.DB.Query(ctx, `SELECT column_name FROM information_schema.columns
		WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER' ORDER BY ordinal_position`, table)
	if err != nil {
		return nil, err
	}
	cols, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	if len(cols) == 0 {
		return nil, fmt.Errorf("unknown table %s", table)
	}
	colCache.Store(table, cols)
	return cols, nil
}

// upsert writes one row. conflict names the key; keep lists columns an update leaves alone; guard is a
// condition on the existing row (in the table's own name) that must hold for an update, with $2 the
// restaurant id. It reports false when the row exists but the guard refused it.
func (s *Server) upsert(ctx context.Context, q dbtx, table string, row Row, conflict []string, keep []string, guard string, rid string) (bool, error) {
	all, err := s.columns(ctx, table)
	if err != nil {
		return false, err
	}
	var cols, sets []string
	for _, c := range all {
		if _, ok := row[c]; !ok {
			continue
		}
		cols = append(cols, pgx.Identifier{c}.Sanitize())
		if !slices.Contains(conflict, c) && !slices.Contains(keep, c) {
			sets = append(sets, fmt.Sprintf("%s=EXCLUDED.%s", pgx.Identifier{c}.Sanitize(), pgx.Identifier{c}.Sanitize()))
		}
	}
	b, err := json.Marshal(row)
	if err != nil {
		return false, err
	}
	tbl := pgx.Identifier{table}.Sanitize()
	sql := fmt.Sprintf(`INSERT INTO %s (%s) SELECT %s FROM json_populate_record(null::%s, $1::json)`, tbl, strings.Join(cols, ","), strings.Join(cols, ","), tbl)
	if conflict != nil {
		if len(sets) == 0 {
			sets = []string{fmt.Sprintf("%s=EXCLUDED.%s", pgx.Identifier{conflict[0]}.Sanitize(), pgx.Identifier{conflict[0]}.Sanitize())}
		}
		sql += fmt.Sprintf(` ON CONFLICT (%s) DO UPDATE SET %s`, strings.Join(conflict, ","), strings.Join(sets, ","))
		if guard != "" {
			sql += " WHERE " + guard
		}
	}
	sql += " RETURNING 1"
	args := []any{string(b)}
	if strings.Contains(sql, "$2") {
		args = append(args, rid)
	}
	var one int
	err = q.QueryRow(ctx, sql, args...).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func str(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case json.Number:
		return x.String()
	default:
		return fmt.Sprint(x)
	}
}

func uniqueViolation(err error, constraint string) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505" && (constraint == "" || pg.ConstraintName == constraint)
}

var errOtherRestaurant = Err(409, "conflict", "This belongs to another restaurant.")

func (p *pusher) tx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	tx, err := p.s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL restrodine.sync = 'on'`); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// customer: a guest added or edited offline. A guest whose phone number was added online meanwhile is
// the same person: the online record is kept and the offline orders point at it.
func (p *pusher) customer(ctx context.Context, c PushCustomer) error {
	rid := p.d.RestaurantID
	id := str(c.Customer["id"])
	if id == "" {
		return invalid("id", "A guest without an id.")
	}
	c.Customer["restaurant_id"] = rid
	return p.tx(ctx, func(tx pgx.Tx) error {
		sp, err := tx.Begin(ctx)
		if err != nil {
			return err
		}
		done, err := p.s.upsert(ctx, sp, "customers", c.Customer, []string{"id"}, []string{"points", "created_at", "restaurant_id"}, "customers.restaurant_id=$2", rid)
		target := id
		if uniqueViolation(err, "customers_phone") {
			_ = sp.Rollback(ctx)
			if err := tx.QueryRow(ctx, `SELECT id::text FROM customers WHERE restaurant_id=$1 AND phone=$2`, rid, str(c.Customer["phone"])).Scan(&target); err != nil {
				return err
			}
			p.mu.Lock()
			p.customerIDs[id] = target
			p.mu.Unlock()
		} else if err != nil {
			return err
		} else if !done {
			return errOtherRestaurant
		} else if err := sp.Commit(ctx); err != nil {
			return err
		}
		if target != id {
			return nil // the online record's addresses stand
		}
		if _, err := tx.Exec(ctx, `DELETE FROM customer_addresses WHERE customer_id::text=$1`, id); err != nil {
			return err
		}
		for _, a := range c.Addresses {
			a["customer_id"] = id
			if _, err := p.s.upsert(ctx, tx, "customer_addresses", a, nil, nil, "", rid); err != nil {
				return err
			}
		}
		return nil
	})
}

// register: a cash register shift (opened, topped up, closed) with its cash movements.
func (p *pusher) register(ctx context.Context, reg PushRegister, links *[][2]string) (string, error) {
	rid := p.d.RestaurantID
	sess := reg.Session
	id := str(sess["id"])
	if id == "" {
		return "", invalid("id", "A register shift without an id.")
	}
	sess["restaurant_id"] = rid
	var note string
	err := p.tx(ctx, func(tx pgx.Tx) error {
		var owner string
		err := tx.QueryRow(ctx, `SELECT restaurant_id::text FROM register_sessions WHERE id::text=$1`, id).Scan(&owner)
		exists := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if exists && owner != rid {
			return errOtherRestaurant
		}
		if !exists {
			// Shift numbers count up per restaurant: one opened online meanwhile may have taken this number.
			var taken bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM register_sessions WHERE restaurant_id=$1 AND number=$2::int)`, rid, str(sess["number"])).Scan(&taken); err != nil {
				return err
			}
			if taken {
				var n int
				if err := tx.QueryRow(ctx, `SELECT coalesce(max(number),0)+1 FROM register_sessions WHERE restaurant_id=$1`, rid).Scan(&n); err != nil {
					return err
				}
				note = fmt.Sprintf("Shift %s is shift %d online.", str(sess["number"]), n)
				sess["number"] = n
			}
		}
		if err := p.checkBranch(ctx, tx, str(sess["branch_id"]), str(sess["terminal_id"])); err != nil {
			return err
		}
		if _, err := p.s.upsert(ctx, tx, "register_sessions", sess, []string{"id"}, []string{"number", "restaurant_id", "opened_at"}, "", rid); err != nil {
			return err
		}
		for _, m := range reg.Movements {
			if e := str(m["expense_id"]); e != "" {
				*links = append(*links, [2]string{str(m["id"]), e})
				m["expense_id"] = nil
			}
			m["session_id"] = id
			done, err := p.s.upsert(ctx, tx, "cash_movements", m, []string{"id"}, []string{"session_id", "expense_id"},
				"cash_movements.session_id IN (SELECT id FROM register_sessions WHERE restaurant_id=$2)", rid)
			if err != nil {
				return err
			}
			if !done {
				return errOtherRestaurant
			}
		}
		return nil
	})
	return note, err
}

func (p *pusher) expense(ctx context.Context, e Row) error {
	rid := p.d.RestaurantID
	e["restaurant_id"] = rid
	return p.tx(ctx, func(tx pgx.Tx) error {
		if err := p.checkBranch(ctx, tx, str(e["branch_id"]), ""); err != nil {
			return err
		}
		if c := str(e["category_id"]); c != "" {
			var ok bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM expense_categories WHERE id::text=$1 AND restaurant_id=$2)`, c, rid).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return errOtherRestaurant
			}
		}
		if m := str(e["movement_id"]); m != "" {
			var ok bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cash_movements m JOIN register_sessions rs ON rs.id=m.session_id WHERE m.id::text=$1 AND rs.restaurant_id=$2)`, m, rid).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				e["movement_id"] = nil
			}
		}
		done, err := p.s.upsert(ctx, tx, "expenses", e, []string{"id"}, []string{"restaurant_id", "created_at"}, "expenses.restaurant_id=$2", rid)
		if err == nil && !done {
			return errOtherRestaurant
		}
		return err
	})
}

func (p *pusher) checkBranch(ctx context.Context, q dbtx, branch, terminal string) error {
	var ok bool
	if err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM branches WHERE id::text=$1 AND restaurant_id=$2)
		AND ($3 = '' OR EXISTS (SELECT 1 FROM pos_terminals WHERE id::text=$3 AND restaurant_id=$2))`, branch, p.d.RestaurantID, terminal).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errOtherRestaurant
	}
	return nil
}

// order: one order with everything that hangs off it, in one transaction. A new order goes in as "placed"
// first and takes its real status last, so stock and loyalty points are worked out once, with every line
// and payment present (the same triggers as an order made online).
func (p *pusher) order(ctx context.Context, po PushOrder, merges *[][2]string) (string, error) {
	rid := p.d.RestaurantID
	o := po.Order
	id := str(o["id"])
	if id == "" {
		return "", invalid("id", "An order without an id.")
	}
	o["restaurant_id"] = rid
	if c := str(o["customer_id"]); c != "" {
		p.mu.Lock()
		if to, ok := p.customerIDs[c]; ok {
			o["customer_id"] = to
		}
		p.mu.Unlock()
	}
	if m := str(o["merged_into"]); m != "" {
		*merges = append(*merges, [2]string{id, m})
	}
	o["merged_into"] = nil
	delete(o, "desktop_id")
	var note string
	err := p.tx(ctx, func(tx pgx.Tx) error {
		var owner string
		err := tx.QueryRow(ctx, `SELECT restaurant_id::text FROM orders WHERE id::text=$1`, id).Scan(&owner)
		exists := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if exists && owner != rid {
			return errOtherRestaurant
		}
		if !exists {
			// The same order (same client_ref) already reached the cloud online before the line dropped.
			if ref := str(o["client_ref"]); ref != "" {
				var dup bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM orders WHERE restaurant_id=$1 AND client_ref=$2)`, rid, ref).Scan(&dup); err != nil {
					return err
				}
				if dup {
					note = "Already online."
					return nil
				}
			}
			first := Row{}
			for k, v := range o {
				first[k] = v
			}
			first["status"] = "placed"
			first["desktop_id"] = p.d.ID
			if _, err := p.s.upsert(ctx, tx, "orders", first, nil, nil, "", rid); err != nil {
				return err
			}
		}
		for _, k := range po.Kots {
			k["restaurant_id"], k["order_id"] = rid, id
			done, err := p.s.upsert(ctx, tx, "kots", k, []string{"id"}, []string{"restaurant_id", "created_at"}, "kots.restaurant_id=$2", rid)
			if err != nil {
				return err
			}
			if !done {
				return errOtherRestaurant
			}
		}
		for _, it := range po.Items {
			it["order_id"] = id
			it["stock_done"] = false // the cloud takes its own stock for new lines (kept as-is on lines it has)
			done, err := p.s.upsert(ctx, tx, "order_items", it, []string{"id"}, []string{"stock_done", "created_at"},
				"order_items.order_id IN (SELECT id FROM orders WHERE restaurant_id=$2)", rid)
			if err != nil {
				return err
			}
			if !done {
				return errOtherRestaurant
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM order_taxes WHERE order_id::text=$1`, id); err != nil {
			return err
		}
		for _, t := range po.Taxes {
			t["order_id"] = id
			if _, err := p.s.upsert(ctx, tx, "order_taxes", t, nil, nil, "", rid); err != nil {
				return err
			}
		}
		for _, pay := range po.Payments {
			pay["restaurant_id"], pay["order_id"] = rid, id
			sp, err := tx.Begin(ctx)
			if err != nil {
				return err
			}
			done, err := p.s.upsert(ctx, sp, "order_payments", pay, []string{"id"}, []string{"restaurant_id", "created_at"}, "order_payments.restaurant_id=$2", rid)
			if uniqueViolation(err, "order_payments_client_ref") {
				_ = sp.Rollback(ctx) // this payment already reached the cloud online
				continue
			}
			if err != nil {
				return err
			}
			if !done {
				return errOtherRestaurant
			}
			if err := sp.Commit(ctx); err != nil {
				return err
			}
		}
		for _, e := range po.Events {
			if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status, user_id, created_at, note) VALUES ($1::uuid, $2, nullif($3,'')::uuid, $4::timestamptz, nullif($5,''))`,
				id, str(e["status"]), str(e["user_id"]), str(e["created_at"]), str(e["note"])); err != nil {
				return err
			}
		}
		done, err := p.s.upsert(ctx, tx, "orders", o, []string{"id"}, []string{"restaurant_id", "created_at", "desktop_id", "guest_token", "merged_into"}, "orders.restaurant_id=$2", rid)
		if err != nil {
			return err
		}
		if !done {
			return errOtherRestaurant
		}
		if err := checkOrderRefs(ctx, tx, id, rid); err != nil {
			return err
		}
		// Points for an order that was already complete when it arrived: the status trigger saw no change.
		if str(o["status"]) == "completed" {
			if _, err := tx.Exec(ctx, `SELECT rd_loyalty_earn($1::uuid)`, id); err != nil {
				return err
			}
		}
		return nil
	})
	return note, err
}

// checkOrderRefs makes sure everything an order points at belongs to the same restaurant.
func checkOrderRefs(ctx context.Context, q dbtx, id, rid string) error {
	var bad int
	err := q.QueryRow(ctx, `SELECT
	  (SELECT count(*) FROM orders o WHERE o.id::text=$1 AND (
	      NOT EXISTS (SELECT 1 FROM branches b WHERE b.id=o.branch_id AND b.restaurant_id=$2)
	   OR (o.table_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tables t WHERE t.id=o.table_id AND t.restaurant_id=$2))
	   OR (o.customer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id=o.customer_id AND c.restaurant_id=$2))
	   OR (o.coupon_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM coupons c WHERE c.id=o.coupon_id AND c.restaurant_id=$2))
	   OR (o.driver_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM drivers d WHERE d.id=o.driver_id AND d.restaurant_id=$2))
	   OR (o.kiosk_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kiosks k WHERE k.id=o.kiosk_id AND k.restaurant_id=$2))))
	+ (SELECT count(*) FROM order_items i WHERE i.order_id::text=$1 AND (
	      (i.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.id=i.item_id AND m.restaurant_id=$2))
	   OR (i.kot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kots k WHERE k.id=i.kot_id AND k.restaurant_id=$2))))
	+ (SELECT count(*) FROM kots k WHERE k.order_id::text=$1 AND (
	      NOT EXISTS (SELECT 1 FROM branches b WHERE b.id=k.branch_id AND b.restaurant_id=$2)
	   OR (k.station_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kitchen_stations s WHERE s.id=k.station_id AND s.restaurant_id=$2))))
	+ (SELECT count(*) FROM order_payments p WHERE p.order_id::text=$1 AND (
	      NOT EXISTS (SELECT 1 FROM branches b WHERE b.id=p.branch_id AND b.restaurant_id=$2)
	   OR (p.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM register_sessions r WHERE r.id=p.session_id AND r.restaurant_id=$2))
	   OR (p.terminal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pos_terminals t WHERE t.id=p.terminal_id AND t.restaurant_id=$2))))`, id, rid).Scan(&bad)
	if err != nil {
		return err
	}
	if bad > 0 {
		return errOtherRestaurant
	}
	return nil
}

// counters keeps the cloud's daily order and ticket numbers ahead of the ones used offline, and remembers
// how far this computer's own bill series got (so a reinstall carries on from there).
func (p *pusher) counters(ctx context.Context, c map[string][]Row) error {
	rid := p.d.RestaurantID
	for _, row := range c["order_counters"] {
		if _, err := p.s.DB.Exec(ctx, `INSERT INTO order_counters (restaurant_id, day, n) VALUES ($1, $2::date, $3::int)
			ON CONFLICT (restaurant_id, day) DO UPDATE SET n = greatest(order_counters.n, EXCLUDED.n)`, rid, str(row["day"]), str(row["n"])); err != nil {
			return err
		}
	}
	for _, row := range c["kot_counters"] {
		if _, err := p.s.DB.Exec(ctx, `INSERT INTO kot_counters (restaurant_id, day, n) VALUES ($1, $2::date, $3::int)
			ON CONFLICT (restaurant_id, day) DO UPDATE SET n = greatest(kot_counters.n, EXCLUDED.n)`, rid, str(row["day"]), str(row["n"])); err != nil {
			return err
		}
	}
	for _, row := range c["bill_counters"] {
		series := str(row["series"])
		if !strings.HasSuffix(series, "@desk:"+p.d.Code) {
			continue
		}
		if _, err := p.s.DB.Exec(ctx, `INSERT INTO bill_counters (restaurant_id, series, n) VALUES ($1, $2, $3::int)
			ON CONFLICT (restaurant_id, series) DO UPDATE SET n = greatest(bill_counters.n, EXCLUDED.n)`, rid, series, str(row["n"])); err != nil {
			return err
		}
	}
	return nil
}

// A paper size in a printer's name: "POS-58", "80mm", "XP 80". Not digits inside a model or serial number
// ("BTprinter080119").
var (
	paper58 = regexp.MustCompile(`(?i)(^|[^0-9])58(\s?mm)?([^0-9]|$)`)
	paper80 = regexp.MustCompile(`(?i)(^|[^0-9])80(\s?mm)?([^0-9]|$)`)
)

// desktopPrintAgent gives a computer a new print key, making its print agent if it has none (removed online,
// say), and hands it the branch's printers that have no computer. branchIDs limits the branch (nil: any).
func desktopPrintAgent(ctx context.Context, tx pgx.Tx, deviceID, restaurantID, name string, userID *string, branchIDs []string) (string, error) {
	printToken := "rdp_" + randomToken(24)
	var agentID, branchID string
	err := tx.QueryRow(ctx, `UPDATE print_agents a SET token_hash=$2, token_hint=$3, name=$4
		FROM desktop_devices d WHERE d.id=$1 AND a.id=d.print_agent_id RETURNING a.id, a.branch_id`,
		deviceID, sha256hex(printToken), printToken[len(printToken)-4:], truncate(name, 60)).Scan(&agentID, &branchID)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `INSERT INTO print_agents (restaurant_id, branch_id, name, token_hash, token_hint, created_by)
			SELECT $1, b.id, $2, $3, $4, $5 FROM branches b
			WHERE b.restaurant_id=$1 AND ($6::text[] IS NULL OR b.id::text = ANY($6::text[]))
			ORDER BY b.created_at LIMIT 1 RETURNING id, branch_id`,
			restaurantID, truncate(name, 60), sha256hex(printToken), printToken[len(printToken)-4:], userID, branchIDs).Scan(&agentID, &branchID)
		if err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `UPDATE desktop_devices SET print_agent_id=$2 WHERE id=$1`, deviceID, agentID); err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	}
	if err := adoptPrinters(ctx, tx, restaurantID, branchID, agentID); err != nil {
		return "", err
	}
	return printToken, nil
}

// adoptPrinters gives a branch's printers that have no computer (added before any, or whose computer was
// removed) to this one, so they print without anyone choosing a print agent.
func adoptPrinters(ctx context.Context, q dbtx, restaurantID, branchID, agentID string) error {
	_, err := q.Exec(ctx, `UPDATE printers SET agent_id=$3 WHERE restaurant_id=$1 AND branch_id=$2 AND agent_id IS NULL`, restaurantID, branchID, agentID)
	return err
}

// desktopHealPrinting: POST /desktop/print-agent, from a registered computer whose print key was refused
// (its printing removed online). It gets a new key with its own token, without anyone signing in again.
func (s *Server) desktopHealPrinting(w http.ResponseWriter, r *http.Request, d desktopCtx) error {
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('desktop:' || $1))`, d.RestaurantID); err != nil {
		return err
	}
	var name string
	if err := tx.QueryRow(ctx, `SELECT name FROM desktop_devices WHERE id=$1`, d.ID).Scan(&name); err != nil {
		return err
	}
	printToken, err := desktopPrintAgent(ctx, tx, d.ID, d.RestaurantID, name, nil, nil)
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"printToken": printToken})
}
