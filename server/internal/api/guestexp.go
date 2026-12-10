package api

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- pay at table

// payLink is the guest's page for an order: they see the bill, pay it online or by UPI, and rate the visit.
// Printed on the bill as a QR code. "" when the restaurant has it off.
// billQR is the QR code at the bottom of the bill and the words above it, as the restaurant chose them.
// "" when there is none (switched off, or nothing to point at, like a UPI QR on a paid bill).
func (s *Server) billQR(ctx context.Context, restaurantID, orderID string, bs *billingSettings, status string, balance int64, name string) (string, string) {
	label := func(def string) string {
		if l := strings.TrimSpace(bs.BillQRLabel); l != "" {
			return l
		}
		return def
	}
	if status == "cancelled" {
		return "", ""
	}
	switch bs.BillQR {
	case "order":
		u := s.payLink(ctx, restaurantID, orderID)
		switch {
		case u == "":
			return "", ""
		case balance > 0 && bs.PayAtTable:
			return u, label("Scan to pay and rate us")
		case balance > 0:
			return u, label("Scan to see your bill and rate us")
		}
		return u, label("Scan to rate your visit")
	case "review":
		var google *string
		_ = s.DB.QueryRow(ctx, `SELECT google_review_url FROM feedback_settings WHERE restaurant_id=$1`, restaurantID).Scan(&google)
		if google == nil || *google == "" {
			return "", ""
		}
		return *google, label("Scan to review us on Google")
	case "menu":
		if u := s.menuLink(ctx, restaurantID); u != "" {
			return u, label("Scan to see our menu")
		}
	case "upi":
		if balance > 0 && bs.UpiID != "" {
			var billNo *string
			_ = s.DB.QueryRow(ctx, `SELECT bill_no FROM orders WHERE id::text=$1`, orderID).Scan(&billNo)
			note := "Bill"
			if billNo != nil {
				note += " " + *billNo
			}
			return upiLink(bs.UpiID, name, balance, note), label("Scan to pay by UPI")
		}
	case "custom":
		if bs.BillQRURL != "" {
			return bs.BillQRURL, label("Scan me")
		}
	}
	return "", ""
}

// menuLink is the restaurant's digital menu: its own domain when it has one.
func (s *Server) menuLink(ctx context.Context, restaurantID string) string {
	var slug string
	var host *string
	if err := s.DB.QueryRow(ctx, `SELECT re.slug, (SELECT d.hostname FROM custom_domains d WHERE d.restaurant_id=re.id AND d.verified_at IS NOT NULL ORDER BY d.verified_at LIMIT 1)
		FROM restaurants re WHERE re.id=$1`, restaurantID).Scan(&slug, &host); err != nil {
		return ""
	}
	if host != nil {
		return "https://" + *host + "/"
	}
	return s.Cfg.WebURL + "/r/" + slug
}

// payLink is the guest's own page for an order: the bill, paying it, rating the visit.
func (s *Server) payLink(ctx context.Context, restaurantID, orderID string) string {
	var token, slug string
	var host *string
	if err := s.DB.QueryRow(ctx, `SELECT o.guest_token, re.slug, (SELECT d.hostname FROM custom_domains d WHERE d.restaurant_id=re.id AND d.verified_at IS NOT NULL ORDER BY d.verified_at LIMIT 1)
		FROM orders o JOIN restaurants re ON re.id=o.restaurant_id WHERE o.id::text=$1 AND o.restaurant_id=$2`, orderID, restaurantID).Scan(&token, &slug, &host); err != nil || token == "" {
		return ""
	}
	if host != nil {
		return "https://" + *host + "/order/" + token
	}
	return s.Cfg.WebURL + "/r/" + slug + "/order/" + token
}

// upiLink opens the guest's UPI app with the restaurant's UPI ID and the exact amount filled in. UPI apps
// don't tell us the payment went through, so staff confirm it as a UPI payment.
func upiLink(upiID, payee string, amount int64, note string) string {
	q := url.Values{}
	q.Set("pa", upiID)
	q.Set("pn", truncate(payee, 40))
	q.Set("am", fmt.Sprintf("%d.%02d", amount/100, amount%100))
	q.Set("cu", "INR")
	q.Set("tn", truncate(note, 50))
	return "upi://pay?" + strings.ReplaceAll(q.Encode(), "+", "%20")
}

