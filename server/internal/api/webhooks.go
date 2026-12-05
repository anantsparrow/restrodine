package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

type webhookEvent struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

var webhookEvents = []webhookEvent{
	{"order.created", "An order comes in, from any channel"},
	{"order.status_changed", "An order is accepted, ready, served, completed or cancelled"},
	{"order.delivery_changed", "A delivery is assigned, picked up or delivered"},
	{"payment.received", "A payment is taken"},
	{"payment.refunded", "Money is refunded"},
	{"reservation.created", "A booking is made"},
	{"reservation.updated", "A booking is changed, confirmed, seated or cancelled"},
}

func isWebhookEvent(k string) bool {
	return slices.ContainsFunc(webhookEvents, func(e webhookEvent) bool { return e.Key == k })
}

const (
	webhookMaxAttempts = 7  // over about 21 hours
	webhookDisableAt   = 30 // failed attempts in a row before an endpoint is switched off
)

var webhookBackoff = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour, 6 * time.Hour, 12 * time.Hour}

// ---------------------------------------------------------------- managing endpoints

type webhookOut struct {
	ID             string     `json:"id"`
	URL            string     `json:"url"`
	Description    *string    `json:"description"`
	Events         []string   `json:"events"`
	Active         bool       `json:"active"`
	DisabledReason *string    `json:"disabledReason"`
	FailStreak     int        `json:"failStreak"`
	CreatedAt      time.Time  `json:"createdAt"`
	Delivered24    int        `json:"delivered24"`
	Failing        int        `json:"failing"` // waiting to retry or given up, last 24 hours
	LastAt         *time.Time `json:"lastAt"`
	LastResponse   *int       `json:"lastResponse"`
	LastStatus     *string    `json:"lastStatus"`
}

func (s *Server) listWebhooks(ctx context.Context, rid string) ([]webhookOut, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT w.id, w.url, w.description, w.events, w.active, w.disabled_reason, w.fail_streak, w.created_at,
		       (SELECT count(*) FROM webhook_deliveries d WHERE d.webhook_id=w.id AND d.status='delivered' AND d.created_at > now() - interval '24 hours'),
		       (SELECT count(*) FROM webhook_deliveries d WHERE d.webhook_id=w.id AND (d.status='failed' OR (d.status<>'delivered' AND d.attempts>0)) AND d.created_at > now() - interval '24 hours'),
		       l.at, l.response, l.status
		FROM webhooks w
		LEFT JOIN LATERAL (SELECT coalesce(d.delivered_at, d.created_at) AS at, d.response, d.status FROM webhook_deliveries d
			WHERE d.webhook_id=w.id AND d.attempts>0 ORDER BY d.created_at DESC LIMIT 1) l ON true
		WHERE w.restaurant_id=$1 ORDER BY w.created_at`, rid)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (webhookOut, error) {
		var o webhookOut
		err := row.Scan(&o.ID, &o.URL, &o.Description, &o.Events, &o.Active, &o.DisabledReason, &o.FailStreak, &o.CreatedAt,
			&o.Delivered24, &o.Failing, &o.LastAt, &o.LastResponse, &o.LastStatus)
		return o, err
	})
}

// checkWebhookURL accepts only addresses a delivery may go to: https, a public host, no credentials.
func (s *Server) checkWebhookURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || len(raw) > 500 {
		return "", invalid("url", "Enter the full address, such as https://example.com/restrodine.")
	}
	if u.User != nil {
		return "", invalid("url", "Leave the username and password out of the address; check the signature instead.")
	}
	if u.Scheme != "https" && (s.Cfg.Production() || u.Scheme != "http") {
		return "", invalid("url", "The address must start with https://.")
	}
	host := strings.ToLower(u.Hostname())
	if s.Cfg.Production() {
		if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".local") {
			return "", invalid("url", "Use an address on the public internet.")
		}
		if ip := net.ParseIP(host); ip != nil && blockedIP(ip) {
			return "", invalid("url", "Use an address on the public internet.")
		}
	}
	u.Fragment = ""
	return u.String(), nil
}

func readEvents(events []string) ([]string, error) {
	out := []string{}
	for _, e := range events {
		if !isWebhookEvent(e) {
			return nil, invalid("events", "Unknown event "+e+".")
		}
		if !slices.Contains(out, e) {
			out = append(out, e)
		}
	}
	if len(out) == 0 {
		return nil, invalid("events", "Choose at least one event to send.")
	}
	return out, nil
}

func newWebhookSecret() string { return "whsec_" + randomToken(24) }

func (s *Server) createWebhook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct {
		URL         string   `json:"url"`
		Description string   `json:"description"`
		Events      []string `json:"events"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	link, err := s.checkWebhookURL(b.URL)
	if err != nil {
		return err
	}
	events, err := readEvents(b.Events)
	if err != nil {
		return err
	}
	if len(b.Description) > 120 {
		return invalid("description", "Keep the description under 120 characters.")
	}
	var n int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM webhooks WHERE restaurant_id=$1`, t.RestaurantID).Scan(&n); err != nil {
		return err
	}
	if n >= 10 {
		return Err(409, "limit_reached", "A restaurant can have 10 endpoints. Remove one you no longer use.")
	}
	secret := newWebhookSecret()
	sealed, err := s.sealText(secret)
	if err != nil {
		return err
	}
	var id string
	err = s.DB.QueryRow(r.Context(), `INSERT INTO webhooks (restaurant_id, url, description, events, secret, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
		t.RestaurantID, link, nullable(strings.TrimSpace(b.Description)), events, *sealed, u.ID).Scan(&id)
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "webhook.create", map[string]any{"id": id, "url": link, "events": events})
	return ok(w, map[string]any{"id": id, "secret": secret})
}

