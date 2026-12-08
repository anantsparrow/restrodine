// Command restrodine-desktop is the local Restrodine API inside Restrodine for Windows. The app starts it
// next to its own Postgres; it serves the same screens' API from the computer's copy of the restaurant
// while the internet is down, and keeps that copy in step with the cloud.
//
// Environment (set by the app): DATABASE_URL, API_ADDR (127.0.0.1:port), RD_CLOUD_URL (https://restrodine.net/api),
// RD_EDGE_KEY (shared secret for the app's own /__edge calls), RD_APP_VERSION, MEDIA_DIR, RD_LOCAL_API (the app's
// own API address, http://127.0.0.1:port/api, which printing polls).
package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"restrodine/server/internal/api"
	"restrodine/server/internal/config"
	"restrodine/server/internal/db"
	"restrodine/server/internal/edge"
)

func main() {
	log.SetFlags(log.Ldate | log.Ltime)
	cfg := config.Load()
	cfg.Env = "desktop"
	key := os.Getenv("RD_EDGE_KEY")
	if len(key) < 16 {
		log.Fatal("RD_EDGE_KEY is required")
	}
	cloud := os.Getenv("RD_CLOUD_URL")
	if cloud == "" {
		cloud = "https://restrodine.net/api"
	}
	version := os.Getenv("RD_APP_VERSION")

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	for _, m := range []func(context.Context) ([]string, error){
		func(c context.Context) ([]string, error) { return db.Migrate(c, pool) },
		func(c context.Context) ([]string, error) { return db.MigrateEdge(c, pool) },
	} {
		applied, err := m(ctx)
		if err != nil {
			log.Fatal(err)
		}
		for _, name := range applied {
			log.Printf("migrated %s", name)
		}
	}

	s := api.New(cfg, pool)
	eng := edge.New(pool, cloud, version)
	if err := eng.Load(ctx); err != nil {
		log.Fatal(err)
	}
	go s.RunListener(ctx)
	go eng.Run(ctx)
	// Printing goes through the app's own API address, so it follows the app online and offline.
	if local := os.Getenv("RD_LOCAL_API"); local != "" {
		go eng.RunPrinting(ctx, local)
	}

	mux := http.NewServeMux()
	local := func(pattern string, fn func(w http.ResponseWriter, r *http.Request) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Edge-Key")), []byte(key)) != 1 {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			out, err := fn(w, r)
			w.Header().Set("Content-Type", "application/json")
			if err != nil {
				w.WriteHeader(http.StatusBadGateway)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error(), "status": out})
				return
			}
			_ = json.NewEncoder(w).Encode(out)
		})
	}
	local("GET /__edge/status", func(w http.ResponseWriter, r *http.Request) (any, error) {
		return eng.Status(r.Context()), nil
	})
	local("POST /__edge/sync", func(w http.ResponseWriter, r *http.Request) (any, error) {
		c, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
		defer cancel()
		return eng.SyncNow(c)
	})
	local("POST /__edge/kick", func(w http.ResponseWriter, r *http.Request) (any, error) {
		eng.Kick()
		return map[string]bool{"ok": true}, nil
	})
	local("POST /__edge/printers/scan", func(w http.ResponseWriter, r *http.Request) (any, error) {
		eng.RequestScan()
		return map[string]bool{"ok": true}, nil
	})
	local("POST /__edge/register", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var b struct {
			Session   string `json:"session"`
			InstallID string `json:"installId"`
			Name      string `json:"name"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil || b.Session == "" {
			return nil, errors.New("send the session, installId and name")
		}
		c, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
		defer cancel()
		return eng.Register(c, api.SessionCookie+"="+b.Session, b.InstallID, strings.TrimSpace(b.Name))
	})
	mux.Handle("/", api.EdgeGuard(s.Routes()))

	srv := &http.Server{Addr: cfg.Addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second, IdleTimeout: 120 * time.Second}
	go func() {
		<-ctx.Done()
		sh, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sh)
	}()
	log.Printf("restrodine desktop api %s on %s (cloud %s)", version, cfg.Addr, cloud)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