// guestBillExtras adds what pay-at-table and feedback need to the guest's order page.
func (s *Server) guestBillExtras(ctx context.Context, o *guestOrder, status, paymentStatus string, canPayOnline bool) (map[string]any, error) {
	bs, err := loadBillingSettings(ctx, s.DB, o.RestaurantID)
	if err != nil {
		return nil, err
	}
	var paid int64
	var billNo *string
	var number int
	if err := s.DB.QueryRow(ctx, `SELECT paid_amount, bill_no, number FROM orders WHERE id=$1`, o.ID).Scan(&paid, &billNo, &number); err != nil {
		return nil, err
	}
	due := max(0, o.Total-paid)
	out := map[string]any{"due": due, "paid": paid, "upi": nil, "feedback": nil}
	if due > 0 && status != "cancelled" && bs.PayAtTable && bs.UpiID != "" && o.Currency == "INR" {
		note := fmt.Sprintf("Order %d", number)
		if billNo != nil {
			note = "Bill " + *billNo
		}
		out["upi"] = map[string]any{"link": upiLink(bs.UpiID, o.Name, due, note), "id": bs.UpiID}
	}
	out["canPay"] = canPayOnline && due > 0
	if slices.Contains(o.Features, "feedback") && (paymentStatus == "paid" || status == "completed") {
		var enabled bool
		var google *string
		err := s.DB.QueryRow(ctx, `SELECT enabled, google_review_url FROM feedback_settings WHERE restaurant_id=$1`, o.RestaurantID).Scan(&enabled, &google)
		if errors.Is(err, pgx.ErrNoRows) {
			enabled = true
		} else if err != nil {
			return nil, err
		}
		if enabled {
			var given *int
			_ = s.DB.QueryRow(ctx, `SELECT rating FROM feedback WHERE order_id=$1`, o.ID).Scan(&given)
			out["feedback"] = map[string]any{"given": given, "googleReviewUrl": google}
		}
	}
	return out, nil
}

// closeIfSettled closes a table order once it is paid in full and the food is out, so the table frees up
// without anyone at the counter: always when the guest paid it all online (nobody at the counter will close it),
// and for any payment when the restaurant turned auto-close on.
func closeIfSettled(ctx context.Context, q dbtx, orderID string) (bool, error) {
	tag, err := q.Exec(ctx, `UPDATE orders o SET status='completed', completed_at=now(), updated_at=now()
		FROM billing_settings bs WHERE bs.restaurant_id=o.restaurant_id AND o.id::text=$1
		AND o.payment_status='paid' AND o.status IN ('ready','served')
		AND (bs.auto_close OR NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id=o.id AND p.voided_at IS NULL AND p.method <> 'online'))`, orderID)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	_, err = q.Exec(ctx, `INSERT INTO order_events (order_id, status) VALUES ($1::uuid, 'completed')`, orderID)
	return true, err
}

// ---------------------------------------------------------------- feedback

