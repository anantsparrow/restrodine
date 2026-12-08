// Package edge keeps a Restrodine for Windows computer's local database in step with the cloud.
//
// Down: a full snapshot (settings, menu, staff, recent orders) when the app starts, every 15 minutes and on
// "Sync now"; every few seconds, only the orders and register shifts whose fingerprint changed.
// Up: whatever was done on this computer while offline (edge_dirty), as soon as the cloud answers again.
package edge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"restrodine/server/internal/api"
	"restrodine/server/internal/syncspec"
)

type Device struct {
	ID             string `json:"id"`
	Code           string `json:"code"`
	Token          string `json:"token"`
	PrintToken     string `json:"printToken"`
	RestaurantID   string `json:"restaurantId"`
	RestaurantName string `json:"restaurantName"`
}

type Failure struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Label string `json:"label"`
	Error string `json:"error"`
}

// Status is what the app shows in its sync panel and uses to pick where requests go.
type Status struct {
	Registered     bool           `json:"registered"`
	Ready          bool           `json:"ready"` // a snapshot has been imported: the computer can work offline
	DeviceCode     string         `json:"deviceCode"`
	RestaurantID   string         `json:"restaurantId"`
	RestaurantName string         `json:"restaurantName"`
	CloudReachable bool           `json:"cloudReachable"`
	Syncing        bool           `json:"syncing"`
	Pending        int            `json:"pending"`
	Failed         []Failure      `json:"failed"`
	LastFullAt     *time.Time     `json:"lastFullAt"`
	LastLiveAt     *time.Time     `json:"lastLiveAt"`
	LastPushAt     *time.Time     `json:"lastPushAt"`
	LastError      string         `json:"lastError"`
	UpdateNeeded   bool           `json:"updateNeeded"`
	PrintReady     bool           `json:"printReady"` // this computer has its print agent token
	PrintError     string         `json:"printError"`
	Printers       []FoundPrinter `json:"printers"` // what this computer found last time it looked
}

type Engine struct {
	DB         *pgxpool.Pool
	CloudURL   string // https://restrodine.net/api
	AppVersion string

	client  *http.Client
	syncMu  sync.Mutex // one sync at a time
	mu      sync.Mutex
	st      Status
	device  *Device
	setupAt time.Time
	kick    chan struct{}

	printErr  string
	scanAsked bool
	found     []FoundPrinter
}

func New(db *pgxpool.Pool, cloudURL, appVersion string) *Engine {
	return &Engine{DB: db, CloudURL: strings.TrimRight(cloudURL, "/"), AppVersion: appVersion,
		client: &http.Client{Timeout: 120 * time.Second}, kick: make(chan struct{}, 1)}
}

// Load reads the saved device and last sync times at start-up.
func (e *Engine) Load(ctx context.Context) error {
	var d Device
	if err := e.getState(ctx, "device", &d); err != nil {
		return err
	}
	var snap struct {
		At time.Time `json:"at"`
	}
	_ = e.getState(ctx, "full", &snap)
	e.mu.Lock()
	defer e.mu.Unlock()
	if d.Token != "" {
		e.device = &d
		api.EdgeDeviceCode = d.Code
		e.st.Registered, e.st.DeviceCode, e.st.RestaurantID, e.st.RestaurantName = true, d.Code, d.RestaurantID, d.RestaurantName
	}
	if !snap.At.IsZero() {
		e.st.Ready, e.st.LastFullAt = true, &snap.At
	}
	return nil
}

func (e *Engine) Status(ctx context.Context) Status {
	e.refreshPending(ctx)
	e.mu.Lock()
	defer e.mu.Unlock()
	s := e.st
	if s.Failed == nil {
		s.Failed = []Failure{}
	}
	s.PrintError, s.Printers = e.printErr, e.found
	s.PrintReady = e.device != nil && e.device.PrintToken != ""
	if s.Printers == nil {
		s.Printers = []FoundPrinter{}
	}
	return s
}

