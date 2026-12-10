// Package config reads settings from the environment, loading the repo-root .env first when present.
package config

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Env         string
	DatabaseURL string
	Addr        string
	WebURL      string
	// APIURL is where the restaurant's own systems reach the REST API (shown on the Developers page).
	APIURL string
	// DesktopManifest is where the latest Restrodine for Windows release is described (latest.json).
	DesktopManifest string
	// AndroidManifest describes the latest Restrodine for Android APK the same way.
	AndroidManifest string
	// DomainTarget is the host a restaurant's own domain points at with a CNAME (its TLS is issued on demand).
	DomainTarget   string
	AppSecret      string
	MediaDir       string
	DishLibraryDir string // the shared dish photo library (manifest.json + photos); empty: no library
	// AgentDir holds the print agent downloads (built into the Docker image).
	AgentDir string

	RedisURL string
	// TurnstileSiteKey/Secret: Cloudflare Turnstile on sign-up, forgot password and online booking.
	TurnstileSiteKey string
	TurnstileSecret  string
	// AdminRequire2FA makes platform admins turn on two-step sign-in (default on in production).
	AdminRequire2FA bool

	// AnthropicKey turns on the AI menu maker; AIModel picks the Claude model it uses.
	AnthropicKey string
	AIModel      string

	StripeSecret          string
	StripeWebhookSecret   string
	RazorpayKeyID         string
	RazorpayKeySecret     string
	RazorpayWebhookSecret string

	// PayU takes plan payments in India (UPI, cards, netbanking, wallets). PayUSimulator is a fake PayU
	// for local development: no money moves, and production refuses to start with it on.
	PayUKey        string
	PayUSalt       string
	PayUPaymentURL string
	PayUVerifyURL  string
	PayUSimulator  bool

	// GST on plan payments from restaurants in India, and the seller shown on the tax invoice.
	GSTPercent      float64
	SellerLegalName string
	SellerGSTIN     string
	SellerStateCode string
	SellerAddress   string
	SellerEmail     string
	InvoiceSAC      string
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
		DesktopManifest:       get("DESKTOP_MANIFEST_URL", "https://restrodine.net/downloads/latest.json"),
		AndroidManifest:       get("ANDROID_MANIFEST_URL", "https://restrodine.net/downloads/android/latest.json"),
		DomainTarget:          get("CUSTOM_DOMAIN_TARGET", "domains.restrodine.net"),
		AppSecret:             get("APP_SECRET", ""),
		MediaDir:              get("MEDIA_DIR", "data/media"),
		DishLibraryDir:        get("DISH_LIBRARY_DIR", ""),
		AgentDir:              get("AGENT_DIR", "bin/agents"),
		RedisURL:              get("REDIS_URL", ""),
		TurnstileSiteKey:      get("TURNSTILE_SITE_KEY", ""),
		TurnstileSecret:       get("TURNSTILE_SECRET", ""),
		AdminRequire2FA:       get("ADMIN_REQUIRE_2FA", map[bool]string{true: "true", false: "false"}[get("APP_ENV", "development") == "production"]) == "true",
		AnthropicKey:          get("ANTHROPIC_API_KEY", ""),
		AIModel:               get("AI_MODEL", "claude-haiku-5-5"),
		StripeSecret:          get("STRIPE_SECRET_KEY", ""),
		StripeWebhookSecret:   get("STRIPE_WEBHOOK_SECRET", ""),
		RazorpayKeyID:         get("RAZORPAY_KEY_ID", ""),
		RazorpayKeySecret:     get("RAZORPAY_KEY_SECRET", ""),
		RazorpayWebhookSecret: get("RAZORPAY_WEBHOOK_SECRET", ""),
		PayUKey:               get("PAYU_KEY", ""),
		PayUSalt:              get("PAYU_SALT", ""),
		PayUPaymentURL:        get("PAYU_PAYMENT_URL", "https://test.payu.in/_payment"),
		PayUVerifyURL:         get("PAYU_VERIFY_URL", "https://test.payu.in/merchant/postservice.php?form=2"),
		PayUSimulator:         get("PAYU_SIMULATOR", "false") == "true",
		GSTPercent:            getFloat("GST_PERCENT", 18),
		SellerLegalName:       get("SELLER_LEGAL_NAME", ""),
		SellerGSTIN:           get("SELLER_GSTIN", ""),
		SellerStateCode:       get("SELLER_STATE_CODE", ""),
		SellerAddress:         get("SELLER_ADDRESS", ""),
		SellerEmail:           get("SELLER_EMAIL", ""),
		InvoiceSAC:            get("INVOICE_SAC_CODE", "998315"),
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

// MissingForProduction lists settings production can't run without.
func (c *Config) MissingForProduction() []string {
	var m []string
	if len(c.AppSecret) < 32 {
		m = append(m, "APP_SECRET (32+ random characters)")
	}
	need := map[string]string{"REDIS_URL": c.RedisURL,
		"MAIL_FROM": os.Getenv("MAIL_FROM")}
	if (os.Getenv("POSTAL_URL") == "" || os.Getenv("POSTAL_KEY") == "") && os.Getenv("SMTP_HOST") == "" {
		m = append(m, "POSTAL_URL + POSTAL_KEY (or SMTP_HOST)")
	}
	for _, k := range []string{"REDIS_URL", "MAIL_FROM"} {
		if need[k] == "" {
			m = append(m, k)
		}
	}
	if strings.HasPrefix(c.WebURL, "http://") {
		m = append(m, "WEB_URL (https)")
	}
	for k, v := range map[string]string{"SELLER_LEGAL_NAME": c.SellerLegalName, "SELLER_GSTIN": c.SellerGSTIN, "SELLER_STATE_CODE": c.SellerStateCode, "SELLER_ADDRESS": c.SellerAddress} {
		if v == "" {
			m = append(m, k+" (for GST invoices)")
		}
	}
	if c.PayUSimulator {
		m = append(m, "PAYU_SIMULATOR=false (the fake PayU is for local development only)")
	}
	if c.PayUKey != "" && (strings.Contains(c.PayUPaymentURL, "test.payu.in") || strings.Contains(c.PayUVerifyURL, "test.payu.in")) {
		m = append(m, "PAYU_PAYMENT_URL and PAYU_VERIFY_URL (live PayU, not test.payu.in)")
	}
	return m
}

func getFloat(k string, def float64) float64 {
	if v, err := strconv.ParseFloat(get(k, ""), 64); err == nil && v >= 0 {
		return v
	}
	return def
}