func (s *Server) guestFeedback(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.guestLimit(r, "feedback", r.PathValue("token"), 6, 300, 10*time.Minute); err != nil {
		return err
	}
	o, err := s.findGuestOrder(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	if !slices.Contains(o.Features, "feedback") {
		return notFound("That page")
	}
	if o.PaymentStatus != "paid" && o.Status != "completed" {
		return Err(409, "too_early", "You can rate your visit once the bill is paid.")
	}
	var b struct {
		Rating  int    `json:"rating"`
		Food    int    `json:"food"`
		Service int    `json:"service"`
		Comment string `json:"comment"`
		Name    string `json:"name"`
		Phone   string `json:"phone"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.Rating < 1 || b.Rating > 5 {
		return invalid("rating", "Choose from one to five stars.")
	}
	opt := func(v int) *int {
		if v < 1 || v > 5 {
			return nil
		}
		return &v
	}
	b.Comment = strings.TrimSpace(b.Comment)
	if len(b.Comment) > 1000 {
		return invalid("comment", "Keep it under 1,000 characters.")
	}
	var googleURL *string
	_ = s.DB.QueryRow(ctx, `SELECT google_review_url FROM feedback_settings WHERE restaurant_id=$1 AND enabled`, o.RestaurantID).Scan(&googleURL)
	_, err = s.DB.Exec(ctx, `INSERT INTO feedback (restaurant_id, branch_id, order_id, rating, food, service, comment, name, phone)
		SELECT o.restaurant_id, o.branch_id, o.id, $2, $3, $4, $5, coalesce($6, o.customer_name), coalesce($7, o.customer_phone) FROM orders o WHERE o.id=$1`,
		o.ID, b.Rating, opt(b.Food), opt(b.Service), nullable(b.Comment), nullable(truncate(strings.TrimSpace(b.Name), 60)), nullable(truncate(strings.TrimSpace(b.Phone), 20)))
	if isUnique(err) {
		return Err(409, "already_rated", "Thanks, we already have your rating for this visit.")
	}
	if err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: o.RestaurantID, BranchID: o.BranchID, Kind: "feedback", ID: o.ID})
	// Every guest is offered the Google link, whatever they rated: Google doesn't allow asking only happy guests.
	return ok(w, map[string]any{"googleReviewUrl": googleURL})
}

func (s *Server) guestFeedbackGoogle(w http.ResponseWriter, r *http.Request) error {
	o, err := s.findGuestOrder(r.Context(), r.PathValue("token"))
	if err != nil {
		return err
	}
	_, _ = s.DB.Exec(r.Context(), `UPDATE feedback SET went_to_google=true WHERE order_id=$1`, o.ID)
	return ok(w, map[string]any{"ok": true})
}

type feedbackOut struct {
	ID         string     `json:"id"`
	OrderID    string     `json:"orderId"`
	Number     int        `json:"number"`
	BillNo     *string    `json:"billNo"`
	Branch     string     `json:"branch"`
	Table      *string    `json:"table"`
	Rating     int        `json:"rating"`
	Food       *int       `json:"food"`
	Service    *int       `json:"service"`
	Comment    *string    `json:"comment"`
	Name       *string    `json:"name"`
	Phone      *string    `json:"phone"`
	Google     bool       `json:"wentToGoogle"`
	Total      int64      `json:"total"`
	ResolvedAt *time.Time `json:"resolvedAt"`
	ResolvedBy *string    `json:"resolvedBy"`
	ReplyNote  *string    `json:"replyNote"`
	CreatedAt  time.Time  `json:"createdAt"`
}

func (s *Server) listFeedback(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	q := r.URL.Query()
	days := 30
	switch q.Get("days") {
	case "7":
		days = 7
	case "90":
		days = 90
	}
	filter := q.Get("filter") // "", low, open
	var branches []string
	if t.BranchIDs != nil {
		branches = t.BranchIDs
	}
	since := time.Now().AddDate(0, 0, -days)
	list, err := queryAll(ctx, s.DB, func(r pgx.CollectableRow) (feedbackOut, error) {
		var f feedbackOut
		return f, r.Scan(&f.ID, &f.OrderID, &f.Number, &f.BillNo, &f.Branch, &f.Table, &f.Rating, &f.Food, &f.Service, &f.Comment, &f.Name, &f.Phone, &f.Google, &f.Total, &f.ResolvedAt, &f.ResolvedBy, &f.ReplyNote, &f.CreatedAt)
	}, `SELECT f.id, f.order_id, o.number, o.bill_no, b.name, o.table_name, f.rating, f.food, f.service, f.comment, f.name, f.phone, f.went_to_google, o.total, f.resolved_at, u.name, f.reply_note, f.created_at
		FROM feedback f JOIN orders o ON o.id=f.order_id JOIN branches b ON b.id=f.branch_id LEFT JOIN users u ON u.id=f.resolved_by
		WHERE f.restaurant_id=$1 AND f.created_at >= $2 AND ($3::uuid[] IS NULL OR f.branch_id = ANY($3))
		AND ($4 = '' OR ($4 = 'low' AND f.rating <= 3) OR ($4 = 'open' AND f.rating <= 3 AND f.resolved_at IS NULL))
		ORDER BY f.created_at DESC LIMIT 300`, t.RestaurantID, since, branches, filter)
	if err != nil {
		return err
	}
	var n, google, low, open int
	var avg, food, service *float64
	dist := make([]int, 5)
	if err := s.DB.QueryRow(ctx, `SELECT count(*), avg(rating)::float8, avg(food)::float8, avg(service)::float8, count(*) FILTER (WHERE went_to_google),
			count(*) FILTER (WHERE rating <= 3), count(*) FILTER (WHERE rating <= 3 AND resolved_at IS NULL),
			count(*) FILTER (WHERE rating=1), count(*) FILTER (WHERE rating=2), count(*) FILTER (WHERE rating=3), count(*) FILTER (WHERE rating=4), count(*) FILTER (WHERE rating=5)
		FROM feedback WHERE restaurant_id=$1 AND created_at >= $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3))`, t.RestaurantID, since, branches).
		Scan(&n, &avg, &food, &service, &google, &low, &open, &dist[0], &dist[1], &dist[2], &dist[3], &dist[4]); err != nil {
		return err
	}
	var asked int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM orders WHERE restaurant_id=$1 AND billed_at >= $2 AND status <> 'cancelled' AND ($3::uuid[] IS NULL OR branch_id = ANY($3))`,
		t.RestaurantID, since, branches).Scan(&asked); err != nil {
		return err
	}
	settings, err := s.feedbackSettings(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"feedback": list, "settings": settings, "days": days,
		"stats": map[string]any{"count": n, "average": avg, "food": food, "service": service, "google": google, "low": low, "open": open, "distribution": dist, "bills": asked}})
}

