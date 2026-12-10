package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"restrodine/server/internal/billing"
)

// ---------------------------------------------------------------- staff: ordering settings

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// menuThemes are the guest menu looks the web app knows how to draw (apps/web/src/lib/menu-themes.ts).
var menuThemes = map[string]bool{"classic": true, "cafe": true, "fine": true, "night": true, "street": true, "photo": true, "minimal": true, "chalk": true}

type orderingSettings struct {
	Enabled       bool    `json:"enabled"`
	PayMode       string  `json:"payMode"`
	Takeaway      bool    `json:"takeaway"`
	Accent        string  `json:"accent"`
	Theme         string  `json:"theme"`
	Logo          *string `json:"logo"`
	Cover         *string `json:"cover"`
	Welcome       string  `json:"welcome"`
	AskName       bool    `json:"askName"`
	AskPhone      bool    `json:"askPhone"`
	AutoAccept    bool    `json:"autoAccept"`
	Gateway       *string `json:"gateway"`
	GatewayPublic *string `json:"gatewayPublic"`
	// Hours limits phone ordering to opening hours: weekday ("0" = Sunday) → [open, close] pairs. Empty: any time.
	Hours  map[string][][2]string `json:"hours"`
	sealed []byte
}

// orderingHoursOpen says whether now falls in the ordering hours, and if not, when ordering opens next today.
func orderingHoursOpen(hours map[string][][2]string, now time.Time) (bool, string) {
	if len(hours) == 0 {
		return true, ""
	}
	today := strconv.Itoa(int(now.Weekday()))
	yesterday := strconv.Itoa(int(now.AddDate(0, 0, -1).Weekday()))
	hm := now.Format("15:04")
	for _, rg := range hours[today] {
		if (rg[0] < rg[1] && hm >= rg[0] && hm < rg[1]) || (rg[0] > rg[1] && hm >= rg[0]) {
			return true, ""
		}
	}
	// Last night's hours that run past midnight.
	for _, rg := range hours[yesterday] {
		if rg[0] > rg[1] && hm < rg[1] {
			return true, ""
		}
	}
	next := ""
	for _, rg := range hours[today] {
		if rg[0] > hm && (next == "" || rg[0] < next) {
			next = rg[0]
		}
	}
	return false, next
}

func (s *Server) loadOrdering(ctx context.Context, restaurantID string) (*orderingSettings, error) {
	var o orderingSettings
	err := s.DB.QueryRow(ctx, `SELECT enabled, pay_mode, takeaway, accent, theme, logo, cover, welcome, ask_name, ask_phone, gateway, gateway_public, gateway_secret, auto_accept, hours FROM ordering_settings WHERE restaurant_id=$1`, restaurantID).
		Scan(&o.Enabled, &o.PayMode, &o.Takeaway, &o.Accent, &o.Theme, &o.Logo, &o.Cover, &o.Welcome, &o.AskName, &o.AskPhone, &o.Gateway, &o.GatewayPublic, &o.sealed, &o.AutoAccept, &o.Hours)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := s.DB.Exec(ctx, `INSERT INTO ordering_settings (restaurant_id) VALUES ($1) ON CONFLICT DO NOTHING`, restaurantID); err != nil {
			return nil, err
		}
		return s.loadOrdering(ctx, restaurantID)
	}
	return &o, err
}

// guestGateway is how guests of this restaurant pay online: the restaurant's own Stripe or Razorpay
// account, or the simulator outside production. ok is false when online payment isn't possible.
func (s *Server) guestGateway(o *orderingSettings) (kind string, st *billing.Stripe, rp *billing.Razorpay, ok bool) {
	if o.Gateway != nil && len(o.sealed) > 0 {
		secret, err := s.open(o.sealed)
		if err != nil {
			log.Printf("guest gateway: %v", err)
			return "", nil, nil, false
		}
		switch *o.Gateway {
		case "stripe":
			return "stripe", &billing.Stripe{Secret: secret}, nil, true
		case "razorpay":
			if o.GatewayPublic != nil {
				return "razorpay", nil, &billing.Razorpay{KeyID: *o.GatewayPublic, KeySecret: secret}, true
			}
		}
	}
	if !s.Cfg.Production() {
		return "simulator", nil, nil, true
	}
	return "", nil, nil, false
}

