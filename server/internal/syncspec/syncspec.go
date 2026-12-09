// Package syncspec says which rows a Restrodine for Windows computer copies from the cloud, and in what shape.
// The cloud (api/desktop.go) exports with these filters; the computer (edge) imports them. Both run the same
// migrations, so a row's JSON (to_jsonb) can be written back with json_populate_record on the other side.
package syncspec

// Version is the sync contract between the cloud and the Windows app: the newest migration that changed
// the shape of a synced table in a way an older app can't absorb. A computer syncs only with a cloud on the
// same Version. Migrations that add tables the app never sees, or add a column with a default to a table
// the app only downloads (unknown JSON keys are skipped on import), don't need a bump; anything else does:
// a new NOT NULL column on a table the app uploads, a rename, a dropped column, a changed type, a new
// synced table. version_test.go checks every later migration against this.
const Version = "0029_bill_logo"

// Table is one table in the snapshot. Where filters it to one restaurant: $1 is the restaurant id, $2 the
// computer's code ("D1"). Omit lists columns never sent down (secrets); they arrive as NULL.
type Table struct {
	Name  string
	Where string
	Omit  []string
	// Keep is the edge-side rule for rows already on the computer that the snapshot must not wipe:
	// work done offline and not yet sent. Empty: the table is replaced outright.
	Keep string
	// Merge: rows are merged (counters keep the larger number, sessions keep local sign-ins), never deleted.
	Merge string
	// Set replaces values on the way down (a SQL jsonb expression merged over the row).
	Set string
}

// OrderWindow is how far back the computer keeps closed orders (open ones are always kept): enough for
// today's reports, reprints and refunds while offline.
const OrderWindow = "now() - interval '2 days'"

const windowOrders = `restaurant_id=$1 AND (status NOT IN ('completed','cancelled') OR created_at > ` + OrderWindow + ` OR updated_at > ` + OrderWindow + `)`
const windowRegisters = `restaurant_id=$1 AND (closed_at IS NULL OR opened_at > ` + OrderWindow + `)`

// Setup is what the restaurant is set up with: replaced on the computer by every full sync. While offline it
// can be read but not changed.
var Setup = []Table{
	{Name: "restaurants", Where: "id=$1"},
	{Name: "plans", Where: "id=(SELECT plan_id FROM restaurants WHERE id=$1)"},
	// Passwords stay in the cloud: offline, staff sign in with their till PIN or stay signed in.
	{Name: "users", Where: "id IN (SELECT user_id FROM memberships WHERE restaurant_id=$1)", Omit: []string{"totp_secret", "totp_pending"},
		Set: `jsonb_build_object('password_hash', '!', 'is_superadmin', false)`},
	{Name: "branches", Where: "restaurant_id=$1"},
	{Name: "roles", Where: "restaurant_id=$1"},
	{Name: "memberships", Where: "restaurant_id=$1"},
	{Name: "till_devices", Where: "restaurant_id=$1"},
	{Name: "sessions", Where: "restaurant_id=$1 AND expires_at > now()", Merge: "sessions"},
	{Name: "desktop_devices", Where: "restaurant_id=$1", Set: `jsonb_build_object('token_hash', 'cloud-only:' || t.id)`},
	{Name: "menu_categories", Where: "restaurant_id=$1"},
	{Name: "menu_items", Where: "restaurant_id=$1"},
	{Name: "item_variants", Where: "item_id IN (SELECT id FROM menu_items WHERE restaurant_id=$1)"},
	{Name: "modifier_groups", Where: "restaurant_id=$1"},
	{Name: "modifier_options", Where: "group_id IN (SELECT id FROM modifier_groups WHERE restaurant_id=$1)"},
	{Name: "item_modifier_groups", Where: "item_id IN (SELECT id FROM menu_items WHERE restaurant_id=$1)"},
	{Name: "menu_item_branches", Where: "restaurant_id=$1"},
	{Name: "menu_pairings", Where: "restaurant_id=$1"},
	{Name: "areas", Where: "restaurant_id=$1"},
	{Name: "tables", Where: "restaurant_id=$1"},
	{Name: "tax_groups", Where: "restaurant_id=$1"},
	{Name: "tax_components", Where: "group_id IN (SELECT id FROM tax_groups WHERE restaurant_id=$1)"},
	{Name: "billing_settings", Where: "restaurant_id=$1"},
	{Name: "ordering_settings", Where: "restaurant_id=$1", Omit: []string{"gateway_secret"}},
	{Name: "delivery_settings", Where: "restaurant_id=$1"},
	{Name: "reservation_settings", Where: "restaurant_id=$1"},
	{Name: "loyalty_settings", Where: "restaurant_id=$1"},
	{Name: "feedback_settings", Where: "restaurant_id=$1"},
	{Name: "waitlist_settings", Where: "restaurant_id=$1"},
	{Name: "accounting_settings", Where: "restaurant_id=$1"},
	{Name: "kitchen_stations", Where: "restaurant_id=$1"},
	{Name: "stock_items", Where: "restaurant_id=$1"},
	{Name: "stock_levels", Where: "stock_item_id IN (SELECT id FROM stock_items WHERE restaurant_id=$1)"},
	{Name: "recipe_lines", Where: "item_id IN (SELECT id FROM menu_items WHERE restaurant_id=$1)"},
	{Name: "pos_terminals", Where: "restaurant_id=$1"},
	{Name: "print_agents", Where: "restaurant_id=$1"},
	{Name: "printers", Where: "restaurant_id=$1"},
	{Name: "coupons", Where: "restaurant_id=$1"},
	{Name: "drivers", Where: "restaurant_id=$1"},
	{Name: "expense_categories", Where: "restaurant_id=$1"},
	{Name: "customers", Where: "restaurant_id=$1 AND erased_at IS NULL", Keep: "id::text IN (SELECT id FROM edge_dirty WHERE kind='customer')"},
	{Name: "customer_addresses", Where: "customer_id IN (SELECT id FROM customers WHERE restaurant_id=$1 AND erased_at IS NULL)", Keep: "customer_id::text IN (SELECT id FROM edge_dirty WHERE kind='customer')"},
	{Name: "expenses", Where: "restaurant_id=$1 AND created_at > " + OrderWindow, Keep: "id::text IN (SELECT id FROM edge_dirty WHERE kind='expense')"},
	{Name: "reservations", Where: "restaurant_id=$1 AND starts_at > now() - interval '1 day'"},
	{Name: "order_counters", Where: "restaurant_id=$1 AND day >= current_date - 1", Merge: "counter"},
	{Name: "kot_counters", Where: "restaurant_id=$1 AND day >= current_date - 1", Merge: "counter"},
	{Name: "bill_counters", Where: "restaurant_id=$1 AND series LIKE '%@desk:' || $2", Merge: "counter"},
}

// OrderFamily is everything that hangs off an order, keyed by order_id. The order row itself comes first.
var OrderFamily = []string{"kots", "order_items", "order_taxes", "order_payments"}

// WindowOrders and WindowRegisters filter the live part of the snapshot (with $1 = restaurant id).
const (
	WindowOrders    = windowOrders
	WindowRegisters = windowRegisters
)