func (s *Server) feedbackSettings(ctx context.Context, rid string) (map[string]any, error) {
	enabled := true
	var google *string
	err := s.DB.QueryRow(ctx, `SELECT enabled, google_review_url FROM feedback_settings WHERE restaurant_id=$1`, rid).Scan(&enabled, &google)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	return map[string]any{"enabled": enabled, "googleReviewUrl": google}, nil
}

func (s *Server) putFeedbackSettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		Enabled         bool   `json:"enabled"`
		GoogleReviewURL string `json:"googleReviewUrl"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	link := strings.TrimSpace(b.GoogleReviewURL)
	if link != "" {
		u, err := url.Parse(link)
		if err != nil || u.Scheme != "https" || u.Host == "" || len(link) > 500 || !googleHost(u.Hostname()) {
			return invalid("googleReviewUrl", "Paste the review link from your Google Business Profile. It starts with https://g.page/r/ or https://search.google.com/.")
		}
	}
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO feedback_settings (restaurant_id, enabled, google_review_url) VALUES ($1,$2,$3)
		ON CONFLICT (restaurant_id) DO UPDATE SET enabled=$2, google_review_url=$3, updated_at=now()`, t.RestaurantID, b.Enabled, nullable(link)); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "feedback.settings", map[string]any{"enabled": b.Enabled})
	return ok(w, map[string]any{"ok": true})
}

// googleHost accepts Google's own review and maps addresses, so a guest is never sent anywhere else.
func googleHost(h string) bool {
	h = strings.ToLower(h)
	for _, ok := range []string{"g.page", "search.google.com", "www.google.com", "google.com", "maps.google.com", "maps.app.goo.gl", "goo.gl", "business.google.com"} {
		if h == ok {
			return true
		}
	}
	return strings.HasPrefix(h, "www.google.") || strings.HasPrefix(h, "google.")
}