func (s *Server) updateWebhook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		URL         *string   `json:"url"`
		Description *string   `json:"description"`
		Events      *[]string `json:"events"`
		Active      *bool     `json:"active"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var link *string
	if b.URL != nil {
		l, err := s.checkWebhookURL(*b.URL)
		if err != nil {
			return err
		}
		link = &l
	}
	var events []string
	if b.Events != nil {
		var err error
		if events, err = readEvents(*b.Events); err != nil {
			return err
		}
	}
	if b.Description != nil && len(*b.Description) > 120 {
		return invalid("description", "Keep the description under 120 characters.")
	}
	var desc *string
	if b.Description != nil {
		desc = nullable(strings.TrimSpace(*b.Description))
	}
	// Switching an endpoint back on clears the failure count, so it gets a fresh run.
	tag, err := s.DB.Exec(r.Context(), `
		UPDATE webhooks SET url=coalesce($3, url), description=CASE WHEN $4 THEN $5 ELSE description END, events=coalesce($6, events),
			active=coalesce($7, active),
			disabled_reason=CASE WHEN $7 IS NOT NULL THEN NULL ELSE disabled_reason END,
			fail_streak=CASE WHEN $7 THEN 0 ELSE fail_streak END
		WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID, link, b.Description != nil, desc, events, b.Active)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That endpoint")
	}
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "webhook.update", map[string]any{"id": r.PathValue("id"), "active": b.Active})
	hooks, err := s.listWebhooks(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"webhooks": hooks})
}

func (s *Server) deleteWebhook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var link string
	err := s.DB.QueryRow(r.Context(), `DELETE FROM webhooks WHERE id::text=$1 AND restaurant_id=$2 RETURNING url`, r.PathValue("id"), t.RestaurantID).Scan(&link)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That endpoint")
	}
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "webhook.delete", map[string]any{"id": r.PathValue("id"), "url": link})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) rollWebhookSecret(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	secret := newWebhookSecret()
	sealed, err := s.sealText(secret)
	if err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE webhooks SET secret=$3 WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID, *sealed)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That endpoint")
	}
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "webhook.secret_roll", map[string]any{"id": r.PathValue("id")})
	return ok(w, map[string]any{"secret": secret})
}

type hookDelivery struct {
	ID          string          `json:"id"`
	Event       string          `json:"event"`
	Status      string          `json:"status"`
	Attempts    int             `json:"attempts"`
	NextAt      *time.Time      `json:"nextAt"`
	Response    *int            `json:"response"`
	Error       *string         `json:"error"`
	DurationMs  *int            `json:"durationMs"`
	CreatedAt   time.Time       `json:"createdAt"`
	DeliveredAt *time.Time      `json:"deliveredAt"`
	Payload     json.RawMessage `json:"payload"`
}

