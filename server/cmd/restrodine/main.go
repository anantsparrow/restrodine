// Command restrodine is the operator CLI: migrate the database, seed starter plans, create a platform admin.
package main

import (
	"context"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/bcrypt"

	"restrodine/server/internal/catalog"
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
		// One full plan, sold yearly, with every feature. The menu-only plan ("digital-menu") comes from migration 0030.
		type plan struct {
			slug, name, desc string
			yearly           int64
			trial            int
			features         []string
		}
		plans := []plan{
			{"restrodine", "Restrodine", "Everything to run a restaurant or cafe: billing, QR ordering, kitchen, printing, GST, stock, loyalty and reports.", 799900, 14, allFeatures()},
		}
		for _, p := range plans {
			tag, err := pool.Exec(ctx, `INSERT INTO plans (slug, name, description, currency, price_monthly, price_yearly, trial_days, features, limits, is_public, is_default, sort)
				VALUES ($1,$2,$3,'INR',NULL,$4,$5,$6,'{}',true,true,10) ON CONFLICT (slug) DO NOTHING`, p.slug, p.name, p.desc, p.yearly, p.trial, p.features)
			fail(err)
			fmt.Printf("%-10s %s\n", p.name, map[bool]string{true: "created", false: "exists, skipped"}[tag.RowsAffected() == 1])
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

// allFeatures is every feature key in the catalog, in catalog order.
func allFeatures() []string {
	keys := make([]string, 0, len(catalog.Features))
	for _, f := range catalog.Features {
		keys = append(keys, f.Key)
	}
	return keys
}