func (s *Server) resolveFeedback(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct {
		Note string `json:"note"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE feedback SET resolved_at=now(), resolved_by=$3, reply_note=$4 WHERE id::text=$1 AND restaurant_id=$2`,
		r.PathValue("id"), t.RestaurantID, u.ID, nullable(truncate(strings.TrimSpace(b.Note), 500)))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That feedback")
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- waitlist

type waitOut struct {
	ID         string     `json:"id"`
	BranchID   string     `json:"branchId"`
	Token      string     `json:"token"`
	Name       string     `json:"name"`
	Phone      *string    `json:"phone"`
	PartySize  int        `json:"partySize"`
	Note       *string    `json:"note"`
	QuotedMins *int       `json:"quotedMins"`
	Status     string     `json:"status"`
	Source     string     `json:"source"`
	Table      *string    `json:"table"`
	CalledAt   *time.Time `json:"calledAt"`
	DoneAt     *time.Time `json:"doneAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

const waitCols = `w.id, w.branch_id, w.token, w.name, w.phone, w.party_size, w.note, w.quoted_mins, w.status, w.source, t.name, w.called_at, w.done_at, w.created_at`

func scanWait(r pgx.CollectableRow) (waitOut, error) {
	var x waitOut
	return x, r.Scan(&x.ID, &x.BranchID, &x.Token, &x.Name, &x.Phone, &x.PartySize, &x.Note, &x.QuotedMins, &x.Status, &x.Source, &x.Table, &x.CalledAt, &x.DoneAt, &x.CreatedAt)
}

// typicalWait is how long parties of about this size waited to be seated over the last four weeks, in minutes.
func (s *Server) typicalWait(ctx context.Context, branch string) (map[string]int, error) {
	rows, err := s.DB.Query(ctx, `SELECT CASE WHEN party_size <= 2 THEN 'small' WHEN party_size <= 4 THEN 'medium' ELSE 'large' END,
			percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM done_at - created_at) / 60)::int
		FROM waitlist WHERE branch_id=$1 AND status='seated' AND done_at > now() - interval '28 days' AND done_at - created_at < interval '4 hours' GROUP BY 1 HAVING count(*) >= 3`, branch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var k string
		var v int
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

func (s *Server) listWaitlist(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, err := s.branchFor(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	now := localNow(t.Timezone)
	dayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	list, err := queryAll(ctx, s.DB, scanWait, `SELECT `+waitCols+` FROM waitlist w LEFT JOIN tables t ON t.id=w.table_id
		WHERE w.branch_id=$1 AND (w.status IN ('waiting','called') OR w.created_at >= $2) ORDER BY w.created_at`, branch, dayStart)
	if err != nil {
		return err
	}
	typical, err := s.typicalWait(ctx, branch)
	if err != nil {
		return err
	}
	selfJoin := false
	_ = s.DB.QueryRow(ctx, `SELECT self_join FROM waitlist_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&selfJoin)
	tables, err := queryAll(ctx, s.DB, func(r pgx.CollectableRow) (map[string]any, error) {
		var id, name string
		var seats int
		var busy bool
		err := r.Scan(&id, &name, &seats, &busy)
		return map[string]any{"id": id, "name": name, "seats": seats, "busy": busy}, err
	}, `SELECT t.id, t.name, t.seats, EXISTS (SELECT 1 FROM orders o WHERE o.table_id=t.id AND o.status NOT IN ('completed','cancelled')) FROM tables t WHERE t.branch_id=$1 ORDER BY t.sort, t.name`, branch)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"branchId": branch, "list": list, "typical": typical, "selfJoin": selfJoin, "tables": tables,
		"joinUrl": s.Cfg.WebURL + "/r/" + t.Slug + "/wait", "sms": t.Has("sms")})
}

func (s *Server) addToWaitlist(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID   string `json:"branchId"`
		Name       string `json:"name"`
		Phone      string `json:"phone"`
		PartySize  int    `json:"partySize"`
		Note       string `json:"note"`
		QuotedMins *int   `json:"quotedMins"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, err := s.branchFor(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	if err := checkParty(b.Name, b.Phone, b.PartySize); err != nil {
		return err
	}
	if b.QuotedMins != nil && (*b.QuotedMins < 0 || *b.QuotedMins > 300) {
		return invalid("quotedMins", "Quote a wait up to five hours.")
	}
	var id string
	if err := s.DB.QueryRow(ctx, `INSERT INTO waitlist (restaurant_id, branch_id, token, name, phone, party_size, note, quoted_mins, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
		t.RestaurantID, branch, randomToken(12), strings.TrimSpace(b.Name), nullable(normPhone(b.Phone)), b.PartySize, nullable(truncate(strings.TrimSpace(b.Note), 200)), b.QuotedMins, u.ID).Scan(&id); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "waitlist", ID: id})
	return ok(w, map[string]any{"id": id})
}

func checkParty(name, phone string, size int) error {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 60 {
		return invalid("name", "Enter a name to call out.")
	}
	if strings.TrimSpace(phone) != "" && normPhone(phone) == "" {
		return invalid("phone", "That phone number doesn't look right.")
	}
	if size < 1 || size > 50 {
		return invalid("partySize", "Party size is from 1 to 50.")
	}
	return nil
}