func (s *Server) getOrdering(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	o, err := s.loadOrdering(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	kind, _, _, online := s.guestGateway(o)
	return ok(w, map[string]any{
		"settings": o, "logoUrl": mediaURL(o.Logo), "coverUrl": mediaURL(o.Cover), "hasSecret": len(o.sealed) > 0,
		"onlinePayments": online && t.Has("online_payments"), "gatewayInUse": kind, "slug": t.Slug,
		"planHasOnlinePayments": t.Has("online_payments"), "planHasWaiter": t.Has("waiter_requests"),
	})
}

func (s *Server) putOrdering(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		orderingSettings
		GatewaySecret *string `json:"gatewaySecret"` // write-only; empty string removes it
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.PayMode != "later" && b.PayMode != "now" && b.PayMode != "either" {
		return invalid("payMode", "Choose when guests pay.")
	}
	if b.PayMode != "later" && !t.Has("online_payments") {
		return Err(403, "feature_unavailable", "Your plan doesn't include online payments from guests.")
	}
	if !hexColor.MatchString(b.Accent) {
		return invalid("accent", "Use a colour like #0e7470.")
	}
	if b.Theme == "" {
		b.Theme = "classic"
	}
	if !menuThemes[b.Theme] {
		return invalid("theme", "Choose one of the menu themes.")
	}
	if len(b.Welcome) > 300 {
		return invalid("welcome", "Keep the welcome note under 300 characters.")
	}
	if b.Hours == nil {
		b.Hours = map[string][][2]string{}
	}
	for d, ranges := range b.Hours {
		if len(d) != 1 || d[0] < '0' || d[0] > '6' || len(ranges) > 4 {
			return invalid("hours", "Check the ordering hours.")
		}
		for _, rg := range ranges {
			if !hhmm.MatchString(rg[0]) || !hhmm.MatchString(rg[1]) || rg[0] == rg[1] {
				return invalid("hours", "Enter times like 12:00 to 15:00.")
			}
		}
	}
	hours, _ := json.Marshal(b.Hours)
	var err error
	if b.Logo, err = s.checkMedia("logo", b.Logo); err != nil {
		return err
	}
	if b.Cover, err = s.checkMedia("cover", b.Cover); err != nil {
		return err
	}
	if b.Gateway != nil && *b.Gateway == "" {
		b.Gateway = nil
	}
	if b.Gateway != nil && *b.Gateway != "stripe" && *b.Gateway != "razorpay" {
		return invalid("gateway", "Choose Stripe or Razorpay.")
	}
	pub := nullable(trim(b.GatewayPublic))
	if b.Gateway != nil && *b.Gateway == "razorpay" && pub == nil {
		return invalid("gatewayPublic", "Enter your Razorpay key id.")
	}
	if b.Gateway != nil && *b.Gateway == "stripe" {
		pub = nil
	}
	if b.Gateway == nil {
		pub = nil
	}
	if _, err := s.DB.Exec(ctx, `UPDATE ordering_settings SET enabled=$2, pay_mode=$3, takeaway=$4, accent=$5, logo=$6, cover=$7, welcome=$8, ask_name=$9, ask_phone=$10, gateway=$11, gateway_public=$12, auto_accept=$13, theme=$14, hours=$15, updated_at=now() WHERE restaurant_id=$1`,
		t.RestaurantID, b.Enabled, b.PayMode, b.Takeaway, strings.ToLower(b.Accent), b.Logo, b.Cover, strings.TrimSpace(b.Welcome), b.AskName, b.AskPhone, b.Gateway, pub, b.AutoAccept, b.Theme, hours); err != nil {
		return err
	}
	switch {
	case b.Gateway == nil:
		_, err = s.DB.Exec(ctx, `UPDATE ordering_settings SET gateway_secret=NULL WHERE restaurant_id=$1`, t.RestaurantID)
	case b.GatewaySecret != nil && strings.TrimSpace(*b.GatewaySecret) != "":
		sec := strings.TrimSpace(*b.GatewaySecret)
		if *b.Gateway == "stripe" && !strings.HasPrefix(sec, "sk_") && !strings.HasPrefix(sec, "rk_") {
			return invalid("gatewaySecret", "A Stripe secret key starts with sk_ or rk_.")
		}
		sealed, err := s.seal(sec)
		if err != nil {
			return err
		}
		_, err = s.DB.Exec(ctx, `UPDATE ordering_settings SET gateway_secret=$2 WHERE restaurant_id=$1`, t.RestaurantID, sealed)
		if err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "ordering.updated", map[string]any{"enabled": b.Enabled, "payMode": b.PayMode, "gateway": b.Gateway})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- guests: the menu

type guestPlace struct {
	RestaurantID string
	Name         string
	Slug         string
	Currency     string
	Timezone     string
	Status       string
	Address      *string
	Phone        *string
	Features     []string
	BranchID     string
	TableID      *string
	TableName    *string
	Settings     *orderingSettings
	Delivery     *deliverySettings
	Kiosk        *kioskInfo // set when the order comes from a self-order kiosk
}

// deliveryOpen: guests on the restaurant's link (no table) can ask for delivery.
func (g *guestPlace) deliveryOpen() bool {
	return g.Kiosk == nil && g.TableID == nil && g.has("delivery") && g.Delivery != nil && g.Delivery.Enabled
}

func (g *guestPlace) has(f string) bool { return slices.Contains(g.Features, f) }

// live: the restaurant is open for business on the platform (not suspended or expired).
func (g *guestPlace) live() bool {
	return g.Status == "trialing" || g.Status == "active" || g.Status == "past_due"
}

// orderingOpen says whether a guest can order here now, and if not, why (in words for the guest).
func (g *guestPlace) orderingOpen() (bool, string) {
	if g.Kiosk != nil {
		if !g.live() || !g.has("kiosk") || !g.Kiosk.Active {
			return false, "This screen isn't taking orders. Please order at the counter."
		}
		return true, ""
	}
	switch {
	case !g.live() || !g.has("qr_ordering"):
		return false, "Ordering from your phone isn't available here. Please order with your server."
	case !g.Settings.Enabled:
		return false, "Ordering from your phone is paused right now. Please order with your server."
	case g.TableID == nil && !g.Settings.Takeaway && !g.deliveryOpen():
		return false, "Scan the QR code on your table to order."
	}
	if open, next := orderingHoursOpen(g.Settings.Hours, localNow(g.Timezone)); !open {
		if next != "" {
			return false, "We're not taking orders yet. Ordering opens at " + next + ". You can still look at the menu."
		}
		return false, "We're closed for orders right now. You can still look at the menu."
	}
	return true, ""
}

// findPlace resolves /r/{slug}?t={table token}. A wrong token is treated as no table.
func (s *Server) findPlace(ctx context.Context, slug, token string) (*guestPlace, error) {
	var g guestPlace
	err := s.DB.QueryRow(ctx, `SELECT re.id, re.name, re.slug, re.currency, re.timezone, re.status, re.address, re.phone, p.features,
			(SELECT id FROM branches WHERE restaurant_id=re.id ORDER BY is_default DESC, created_at LIMIT 1)
		FROM restaurants re JOIN plans p ON p.id=re.plan_id WHERE re.slug=$1`, slug).
		Scan(&g.RestaurantID, &g.Name, &g.Slug, &g.Currency, &g.Timezone, &g.Status, &g.Address, &g.Phone, &g.Features, &g.BranchID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (!g.live() || !g.has("menu"))) {
		return nil, Err(404, "not_found", "This menu isn't available.")
	}
	if err != nil {
		return nil, err
	}
	if token != "" {
		var id, name, branch string
		err := s.DB.QueryRow(ctx, `SELECT id, name, branch_id FROM tables WHERE qr_token=$1 AND restaurant_id=$2 AND is_active`, token, g.RestaurantID).Scan(&id, &name, &branch)
		if err == nil {
			g.TableID, g.TableName, g.BranchID = &id, &name, branch
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if g.Settings, err = s.loadOrdering(ctx, g.RestaurantID); err != nil {
		return nil, err
	}
	if g.Delivery, err = loadDelivery(ctx, s.DB, g.RestaurantID); err != nil {
		return nil, err
	}
	return &g, nil
}

// atBranch points a guest link without a table at one branch: the restaurant's takeaway, booking or waitlist link
// for that branch carries ?b=<branch id>.
func (s *Server) atBranch(ctx context.Context, g *guestPlace, branchID string) error {
	if branchID == "" || g.TableID != nil {
		return nil
	}
	var ok bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM branches WHERE id::text=$1 AND restaurant_id=$2)`, branchID, g.RestaurantID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return Err(404, "not_found", "This branch isn't taking orders here any more.")
	}
	g.BranchID = branchID
	return nil
}

func (s *Server) guestMenu(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	g, err := s.findPlace(ctx, r.PathValue("slug"), r.URL.Query().Get("t"))
	if err != nil {
		return err
	}
	if err := s.atBranch(ctx, g, r.URL.Query().Get("b")); err != nil {
		return err
	}
	cats, groups, err := s.branchMenu(ctx, g.RestaurantID, g.BranchID)
	if err != nil {
		return err
	}
	now := localNow(g.Timezone)
	shown := []*categoryOut{}
	for _, c := range cats {
		if openNow(c.AvailableFrom, c.AvailableTo, now) && len(c.Items) > 0 {
			shown = append(shown, c)
		}
	}
	open, reason := g.orderingOpen()
	if !open && g.Kiosk == nil && g.live() && !g.has("qr_ordering") {
		reason = "" // a menu to look at, nothing more: no line saying ordering is off
	}
	_, _, _, online := s.guestGateway(g.Settings)
	online = online && g.has("online_payments") && g.Settings.PayMode != "later"
	payMode := g.Settings.PayMode
	if !online {
		payMode = "later"
	}
	booking := false
	if g.TableID == nil && g.has("reservations") {
		if rs, err := loadResSettings(ctx, s.DB, g.RestaurantID); err == nil {
			booking = rs.Online
		}
	}
	// A takeaway link for a chain: the guest picks which branch they're ordering from.
	var branches any
	var branchName string
	_ = s.DB.QueryRow(ctx, `SELECT name FROM branches WHERE id=$1`, g.BranchID).Scan(&branchName)
	if g.TableID == nil && g.Kiosk == nil {
		if list, err := s.namedList(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, g.RestaurantID); err == nil && len(list) > 1 {
			branches = list
		}
	}
	// Only ask for a coupon code when the restaurant has one guests can use.
	var coupons bool
	_ = s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM coupons WHERE restaurant_id=$1 AND active AND guests AND (ends_on IS NULL OR ends_on >= $2::date))`, g.RestaurantID, now.Format("2006-01-02")).Scan(&coupons)
	return ok(w, map[string]any{
		"coupons": coupons && g.Kiosk == nil,
		"booking": booking, "branch": map[string]any{"id": g.BranchID, "name": branchName}, "branches": branches,
		"restaurant": map[string]any{"name": g.Name, "slug": g.Slug, "currency": g.Currency, "address": g.Address, "phone": g.Phone,
			"logoUrl": mediaURL(g.Settings.Logo), "coverUrl": mediaURL(g.Settings.Cover), "accent": g.Settings.Accent, "theme": g.Settings.Theme, "welcome": g.Settings.Welcome},
		"table": g.TableName, "pairings": s.guestPairings(ctx, g),
		"ordering": map[string]any{"open": open, "reason": reason, "payMode": payMode, "askName": g.Settings.AskName, "askPhone": g.Settings.AskPhone, "waiter": g.TableID != nil && g.has("waiter_requests"),
			"takeaway": g.TableID == nil && g.Settings.Takeaway, "delivery": deliveryOut(g)},
		"categories": shown, "groups": groups,
	})
}

// ---------------------------------------------------------------- guests: placing an order

type cartLine struct {
	ItemID    string   `json:"itemId"`
	VariantID string   `json:"variantId"`
	Options   []string `json:"options"`
	Quantity  int      `json:"quantity"`
	Note      string   `json:"note"`
}

type pricedLine struct {
	ItemID    string
	Name      string
	Variant   *string
	Modifiers []map[string]any
	Unit      int64
	Quantity  int
	Note      *string
	Total     int64
	Packaging int64 // per unit, for takeaway and delivery
}

func (s *Server) priceCart(ctx context.Context, g *guestPlace, lines []cartLine) ([]pricedLine, int64, error) {
	return s.priceLines(ctx, g.RestaurantID, g.BranchID, g.Timezone, lines, true)
}

func (s *Server) placeOrder(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	// A kiosk is one device taking every walk-in's order, so it is limited per kiosk rather than per address.
	kioskToken := r.PathValue("token")
	if kioskToken == "" {
		if err := s.guestLimit(r, "order", r.PathValue("slug"), 150, 400, 10*time.Minute); err != nil {
			return err
		}
	} else if err := s.rateLimit("kiosk:"+kioskToken, 120, 10*time.Minute); err != nil {
		return err
	}
	var b struct {
		EatHere   bool       `json:"eatHere"` // kiosk: eat in rather than take away
		Table     string     `json:"table"`
		Items     []cartLine `json:"items"`
		Name      string     `json:"name"`
		Phone     string     `json:"phone"`
		Note      string     `json:"note"`
		PayOnline bool       `json:"payOnline"`
		Delivery  bool       `json:"delivery"`
		Address   string     `json:"address"`
		Landmark  string     `json:"landmark"`
		Coupon    string     `json:"coupon"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	var g *guestPlace
	var err error
	if kioskToken != "" {
		g, err = s.findKiosk(ctx, kioskToken)
		b.Delivery = false
	} else {
		g, err = s.findPlace(ctx, r.PathValue("slug"), b.Table)
		if err == nil {
			err = s.atBranch(ctx, g, r.URL.Query().Get("b"))
		}
	}
	if err != nil {
		return err
	}
	if open, reason := g.orderingOpen(); !open {
		return Err(409, "ordering_closed", reason)
	}
	b.Address, b.Landmark = strings.TrimSpace(b.Address), strings.TrimSpace(b.Landmark)
	if b.Delivery {
		if !g.deliveryOpen() {
			return Err(409, "ordering_closed", "This restaurant isn't delivering right now.")
		}
		if strings.TrimSpace(b.Name) == "" {
			return invalid("name", "Tell us your name for the driver.")
		}
		if normPhone(b.Phone) == "" {
			return invalid("phone", "Enter your phone number so the driver can reach you.")
		}
		if len(b.Address) < 5 || len(b.Address) > 300 || len(b.Landmark) > 120 {
			return invalid("address", "Enter your full address.")
		}
	} else if g.Kiosk == nil && g.TableID == nil && !g.Settings.Takeaway {
		return Err(409, "ordering_closed", "This restaurant takes delivery orders here. Choose delivery.")
	}
	name, phone := strings.TrimSpace(b.Name), strings.TrimSpace(b.Phone)
	if g.Kiosk != nil && name == "" {
		return invalid("name", "Type your name so we can call you when it's ready.")
	}
	if g.Settings.AskName && name == "" {
		return invalid("name", "Tell us your name so we can call you.")
	}
	if g.Settings.AskPhone && len(phone) < 6 {
		return invalid("phone", "Enter your phone number.")
	}
	if len(name) > 60 || len(phone) > 20 || len(b.Note) > 300 {
		return invalid("note", "Keep it shorter.")
	}
	_, _, _, online := s.guestGateway(g.Settings)
	online = online && g.has("online_payments")
	payOnline := false
	switch {
	case g.Kiosk != nil:
		// A kiosk either takes card or UPI on screen, or sends every guest to the counter to pay.
		payOnline = online && g.Kiosk.PayOnline && b.PayOnline
	case g.Settings.PayMode == "now":
		payOnline = online
	case g.Settings.PayMode == "either":
		payOnline = online && b.PayOnline
	}
	lines, subtotal, err := s.priceCart(ctx, g, b.Items)
	if err != nil {
		return err
	}
	if room, err := s.orderRoom(ctx, g.RestaurantID); err != nil {
		return err
	} else if !room {
		return Err(409, "ordering_closed", "This restaurant can't take more phone orders this month. Please order with your server.")
	}
	var couponID *string
	if code := strings.TrimSpace(b.Coupon); code != "" && g.Kiosk == nil {
		cid, _, err := s.findCoupon(ctx, s.DB, g.RestaurantID, code, subtotal, true)
		if err != nil {
			return err
		}
		couponID = &cid
	}
	typ := "dine_in"
	if g.Kiosk != nil {
		if !b.EatHere || !g.Kiosk.DineIn {
			typ = "takeaway"
		}
	} else if g.TableID == nil {
		typ = "takeaway"
		if b.Delivery {
			typ = "delivery"
			if subtotal < g.Delivery.MinOrder {
				return invalid("items", "The minimum for delivery is "+formatMinor(g.Delivery.MinOrder, g.Currency)+".")
			}
		}
	}
	token := randomToken(18)
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// One running bill per table: a second round from the same table joins the order already open on it, so the
	// table gets one bill. Not for guests paying now (that payment is for this round), not once the bill is printed,
	// and, when staff accept phone orders by hand, only while the open order still waits for them.
	if typ == "dine_in" && g.Kiosk == nil && g.TableID != nil && !payOnline {
		var runID, runStatus string
		var runToken *string
		var runNumber int
		err := tx.QueryRow(ctx, `SELECT id, status, guest_token, number FROM orders WHERE table_id=$1 AND status NOT IN ('completed','cancelled')
			AND payment_status <> 'paid' AND bill_no IS NULL AND NOT awaiting_payment AND created_at > now() - interval '12 hours'
			ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, *g.TableID).Scan(&runID, &runStatus, &runToken, &runNumber)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		auto := g.Settings.AutoAccept && g.has("kot")
		if err == nil && (runStatus == "placed" || auto) {
			if couponID != nil {
				if _, err := tx.Exec(ctx, `UPDATE orders SET coupon_id=$2 WHERE id=$1 AND coupon_id IS NULL AND discount_kind IS NULL`, runID, *couponID); err != nil {
					return err
				}
			}
			return s.addToRunningOrder(w, r, tx, g, runID, runStatus, runToken, runNumber, lines, b.Note, auto)
		}
	}
	number, err := nextNumber(ctx, tx, "order_counters", g.RestaurantID, g.Timezone)
	if err != nil {
		return err
	}
	var orderID string
	var cust, dstatus *string
	if g.has("customers") || typ == "delivery" {
		if cust, err = linkCustomer(ctx, tx, g.RestaurantID, name, phone); err != nil {
			return err
		}
	}
	if typ == "delivery" {
		p := "pending"
		dstatus = &p
		if err := rememberAddress(ctx, tx, cust, b.Address, b.Landmark); err != nil {
			return err
		}
	}
	source := "qr"
	var kioskID *string
	if typ == "delivery" {
		source = "online"
	}
	if g.Kiosk != nil {
		source, kioskID = "kiosk", &g.Kiosk.ID
	}
	err = tx.QueryRow(ctx, `INSERT INTO orders (restaurant_id, branch_id, table_id, table_name, number, source, type, status, customer_name, customer_phone, note, subtotal, total, currency, guest_token, pay_online, payment_status, awaiting_payment,
			customer_id, delivery_status, delivery_address, delivery_landmark, kiosk_id, coupon_id, discount_reason)
		VALUES ($1,$2,$3,$4,$5,$15,$6,'placed',$7,$8,$9,$10,$10,$11,$12,$13, CASE WHEN $13 THEN 'pending' ELSE 'unpaid' END, $13, $14, $16, $17, $18, $19, $20, CASE WHEN $20::uuid IS NULL THEN NULL ELSE 'Coupon '||$21 END) RETURNING id`,
		g.RestaurantID, g.BranchID, g.TableID, g.TableName, number, typ, nullable(name), nullable(phone), nullable(b.Note), subtotal, g.Currency, token, payOnline,
		cust, source, dstatus, nullable(b.Address), nullable(b.Landmark), kioskID, couponID, strings.ToUpper(strings.TrimSpace(b.Coupon))).Scan(&orderID)
	if err != nil {
		return err
	}
	if err := insertLines(ctx, tx, orderID, lines); err != nil {
		return err
	}
	// Taxes and service charge are now on the order; the guest pays that total.
	var total int64
	if err := tx.QueryRow(ctx, `SELECT total FROM orders WHERE id=$1`, orderID).Scan(&total); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_events (order_id, status) VALUES ($1,'placed')`, orderID); err != nil {
		return err
	}
	// With auto-accept, an order that isn't waiting for an online payment goes straight to the kitchen.
	if !payOnline {
		if err := autoAccept(ctx, tx, orderID, g.Settings.AutoAccept && g.has("kot")); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: g.RestaurantID, BranchID: g.BranchID, Kind: "order", ID: orderID})
	out := map[string]any{"token": token, "number": number}
	if payOnline {
		co, err := s.startGuestPayment(ctx, g, orderID, token, total)
		if err != nil {
			// The order stands; the guest can pay from the order page or at the table.
			log.Printf("guest payment start: %v", err)
		} else {
			out["payment"] = co
		}
	}
	return ok(w, out)
}

// autoAccept sends a placed guest order to the kitchen when the restaurant accepts orders automatically.
// addToRunningOrder puts a guest's next round on the order already open at their table.
func (s *Server) addToRunningOrder(w http.ResponseWriter, r *http.Request, tx pgx.Tx, g *guestPlace, orderID, status string, token *string, number int, lines []pricedLine, note string, auto bool) error {
	ctx := r.Context()
	if err := insertLines(ctx, tx, orderID, lines); err != nil {
		return err
	}
	// An order a waiter opened has no guest link yet; the table's guests now share one.
	if token == nil {
		t := randomToken(18)
		if _, err := tx.Exec(ctx, `UPDATE orders SET guest_token=$2 WHERE id=$1`, orderID, t); err != nil {
			return err
		}
		token = &t
	}
	if n := strings.TrimSpace(note); n != "" {
		if _, err := tx.Exec(ctx, `UPDATE orders SET note=left(trim(both ' ' from coalesce(note || ' / ', '') || $2), 300) WHERE id=$1`, orderID, n); err != nil {
			return err
		}
	}
	if status != "placed" && auto {
		if _, err := sendKOT(ctx, tx, orderID, nil); err != nil {
			return err
		}
	}
	if err := syncOrder(ctx, tx, orderID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: g.RestaurantID, BranchID: g.BranchID, Kind: "order", ID: orderID})
	return ok(w, map[string]any{"token": *token, "number": number, "added": true})
}

func autoAccept(ctx context.Context, q dbtx, orderID string, on bool) error {
	if !on {
		return nil
	}
	tag, err := q.Exec(ctx, `UPDATE orders SET status='accepted', awaiting_payment=false WHERE id::text=$1 AND status='placed'`, orderID)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	if _, err := sendKOT(ctx, q, orderID, nil); err != nil {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO order_events (order_id, status) VALUES ($1::uuid,'accepted')`, orderID)
	return err
}

