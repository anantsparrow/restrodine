// Package catalog lists what a plan can switch on (features and limits) and what a staff role can be
// allowed to do (permissions). Keys are stored in the database, so never rename one: add a new key instead.
package catalog

// Feature is a capability a plan switches on. Phase says when it ships; plans may include a feature before
// it is built so pricing can be set up once.
type Feature struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Group string `json:"group"`
	Phase int    `json:"phase"`
	// Soon marks a feature that isn't built yet. Plans may include it, but every page selling it says "coming soon".
	Soon bool `json:"soon,omitempty"`
}

var Features = []Feature{
	{Key: "menu", Label: "Menu management", Group: "Ordering", Phase: 1},
	{Key: "qr_menu", Label: "Digital QR menu (look, logo, QR code)", Group: "Ordering", Phase: 1},
	{Key: "qr_ordering", Label: "QR menu and table ordering", Group: "Ordering", Phase: 1},
	{Key: "online_payments", Label: "Online payments from guests", Group: "Ordering", Phase: 1},
	{Key: "waiter_requests", Label: "Call waiter", Group: "Ordering", Phase: 1},
	{Key: "theme", Label: "Ordering site themes", Group: "Ordering", Phase: 1},
	{Key: "pos", Label: "Point of sale", Group: "Operations", Phase: 2},
	{Key: "kot", Label: "Kitchen order tickets", Group: "Operations", Phase: 2},
	{Key: "kitchen_display", Label: "Kitchen display", Group: "Operations", Phase: 2},
	{Key: "tables", Label: "Tables and floor plan", Group: "Operations", Phase: 2},
	{Key: "cash_register", Label: "Cash register and Z report", Group: "Operations", Phase: 3},
	{Key: "expenses", Label: "Expenses", Group: "Operations", Phase: 3},
	{Key: "reservations", Label: "Reservations", Group: "Guests", Phase: 4},
	{Key: "delivery", Label: "Delivery and drivers", Group: "Guests", Phase: 4},
	{Key: "customers", Label: "Customer database", Group: "Guests", Phase: 4},
	{Key: "customer_display", Label: "Customer display", Group: "Guests", Phase: 4},
	{Key: "reports", Label: "Reports", Group: "Insights", Phase: 5},
	{Key: "report_export", Label: "Export reports", Group: "Insights", Phase: 5},
	{Key: "multi_branch", Label: "Multiple branches", Group: "Insights", Phase: 5},
	{Key: "inventory", Label: "Inventory and recipes", Group: "Modules", Phase: 6},
	{Key: "multi_kitchen", Label: "Multi-kitchen routing", Group: "Modules", Phase: 6},
	{Key: "multi_pos", Label: "Multiple POS terminals", Group: "Modules", Phase: 6},
	{Key: "kiosk", Label: "Self-order kiosk", Group: "Modules", Phase: 6},
	{Key: "loyalty", Label: "Loyalty points", Group: "Modules", Phase: 6},
	{Key: "whatsapp", Label: "WhatsApp notifications", Group: "Modules", Phase: 6},
	{Key: "sms", Label: "SMS notifications", Group: "Modules", Phase: 6},
	{Key: "custom_domain", Label: "Custom domain", Group: "Modules", Phase: 6},
	{Key: "api", Label: "REST API and webhooks", Group: "Platform", Phase: 7},
	{Key: "ai_insights", Label: "AI insights", Group: "Platform", Phase: 7, Soon: true},
	{Key: "feedback", Label: "Guest feedback and Google reviews", Group: "Guests", Phase: 8},
	{Key: "waitlist", Label: "Waitlist", Group: "Guests", Phase: 8},
	{Key: "upsell", Label: "Dish suggestions", Group: "Ordering", Phase: 8},
	{Key: "attendance", Label: "Shifts and attendance", Group: "Operations", Phase: 8, Soon: true},
	{Key: "accounting_export", Label: "GST returns and Tally export", Group: "Insights", Phase: 8},
	{Key: "aggregators", Label: "Swiggy and Zomato orders", Group: "Modules", Phase: 8, Soon: true},
}