func (s *Server) setWaitStatus(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Status  string `json:"status"`
		TableID string `json:"tableId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if !slices.Contains([]string{"waiting", "called", "seated", "left", "cancelled"}, b.Status) {
		return invalid("status", "Choose what happened.")
	}
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT branch_id FROM waitlist WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&branch); err != nil {
		return notFound("That party")
	}
	if !t.CanBranch(branch) {
		return notFound("That party")
	}
	var table *string
	if b.Status == "seated" && b.TableID != "" {
		var id string
		if err := s.DB.QueryRow(ctx, `SELECT id FROM tables WHERE id::text=$1 AND branch_id=$2`, b.TableID, branch).Scan(&id); err != nil {
			return invalid("tableId", "Choose a table at this branch.")
		}
		table = &id
	}
	// Calling again re-sends the message: a new called_at is a new event for the messaging worker.
	if _, err := s.DB.Exec(ctx, `UPDATE waitlist SET status=$2, table_id=coalesce($3, table_id), updated_at=now(),
		called_at = CASE WHEN $2='called' THEN now() ELSE called_at END,
		done_at = CASE WHEN $2 IN ('seated','left','cancelled') THEN now() WHEN $2 = 'waiting' THEN NULL ELSE done_at END
		WHERE id::text=$1`, r.PathValue("id"), b.Status, table); err != nil {
		return err
	}
	if b.Status == "called" {
		_, _ = s.DB.Exec(ctx, `DELETE FROM message_outbox WHERE ref_id::text=$1 AND event='table_ready' AND status IN ('sent','failed')`, r.PathValue("id"))
	}
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "waitlist", ID: r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) putWaitlistSettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		SelfJoin bool `json:"selfJoin"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	_, err := s.DB.Exec(r.Context(), `INSERT INTO waitlist_settings (restaurant_id, self_join) VALUES ($1,$2) ON CONFLICT (restaurant_id) DO UPDATE SET self_join=$2, updated_at=now()`, t.RestaurantID, b.SelfJoin)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// publicWait is a waiting guest's own page: their place in the queue, updated live.
func (s *Server) publicWait(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var x waitOut
	var rname, accent string
	var logo *string
	row := s.DB.QueryRow(ctx, `SELECT `+waitCols+`, re.name, coalesce(os.accent,'#0e7470'), os.logo FROM waitlist w LEFT JOIN tables t ON t.id=w.table_id
		JOIN restaurants re ON re.id=w.restaurant_id LEFT JOIN ordering_settings os ON os.restaurant_id=re.id WHERE w.token=$1`, r.PathValue("token"))
	if err := row.Scan(&x.ID, &x.BranchID, &x.Token, &x.Name, &x.Phone, &x.PartySize, &x.Note, &x.QuotedMins, &x.Status, &x.Source, &x.Table, &x.CalledAt, &x.DoneAt, &x.CreatedAt, &rname, &accent, &logo); err != nil {
		return notFound("That place in the queue")
	}
	var ahead int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM waitlist WHERE branch_id=$1 AND status='waiting' AND created_at < $2`, x.BranchID, x.CreatedAt).Scan(&ahead); err != nil {
		return err
	}
	return ok(w, map[string]any{"name": x.Name, "partySize": x.PartySize, "status": x.Status, "ahead": ahead, "quotedMins": x.QuotedMins, "createdAt": x.CreatedAt, "calledAt": x.CalledAt, "table": x.Table,
		"restaurant": map[string]any{"name": rname, "accent": accent, "logoUrl": mediaURL(logo)}})
}

func (s *Server) publicWaitCancel(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var rid, branch, id string
	if err := s.DB.QueryRow(ctx, `UPDATE waitlist SET status='cancelled', done_at=now(), updated_at=now() WHERE token=$1 AND status IN ('waiting','called') RETURNING restaurant_id, branch_id, id`,
		r.PathValue("token")).Scan(&rid, &branch, &id); err != nil {
		return Err(409, "not_waiting", "You're no longer in the queue.")
	}
	s.notify(ctx, Event{RestaurantID: rid, BranchID: branch, Kind: "waitlist", ID: id})
	return ok(w, map[string]any{"ok": true})
}

// publicJoinInfo tells the door QR page whether guests can add themselves, and at which branches.
func (s *Server) publicJoinInfo(w http.ResponseWriter, r *http.Request) error {
	g, err := s.findPlace(r.Context(), r.PathValue("slug"), "")
	if err != nil {
		return err
	}
	open := false
	if g.has("waitlist") {
		_ = s.DB.QueryRow(r.Context(), `SELECT self_join FROM waitlist_settings WHERE restaurant_id=$1`, g.RestaurantID).Scan(&open)
	}
	branches, err := s.namedList(r.Context(), `SELECT id, name FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, g.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"open": open, "branches": branches,
		"restaurant": map[string]any{"name": g.Name, "accent": g.Settings.Accent, "logoUrl": mediaURL(g.Settings.Logo)}})
}

