// Package api is the HTTP API behind the Restrodine web app: sign-in, the restaurant workspace, billing
// and the platform admin panel. Every error is JSON: {"error": {"code", "message", "field"}}.
package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"restrodine/server/internal/billing"
	"restrodine/server/internal/config"
)

type Server struct {
	Cfg      *config.Config
	DB       *pgxpool.Pool
	Stripe   *billing.Stripe
	Razorpay *billing.Razorpay
	PayU     *billing.PayU
	Mail     Mailer
	Redis    *redis.Client
	limiter  *limiter
	hub      *Hub
}

func New(cfg *config.Config, db *pgxpool.Pool) *Server {
	s := &Server{Cfg: cfg, DB: db, limiter: newLimiter(), Mail: mailerFromEnv(), hub: newHub()}
	if cfg.RedisURL != "" {
		if opt, err := redis.ParseURL(cfg.RedisURL); err == nil {
			s.Redis = redis.NewClient(opt)
		} else {
			log.Printf("REDIS_URL is not valid, rate limits are kept in memory: %v", err)
		}
	}
	if cfg.StripeSecret != "" {
		s.Stripe = &billing.Stripe{Secret: cfg.StripeSecret, WebhookSecret: cfg.StripeWebhookSecret}
	}
	if cfg.RazorpayKeyID != "" && cfg.RazorpayKeySecret != "" {
		s.Razorpay = &billing.Razorpay{KeyID: cfg.RazorpayKeyID, KeySecret: cfg.RazorpayKeySecret, WebhookSecret: cfg.RazorpayWebhookSecret}
	}
	if cfg.PayUKey != "" && cfg.PayUSalt != "" {
		s.PayU = &billing.PayU{Key: cfg.PayUKey, Salt: cfg.PayUSalt, PaymentURL: cfg.PayUPaymentURL, VerifyURL: cfg.PayUVerifyURL}
		if cfg.PayUSimulator && !cfg.Production() {
			// The fake PayU lives on this API: the browser reaches it through the web app, the server directly.
			s.PayU.PaymentURL = cfg.WebURL + "/api/dev/payu/pay"
			s.PayU.VerifyURL = "http://127.0.0.1" + cfg.Addr + "/dev/payu/verify"
		}
	}
	return s
}

// ---------------------------------------------------------------- errors and responses

// Error is shown to the user as-is, so its message must be a plain sentence.
type Error struct {
	Status  int
	Code    string
	Message string
	Field   string
}

func (e *Error) Error() string { return e.Message }

func Err(status int, code, msg string) *Error {
	return &Error{Status: status, Code: code, Message: msg}
}
func invalid(field, msg string) *Error {
	return &Error{Status: 400, Code: "invalid_input", Message: msg, Field: field}
}
func notFound(what string) *Error { return Err(404, "not_found", what+" was not found.") }

var errForbidden = Err(403, "forbidden", "Your role doesn't allow this. Ask the restaurant owner for access.")

type handler func(w http.ResponseWriter, r *http.Request) error

func (s *Server) wrap(fn handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if p := recover(); p != nil {
				log.Printf("panic %s %s: %v\n%s", r.Method, r.URL.Path, p, debug.Stack())
				writeErr(w, Err(500, "internal", "Something went wrong on our side. Try again in a moment."))
			}
		}()
		if err := fn(w, r); err != nil {
			writeError(w, r, err)
		}
	}
}

// writeError turns a handler's error into the JSON error body; unknown errors are logged and hidden.
func writeError(w http.ResponseWriter, r *http.Request, err error) {
	var e *Error
	if errors.As(err, &e) {
		writeErr(w, e)
		return
	}
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, notFound("That item"))
		return
	}
	log.Printf("error %s %s: %v", r.Method, r.URL.Path, err)
	writeErr(w, Err(500, "internal", "Something went wrong on our side. Try again in a moment."))
}