func (e *Engine) refreshPending(ctx context.Context) {
	var n int
	_ = e.DB.QueryRow(ctx, `SELECT count(*) FROM edge_dirty`).Scan(&n)
	rows, err := e.DB.Query(ctx, `SELECT d.kind, d.id, coalesce(
		  CASE d.kind WHEN 'order' THEN (SELECT coalesce('Bill ' || o.bill_no, 'Order #' || o.number) FROM orders o WHERE o.id::text=d.id)
		              WHEN 'register' THEN (SELECT 'Register shift ' || r.number FROM register_sessions r WHERE r.id::text=d.id)
		              WHEN 'expense' THEN (SELECT 'Expense ' || coalesce(x.vendor, '') FROM expenses x WHERE x.id::text=d.id)
		              WHEN 'customer' THEN (SELECT 'Guest ' || c.name FROM customers c WHERE c.id::text=d.id) END, d.kind), d.error
		FROM edge_dirty d WHERE d.error IS NOT NULL ORDER BY d.at LIMIT 20`)
	var failed []Failure
	if err == nil {
		for rows.Next() {
			var f Failure
			if rows.Scan(&f.Kind, &f.ID, &f.Label, &f.Error) == nil {
				failed = append(failed, f)
			}
		}
		rows.Close()
	}
	e.mu.Lock()
	e.st.Pending, e.st.Failed = n, failed
	e.mu.Unlock()
}

func (e *Engine) getState(ctx context.Context, key string, v any) error {
	var raw []byte
	err := e.DB.QueryRow(ctx, `SELECT value FROM edge_state WHERE key=$1`, key).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, v)
}