func (s *Server) listDeliveries(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rows, err := s.DB.Query(r.Context(), `
		SELECT d.id, d.event, d.status, d.attempts, CASE WHEN d.status IN ('pending','sending') THEN d.next_at END, d.response, d.error, d.duration_ms, d.created_at, d.delivered_at,
		       jsonb_build_object('id', d.id, 'type', d.event, 'createdAt', d.created_at, 'data', d.payload)
		FROM webhook_deliveries d JOIN webhooks w ON w.id=d.webhook_id
		WHERE w.id::text=$1 AND w.restaurant_id=$2 ORDER BY d.created_at DESC LIMIT 50`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (hookDelivery, error) {
		var d hookDelivery
		err := row.Scan(&d.ID, &d.Event, &d.Status, &d.Attempts, &d.NextAt, &d.Response, &d.Error, &d.DurationMs, &d.CreatedAt, &d.DeliveredAt, &d.Payload)
		return d, err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"deliveries": list})
}

// testWebhook queues a ping now, so the owner sees at once whether their endpoint answers.
func (s *Server) testWebhook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	if err := s.rateLimit("whtest:"+r.PathValue("id"), 10, 10*time.Minute); err != nil {
		return err
	}
	var id string
	err := s.DB.QueryRow(r.Context(), `
		INSERT INTO webhook_deliveries (webhook_id, event, source_key, payload)
		SELECT w.id, 'ping', 'ping:'||gen_random_uuid(), jsonb_build_object('message', 'Test event from Restrodine. Your endpoint is set up.', 'restaurant', $3::text)
		FROM webhooks w WHERE w.id::text=$1 AND w.restaurant_id=$2 RETURNING id`, r.PathValue("id"), t.RestaurantID, t.Name).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That endpoint")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) retryDelivery(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `
		UPDATE webhook_deliveries d SET status='pending', attempts=0, next_at=now(), error=NULL
		FROM webhooks w WHERE w.id=d.webhook_id AND d.id::text=$1 AND w.restaurant_id=$2 AND (d.status IN ('failed','delivered') OR (d.status='pending' AND d.attempts>0))`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return Err(409, "not_retryable", "That delivery is already waiting to be sent.")
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- worker

// RunWebhooks turns order, payment and booking history into deliveries and sends them, until ctx ends.
func (s *Server) RunWebhooks(ctx context.Context) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for n := 0; ; n++ {
		if err := s.queueWebhooks(ctx); err != nil && ctx.Err() == nil {
			log.Printf("webhooks queue: %v", err)
		}
		if err := s.sendWebhooks(ctx); err != nil && ctx.Err() == nil {
			log.Printf("webhooks send: %v", err)
		}
		if n%720 == 0 { // about hourly
			_, _ = s.DB.Exec(ctx, `DELETE FROM webhook_deliveries WHERE created_at < now() - interval '30 days'`)
			_, _ = s.DB.Exec(ctx, `DELETE FROM api_idempotency WHERE created_at < now() - interval '24 hours'`)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (s *Server) queueWebhooks(ctx context.Context) error {
	// Each happening becomes one row per endpoint that wants it; the unique key stops repeats.
	rows, err := s.DB.Query(ctx, `
		WITH hooks AS (
			SELECT w.id, w.restaurant_id, w.events, greatest(w.created_at, now() - interval '30 minutes') AS since
			FROM webhooks w JOIN restaurants re ON re.id=w.restaurant_id JOIN plans p ON p.id=re.plan_id
			WHERE w.active AND re.status IN ('trialing','active','past_due') AND 'api' = ANY(p.features)
		), ev AS (
			SELECT h.id AS hook, h.events, 'oe:'||e.id AS skey, 'order' AS kind, o.id AS ref, e.status AS extra,
			       CASE WHEN e.status LIKE 'delivery\_%' THEN 'order.delivery_changed'
			            WHEN NOT EXISTS (SELECT 1 FROM order_events p WHERE p.order_id=e.order_id AND p.id<e.id) THEN 'order.created'
			            ELSE 'order.status_changed' END AS event
			FROM hooks h JOIN orders o ON o.restaurant_id=h.restaurant_id JOIN order_events e ON e.order_id=o.id
			WHERE e.created_at > h.since
			UNION ALL
			SELECT h.id, h.events, 'pay:'||p.id, 'payment', p.id, '', CASE p.kind WHEN 'refund' THEN 'payment.refunded' ELSE 'payment.received' END
			FROM hooks h JOIN order_payments p ON p.restaurant_id=h.restaurant_id
			WHERE p.created_at > h.since
			UNION ALL
			SELECT h.id, h.events, 'res:'||r.id||':'||floor(extract(epoch FROM r.updated_at)*1000)::bigint, 'reservation', r.id, r.status,
			       CASE WHEN r.updated_at - r.created_at < interval '2 seconds' THEN 'reservation.created' ELSE 'reservation.updated' END
			FROM hooks h JOIN reservations r ON r.restaurant_id=h.restaurant_id
			WHERE r.updated_at > h.since
		)
		SELECT hook, skey, kind, ref, extra, event FROM ev
		WHERE event = ANY(events) AND NOT EXISTS (SELECT 1 FROM webhook_deliveries d WHERE d.webhook_id=ev.hook AND d.source_key=ev.skey)
		LIMIT 1000`)
	if err != nil {
		return err
	}
	type pending struct{ hook, skey, kind, ref, extra, event string }
	var list []pending
	for rows.Next() {
		var p pending
		if err := rows.Scan(&p.hook, &p.skey, &p.kind, &p.ref, &p.extra, &p.event); err != nil {
			rows.Close()
			return err
		}
		list = append(list, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	cache := map[string]json.RawMessage{}
	for _, p := range list {
		key := p.kind + ":" + p.ref + ":" + p.extra
		data, ok := cache[key]
		if !ok {
			if data, err = s.eventData(ctx, p.kind, p.ref, p.extra); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					continue // removed since
				}
				return err
			}
			cache[key] = data
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO webhook_deliveries (webhook_id, event, source_key, payload) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
			p.hook, p.event, p.skey, data); err != nil {
			return err
		}
	}
	return nil
}

// eventData is the "data" of a delivery: the order, payment or booking as it is now.
func (s *Server) eventData(ctx context.Context, kind, id, extra string) (json.RawMessage, error) {
	var out json.RawMessage
	var err error
	switch kind {
	case "order":
		err = s.DB.QueryRow(ctx, `SELECT jsonb_build_object('order', `+orderJSON+`, 'status', $2::text) FROM orders o JOIN branches b ON b.id=o.branch_id WHERE o.id=$1`, id, extra).Scan(&out)
	case "payment":
		err = s.DB.QueryRow(ctx, `
			SELECT jsonb_build_object('payment', jsonb_build_object('id', p.id, 'orderId', p.order_id, 'kind', p.kind, 'method', p.method, 'amount', p.amount,
				'reference', p.reference, 'reason', p.reason, 'createdAt', p.created_at), 'order', `+orderJSON+`)
			FROM order_payments p JOIN orders o ON o.id=p.order_id JOIN branches b ON b.id=o.branch_id WHERE p.id=$1`, id).Scan(&out)
	case "reservation":
		err = s.DB.QueryRow(ctx, `
			SELECT jsonb_build_object('reservation', jsonb_build_object('id', r.id, 'branchId', r.branch_id, 'branch', b.name, 'status', r.status, 'source', r.source,
				'name', r.name, 'phone', r.phone, 'email', r.email, 'partySize', r.party_size, 'startsAt', r.starts_at, 'endsAt', r.ends_at,
				'table', t.name, 'occasion', r.occasion, 'notes', r.notes, 'cancelReason', r.cancel_reason, 'createdAt', r.created_at, 'updatedAt', r.updated_at))
			FROM reservations r JOIN branches b ON b.id=r.branch_id LEFT JOIN tables t ON t.id=r.table_id WHERE r.id=$1`, id).Scan(&out)
	default:
		return nil, fmt.Errorf("unknown kind %s", kind)
	}
	return out, err
}

// orderJSON builds an order with its lines; it expects orders as o and branches as b.
const orderJSON = `jsonb_build_object('id', o.id, 'number', o.number, 'billNo', o.bill_no, 'branchId', o.branch_id, 'branch', b.name,
	'source', o.source, 'type', o.type, 'status', o.status, 'paymentStatus', o.payment_status, 'deliveryStatus', o.delivery_status,
	'table', o.table_name, 'customerName', o.customer_name, 'customerPhone', o.customer_phone, 'note', o.note,
	'subtotal', o.subtotal, 'total', o.total, 'currency', o.currency, 'createdAt', o.created_at, 'updatedAt', o.updated_at,
	'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'itemId', i.item_id, 'name', i.name, 'variant', i.variant, 'modifiers', i.modifiers,
		'quantity', i.quantity, 'unitPrice', i.unit_price, 'lineTotal', i.line_total, 'note', i.note, 'voided', i.voided_at IS NOT NULL) ORDER BY i.id)
		FROM order_items i WHERE i.order_id=o.id), '[]'::jsonb))`

type outDelivery struct {
	id, hook, event, url, restaurant string
	sealed                           string
	attempts                         int
	createdAt                        time.Time
	payload                          json.RawMessage
}

func (s *Server) sendWebhooks(ctx context.Context) error {
	// Claim due rows; a row left in 'sending' by a crash is picked up again after two minutes.
	rows, err := s.DB.Query(ctx, `
		UPDATE webhook_deliveries d SET status='sending', next_at=now() + interval '2 minutes'
		FROM webhooks w
		WHERE w.id=d.webhook_id AND d.id IN (
			SELECT d2.id FROM webhook_deliveries d2 JOIN webhooks w2 ON w2.id=d2.webhook_id
			WHERE d2.status IN ('pending','sending') AND d2.next_at <= now() AND w2.active
			ORDER BY d2.next_at LIMIT 100 FOR UPDATE OF d2 SKIP LOCKED)
		RETURNING d.id, d.webhook_id, d.event, w.url, w.restaurant_id, w.secret, d.attempts, d.created_at, d.payload`)
	if err != nil {
		return err
	}
	var list []outDelivery
	for rows.Next() {
		var d outDelivery
		if err := rows.Scan(&d.id, &d.hook, &d.event, &d.url, &d.restaurant, &d.sealed, &d.attempts, &d.createdAt, &d.payload); err != nil {
			rows.Close()
			return err
		}
		list = append(list, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for _, d := range list {
		wg.Add(1)
		sem <- struct{}{}
		go func(d outDelivery) {
			defer wg.Done()
			defer func() { <-sem }()
			s.deliverHook(ctx, d)
		}(d)
	}
	wg.Wait()
	return nil
}

func (s *Server) deliverHook(ctx context.Context, d outDelivery) {
	body, _ := json.Marshal(map[string]any{"id": d.id, "type": d.event, "createdAt": d.createdAt, "restaurantId": d.restaurant, "data": d.payload})
	secret := ""
	if raw, err := base64.StdEncoding.DecodeString(d.sealed); err == nil {
		secret, _ = s.open(raw)
	}
	start := time.Now()
	status, errText := 0, ""
	if secret == "" {
		errText = "The signing secret couldn't be read. Make a new secret for this endpoint."
	} else {
		status, errText = s.post(ctx, d, body, secret)
	}
	ms := int(time.Since(start).Milliseconds())
	var resp *int
	if status > 0 {
		resp = &status
	}
	bg := context.WithoutCancel(ctx)
	if status >= 200 && status < 300 {
		_, _ = s.DB.Exec(bg, `UPDATE webhook_deliveries SET status='delivered', attempts=attempts+1, response=$2, error=NULL, duration_ms=$3, delivered_at=now() WHERE id=$1`, d.id, resp, ms)
		_, _ = s.DB.Exec(bg, `UPDATE webhooks SET fail_streak=0 WHERE id=$1 AND fail_streak<>0`, d.hook)
		return
	}
	attempt := d.attempts + 1
	state, next := "pending", time.Now()
	if attempt >= webhookMaxAttempts || d.event == "ping" {
		state = "failed"
	} else {
		next = next.Add(webhookBackoff[min(attempt-1, len(webhookBackoff)-1)])
	}
	_, _ = s.DB.Exec(bg, `UPDATE webhook_deliveries SET status=$2, attempts=$3, next_at=$4, response=$5, error=$6, duration_ms=$7 WHERE id=$1`,
		d.id, state, attempt, next, resp, truncate(errText, 300), ms)
	reason := ""
	if status == http.StatusGone {
		reason = "The endpoint answered 410 Gone, so it was switched off."
	}
	var streak int
	_ = s.DB.QueryRow(bg, `UPDATE webhooks SET fail_streak=fail_streak+1 WHERE id=$1 RETURNING fail_streak`, d.hook).Scan(&streak)
	if reason == "" && streak >= webhookDisableAt {
		reason = fmt.Sprintf("Switched off after %d failed deliveries in a row. Fix the endpoint, then switch it back on.", streak)
	}
	if reason != "" {
		_, _ = s.DB.Exec(bg, `UPDATE webhooks SET active=false, disabled_reason=$2 WHERE id=$1 AND active`, d.hook, reason)
		log.Printf("webhook %s disabled: %s", d.hook, reason)
	}
}

// post sends one delivery. The signature covers the timestamp and the exact body:
// Restrodine-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the endpoint's secret>.
func (s *Server) post(ctx context.Context, d outDelivery, body []byte, secret string) (int, string) {
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "."))
	mac.Write(body)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", d.url, bytes.NewReader(body))
	if err != nil {
		return 0, "The address isn't valid."
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Restrodine-Webhooks/1.0")
	req.Header.Set("Restrodine-Event", d.event)
	req.Header.Set("Restrodine-Delivery", d.id)
	req.Header.Set("Restrodine-Signature", "t="+ts+",v1="+hex.EncodeToString(mac.Sum(nil)))
	res, err := s.webhookClient().Do(req)
	if err != nil {
		var blocked *blockedErr
		switch {
		case errors.As(err, &blocked):
			return 0, "The address points to a private network, which deliveries can't reach."
		case errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "Client.Timeout"):
			return 0, "No answer within 10 seconds."
		default:
			var dns *net.DNSError
			if errors.As(err, &dns) {
				return 0, "The domain couldn't be found."
			}
			return 0, "Couldn't connect: " + truncate(err.Error(), 160)
		}
	}
	defer res.Body.Close()
	snippet, _ := io.ReadAll(io.LimitReader(res.Body, 300))
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		return res.StatusCode, ""
	}
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return res.StatusCode, "The endpoint redirected. Deliveries don't follow redirects; use the final address."
	}
	text := strings.TrimSpace(string(snippet))
	if text == "" {
		text = http.StatusText(res.StatusCode)
	}
	return res.StatusCode, fmt.Sprintf("HTTP %d: %s", res.StatusCode, text)
}

type blockedErr struct{ ip string }

func (e *blockedErr) Error() string { return "blocked address " + e.ip }

// blockedIP is any address that isn't on the public internet: loopback, private ranges, link-local
// (cloud metadata lives there), carrier-grade NAT and the like.
func blockedIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast() {
		return true
	}
	for _, cidr := range []string{"100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "0.0.0.0/8", "240.0.0.0/4", "64:ff9b::/96"} {
		if _, n, _ := net.ParseCIDR(cidr); n.Contains(ip) {
			return true
		}
	}
	return false
}

var (
	hookClientOnce sync.Once
	hookClient     *http.Client
)

// webhookClient checks the address it actually connects to, so a DNS name can't be pointed at an internal
// service after the URL was accepted. Local development may post to localhost.
func (s *Server) webhookClient() *http.Client {
	hookClientOnce.Do(func() {
		strict := s.Cfg.Production()
		dialer := &net.Dialer{Timeout: 5 * time.Second, Control: func(network, address string, _ syscall.RawConn) error {
			host, _, _ := net.SplitHostPort(address)
			if ip := net.ParseIP(host); strict && (ip == nil || blockedIP(ip)) {
				return &blockedErr{host}
			}
			return nil
		}}
		hookClient = &http.Client{
			Timeout: 10 * time.Second,
			Transport: &http.Transport{
				Proxy: nil, DialContext: dialer.DialContext, MaxIdleConns: 50, IdleConnTimeout: 60 * time.Second,
				TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 10 * time.Second,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	})
	return hookClient
}
