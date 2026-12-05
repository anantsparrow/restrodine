package api

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- scopes

// apiScope is what an API key may be allowed to do. Perm is the staff permission it also needs:
// a key never does more than the person who made it can.
type apiScope struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Perm  string `json:"-"`
}

var apiScopes = []apiScope{
	{"orders:read", "Read orders and bills", "orders.view"},
	{"orders:write", "Create orders and change their status", "pos.use|orders.manage"},
	{"menu:read", "Read the menu", "menu.view"},
	{"menu:write", "Mark dishes available or sold out", "menu.manage"},
	{"customers:read", "Read customers", "customers.view"},
	{"reservations:read", "Read bookings", "reservations.manage"},
	{"reservations:write", "Create and change bookings", "reservations.manage"},
	{"reports:read", "Read sales summaries", "reports.view"},
	{"inventory:read", "Read stock levels", "inventory.view"},
}

func scopeByKey(k string) *apiScope {
	for i := range apiScopes {
		if apiScopes[i].Key == k {
			return &apiScopes[i]
		}
	}
	return nil
}

const apiKeyCtx ctxKey = 100

type apiKey struct {
	ID           string
	RestaurantID string
	UserID       string
	Scopes       []string
}

func apiKeyOf(r *http.Request) *apiKey {
	k, _ := r.Context().Value(apiKeyCtx).(*apiKey)
	return k
}

// ---------------------------------------------------------------- authentication

// requireAPIKey authenticates a request from the restaurant's own systems. The key acts as the staff
// member who made it, so their role, branches and the plan still apply, and so does the scope.
func (s *Server) requireAPIKey(scope, perm, feature string, fn handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		raw, found := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		raw = strings.TrimSpace(raw)
		if !found || !strings.HasPrefix(raw, "rdk_") {
			w.Header().Set("WWW-Authenticate", `Bearer realm="restrodine"`)
			return Err(401, "unauthenticated", "Send your API key as Authorization: Bearer rdk_...")
		}
		var k apiKey
		var u User
		var lastUsed *time.Time
		err := s.DB.QueryRow(r.Context(), `
			SELECT k.id, k.restaurant_id, k.user_id, k.scopes, k.last_used_at, u.id, u.email, u.name, u.is_superadmin
			FROM api_keys k JOIN users u ON u.id=k.user_id
			WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()) AND u.disabled_at IS NULL`, sha256hex(raw)).
			Scan(&k.ID, &k.RestaurantID, &k.UserID, &k.Scopes, &lastUsed, &u.ID, &u.Email, &u.Name, &u.IsSuperadmin)
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(401, "invalid_key", "This API key isn't valid. It may have been revoked or have expired.")
		}
		if err != nil {
			return err
		}
		if !s.limiter.allow("apikey:"+k.ID, 600, time.Minute) {
			w.Header().Set("Retry-After", "60")
			return Err(429, "rate_limited", "Too many requests with this key. The limit is 600 a minute.")
		}
		if !slices.Contains(k.Scopes, scope) {
			return Err(403, "insufficient_scope", "This key doesn't have the "+scope+" scope. Make a key that includes it.")
		}
		t, err := s.loadTenant(r.Context(), k.UserID, k.RestaurantID)
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(401, "key_owner_gone", "The person who made this key no longer has access to the restaurant. Make a new key.")
		}
		if err != nil {
			return err
		}
		switch {
		case t.Status == "suspended":
			return Err(403, "suspended", "This restaurant's account is suspended.")
		case t.Locked():
			return Err(402, "subscription_required", "The restaurant's subscription has ended.")
		case !t.Has("api"):
			return Err(403, "feature_unavailable", "The restaurant's plan doesn't include the API.")
		case feature != "" && !t.HasAny(feature):
			return Err(403, "feature_unavailable", "The restaurant's plan doesn't include this.")
		case perm != "" && !t.Can(perm):
			return Err(403, "forbidden", "The person who made this key isn't allowed to do this.")
		}
		if lastUsed == nil || time.Since(*lastUsed) > time.Minute {
			_, _ = s.DB.Exec(r.Context(), `UPDATE api_keys SET last_used_at=now(), last_used_ip=$2 WHERE id=$1`, k.ID, clientIP(r))
		}
		rid := k.RestaurantID
		ctx := context.WithValue(r.Context(), userKey, &u)
		ctx = context.WithValue(ctx, sessionKey, &session{ID: "api:" + k.ID, RestaurantID: &rid})
		ctx = context.WithValue(ctx, tenantKey, t)
		ctx = context.WithValue(ctx, apiKeyCtx, &k)
		r = r.WithContext(ctx)
		if r.Method == http.MethodPost && r.Header.Get("Idempotency-Key") != "" {
			return s.idempotent(w, r, &k, fn)
		}
		return fn(w, r)
	}
}

