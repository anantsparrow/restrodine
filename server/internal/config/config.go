// Package config reads settings from the environment, loading the repo-root .env first when present.
package config

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	Env         string
	DatabaseURL string
	Addr        string
	WebURL      string
	// APIURL is where the restaurant's own systems reach the REST API (shown on the Developers page).
	APIURL string
	// DomainTarget is the host a restaurant's own domain points at with a CNAME (its TLS is issued on demand).
	DomainTarget string
	AppSecret    string
	MediaDir     string

	StripeSecret          string
	StripeWebhookSecret   string
	RazorpayKeyID         string
	RazorpayKeySecret     string
	RazorpayWebhookSecret string
}

func (c *Config) Production() bool { return c.Env == "production" }

func Load() *Config {
	loadDotEnv()
	return &Config{
		Env:                   get("APP_ENV", "development"),
		DatabaseURL:           get("DATABASE_URL", "postgres://restrodine:restrodine@localhost:5546/restrodine?sslmode=disable"),
		Addr:                  get("API_ADDR", ":8890"),
		WebURL:                strings.TrimRight(get("WEB_URL", "http://localhost:3400"), "/"),
		APIURL:                strings.TrimRight(get("PUBLIC_API_URL", "http://localhost:8890"), "/"),
		DomainTarget:          get("CUSTOM_DOMAIN_TARGET", "domains.restrodine.com"),
		AppSecret:             get("APP_SECRET", ""),
		MediaDir:              get("MEDIA_DIR", "data/media"),
		StripeSecret:          get("STRIPE_SECRET_KEY", ""),
		StripeWebhookSecret:   get("STRIPE_WEBHOOK_SECRET", ""),
		RazorpayKeyID:         get("RAZORPAY_KEY_ID", ""),
		RazorpayKeySecret:     get("RAZORPAY_KEY_SECRET", ""),
		RazorpayWebhookSecret: get("RAZORPAY_WEBHOOK_SECRET", ""),
	}
}

func get(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}
	return def
}

// loadDotEnv reads KEY=VALUE lines from the nearest .env walking up from the working directory.
// Variables already set in the environment win.
func loadDotEnv() {
	dir, _ := os.Getwd()
	for i := 0; i < 4 && dir != ""; i++ {
		f, err := os.Open(filepath.Join(dir, ".env"))
		if err == nil {
			defer f.Close()
			sc := bufio.NewScanner(f)
			for sc.Scan() {
				line := strings.TrimSpace(sc.Text())
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				k, v, ok := strings.Cut(line, "=")
				if !ok {
					continue
				}
				k, v = strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`)
				if _, set := os.LookupEnv(k); !set {
					os.Setenv(k, v)
				}
			}
			return
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return
		}
		dir = parent
	}
}
