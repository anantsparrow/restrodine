// Command restrodine is the operator CLI: migrate the database, seed starter plans, create a platform admin.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/bcrypt"

	"restrodine/server/internal/config"
	"restrodine/server/internal/db"
)

const usage = `usage:
  restrodine migrate
  restrodine seed                         starter plans (skips plans that exist)
  restrodine admin:create EMAIL NAME      create or promote a platform admin; reads the password from RESTRODINE_PASSWORD`

func main() {
	if len(os.Args) < 2 {
		fmt.Println(usage)
		os.Exit(2)
	}
	cfg := config.Load()
	ctx := context.Background()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	fail(err)
	defer pool.Close()
	_, err = db.Migrate(ctx, pool)
	fail(err)

	switch os.Args[1] {
	case "migrate":
		fmt.Println("database is up to date")
	case "seed":
		type plan struct {
			slug, name, desc string
			monthly, yearly  int64
			trial            int
			def              bool
			features         []string
			limits           map[string]int
		}
		core := []string{"menu", "qr_menu", "qr_ordering", "online_payments", "waiter_requests", "theme", "pos", "kot", "kitchen_display", "tables", "customers", "reports"}
		growth := append(append([]string{}, core...), "reservations", "delivery", "cash_register", "expenses", "customer_display", "report_export", "inventory", "loyalty")
		pro := append(append([]string{}, growth...), "multi_branch", "multi_kitchen", "multi_pos", "kiosk", "whatsapp", "sms", "custom_domain", "api", "ai_insights")
		plans := []plan{
			{"starter", "Starter", "For a single cafe or small restaurant.", 99900, 999900, 0, false, core, map[string]int{"branches": 1, "staff": 5, "menu_items": 150, "tables": 20}},
			{"growth", "Growth", "For busy restaurants that take reservations and deliver.", 199900, 1999900, 14, true, growth, map[string]int{"branches": 1, "staff": 20, "menu_items": 500, "tables": 60}},
			{"pro", "Pro", "For groups with several branches and kitchens.", 399900, 3999900, 0, false, pro, map[string]int{"branches": 10}},
		}
		for i, p := range plans {
			limits, _ := json.Marshal(p.limits)
			tag, err := pool.Exec(ctx, `INSERT INTO plans (slug, name, description, currency, price_monthly, price_yearly, trial_days, features, limits, is_public, is_default, sort)
				VALUES ($1,$2,$3,'INR',$4,$5,$6,$7,$8,true,$9,$10) ON CONFLICT (slug) DO NOTHING`, p.slug, p.name, p.desc, p.monthly, p.yearly, p.trial, p.features, limits, p.def, i)
			fail(err)
			fmt.Printf("%-8s %s\n", p.name, map[bool]string{true: "created", false: "exists, skipped"}[tag.RowsAffected() == 1])
		}
	case "admin:create":
		if len(os.Args) < 4 {
			fmt.Println(usage)
			os.Exit(2)
		}
		email, name := strings.ToLower(strings.TrimSpace(os.Args[2])), strings.Join(os.Args[3:], " ")
		pw := os.Getenv("RESTRODINE_PASSWORD")
		var exists bool
		fail(pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE email=$1)`, email).Scan(&exists))
		if exists {
			_, err := pool.Exec(ctx, `UPDATE users SET is_superadmin=true WHERE email=$1`, email)
			fail(err)
			fmt.Println("promoted", email, "to platform admin")
			return
		}
		if len(pw) < 8 {
			fail(fmt.Errorf("set RESTRODINE_PASSWORD (8+ characters) to create a new admin"))
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(pw), 12)
		fail(err)
		_, err = pool.Exec(ctx, `INSERT INTO users (email, name, password_hash, is_superadmin, email_verified_at) VALUES ($1,$2,$3,true, now())`, email, name, string(hash))
		fail(err)
		fmt.Println("created platform admin", email)
	default:
		fmt.Println(usage)
		os.Exit(2)
	}
}

func fail(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}