// recorder keeps a copy of what a handler writes, so an idempotent request can be answered again.
type recorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (c *recorder) WriteHeader(code int) { c.status = code; c.ResponseWriter.WriteHeader(code) }
func (c *recorder) Write(b []byte) (int, error) {
	if c.status == 0 {
		c.status = 200
	}
	c.buf.Write(b)
	return c.ResponseWriter.Write(b)
}

// idempotent runs a POST once per Idempotency-Key and replays the first answer for 24 hours.
func (s *Server) idempotent(w http.ResponseWriter, r *http.Request, k *apiKey, fn handler) error {
	key := r.Header.Get("Idempotency-Key")
	if len(key) > 100 {
		return invalid("Idempotency-Key", "Keep the Idempotency-Key to 100 characters.")
	}
	ctx := r.Context()
	_, _ = s.DB.Exec(ctx, `DELETE FROM api_idempotency WHERE key_id=$1 AND idem_key=$2 AND created_at < now() - interval '24 hours'`, k.ID, key)
	tag, err := s.DB.Exec(ctx, `INSERT INTO api_idempotency (key_id, idem_key, method, path, status, body) VALUES ($1,$2,$3,$4,0,'') ON CONFLICT DO NOTHING`,
		k.ID, key, r.Method, r.URL.Path)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		var method, path string
		var status int
		var body []byte
		if err := s.DB.QueryRow(ctx, `SELECT method, path, status, body FROM api_idempotency WHERE key_id=$1 AND idem_key=$2`, k.ID, key).Scan(&method, &path, &status, &body); err != nil {
			return err
		}
		if method != r.Method || path != r.URL.Path {
			return Err(422, "idempotency_mismatch", "This Idempotency-Key was already used for a different request.")
		}
		if status == 0 {
			return Err(409, "in_progress", "A request with this Idempotency-Key is still being worked on. Try again in a moment.")
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Idempotent-Replayed", "true")
		w.WriteHeader(status)
		_, _ = w.Write(body)
		return nil
	}
	rec := &recorder{ResponseWriter: w}
	if err := fn(rec, r); err != nil {
		writeError(rec, r, err)
	}
	// Keep the answer unless the server failed, so a retry after a 5xx really runs again.
	bg := context.WithoutCancel(ctx)
	if rec.status >= 500 || rec.status == 0 {
		_, _ = s.DB.Exec(bg, `DELETE FROM api_idempotency WHERE key_id=$1 AND idem_key=$2`, k.ID, key)
	} else {
		_, _ = s.DB.Exec(bg, `UPDATE api_idempotency SET status=$3, body=$4 WHERE key_id=$1 AND idem_key=$2`, k.ID, key, rec.status, rec.buf.Bytes())
	}
	return nil
}

// ---------------------------------------------------------------- managing keys