func (s *Server) publicJoin(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.guestLimit(r, "waitlist", r.PathValue("slug"), 120, 300, 30*time.Minute); err != nil {
		return err
	}
	g, err := s.findPlace(ctx, r.PathValue("slug"), "")
	if err != nil {
		return err
	}
	open := false
	if g.has("waitlist") {
		_ = s.DB.QueryRow(ctx, `SELECT self_join FROM waitlist_settings WHERE restaurant_id=$1`, g.RestaurantID).Scan(&open)
	}
	if !open {
		return Err(409, "closed", "Please ask at the door to join the queue.")
	}
	var b struct {
		BranchID  string `json:"branchId"`
		Name      string `json:"name"`
		Phone     string `json:"phone"`
		PartySize int    `json:"partySize"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := checkParty(b.Name, b.Phone, b.PartySize); err != nil {
		return err
	}
	if normPhone(b.Phone) == "" {
		return invalid("phone", "Enter your phone number so we can find you.")
	}
	var branch string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM branches WHERE restaurant_id=$1 AND ($2 = '' AND is_default OR id::text=$2) LIMIT 1`, g.RestaurantID, b.BranchID).Scan(&branch); err != nil {
		return invalid("branchId", "Choose a branch.")
	}
	// One place per phone number: joining twice returns the same place.
	var token, id string
	err = s.DB.QueryRow(ctx, `SELECT token, id FROM waitlist WHERE branch_id=$1 AND phone=$2 AND status IN ('waiting','called')`, branch, normPhone(b.Phone)).Scan(&token, &id)
	if errors.Is(err, pgx.ErrNoRows) {
		token = randomToken(12)
		err = s.DB.QueryRow(ctx, `INSERT INTO waitlist (restaurant_id, branch_id, token, name, phone, party_size, source) VALUES ($1,$2,$3,$4,$5,$6,'guest') RETURNING id`,
			g.RestaurantID, branch, token, strings.TrimSpace(b.Name), normPhone(b.Phone), b.PartySize).Scan(&id)
	}
	if err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: g.RestaurantID, BranchID: branch, Kind: "waitlist", ID: id})
	return ok(w, map[string]any{"token": token})
}

// ---------------------------------------------------------------- dish suggestions

type pairCache struct {
	mu   sync.Mutex
	at   map[string]time.Time
	data map[string]map[string][]string
}

var pairings = &pairCache{at: map[string]time.Time{}, data: map[string]map[string][]string{}}

// suggestions maps each dish to up to three to offer with it: the restaurant's own picks first, then what
// guests most often ordered together over the last 90 days. Worked out at most every 30 minutes.
func (s *Server) suggestions(ctx context.Context, restaurantID string) (map[string][]string, error) {
	pairings.mu.Lock()
	if at, ok := pairings.at[restaurantID]; ok && time.Since(at) < 30*time.Minute {
		d := pairings.data[restaurantID]
		pairings.mu.Unlock()
		return d, nil
	}
	pairings.mu.Unlock()
	var on = true
	_ = s.DB.QueryRow(ctx, `SELECT upsell FROM ordering_settings WHERE restaurant_id=$1`, restaurantID).Scan(&on)
	out := map[string][]string{}
	if on {
		add := func(a, b string) {
			if a == b || slices.Contains(out[a], b) || len(out[a]) >= 3 {
				return
			}
			out[a] = append(out[a], b)
		}
		rows, err := s.DB.Query(ctx, `SELECT p.item_id, p.pair_id FROM menu_pairings p JOIN menu_items m ON m.id=p.pair_id
			WHERE p.restaurant_id=$1 AND m.is_active AND m.is_available ORDER BY p.item_id, p.sort`, restaurantID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var a, b string
			if err := rows.Scan(&a, &b); err != nil {
				rows.Close()
				return nil, err
			}
			add(a, b)
		}
		rows.Close()
		// Pairs from other categories only: a second curry is not a suggestion, a drink or a dessert is.
		rows, err = s.DB.Query(ctx, `WITH lines AS (
				SELECT DISTINCT oi.order_id, oi.item_id FROM order_items oi JOIN orders o ON o.id=oi.order_id
				WHERE o.restaurant_id=$1 AND o.created_at > now() - interval '90 days' AND o.status <> 'cancelled' AND oi.voided_at IS NULL AND oi.item_id IS NOT NULL)
			SELECT a.item_id, b.item_id, count(*) n FROM lines a JOIN lines b ON a.order_id=b.order_id AND a.item_id <> b.item_id
			JOIN menu_items ma ON ma.id=a.item_id JOIN menu_items mb ON mb.id=b.item_id
			WHERE ma.category_id <> mb.category_id AND mb.is_active AND mb.is_available
			GROUP BY 1, 2 HAVING count(*) >= 3 ORDER BY 1, n DESC`, restaurantID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var a, b string
			var n int
			if err := rows.Scan(&a, &b, &n); err != nil {
				rows.Close()
				return nil, err
			}
			add(a, b)
		}
		rows.Close()
	}
	pairings.mu.Lock()
	pairings.at[restaurantID], pairings.data[restaurantID] = time.Now(), out
	pairings.mu.Unlock()
	return out, nil
}

