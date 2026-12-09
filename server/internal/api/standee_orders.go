package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Restaurants order printed QR standees from Restrodine, free. Every piece carries one of the restaurant's own
// permanent codes, so the standee keeps working whatever changes later.

var standeeProducts = map[string]string{"tent": "A-frame tent", "acrylic": "Acrylic stand", "block": "Wooden block", "sticker": "Table sticker"}
var standeeFinishes = map[string]bool{"black": true, "white": true, "brand": true}

// Free means limits: pieces per order, and one order in progress at a time.
const maxStandeePieces = 40

var pincodeIN = regexp.MustCompile(`^[1-9][0-9]{5}$`)

type standeeItem struct {
	Kind    string  `json:"kind"` // menu or table
	TableID *string `json:"tableId,omitempty"`
	Label   string  `json:"label"`
	Code    string  `json:"code"`
	Link    string  `json:"link"`
	Qty     int     `json:"qty"`
}

type standeeOrder struct {
	ID           string        `json:"id"`
	Number       int64         `json:"number"`
	Restaurant   string        `json:"restaurant"`
	RestaurantID string        `json:"restaurantId"`
	Product      string        `json:"product"`
	Finish       string        `json:"finish"`
	Accent       string        `json:"accent"`
	Headline     string        `json:"headline"`
	Subline      string        `json:"subline"`
	Items        []standeeItem `json:"items"`
	Pieces       int           `json:"pieces"`
	ContactName  string        `json:"contactName"`
	Phone        string        `json:"phone"`
	Address      string        `json:"address"`
	City         string        `json:"city"`
	State        string        `json:"state"`
	Pincode      string        `json:"pincode"`
	Notes        string        `json:"notes"`
	Status       string        `json:"status"`
	Tracking     string        `json:"tracking"`
	AdminNote    string        `json:"adminNote,omitempty"`
	CreatedAt    time.Time     `json:"createdAt"`
	StatusAt     time.Time     `json:"statusAt"`
}

const standeeOrderSelect = `SELECT o.id, o.number, re.name, re.id, o.product, o.finish, o.accent, o.headline, o.subline, o.items, o.pieces,
	o.contact_name, o.phone, o.address, o.city, o.state, o.pincode, o.notes, o.status, o.tracking, o.admin_note, o.created_at, o.status_at
	FROM standee_orders o JOIN restaurants re ON re.id=o.restaurant_id `