func (e *Engine) putState(ctx context.Context, q pgx.Tx, key string, v any) error {
	b, _ := json.Marshal(v)
	var err error
	if q != nil {
		_, err = q.Exec(ctx, `INSERT INTO edge_state (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, key, b)
	} else {
		_, err = e.DB.Exec(ctx, `INSERT INTO edge_state (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, key, b)
	}
	return err
}

// ---------------------------------------------------------------- talking to the cloud

type cloudError struct {
	Status  int
	Code    string
	Message string
}

func (c *cloudError) Error() string { return c.Message }

// call sends one request to the cloud. auth is a device token (rdd_) or a session cookie (rd_session=...).
func (e *Engine) call(ctx context.Context, method, path, auth string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, e.CloudURL+path, rd)
	if err != nil {
		return err
	}
	if strings.HasPrefix(auth, "rdd_") {
		req.Header.Set("Authorization", "Bearer "+auth)
	} else if auth != "" {
		req.Header.Set("Cookie", auth)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("X-App-Version", e.AppVersion)
	req.Header.Set("User-Agent", "RestrodineDesktop/"+e.AppVersion)
	res, err := e.client.Do(req)
	if err != nil {
		e.setReachable(false)
		return err
	}
	defer res.Body.Close()
	e.setReachable(true)
	raw, err := io.ReadAll(io.LimitReader(res.Body, 256<<20))
	if err != nil {
		return err
	}
	if res.StatusCode >= 300 {
		var eb struct {
			Error struct{ Code, Message string }
		}
		_ = json.Unmarshal(raw, &eb)
		if eb.Error.Message == "" {
			eb.Error.Message = fmt.Sprintf("Restrodine answered %d.", res.StatusCode)
		}
		return &cloudError{Status: res.StatusCode, Code: eb.Error.Code, Message: eb.Error.Message}
	}
	if out == nil {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	return dec.Decode(out)
}

func (e *Engine) setReachable(v bool) {
	e.mu.Lock()
	e.st.CloudReachable = v
	e.mu.Unlock()
}

func (e *Engine) setError(err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err == nil {
		e.st.LastError = ""
		return
	}
	e.st.LastError = err.Error()
	var ce *cloudError
	if errors.As(err, &ce) && ce.Code == "unknown_device" {
		// The manager removed this computer online: it has to be set up again.
		e.st.Registered = false
	}
}

// ---------------------------------------------------------------- setting up the computer

// Register sets this computer up for the restaurant the signed-in manager is working in, then takes the
// first snapshot. cookie is the manager's session cookie from the app ("rd_session=...").
func (e *Engine) Register(ctx context.Context, cookie, installID, name string) (Status, error) {
	e.syncMu.Lock()
	defer e.syncMu.Unlock()
	var d Device
	if err := e.call(ctx, "POST", "/desktop/devices", cookie, map[string]string{"installId": installID, "name": name, "appVersion": e.AppVersion}, &d); err != nil {
		return e.Status(ctx), err
	}
	e.mu.Lock()
	old := e.device
	e.mu.Unlock()
	if old != nil && old.RestaurantID != d.RestaurantID {
		var n int
		_ = e.DB.QueryRow(ctx, `SELECT count(*) FROM edge_dirty`).Scan(&n)
		if n > 0 {
			return e.Status(ctx), fmt.Errorf("this computer still has %d offline changes for %s that haven't reached the cloud; sync them first", n, old.RestaurantName)
		}
	}
	if err := e.putState(ctx, nil, "device", d); err != nil {
		return e.Status(ctx), err
	}
	e.mu.Lock()
	e.device = &d
	api.EdgeDeviceCode = d.Code
	e.st.Registered, e.st.DeviceCode, e.st.RestaurantID, e.st.RestaurantName = true, d.Code, d.RestaurantID, d.RestaurantName
	e.mu.Unlock()
	err := e.full(ctx, d)
	e.setError(err)
	return e.Status(ctx), err
}

func (e *Engine) dev() *Device {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.device == nil || !e.st.Registered {
		return nil
	}
	d := *e.device
	return &d
}

// ---------------------------------------------------------------- the loop

// Run syncs in the background: push and a live check every 5 seconds, a full snapshot every 15 minutes or
// when the menu or staff changed online.
func (e *Engine) Run(ctx context.Context) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	var lastFull time.Time
	for {
		if d := e.dev(); d != nil {
			e.syncMu.Lock()
			err := e.push(ctx, *d)
			if err == nil {
				e.mu.Lock()
				needFull := !e.st.Ready || time.Since(lastFull) > 15*time.Minute
				e.mu.Unlock()
				if needFull {
					if err = e.full(ctx, *d); err == nil {
						lastFull = time.Now()
					}
				} else {
					var setupChanged bool
					setupChanged, err = e.live(ctx, *d)
					if err == nil && setupChanged {
						if err = e.full(ctx, *d); err == nil {
							lastFull = time.Now()
						}
					}
				}
			}
			e.syncMu.Unlock()
			e.setError(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-e.kick:
		}
	}
}

// SyncNow sends everything waiting and takes a fresh full snapshot ("Sync now" in the app).
func (e *Engine) SyncNow(ctx context.Context) (Status, error) {
	d := e.dev()
	if d == nil {
		return e.Status(ctx), errors.New("this computer isn't set up yet: sign in while online")
	}
	e.syncMu.Lock()
	e.mu.Lock()
	e.st.Syncing = true
	e.mu.Unlock()
	err := e.push(ctx, *d)
	if err == nil {
		err = e.full(ctx, *d)
	}
	e.mu.Lock()
	e.st.Syncing = false
	e.mu.Unlock()
	e.syncMu.Unlock()
	e.setError(err)
	return e.Status(ctx), err
}

// Kick asks the loop to run now (the app noticed the internet came back).
func (e *Engine) Kick() {
	select {
	case e.kick <- struct{}{}:
	default:
	}
}

// ---------------------------------------------------------------- down

type snapshot struct {
	Schema   string                     `json:"schema"`
	At       time.Time                  `json:"at"`
	Tables   map[string]json.RawMessage `json:"tables"`
	Versions struct {
		Orders    map[string]string `json:"orders"`
		Registers map[string]string `json:"registers"`
	} `json:"versions"`
}

func (e *Engine) checkSchema(ctx context.Context, cloud string) error {
	local, err := api.SchemaVersion(ctx, e.DB)
	if err != nil {
		return err
	}
	if cloud != local {
		e.mu.Lock()
		e.st.UpdateNeeded = cloud > local
		e.mu.Unlock()
		if cloud > local {
			return errors.New("Restrodine was updated online. Update this app to keep syncing (your offline bills are kept).")
		}
		return errors.New("this app is newer than Restrodine online; it will sync once the update reaches the cloud")
	}
	e.mu.Lock()
	e.st.UpdateNeeded = false
	e.mu.Unlock()
	return nil
}

func (e *Engine) full(ctx context.Context, d Device) error {
	var snap snapshot
	if err := e.call(ctx, "GET", "/desktop/snapshot", d.Token, nil, &snap); err != nil {
		return err
	}
	if err := e.checkSchema(ctx, snap.Schema); err != nil {
		return err
	}
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		return err
	}
	for _, t := range syncspec.Setup {
		if err := importTable(ctx, tx, t, snap.Tables[t.Name]); err != nil {
			return fmt.Errorf("import %s: %w", t.Name, err)
		}
	}
	if err := importOrders(ctx, tx, snap.Tables, nil, keys(snap.Versions.Orders)); err != nil {
		return err
	}
	if err := importRegisters(ctx, tx, snap.Tables, nil, keys(snap.Versions.Registers)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM edge_versions`); err != nil {
		return err
	}
	if err := putVersions(ctx, tx, "order", snap.Versions.Orders); err != nil {
		return err
	}
	if err := putVersions(ctx, tx, "register", snap.Versions.Registers); err != nil {
		return err
	}
	if err := e.putState(ctx, tx, "full", map[string]any{"at": snap.At, "schema": snap.Schema}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	now := time.Now()
	e.mu.Lock()
	e.st.Ready, e.st.LastFullAt, e.st.LastLiveAt = true, &now, &now
	e.setupAt = snap.At
	e.mu.Unlock()
	return nil
}

// live fetches only the orders and shifts whose fingerprint changed. It reports whether settings changed
// online since the last full snapshot.
func (e *Engine) live(ctx context.Context, d Device) (bool, error) {
	var lv struct {
		Schema   string                     `json:"schema"`
		SetupAt  time.Time                  `json:"setupAt"`
		Counters map[string]json.RawMessage `json:"counters"`
		Versions struct {
			Orders    map[string]string `json:"orders"`
			Registers map[string]string `json:"registers"`
		} `json:"versions"`
	}
	if err := e.call(ctx, "GET", "/desktop/live", d.Token, nil, &lv); err != nil {
		return false, err
	}
	if err := e.checkSchema(ctx, lv.Schema); err != nil {
		return false, err
	}
	have := map[string]string{}
	rows, err := e.DB.Query(ctx, `SELECT kind || ':' || id, v FROM edge_versions`)
	if err != nil {
		return false, err
	}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			rows.Close()
			return false, err
		}
		have[k] = v
	}
	rows.Close()
	var needOrders, needRegs []string
	for id, v := range lv.Versions.Orders {
		if have["order:"+id] != v {
			needOrders = append(needOrders, id)
		}
	}
	for id, v := range lv.Versions.Registers {
		if have["register:"+id] != v {
			needRegs = append(needRegs, id)
		}
	}
	var gone int
	for k := range have {
		kind, id, _ := strings.Cut(k, ":")
		if (kind == "order" && lv.Versions.Orders[id] == "") || (kind == "register" && lv.Versions.Registers[id] == "") {
			gone++
		}
	}
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		return false, err
	}
	for _, t := range syncspec.Setup {
		if t.Merge == "counter" && lv.Counters[t.Name] != nil {
			if err := importTable(ctx, tx, t, lv.Counters[t.Name]); err != nil {
				return false, err
			}
		}
	}
	if len(needOrders)+len(needRegs) > 0 || gone > 0 {
		var got struct {
			Tables map[string]json.RawMessage `json:"tables"`
		}
		if len(needOrders)+len(needRegs) > 0 {
			if needOrders == nil {
				needOrders = []string{}
			}
			if needRegs == nil {
				needRegs = []string{}
			}
			if err := e.call(ctx, "POST", "/desktop/fetch", d.Token, map[string]any{"orders": needOrders, "registers": needRegs}, &got); err != nil {
				return false, err
			}
		} else {
			got.Tables = map[string]json.RawMessage{}
		}
		if err := importOrders(ctx, tx, got.Tables, needOrders, keys(lv.Versions.Orders)); err != nil {
			return false, err
		}
		if err := importRegisters(ctx, tx, got.Tables, needRegs, keys(lv.Versions.Registers)); err != nil {
			return false, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM edge_versions WHERE (kind='order' AND NOT (id = ANY($1))) OR (kind='register' AND NOT (id = ANY($2)))`,
			keys(lv.Versions.Orders), keys(lv.Versions.Registers)); err != nil {
			return false, err
		}
		pick := func(all map[string]string, ids []string) map[string]string {
			m := map[string]string{}
			for _, id := range ids {
				m[id] = all[id]
			}
			return m
		}
		if err := putVersions(ctx, tx, "order", pick(lv.Versions.Orders, needOrders)); err != nil {
			return false, err
		}
		if err := putVersions(ctx, tx, "register", pick(lv.Versions.Registers, needRegs)); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	now := time.Now()
	e.mu.Lock()
	e.st.LastLiveAt = &now
	changed := lv.SetupAt.After(e.setupAt)
	e.mu.Unlock()
	return changed, nil
}

func keys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func putVersions(ctx context.Context, tx pgx.Tx, kind string, m map[string]string) error {
	if len(m) == 0 {
		return nil
	}
	b, _ := json.Marshal(m)
	_, err := tx.Exec(ctx, `INSERT INTO edge_versions (kind, id, v) SELECT $1, key, value FROM jsonb_each_text($2::jsonb)
		ON CONFLICT (kind, id) DO UPDATE SET v=EXCLUDED.v`, kind, string(b))
	return err
}

var conflictKeys = map[string]string{
	"order_counters": "restaurant_id, day",
	"kot_counters":   "restaurant_id, day",
	"bill_counters":  "restaurant_id, series",
}

// importTable replaces (or merges) one setup table with the cloud's rows. Triggers are off (replica).
func importTable(ctx context.Context, tx pgx.Tx, t syncspec.Table, rows json.RawMessage) error {
	if rows == nil {
		rows = json.RawMessage("[]")
	}
	name := pgx.Identifier{t.Name}.Sanitize()
	switch t.Merge {
	case "counter":
		_, err := tx.Exec(ctx, fmt.Sprintf(`INSERT INTO %s SELECT * FROM jsonb_populate_recordset(null::%s, $1::jsonb)
			ON CONFLICT (%s) DO UPDATE SET n = greatest(%s.n, EXCLUDED.n)`, name, name, conflictKeys[t.Name], name), string(rows))
		return err
	case "sessions":
		if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE expires_at < now()`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO sessions SELECT * FROM jsonb_populate_recordset(null::sessions, $1::jsonb) ON CONFLICT DO NOTHING`, string(rows))
		return err
	}
	del := "DELETE FROM " + name
	if t.Keep != "" {
		del += " WHERE NOT (" + t.Keep + ")"
	}
	if _, err := tx.Exec(ctx, del); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, fmt.Sprintf(`INSERT INTO %s SELECT * FROM jsonb_populate_recordset(null::%s, $1::jsonb) ON CONFLICT DO NOTHING`, name, name), string(rows))
	return err
}