func writeErr(w http.ResponseWriter, e *Error) {
	body := map[string]any{"code": e.Code, "message": e.Message}
	if e.Field != "" {
		body["field"] = e.Field
	}
	writeJSON(w, e.Status, map[string]any{"error": body})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func ok(w http.ResponseWriter, v any) error { writeJSON(w, 200, v); return nil }

// decode reads a JSON body. Requiring application/json also blocks cross-site form posts (CSRF):
// a browser cannot send that content type to another origin without a CORS preflight, which we never allow.
func decode(r *http.Request, v any) error {
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if ct != "application/json" {
		return Err(415, "unsupported_media_type", "Send the request body as JSON.")
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := dec.Decode(v); err != nil {
		return Err(400, "invalid_json", "The request body is not valid JSON.")
	}
	return nil
}

// ---------------------------------------------------------------- small helpers

func randomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func sha256hex(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func clientIP(r *http.Request) string {
	// The API is only reachable through our own proxy (Caddy in production, Next.js in development), which
	// appends the address it saw. Earlier entries come from the visitor and can be made up, so only the last
	// one is trusted: taking the first would let anyone dodge rate limits with a fake header.
	if f := r.Header.Get("X-Forwarded-For"); f != "" {
		parts := strings.Split(f, ",")
		if ip := strings.TrimSpace(parts[len(parts)-1]); net.ParseIP(ip) != nil {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func trim(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(*s)
}

func nullable(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

func (s *Server) audit(ctx context.Context, restaurantID, userID *string, ip, action string, detail map[string]any) {
	if detail == nil {
		detail = map[string]any{}
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO audit_log (restaurant_id, user_id, action, detail, ip) VALUES ($1,$2,$3,$4,$5)`, restaurantID, userID, action, detail, ip); err != nil {
		log.Printf("audit %s: %v", action, err)
	}
}

// ---------------------------------------------------------------- rate limiting

// limiter is a fixed-window counter in memory, used in development and when Redis can't be reached.
type limiter struct {
	mu sync.Mutex
	m  map[string]*window
}
type window struct {
	start time.Time
	n     int
}

func newLimiter() *limiter {
	l := &limiter{m: map[string]*window{}}
	go func() {
		for range time.Tick(10 * time.Minute) {
			l.mu.Lock()
			for k, w := range l.m {
				if time.Since(w.start) > time.Hour {
					delete(l.m, k)
				}
			}
			l.mu.Unlock()
		}
	}()
	return l
}

// guestLimit caps what guests do on public pages. Guests on a restaurant's Wi-Fi, and phones on Indian mobile networks,
// share one public address, so the cap is per restaurant (or order) and address and set for a full dining room on a
// busy night. A higher cap per address across every restaurant still stops one machine hammering the site.
func (s *Server) guestLimit(r *http.Request, action, scope string, perScope, perAddress int, period time.Duration) error {
	ip := clientIP(r)
	okScope := s.allow("g:"+action+":"+scope+":"+ip, perScope, period)
	okAddr := s.allow("g:"+action+":"+ip, perAddress, period)
	if !okScope || !okAddr {
		return Err(429, "busy", "Too many requests from this network just now. Wait a minute and try again, or ask the staff.")
	}
	return nil
}

// allow counts one attempt for key and reports whether it is within max per period.
func (l *limiter) allow(key string, max int, period time.Duration) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.m[key]
	if w == nil || time.Since(w.start) > period {
		l.m[key] = &window{start: time.Now(), n: 1}
		return true
	}
	w.n++
	return w.n <= max
}

// One fixed window per key in Redis, shared by every API process.
var incrScript = redis.NewScript(`local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n`)

func (s *Server) rateLimit(key string, max int, period time.Duration) error {
	if !s.allow(key, max, period) {
		mins := int(period.Minutes())
		if mins < 1 {
			mins = 1
		}
		return Err(429, "rate_limited", fmt.Sprintf("Too many attempts. Wait %d minutes and try again.", mins))
	}
	return nil
}

// allow counts one attempt for key against max per period, in Redis when it is configured.
func (s *Server) allow(key string, max int, period time.Duration) bool {
	allowed := false
	if s.Redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		n, err := incrScript.Run(ctx, s.Redis, []string{"rd:rl:" + key}, period.Milliseconds()).Int()
		cancel()
		if err == nil {
			allowed = n <= max
		} else {
			log.Printf("rate limit: redis unavailable, counting in memory: %v", err)
			allowed = s.limiter.allow(key, max, period)
		}
	} else {
		allowed = s.limiter.allow(key, max, period)
	}
	return allowed
}