type keyOut struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Prefix     string     `json:"prefix"`
	Scopes     []string   `json:"scopes"`
	CreatedBy  string     `json:"createdBy"`
	LastUsedAt *time.Time `json:"lastUsedAt"`
	LastUsedIP *string    `json:"lastUsedIp"`
	ExpiresAt  *time.Time `json:"expiresAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

func (s *Server) getDeveloper(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `
		SELECT k.id, k.name, k.prefix, k.scopes, u.name, k.last_used_at, k.last_used_ip, k.expires_at, k.created_at
		FROM api_keys k JOIN users u ON u.id=k.user_id
		WHERE k.restaurant_id=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
		ORDER BY k.created_at DESC`, t.RestaurantID)
	if err != nil {
		return err
	}
	keys, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (keyOut, error) {
		var k keyOut
		err := row.Scan(&k.ID, &k.Name, &k.Prefix, &k.Scopes, &k.CreatedBy, &k.LastUsedAt, &k.LastUsedIP, &k.ExpiresAt, &k.CreatedAt)
		return k, err
	})
	if err != nil {
		return err
	}
	hooks, err := s.listWebhooks(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	type scopeOut struct {
		apiScope
		Allowed bool `json:"allowed"`
	}
	scopes := make([]scopeOut, 0, len(apiScopes))
	for _, sc := range apiScopes {
		scopes = append(scopes, scopeOut{sc, t.Can(sc.Perm)})
	}
	return ok(w, map[string]any{"keys": keys, "webhooks": hooks, "scopes": scopes, "events": webhookEvents, "apiUrl": s.Cfg.APIURL})
}

func (s *Server) createAPIKey(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct {
		Name          string   `json:"name"`
		Scopes        []string `json:"scopes"`
		ExpiresInDays int      `json:"expiresInDays"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Name = strings.TrimSpace(b.Name)
	if b.Name == "" || len(b.Name) > 60 {
		return invalid("name", "Name the key after what uses it, such as Accounting sync.")
	}
	if len(b.Scopes) == 0 {
		return invalid("scopes", "Choose at least one thing this key may do.")
	}
	scopes := []string{}
	for _, k := range b.Scopes {
		sc := scopeByKey(k)
		if sc == nil {
			return invalid("scopes", "Unknown scope "+k+".")
		}
		if !t.Can(sc.Perm) {
			return invalid("scopes", "You can't give a key access you don't have yourself: "+sc.Label+".")
		}
		if !slices.Contains(scopes, k) {
			scopes = append(scopes, k)
		}
	}
	var expires *time.Time
	switch b.ExpiresInDays {
	case 0:
	case 30, 90, 365:
		e := time.Now().AddDate(0, 0, b.ExpiresInDays)
		expires = &e
	default:
		return invalid("expiresInDays", "Choose never, 30, 90 or 365 days.")
	}
	var n int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM api_keys WHERE restaurant_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, t.RestaurantID).Scan(&n); err != nil {
		return err
	}
	if n >= 25 {
		return Err(409, "limit_reached", "A restaurant can have 25 keys. Revoke ones you no longer use.")
	}
	raw := "rdk_" + randomToken(30)
	var id string
	if err := s.DB.QueryRow(r.Context(), `INSERT INTO api_keys (restaurant_id, user_id, name, prefix, key_hash, scopes, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
		t.RestaurantID, u.ID, b.Name, raw[:12], sha256hex(raw), scopes, expires).Scan(&id); err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "api_key.create", map[string]any{"id": id, "name": b.Name, "scopes": scopes})
	return ok(w, map[string]any{"id": id, "key": raw})
}

func (s *Server) revokeAPIKey(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var name string
	err := s.DB.QueryRow(r.Context(), `UPDATE api_keys SET revoked_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND revoked_at IS NULL RETURNING name`, r.PathValue("id"), t.RestaurantID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That key")
	}
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "api_key.revoke", map[string]any{"id": r.PathValue("id"), "name": name})
	return ok(w, map[string]any{"ok": true})
}