// importOrders writes the orders in tables (all of them when ids is nil; else those ids) and drops local
// orders the cloud no longer lists (inWindow). Orders changed on this computer and not yet sent are left alone.
func importOrders(ctx context.Context, tx pgx.Tx, tables map[string]json.RawMessage, ids []string, inWindow []string) error {
	const notDirty = `NOT (%s::text IN (SELECT id FROM edge_dirty WHERE kind='order'))`
	// Gone from the cloud's window (older than two days, or deleted): forget them here.
	stale := `SELECT id FROM orders WHERE NOT (id::text = ANY($1)) AND ` + fmt.Sprintf(notDirty, "id")
	replace := `SELECT (r->>'id')::uuid FROM jsonb_array_elements($2::jsonb) r WHERE ` + fmt.Sprintf(notDirty, "(r->>'id')")
	orders := tables["orders"]
	if orders == nil {
		orders = json.RawMessage("[]")
	}
	for _, fam := range append(append([]string{}, syncspec.OrderFamily...), "order_events") {
		if _, err := tx.Exec(ctx, `DELETE FROM `+fam+` WHERE order_id IN (`+stale+`) OR order_id IN (`+replace+`)`, inWindow, string(orders)); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM orders WHERE id IN (`+stale+`) OR id IN (`+replace+`)`, inWindow, string(orders)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO orders SELECT r.* FROM jsonb_populate_recordset(null::orders, $1::jsonb) r WHERE `+fmt.Sprintf(notDirty, "r.id")+` ON CONFLICT DO NOTHING`, string(orders)); err != nil {
		return err
	}
	for _, fam := range syncspec.OrderFamily {
		rows := tables[fam]
		if rows == nil {
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO `+fam+` SELECT r.* FROM jsonb_populate_recordset(null::`+fam+`, $1::jsonb) r WHERE `+fmt.Sprintf(notDirty, "r.order_id")+` ON CONFLICT DO NOTHING`, string(rows)); err != nil {
			return fmt.Errorf("import %s: %w", fam, err)
		}
	}
	return nil
}

func importRegisters(ctx context.Context, tx pgx.Tx, tables map[string]json.RawMessage, ids []string, inWindow []string) error {
	const notDirty = `NOT (%s::text IN (SELECT id FROM edge_dirty WHERE kind='register'))`
	stale := `SELECT id FROM register_sessions WHERE NOT (id::text = ANY($1)) AND ` + fmt.Sprintf(notDirty, "id")
	sessions := tables["register_sessions"]
	if sessions == nil {
		sessions = json.RawMessage("[]")
	}
	replace := `SELECT (r->>'id')::uuid FROM jsonb_array_elements($2::jsonb) r WHERE ` + fmt.Sprintf(notDirty, "(r->>'id')")
	if _, err := tx.Exec(ctx, `DELETE FROM cash_movements WHERE session_id IN (`+stale+`) OR session_id IN (`+replace+`)`, inWindow, string(sessions)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM register_sessions WHERE id IN (`+stale+`) OR id IN (`+replace+`)`, inWindow, string(sessions)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO register_sessions SELECT r.* FROM jsonb_populate_recordset(null::register_sessions, $1::jsonb) r WHERE `+fmt.Sprintf(notDirty, "r.id")+` ON CONFLICT DO NOTHING`, string(sessions)); err != nil {
		return err
	}
	if rows := tables["cash_movements"]; rows != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO cash_movements SELECT r.* FROM jsonb_populate_recordset(null::cash_movements, $1::jsonb) r WHERE `+fmt.Sprintf(notDirty, "r.session_id")+` ON CONFLICT DO NOTHING`, string(rows)); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------- up

// push sends what was done on this computer and not yet accepted by the cloud, 200 orders at a time.
func (e *Engine) push(ctx context.Context, d Device) error {
	for round := 0; round < 20; round++ {
		body, started, n, err := e.gather(ctx)
		if err != nil {
			return err
		}
		if n == 0 {
			return nil
		}
		var res struct {
			Results []api.PushResult `json:"results"`
		}
		if err := e.call(ctx, "POST", "/desktop/push", d.Token, body, &res); err != nil {
			return err
		}
		accepted := 0
		for _, r := range res.Results {
			if r.OK {
				accepted++
				if _, err := e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2 AND at <= $3`, r.Kind, r.ID, started); err != nil {
					return err
				}
				if r.Kind == "order" {
					// The cloud has this order's history now; local events were only kept to send it.
					if _, err := e.DB.Exec(ctx, `DELETE FROM order_events WHERE order_id::text=$1 AND created_at <= $2`, r.ID, started); err != nil {
						return err
					}
				}
			} else if _, err := e.DB.Exec(ctx, `UPDATE edge_dirty SET error=$3, tries=tries+1 WHERE kind=$1 AND id=$2`, r.Kind, r.ID, r.Error); err != nil {
				return err
			}
		}
		now := time.Now()
		e.mu.Lock()
		e.st.LastPushAt = &now
		e.mu.Unlock()
		log.Printf("sync: sent %d, accepted %d", len(res.Results), accepted)
		if n < 200 || accepted == 0 {
			return nil
		}
	}
	return nil
}

// gather builds one push from edge_dirty. Rows refused before are retried, after the fresh ones.
func (e *Engine) gather(ctx context.Context) (api.PushBody, time.Time, int, error) {
	var body api.PushBody
	var started time.Time
	if err := e.DB.QueryRow(ctx, `SELECT now()`).Scan(&started); err != nil {
		return body, started, 0, err
	}
	rows, err := e.DB.Query(ctx, `SELECT kind, id FROM edge_dirty ORDER BY tries, at LIMIT 400`)
	if err != nil {
		return body, started, 0, err
	}
	type key struct{ kind, id string }
	var dirty []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.kind, &k.id); err != nil {
			rows.Close()
			return body, started, 0, err
		}
		dirty = append(dirty, k)
	}
	rows.Close()
	one := func(sql string, args ...any) (api.Row, error) {
		var raw []byte
		err := e.DB.QueryRow(ctx, sql, args...).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return decodeRow(raw)
	}
	many := func(sql string, args ...any) ([]api.Row, error) {
		var raw []byte
		if err := e.DB.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM (`+sql+`) t`, args...).Scan(&raw); err != nil {
			return nil, err
		}
		var out []api.Row
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		return out, dec.Decode(&out)
	}
	n := 0
	for _, k := range dirty {
		switch k.kind {
		case "order":
			if len(body.Orders) >= 200 {
				continue
			}
			o, err := one(`SELECT to_jsonb(o) FROM orders o WHERE id::text=$1`, k.id)
			if err != nil {
				return body, started, 0, err
			}
			if o == nil {
				_, _ = e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2`, k.kind, k.id)
				continue
			}
			po := api.PushOrder{Order: o}
			if po.Kots, err = many(`SELECT * FROM kots WHERE order_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			if po.Items, err = many(`SELECT * FROM order_items WHERE order_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			if po.Taxes, err = many(`SELECT * FROM order_taxes WHERE order_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			if po.Payments, err = many(`SELECT * FROM order_payments WHERE order_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			if po.Events, err = many(`SELECT * FROM order_events WHERE order_id::text=$1 ORDER BY id`, k.id); err != nil {
				return body, started, 0, err
			}
			body.Orders = append(body.Orders, po)
		case "register":
			s, err := one(`SELECT to_jsonb(r) FROM register_sessions r WHERE id::text=$1`, k.id)
			if err != nil {
				return body, started, 0, err
			}
			if s == nil {
				_, _ = e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2`, k.kind, k.id)
				continue
			}
			pr := api.PushRegister{Session: s}
			if pr.Movements, err = many(`SELECT * FROM cash_movements WHERE session_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			body.Registers = append(body.Registers, pr)
		case "expense":
			x, err := one(`SELECT to_jsonb(x) FROM expenses x WHERE id::text=$1`, k.id)
			if err != nil {
				return body, started, 0, err
			}
			if x == nil {
				_, _ = e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2`, k.kind, k.id)
				continue
			}
			body.Expenses = append(body.Expenses, x)
		case "customer":
			c, err := one(`SELECT to_jsonb(c) FROM customers c WHERE id::text=$1`, k.id)
			if err != nil {
				return body, started, 0, err
			}
			if c == nil {
				_, _ = e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2`, k.kind, k.id)
				continue
			}
			pc := api.PushCustomer{Customer: c}
			if pc.Addresses, err = many(`SELECT * FROM customer_addresses WHERE customer_id::text=$1`, k.id); err != nil {
				return body, started, 0, err
			}
			body.Customers = append(body.Customers, pc)
		default:
			_, _ = e.DB.Exec(ctx, `DELETE FROM edge_dirty WHERE kind=$1 AND id=$2`, k.kind, k.id)
			continue
		}
		n++
	}
	if n == 0 {
		return body, started, 0, nil
	}
	body.Counters = map[string][]api.Row{}
	for _, c := range []struct{ name, sql string }{
		{"order_counters", `SELECT * FROM order_counters WHERE day >= current_date - 2`},
		{"kot_counters", `SELECT * FROM kot_counters WHERE day >= current_date - 2`},
		{"bill_counters", `SELECT * FROM bill_counters WHERE series LIKE '%@desk:%'`},
	} {
		rows, err := many(c.sql)
		if err != nil {
			return body, started, 0, err
		}
		body.Counters[c.name] = rows
	}
	return body, started, n, nil
}

func decodeRow(raw []byte) (api.Row, error) {
	var r api.Row
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	return r, dec.Decode(&r)
}