// Limit is a countable cap a plan sets. A plan without the key is unlimited.
type Limit struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

var Limits = []Limit{
	{"branches", "Branches"},
	{"staff", "Staff accounts"},
	{"menu_items", "Menu items"},
	{"tables", "Tables"},
	{"orders_per_month", "Orders a month"},
}

// Permission is something a staff role may do inside one restaurant.
type Permission struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Group string `json:"group"`
}

var Permissions = []Permission{
	{"orders.view", "See orders", "Orders"},
	{"orders.manage", "Take and edit orders", "Orders"},
	{"orders.cancel", "Cancel orders, remove items sent to the kitchen, void payments and refunds, change printed bills", "Orders"},
	{"pos.use", "Use the POS", "Orders"},
	{"payments.take", "Take payments and print bills", "Orders"},
	{"discounts.give", "Give discounts", "Orders"},
	{"kitchen.view", "Use the kitchen display", "Kitchen"},
	{"menu.view", "See the menu", "Menu"},
	{"menu.manage", "Edit the menu and prices", "Menu"},
	{"tables.manage", "Edit areas and tables", "Floor"},
	{"reservations.manage", "Manage reservations", "Floor"},
	{"delivery.manage", "Dispatch deliveries and manage drivers", "Orders"},
	{"customers.view", "See customers", "Guests"},
	{"customers.manage", "Edit customers", "Guests"},
	{"reports.view", "See reports", "Business"},
	{"inventory.view", "See stock and recipes", "Business"},
	{"inventory.manage", "Record purchases, waste and stock counts", "Business"},
	{"cash.manage", "Open and close the cash register", "Business"},
	{"expenses.manage", "Record expenses", "Business"},
	{"staff.manage", "Invite staff and edit roles", "Admin"},
	{"branches.manage", "Edit branches", "Admin"},
	{"settings.manage", "Edit restaurant settings", "Admin"},
	{"billing.manage", "Manage the subscription", "Admin"},
	{"api.manage", "Manage API keys and webhooks", "Admin"},
}

// DefaultRoles are created for every new restaurant. Owner gets everything and cannot be edited.
var DefaultRoles = []struct {
	Name  string
	Perms []string
}{
	{"Manager", []string{"orders.view", "orders.manage", "orders.cancel", "pos.use", "payments.take", "discounts.give", "kitchen.view", "menu.view", "menu.manage", "tables.manage", "reservations.manage", "delivery.manage", "customers.view", "customers.manage", "reports.view", "cash.manage", "expenses.manage", "staff.manage", "inventory.view", "inventory.manage"}},
	{"Cashier", []string{"orders.view", "orders.manage", "pos.use", "payments.take", "menu.view", "delivery.manage", "customers.view", "cash.manage"}},
	{"Waiter", []string{"orders.view", "orders.manage", "menu.view", "reservations.manage", "customers.view"}},
	{"Chef", []string{"orders.view", "kitchen.view", "menu.view", "inventory.view"}},
}

func set[T any](items []T, key func(T) string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, it := range items {
		m[key(it)] = true
	}
	return m
}

var (
	featureKeys    = set(Features, func(f Feature) string { return f.Key })
	limitKeys      = set(Limits, func(l Limit) string { return l.Key })
	permissionKeys = set(Permissions, func(p Permission) string { return p.Key })
)

func IsFeature(k string) bool    { return featureKeys[k] }
func IsLimit(k string) bool      { return limitKeys[k] }
func IsPermission(k string) bool { return permissionKeys[k] }

// Currencies a plan or restaurant may use, with their minor-unit digits.
var Currencies = map[string]int{"INR": 2, "USD": 2, "EUR": 2, "GBP": 2, "AED": 2, "SAR": 2, "QAR": 2, "KWD": 3, "BHD": 3, "OMR": 3, "SGD": 2, "AUD": 2, "CAD": 2, "MYR": 2, "ZAR": 2, "NGN": 2, "KES": 2, "PKR": 2, "BDT": 2, "LKR": 2, "NPR": 2}
