package syncspec

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// absorbed lists changes to synced tables after Version that older Windows apps handle anyway, with why.
// Anything else needs Version bumped (and a new app release) instead.
var absorbed = map[string]string{
	"0031_standee_codes.sql users":           "is_sales has a default and users only go down to the app; the app skips unknown keys.",
	"0035_staff_phone_login.sql users":       "new nullable columns; users only go down to the app, which skips unknown keys, and passwords stay in the cloud.",
	"0034_bill_options.sql billing_settings": "new columns with defaults; billing_settings only goes down to the app, which skips unknown keys (jsonb_populate_recordset).",
	"0037_print_styles.sql billing_settings": "new columns with defaults; billing_settings only goes down to the app, which skips unknown keys.",
}

var alterRe = regexp.MustCompile(`(?is)\b(?:ALTER\s+TABLE|DROP\s+TABLE|TRUNCATE)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-z_]+)`)

// TestLaterMigrationsKeepTheSyncContract fails when a migration newer than Version changes a synced table,
// so nobody can break installed apps by forgetting to bump Version.
func TestLaterMigrationsKeepTheSyncContract(t *testing.T) {
	synced := map[string]bool{"orders": true, "order_items": true, "order_item_modifiers": true, "payments": true, "kots": true, "kot_items": true, "register_sessions": true, "cash_movements": true}
	for _, tb := range Setup {
		synced[tb.Name] = true
	}
	files, err := filepath.Glob("../db/migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	sort.Strings(files)
	for _, f := range files {
		name := filepath.Base(f)
		if strings.TrimSuffix(name, ".sql") <= Version {
			continue
		}
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range alterRe.FindAllStringSubmatch(string(raw), -1) {
			table := strings.ToLower(m[1])
			if synced[table] && absorbed[name+" "+table] == "" {
				t.Errorf("%s changes synced table %q: bump syncspec.Version to %q (installed apps will ask to update), or add it to absorbed with the reason old apps cope", name, table, strings.TrimSuffix(name, ".sql"))
			}
		}
	}
}