// ---------------------------------------------------------------- guests: paying online

type guestCheckout struct {
	Gateway  string                 `json:"gateway"`
	URL      string                 `json:"url,omitempty"`
	Razorpay *billing.RazorpayOrder `json:"razorpay,omitempty"`
}

func (s *Server) startGuestPayment(ctx context.Context, g *guestPlace, orderID, token string, amount int64) (*guestCheckout, error) {
	kind, st, rp, ok := s.guestGateway(g.Settings)
	if !ok || !g.has("online_payments") {
		return nil, Err(409, "no_online_payment", "Online payment isn't available here. Please pay at the counter.")
	}
	var payID string
	if err := s.DB.QueryRow(ctx, `INSERT INTO guest_payments (order_id, restaurant_id, amount, currency, gateway, status) VALUES ($1,$2,$3,$4,$5,'pending') RETURNING id`, orderID, g.RestaurantID, amount, g.Currency, kind).Scan(&payID); err != nil {
		return nil, err
	}
	// A kiosk comes back to its own screen, which shows the order number; a phone goes to the order page.
	orderURL, sep := s.Cfg.WebURL+"/r/"+g.Slug+"/order/"+token, "?"
	if g.Kiosk != nil {
		orderURL, sep = s.Cfg.WebURL+"/kiosk/"+g.Kiosk.Token+"?order="+token, "&"
	}
	req := billing.Request{PaymentID: payID, Amount: amount, Currency: g.Currency, Description: g.Name + " order", SuccessURL: orderURL + sep + "paid=1", CancelURL: orderURL}
	var co *billing.Checkout
	var err error
	switch kind {
	case "stripe":
		co, err = st.Checkout(ctx, req)
	case "razorpay":
		co, err = rp.Checkout(ctx, req)
	default:
		co = &billing.Checkout{Gateway: "simulator", URL: orderURL + sep + "simulate=" + payID, Ref: "sim_" + payID}
	}
	if err != nil {
		_, _ = s.DB.Exec(ctx, `UPDATE guest_payments SET status='failed' WHERE id=$1`, payID)
		return nil, Err(502, "gateway_error", "The payment page didn't open. Try again, or pay at the counter.")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE guest_payments SET gateway_ref=$2 WHERE id=$1`, payID, co.Ref); err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE orders SET payment_status='pending', pay_online=true, updated_at=now() WHERE id=$1 AND payment_status='unpaid'`, orderID); err != nil {
		return nil, err
	}
	return &guestCheckout{Gateway: co.Gateway, URL: co.URL, Razorpay: co.Razorpay}, nil
}