func (s *Server) standeeOrders(ctx context.Context, where string, args ...any) ([]standeeOrder, error) {
	rows, err := s.DB.Query(ctx, standeeOrderSelect+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []standeeOrder{}
	for rows.Next() {
		var o standeeOrder
		var items []byte
		if err := rows.Scan(&o.ID, &o.Number, &o.Restaurant, &o.RestaurantID, &o.Product, &o.Finish, &o.Accent, &o.Headline, &o.Subline, &items, &o.Pieces,
			&o.ContactName, &o.Phone, &o.Address, &o.City, &o.State, &o.Pincode, &o.Notes, &o.Status, &o.Tracking, &o.AdminNote, &o.CreatedAt, &o.StatusAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(items, &o.Items); err != nil {
			return nil, err
		}
		for i := range o.Items {
			o.Items[i].Link = s.codeLink(o.Items[i].Code)
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------- the restaurant

func (s *Server) listStandeeOrders(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	list, err := s.standeeOrders(r.Context(), `WHERE o.restaurant_id=$1 ORDER BY o.created_at DESC LIMIT 50`, t.RestaurantID)
	if err != nil {
		return err
	}
	for i := range list {
		list[i].AdminNote = "" // the platform's own note stays with the platform
	}
	// The last address used, to fill the form in again.
	var last map[string]string
	if len(list) > 0 {
		o := list[0]
		last = map[string]string{"contactName": o.ContactName, "phone": o.Phone, "address": o.Address, "city": o.City, "state": o.State, "pincode": o.Pincode}
	}
	return ok(w, map[string]any{"orders": list, "maxPieces": maxStandeePieces, "lastAddress": last})
}

func (s *Server) createStandeeOrder(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Product     string   `json:"product"`
		Finish      string   `json:"finish"`
		Headline    string   `json:"headline"`
		Subline     string   `json:"subline"`
		MenuQty     int      `json:"menuQty"`
		TableIDs    []string `json:"tableIds"`
		ContactName string   `json:"contactName"`
		Phone       string   `json:"phone"`
		Address     string   `json:"address"`
		City        string   `json:"city"`
		State       string   `json:"state"`
		Pincode     string   `json:"pincode"`
		Notes       string   `json:"notes"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("standee-order:"+t.RestaurantID, 6, 30*24*time.Hour); err != nil {
		return Err(429, "rate_limited", "You've placed several standee orders this month. Write to us if you need more.")
	}
	if _, ok := standeeProducts[b.Product]; !ok {
		return invalid("product", "Choose a standee.")
	}
	if !standeeFinishes[b.Finish] {
		return invalid("finish", "Choose a colour.")
	}
	headline := strings.TrimSpace(b.Headline)
	if headline == "" || len([]rune(headline)) > 30 {
		return invalid("headline", "Keep the main line between 1 and 30 characters.")
	}
	subline := strings.TrimSpace(b.Subline)
	if len([]rune(subline)) > 60 {
		return invalid("subline", "Keep the second line under 60 characters.")
	}
	if b.MenuQty < 0 || b.MenuQty > maxStandeePieces {
		return invalid("menuQty", "Choose up to "+strconv.Itoa(maxStandeePieces)+".")
	}
	contact, err := requireName("contactName", b.ContactName, 80)
	if err != nil {
		return err
	}
	phone := strings.TrimSpace(b.Phone)
	if digits := regexp.MustCompile(`\D`).ReplaceAllString(phone, ""); len(digits) < 10 || len(digits) > 13 {
		return invalid("phone", "Enter a phone number the courier can call.")
	}
	address := strings.TrimSpace(b.Address)
	if len(address) < 8 || len(address) > 300 {
		return invalid("address", "Enter the full street address.")
	}
	city, err := requireName("city", b.City, 60)
	if err != nil {
		return err
	}
	pin := strings.ReplaceAll(strings.TrimSpace(b.Pincode), " ", "")
	if t.Country == "IN" && !pincodeIN.MatchString(pin) {
		return invalid("pincode", "Enter the 6-digit PIN code.")
	}
	if pin == "" || len(pin) > 12 {
		return invalid("pincode", "Enter the postal code.")
	}

	// Nothing new while another order is on its way.
	var open int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM standee_orders WHERE restaurant_id=$1 AND status IN ('received','printing')`, t.RestaurantID).Scan(&open); err != nil {
		return err
	}
	if open > 0 {
		return Err(409, "order_open", "You have an order being prepared. You can order again once it ships.")
	}

	items := []standeeItem{}
	pieces := 0
	if b.MenuQty > 0 {
		code, err := s.ownCode(ctx, t.RestaurantID, u.ID, "menu", nil)
		if err != nil {
			return err
		}
		items = append(items, standeeItem{Kind: "menu", Label: "", Code: code, Qty: b.MenuQty})
		pieces += b.MenuQty
	}
	if len(b.TableIDs) > 0 {
		if !t.HasAny("tables|qr_ordering") {
			return invalid("tableIds", "Your plan has no tables. Order menu standees instead.")
		}
		seen := map[string]bool{}
		for _, id := range b.TableIDs {
			if seen[id] {
				continue
			}
			seen[id] = true
			var name string
			err := s.DB.QueryRow(ctx, `SELECT name FROM tables WHERE id::text=$1 AND restaurant_id=$2 AND is_active`, id, t.RestaurantID).Scan(&name)
			if errors.Is(err, pgx.ErrNoRows) {
				return invalid("tableIds", "One of the tables was removed. Refresh and try again.")
			}
			if err != nil {
				return err
			}
			id := id
			code, err := s.ownCode(ctx, t.RestaurantID, u.ID, "table", &id)
			if err != nil {
				return err
			}
			items = append(items, standeeItem{Kind: "table", TableID: &id, Label: name, Code: code, Qty: 1})
			pieces++
		}
	}
	if pieces == 0 {
		return invalid("menuQty", "Choose how many standees you need.")
	}
	if pieces > maxStandeePieces {
		return invalid("menuQty", "One order can have up to "+strconv.Itoa(maxStandeePieces)+" standees. Write to us for more.")
	}
	var accent string
	_ = s.DB.QueryRow(ctx, `SELECT accent FROM ordering_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&accent)
	if !hexColor.MatchString(accent) {
		accent = "#0e7470"
	}
	itemsJSON, _ := json.Marshal(items)
	var id string
	var number int64
	if err := s.DB.QueryRow(ctx, `INSERT INTO standee_orders (restaurant_id, product, finish, accent, headline, subline, items, pieces, contact_name, phone, address, city, state, pincode, notes, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id, number`,
		t.RestaurantID, b.Product, b.Finish, accent, headline, subline, itemsJSON, pieces, contact, phone, address, city, truncate(strings.TrimSpace(b.State), 60), pin,
		truncate(strings.TrimSpace(b.Notes), 300), u.ID).Scan(&id, &number); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "standee_order.placed", map[string]any{"orderId": id, "pieces": pieces, "product": b.Product})
	s.notifyStandeeTeam(context.WithoutCancel(ctx), t.Name, number, pieces, b.Product)
	return ok(w, map[string]any{"id": id, "number": number})
}

// notifyStandeeTeam tells the platform a new order came in, at the support address if there is one.
func (s *Server) notifyStandeeTeam(ctx context.Context, restaurant string, number int64, pieces int, product string) {
	st, err := s.loadSettings(ctx)
	if err != nil || st.SupportEmail == "" {
		return
	}
	body := restaurant + " ordered " + strconv.Itoa(pieces) + " × " + standeeProducts[product] + ".\n\nOpen it: " + s.Cfg.WebURL + "/admin/standee-orders\n"
	if err := s.Mail.Send(st.SupportEmail, "Standee order SO-"+strconv.FormatInt(number, 10)+" from "+restaurant, body); err != nil {
		log.Printf("standee order mail: %v", err)
	}
}

func (s *Server) cancelStandeeOrder(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `UPDATE standee_orders SET status='cancelled', status_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND status='received'`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return Err(409, "too_late", "This order is already being printed, so it can't be cancelled here. Write to us.")
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "standee_order.cancelled", map[string]any{"orderId": r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- admin

func (s *Server) adminListStandeeOrders(w http.ResponseWriter, r *http.Request) error {
	status := r.URL.Query().Get("status")
	where, args := `ORDER BY o.created_at DESC LIMIT 200`, []any{}
	switch status {
	case "open":
		where = `WHERE o.status IN ('received','printing','shipped') ORDER BY o.created_at LIMIT 200`
	case "received", "printing", "shipped", "delivered", "cancelled":
		where, args = `WHERE o.status=$1 ORDER BY o.created_at DESC LIMIT 200`, []any{status}
	}
	list, err := s.standeeOrders(r.Context(), where, args...)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"orders": list})
}

func (s *Server) adminGetStandeeOrder(w http.ResponseWriter, r *http.Request) error {
	list, err := s.standeeOrders(r.Context(), `WHERE o.id::text=$1`, r.PathValue("id"))
	if err != nil {
		return err
	}
	if len(list) == 0 {
		return notFound("That order")
	}
	o := list[0]
	return ok(w, map[string]any{"order": o, "logoUrl": mediaURL(s.restaurantLogo(r.Context(), o.RestaurantID))})
}

// adminUpdateStandeeOrder moves an order along (printing, shipped with tracking, delivered) and tells the
// restaurant by email.
func (s *Server) adminUpdateStandeeOrder(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		Status    string `json:"status"`
		Tracking  string `json:"tracking"`
		AdminNote string `json:"adminNote"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	switch b.Status {
	case "received", "printing", "shipped", "delivered", "cancelled":
	default:
		return invalid("status", "Choose a status.")
	}
	tracking := truncate(strings.TrimSpace(b.Tracking), 200)
	if b.Status == "shipped" && tracking == "" {
		return invalid("tracking", "Add the courier and tracking number, so the restaurant can follow it.")
	}
	var prev, rid string
	var number int64
	if err := s.DB.QueryRow(ctx, `SELECT status, restaurant_id, number FROM standee_orders WHERE id::text=$1`, r.PathValue("id")).Scan(&prev, &rid, &number); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound("That order")
		}
		return err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE standee_orders SET status=$2, tracking=$3, admin_note=$4, status_at=CASE WHEN status=$2 THEN status_at ELSE now() END WHERE id::text=$1`,
		r.PathValue("id"), b.Status, tracking, truncate(strings.TrimSpace(b.AdminNote), 500)); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &rid, &u.ID, clientIP(r), "standee_order.updated", map[string]any{"orderId": r.PathValue("id"), "status": b.Status})
	if prev != b.Status {
		s.mailStandeeStatus(context.WithoutCancel(ctx), rid, number, b.Status, tracking)
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) mailStandeeStatus(ctx context.Context, restaurantID string, number int64, status, tracking string) {
	var email, name *string
	_ = s.DB.QueryRow(ctx, `SELECT coalesce(re.email, u.email), re.name FROM restaurants re JOIN users u ON u.id=re.owner_id WHERE re.id=$1`, restaurantID).Scan(&email, &name)
	if email == nil || *email == "" {
		return
	}
	no := "SO-" + strconv.FormatInt(number, 10)
	lines := map[string]string{
		"printing":  "We're printing your standees now.",
		"shipped":   "Your standees are on their way.\nTracking: " + tracking,
		"delivered": "Your standees were delivered. Put them on your tables, and scan one to check it opens your menu.",
		"cancelled": "Your standee order was cancelled. Reply to this email if that's a surprise.",
	}
	line, ok := lines[status]
	if !ok {
		return
	}
	body := "Hi,\n\n" + line + "\n\nOrder " + no + " for " + deref(name) + ". Follow it at " + s.Cfg.WebURL + "/app/order-standees\n"
	if err := s.Mail.Send(*email, "Standee order "+no+": "+status, body); err != nil {
		log.Printf("standee status mail: %v", err)
	}
}
