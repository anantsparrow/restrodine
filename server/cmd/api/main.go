// Command api serves the Restrodine HTTP API and runs the subscription lifecycle.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"restrodine/server/internal/api"
	"restrodine/server/internal/config"
	"restrodine/server/internal/db"
)

func main() {
	cfg := config.Load()
	if cfg.Production() {
		if missing := cfg.MissingForProduction(); len(missing) > 0 {
			log.Fatalf("refusing to start in production; set: %s", strings.Join(missing, ", "))
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal(err)
	}
	defer pool.Close()
	applied, err := db.Migrate(ctx, pool)
	if err != nil {
		log.Fatal(err)
	}
	for _, m := range applied {
		log.Printf("migrated %s", m)
	}
	s := api.New(cfg, pool)
	go s.RunLifecycle(ctx)
	go s.RunMessaging(ctx)
	go s.RunReports(ctx)
	go s.RunWebhooks(ctx)
	go s.RunListener(ctx)
	srv := &http.Server{Addr: cfg.Addr, Handler: s.Routes(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 120 * time.Second}
	go func() {
		<-ctx.Done()
		sh, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(sh)
	}()
	log.Printf("restrodine api listening on %s (env=%s)", cfg.Addr, cfg.Env)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