// settleGuest marks a guest payment and its order paid. Safe to call twice.
func (s *Server) settleGuest(ctx context.Context, payID, gatewayPayment string) error {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var orderID, restaurantID, status string
	if err := tx.QueryRow(ctx, `SELECT order_id, restaurant_id, status FROM guest_payments WHERE id::text=$1 FOR UPDATE`, payID).Scan(&orderID, &restaurantID, &status); err != nil {
		return err
	}
	if status == "paid" {
		return nil
	}
	if _, err := tx.Exec(ctx, `UPDATE guest_payments SET status='paid', paid_at=now(), gateway_payment=$2 WHERE id::text=$1`, payID, gatewayPayment); err != nil {
		return err
	}
	var branch string
	var amount int64
	if err := tx.QueryRow(ctx, `SELECT o.branch_id, gp.amount FROM orders o JOIN guest_payments gp ON gp.order_id=o.id WHERE gp.id::text=$1`, payID).Scan(&branch, &amount); err != nil {
		return err
	}
	session, err := openSession(ctx, tx, branch, nil)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO order_payments (restaurant_id, branch_id, order_id, session_id, kind, method, amount, reference) VALUES ($1,$2,$3,$4,'payment','online',$5,$6)`,
		restaurantID, branch, orderID, session, amount, nullable(gatewayPayment)); err != nil {
		return err
	}
	if err := refreshPayment(ctx, tx, orderID); err != nil {
		return err
	}
	// Paid: the kitchen can start, if the restaurant accepts orders automatically.
	var auto bool
	var feats []string
	if err := tx.QueryRow(ctx, `SELECT os.auto_accept, p.features FROM ordering_settings os JOIN restaurants re ON re.id=os.restaurant_id JOIN plans p ON p.id=re.plan_id WHERE os.restaurant_id=$1`, restaurantID).Scan(&auto, &feats); err != nil {
		return err
	}
	if err := autoAccept(ctx, tx, orderID, auto && slices.Contains(feats, "kot")); err != nil {
		return err
	}
	if _, err := closeIfSettled(ctx, tx, orderID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: restaurantID, BranchID: branch, Kind: "order", ID: orderID})
	return nil
}

type guestOrder struct {
	ID, RestaurantID, Slug, BranchID string
	Settings                         *orderingSettings
	Features                         []string
	Name, Currency, Timezone, Status string
	Total                            int64
	PaymentStatus                    string
}

func (s *Server) findGuestOrder(ctx context.Context, token string) (*guestOrder, error) {
	var o guestOrder
	err := s.DB.QueryRow(ctx, `SELECT o.id, o.restaurant_id, re.slug, o.branch_id, re.name, o.currency, re.timezone, o.status, o.total, o.payment_status, p.features
		FROM orders o JOIN restaurants re ON re.id=o.restaurant_id JOIN plans p ON p.id=re.plan_id
		WHERE o.id = (SELECT coalesce(x.merged_into, x.id) FROM orders x WHERE x.guest_token=$1)`, token).
		Scan(&o.ID, &o.RestaurantID, &o.Slug, &o.BranchID, &o.Name, &o.Currency, &o.Timezone, &o.Status, &o.Total, &o.PaymentStatus, &o.Features)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, Err(404, "not_found", "We couldn't find this order.")
	}
	if err != nil {
		return nil, err
	}
	o.Settings, err = s.loadOrdering(ctx, o.RestaurantID)
	return &o, err
}

// guestOrderView is the guest's live order page. A pending Stripe payment is checked with Stripe here,
// so it completes even without a webhook.
func (s *Server) guestOrderView(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	o, err := s.findGuestOrder(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	if o.PaymentStatus == "pending" {
		var payID, gw string
		var ref *string
		err := s.DB.QueryRow(ctx, `SELECT id, gateway, gateway_ref FROM guest_payments WHERE order_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1`, o.ID).Scan(&payID, &gw, &ref)
		if err == nil && gw == "stripe" && ref != nil {
			if _, st, _, ok := s.guestGateway(o.Settings); ok && st != nil {
				if paid, intent, err := st.SessionPaid(ctx, *ref); err == nil && paid {
					_ = s.settleGuest(ctx, payID, intent)
					o.PaymentStatus = "paid"
				}
			}
		}
	}
	var number int
	var table, name *string
	var subtotal int64
	var created time.Time
	var typ string
	var reason, dstatus, daddr, driver *string
	if err := s.DB.QueryRow(ctx, `SELECT o.number, o.table_name, o.customer_name, o.subtotal, o.created_at, o.type, o.payment_status, o.cancel_reason, o.delivery_status, o.delivery_address, d.name
		FROM orders o LEFT JOIN drivers d ON d.id=o.driver_id WHERE o.id=$1`, o.ID).Scan(&number, &table, &name, &subtotal, &created, &typ, &o.PaymentStatus, &reason, &dstatus, &daddr, &driver); err != nil {
		return err
	}
	bill, err := loadBill(ctx, s.DB, o.ID)
	if err != nil {
		return err
	}
	bill.Payments = nil // guests see the charges, not who took which payment
	items, err := s.orderItems(ctx, o.ID, false)
	if err != nil {
		return err
	}
	_, _, _, online := s.guestGateway(o.Settings)
	bs, err := loadBillingSettings(ctx, s.DB, o.RestaurantID)
	if err != nil {
		return err
	}
	canPay := online && slices.Contains(o.Features, "online_payments") && (o.Settings.PayMode != "later" || bs.PayAtTable) && o.PaymentStatus != "paid" && o.Status != "cancelled"
	extras, err := s.guestBillExtras(ctx, o, o.Status, o.PaymentStatus, canPay)
	if err != nil {
		return err
	}
	canPay = extras["canPay"].(bool)
	return ok(w, map[string]any{
		"due": extras["due"], "upi": extras["upi"], "feedback": extras["feedback"],
		"number": number, "status": o.Status, "type": typ, "table": table, "name": name, "items": items, "subtotal": subtotal, "total": o.Total, "bill": bill,
		"delivery": map[string]any{"status": dstatus, "address": daddr, "driver": driver},
		"currency": o.Currency, "paymentStatus": o.PaymentStatus, "createdAt": created, "canPay": canPay, "cancelReason": reason,
		"simulator":  !s.Cfg.Production(),
		"restaurant": map[string]any{"name": o.Name, "slug": o.Slug, "accent": o.Settings.Accent, "theme": o.Settings.Theme, "logoUrl": mediaURL(o.Settings.Logo)},
	})
}

func (s *Server) guestPay(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.guestLimit(r, "pay", r.PathValue("token"), 30, 400, 10*time.Minute); err != nil {
		return err
	}
	o, err := s.findGuestOrder(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	if o.PaymentStatus == "paid" || o.Status == "cancelled" {
		return Err(409, "not_payable", "This order doesn't need paying.")
	}
	g, err := s.findPlace(ctx, o.Slug, "")
	if err != nil {
		return err
	}
	bs, err := loadBillingSettings(ctx, s.DB, o.RestaurantID)
	if err != nil {
		return err
	}
	if g.Settings.PayMode == "later" && !bs.PayAtTable {
		return Err(409, "no_online_payment", "Please pay at the counter.")
	}
	// What's left to pay: part of a table's bill may already be paid at the counter.
	var paid int64
	if err := s.DB.QueryRow(ctx, `SELECT paid_amount FROM orders WHERE id=$1`, o.ID).Scan(&paid); err != nil {
		return err
	}
	due := o.Total - paid
	if due <= 0 {
		return Err(409, "not_payable", "This bill is already paid.")
	}
	_, _ = s.DB.Exec(ctx, `UPDATE guest_payments SET status='failed' WHERE order_id=$1 AND status='pending'`, o.ID)
	co, err := s.startGuestPayment(ctx, g, o.ID, r.PathValue("token"), due)
	if err != nil {
		return err
	}
	return ok(w, co)
}

func (s *Server) guestRazorpayVerify(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	o, err := s.findGuestOrder(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	var b struct{ OrderID, RazorpayPaymentID, Signature string }
	if err := decode(r, &b); err != nil {
		return err
	}
	var payID string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM guest_payments WHERE order_id=$1 AND gateway='razorpay' AND gateway_ref=$2`, o.ID, b.OrderID).Scan(&payID); err != nil {
		return Err(400, "invalid_signature", "We couldn't confirm this payment. Show this screen to your server.")
	}
	_, _, rp, usable := s.guestGateway(o.Settings)
	if !usable || rp == nil || !rp.VerifyPayment(b.OrderID, b.RazorpayPaymentID, b.Signature) {
		return Err(400, "invalid_signature", "We couldn't confirm this payment. Show this screen to your server.")
	}
	if err := s.settleGuest(ctx, payID, b.RazorpayPaymentID); err != nil {
		return err
	}
	return ok(w, map[string]any{"paymentStatus": "paid"})
}