func forgetSuggestions(restaurantID string) {
	pairings.mu.Lock()
	delete(pairings.at, restaurantID)
	pairings.mu.Unlock()
}

func (s *Server) getPairings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	manual, err := queryAll(ctx, s.DB, func(r pgx.CollectableRow) ([2]string, error) {
		var p [2]string
		return p, r.Scan(&p[0], &p[1])
	}, `SELECT item_id, pair_id FROM menu_pairings WHERE restaurant_id=$1 ORDER BY item_id, sort`, t.RestaurantID)
	if err != nil {
		return err
	}
	picks := map[string][]string{}
	for _, p := range manual {
		picks[p[0]] = append(picks[p[0]], p[1])
	}
	all, err := s.suggestions(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	on := true
	_ = s.DB.QueryRow(ctx, `SELECT upsell FROM ordering_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&on)
	return ok(w, map[string]any{"picks": picks, "suggested": all, "enabled": on})
}

func (s *Server) putPairings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		PairIDs []string `json:"pairIds"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.PairIDs) > 3 {
		return invalid("pairIds", "Pick up to three.")
	}
	item := r.PathValue("id")
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	if err := tx.QueryRow(ctx, `SELECT id FROM menu_items WHERE id::text=$1 AND restaurant_id=$2`, item, t.RestaurantID).Scan(&id); err != nil {
		return notFound("That dish")
	}
	if _, err := tx.Exec(ctx, `DELETE FROM menu_pairings WHERE item_id=$1`, id); err != nil {
		return err
	}
	for i, p := range b.PairIDs {
		tag, err := tx.Exec(ctx, `INSERT INTO menu_pairings (restaurant_id, item_id, pair_id, sort) SELECT $1, $2, m.id, $4 FROM menu_items m
			WHERE m.id::text=$3 AND m.restaurant_id=$1 AND m.id <> $2 ON CONFLICT DO NOTHING`, t.RestaurantID, id, p, i)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return invalid("pairIds", "Pick other dishes from your menu.")
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	forgetSuggestions(t.RestaurantID)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) putUpsell(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE ordering_settings SET upsell=$2, updated_at=now() WHERE restaurant_id=$1`, t.RestaurantID, b.Enabled); err != nil {
		return err
	}
	forgetSuggestions(t.RestaurantID)
	return ok(w, map[string]any{"ok": true})
}

// guestPairings and tenantPairings are the suggestions for a plan that has them, or none.
func (s *Server) guestPairings(ctx context.Context, g *guestPlace) map[string][]string {
	if !g.has("upsell") {
		return map[string][]string{}
	}
	p, err := s.suggestions(ctx, g.RestaurantID)
	if err != nil {
		log.Printf("suggestions: %v", err)
		return map[string][]string{}
	}
	return p
}

func (s *Server) tenantPairings(ctx context.Context, t *Tenant) map[string][]string {
	if !t.Has("upsell") {
		return map[string][]string{}
	}
	p, err := s.suggestions(ctx, t.RestaurantID)
	if err != nil {
		log.Printf("suggestions: %v", err)
		return map[string][]string{}
	}
	return p
}
