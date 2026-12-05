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
}

var Features = []Feature{
	{"menu", "Menu management", "Ordering", 1},
	{"qr_ordering", "QR menu and table ordering", "Ordering", 1},
	{"online_payments", "Online payments from guests", "Ordering", 1},
	{"waiter_requests", "Call waiter", "Ordering", 1},
	{"theme", "Ordering site themes", "Ordering", 1},
	{"pos", "Point of sale", "Operations", 2},
	{"kot", "Kitchen order tickets", "Operations", 2},
	{"kitchen_display", "Kitchen display", "Operations", 2},
	{"tables", "Tables and floor plan", "Operations", 2},
	{"cash_register", "Cash register and Z report", "Operations", 3},
	{"expenses", "Expenses", "Operations", 3},
	{"reservations", "Reservations", "Guests", 4},
	{"delivery", "Delivery and drivers", "Guests", 4},
	{"customers", "Customer database", "Guests", 4},
	{"customer_display", "Customer display", "Guests", 4},
	{"reports", "Reports", "Insights", 5},
	{"report_export", "Export reports", "Insights", 5},
	{"multi_branch", "Multiple branches", "Insights", 5},
	{"inventory", "Inventory and recipes", "Modules", 6},
	{"multi_kitchen", "Multi-kitchen routing", "Modules", 6},
	{"multi_pos", "Multiple POS terminals", "Modules", 6},
	{"kiosk", "Self-order kiosk", "Modules", 6},
	{"loyalty", "Loyalty points", "Modules", 6},
	{"whatsapp", "WhatsApp notifications", "Modules", 6},
	{"sms", "SMS notifications", "Modules", 6},
	{"custom_domain", "Custom domain", "Modules", 6},
	{"api", "REST API and webhooks", "Platform", 7},
	{"ai_insights", "AI insights", "Platform", 7},
	{"feedback", "Guest feedback and Google reviews", "Guests", 8},
	{"waitlist", "Waitlist", "Guests", 8},
	{"upsell", "Dish suggestions", "Ordering", 8},
	{"attendance", "Shifts and attendance", "Operations", 8},
	{"accounting_export", "GST returns and Tally export", "Insights", 8},
	{"aggregators", "Swiggy and Zomato orders", "Modules", 8},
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
	{"shifts.manage", "Plan shifts and edit attendance", "Admin"},
}

// DefaultRoles are created for every new restaurant. Owner gets everything and cannot be edited.
var DefaultRoles = []struct {
	Name  string
	Perms []string
}{
	{"Manager", []string{"orders.view", "orders.manage", "orders.cancel", "pos.use", "payments.take", "discounts.give", "kitchen.view", "menu.view", "menu.manage", "tables.manage", "reservations.manage", "delivery.manage", "customers.view", "customers.manage", "reports.view", "cash.manage", "expenses.manage", "staff.manage", "inventory.view", "inventory.manage", "shifts.manage"}},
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