// guestSimulate completes a test payment. It doesn't exist in production.
func (s *Server) guestSimulate(w http.ResponseWriter, r *http.Request) error {
	if s.Cfg.Production() {
		return notFound("That page")
	}
	ctx := r.Context()
	o, err := s.findGuestOrder(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	var b struct{ PaymentID, Outcome string }
	if err := decode(r, &b); err != nil {
		return err
	}
	var gw, status string
	if err := s.DB.QueryRow(ctx, `SELECT gateway, status FROM guest_payments WHERE id::text=$1 AND order_id=$2`, b.PaymentID, o.ID).Scan(&gw, &status); err != nil {
		return err
	}
	if gw != "simulator" || status != "pending" {
		return Err(409, "not_pending", "This test payment is already finished.")
	}
	if b.Outcome == "paid" {
		if err := s.settleGuest(ctx, b.PaymentID, "sim_"+randomToken(6)); err != nil {
			return err
		}
	} else {
		_, _ = s.DB.Exec(ctx, `UPDATE guest_payments SET status='failed' WHERE id::text=$1`, b.PaymentID)
		_, _ = s.DB.Exec(ctx, `UPDATE orders SET payment_status='unpaid' WHERE id=$1 AND payment_status='pending'`, o.ID)
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- guests: calling a waiter

func (s *Server) callWaiter(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.guestLimit(r, "waiter", r.PathValue("slug"), 150, 400, 10*time.Minute); err != nil {
		return err
	}
	var b struct{ Table, Kind string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.Kind != "waiter" && b.Kind != "bill" && b.Kind != "water" {
		return invalid("kind", "Choose what you need.")
	}
	g, err := s.findPlace(ctx, r.PathValue("slug"), b.Table)
	if err != nil {
		return err
	}
	if g.TableID == nil || !g.has("waiter_requests") {
		return Err(409, "unavailable", "Please wave to your server.")
	}
	// The same request from the same table within two minutes is the same request.
	var id string
	err = s.DB.QueryRow(ctx, `SELECT id FROM waiter_requests WHERE table_id=$1 AND kind=$2 AND status='open' AND created_at > now() - interval '2 minutes'`, g.TableID, b.Kind).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		if err := s.DB.QueryRow(ctx, `INSERT INTO waiter_requests (restaurant_id, branch_id, table_id, table_name, kind) VALUES ($1,$2,$3,$4,$5) RETURNING id`, g.RestaurantID, g.BranchID, g.TableID, *g.TableName, b.Kind).Scan(&id); err != nil {
			return err
		}
		s.notify(ctx, Event{RestaurantID: g.RestaurantID, BranchID: g.BranchID, Kind: "waiter", ID: id})
	} else if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// mergeIntoRunning folds a guest's QR order, just accepted by staff, into the order already open at the same table, so
// the table keeps one bill. The accepted order is closed as "joined" and its guest link follows the open order.
// Returns the order it joined, or "" when it stays on its own.
func mergeIntoRunning(ctx context.Context, q dbtx, orderID string) (string, error) {
	var source, typ string
	var table, note, coupon *string
	var paid int64
	if err := q.QueryRow(ctx, `SELECT source, type, table_id, paid_amount, note, coupon_id FROM orders WHERE id::text=$1`, orderID).Scan(&source, &typ, &table, &paid, &note, &coupon); err != nil {
		return "", err
	}
	if source != "qr" || typ != "dine_in" || table == nil || paid > 0 {
		return "", nil
	}
	var target string
	var number int
	err := q.QueryRow(ctx, `SELECT id, number FROM orders WHERE table_id=$1 AND id::text<>$2 AND status NOT IN ('placed','completed','cancelled')
		AND payment_status <> 'paid' AND bill_no IS NULL AND NOT awaiting_payment AND created_at > now() - interval '12 hours'
		ORDER BY created_at LIMIT 1 FOR UPDATE`, *table, orderID).Scan(&target, &number)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if _, err := q.Exec(ctx, `UPDATE order_items SET order_id=$2, sort = sort + (SELECT coalesce(max(sort)+1, 0) FROM order_items WHERE order_id=$2) WHERE order_id::text=$1`, orderID, target); err != nil {
		return "", err
	}
	if note != nil && strings.TrimSpace(*note) != "" {
		if _, err := q.Exec(ctx, `UPDATE orders SET note=left(coalesce(note || ' / ', '') || $2, 300) WHERE id=$1`, target, *note); err != nil {
			return "", err
		}
	}
	if coupon != nil {
		if _, err := q.Exec(ctx, `UPDATE orders SET coupon_id=$2 WHERE id=$1 AND coupon_id IS NULL AND discount_kind IS NULL`, target, *coupon); err != nil {
			return "", err
		}
	}
	if _, err := q.Exec(ctx, `UPDATE orders SET status='cancelled', merged_into=$2, cancel_reason='Joined order #'||$3::int||' at the same table',
		subtotal=0, discount_amount=0, service_charge=0, tax_total=0, rounding=0, total=0, packaging=0, delivery_fee=0, updated_at=now() WHERE id::text=$1`, orderID, target, number); err != nil {
		return "", err
	}
	if _, err := q.Exec(ctx, `DELETE FROM order_taxes WHERE order_id::text=$1`, orderID); err != nil {
		return "", err
	}
	if _, err := q.Exec(ctx, `INSERT INTO order_events (order_id, status) VALUES ($1::uuid,'cancelled')`, orderID); err != nil {
		return "", err
	}
	return target, nil
}

// ---------------------------------------------------------------- staff: the menu's look

// getMenuLook and putMenuLook cover only how the guest menu looks: logo, cover, theme, colour and welcome
// note. Plans with just the digital menu use them; ordering settings stay on /ordering.
func (s *Server) getMenuLook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	o, err := s.loadOrdering(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{
		"settings": map[string]any{"accent": o.Accent, "theme": o.Theme, "logo": o.Logo, "cover": o.Cover, "welcome": o.Welcome},
		"logoUrl":  mediaURL(o.Logo), "coverUrl": mediaURL(o.Cover), "slug": t.Slug,
	})
}

func (s *Server) putMenuLook(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		Accent  string  `json:"accent"`
		Theme   string  `json:"theme"`
		Logo    *string `json:"logo"`
		Cover   *string `json:"cover"`
		Welcome string  `json:"welcome"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if !hexColor.MatchString(b.Accent) {
		return invalid("accent", "Use a colour like #0e7470.")
	}
	if b.Theme == "" {
		b.Theme = "classic"
	}
	if !menuThemes[b.Theme] {
		return invalid("theme", "Choose one of the menu themes.")
	}
	if len(b.Welcome) > 300 {
		return invalid("welcome", "Keep the welcome note under 300 characters.")
	}
	var err error
	if b.Logo, err = s.checkMedia("logo", b.Logo); err != nil {
		return err
	}
	if b.Cover, err = s.checkMedia("cover", b.Cover); err != nil {
		return err
	}
	if _, err := s.loadOrdering(r.Context(), t.RestaurantID); err != nil { // makes the row if it's missing
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE ordering_settings SET accent=$2, theme=$3, logo=$4, cover=$5, welcome=$6, updated_at=now() WHERE restaurant_id=$1`,
		t.RestaurantID, strings.ToLower(b.Accent), b.Theme, b.Logo, b.Cover, strings.TrimSpace(b.Welcome)); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}
