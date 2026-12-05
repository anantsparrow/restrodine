package api

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var nonDigit = regexp.MustCompile(`\D`)

// normPhone keeps the digits of a phone number; too short to be a number gives "".
func normPhone(p string) string {
	d := nonDigit.ReplaceAllString(p, "")
	if len(d) < 6 || len(d) > 15 {
		return ""
	}
	return d
}

// linkCustomer finds or creates the restaurant's customer with this phone number.
func linkCustomer(ctx context.Context, q dbtx, restaurantID, name, phone string) (*string, error) {
	p := normPhone(phone)
	if p == "" {
		return nil, nil
	}
	var id string
	err := q.QueryRow(ctx, `INSERT INTO customers (restaurant_id, name, phone) VALUES ($1,$2,$3)
		ON CONFLICT (restaurant_id, phone) WHERE phone IS NOT NULL DO UPDATE SET name = coalesce(customers.name, EXCLUDED.name), updated_at = now()
		RETURNING id`, restaurantID, nullable(strings.TrimSpace(name)), p).Scan(&id)
	if err != nil {
		return nil, err
	}
	return &id, nil
}

// rememberAddress keeps a delivery address on the customer, most recent first.
func rememberAddress(ctx context.Context, q dbtx, customerID *string, address, landmark string) error {
	if customerID == nil || strings.TrimSpace(address) == "" {
		return nil
	}
	tag, err := q.Exec(ctx, `UPDATE customer_addresses SET last_used=now(), landmark=coalesce($3, landmark) WHERE customer_id=$1 AND lower(address)=lower($2)`, *customerID, address, nullable(landmark))
	if err != nil || tag.RowsAffected() > 0 {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO customer_addresses (customer_id, address, landmark) VALUES ($1,$2,$3)`, *customerID, address, nullable(landmark))
	return err
}

type customerOut struct {
	ID          string     `json:"id"`
	Name        *string    `json:"name"`
	Phone       *string    `json:"phone"`
	Email       *string    `json:"email"`
	Birthday    *string    `json:"birthday"`
	Anniversary *string    `json:"anniversary"`
	Notes       *string    `json:"notes"`
	Tags        []string   `json:"tags"`
	MarketingOK bool       `json:"marketingOk"`
	Erased      bool       `json:"erased"`
	Visits      int        `json:"visits"`
	Spent       int64      `json:"spent"`
	Points      int        `json:"points"`
	LastVisit   *time.Time `json:"lastVisit"`
	CreatedAt   time.Time  `json:"createdAt"`
}

const customerCols = `c.id, c.name, c.phone, c.email, c.birthday::text, c.anniversary::text, c.notes, c.tags, c.marketing_ok, c.erased_at IS NOT NULL,
	coalesce(s.visits,0), coalesce(s.spent,0), c.points, s.last_visit, c.created_at`

const customerStats = `LEFT JOIN LATERAL (SELECT count(*) visits, sum(o.paid_amount) spent, max(o.created_at) last_visit
	FROM orders o WHERE o.customer_id=c.id AND o.status <> 'cancelled') s ON true`

func scanCustomer(r pgx.CollectableRow) (customerOut, error) {
	var c customerOut
	err := r.Scan(&c.ID, &c.Name, &c.Phone, &c.Email, &c.Birthday, &c.Anniversary, &c.Notes, &c.Tags, &c.MarketingOK, &c.Erased, &c.Visits, &c.Spent, &c.Points, &c.LastVisit, &c.CreatedAt)
	return c, err
}

var customerSorts = map[string]string{
	"recent": "s.last_visit DESC NULLS LAST", "spent": "s.spent DESC NULLS LAST", "visits": "s.visits DESC NULLS LAST", "name": "lower(c.name) NULLS LAST", "new": "c.created_at DESC",
}

func (s *Server) listCustomers(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	q := r.URL.Query()
	sort := customerSorts[q.Get("sort")]
	if sort == "" {
		sort = customerSorts["recent"]
	}
	search := strings.TrimSpace(q.Get("q"))
	digits := nonDigit.ReplaceAllString(search, "")
	page, _ := strconv.Atoi(q.Get("page"))
	page = max(page, 1)
	const per = 50
	where := `c.restaurant_id=$1 AND c.erased_at IS NULL AND ($2 = '' OR lower(c.name) LIKE '%' || lower($2) || '%' OR ($3 <> '' AND c.phone LIKE '%' || $3 || '%') OR lower(c.email) LIKE '%' || lower($2) || '%')
		AND ($4 = '' OR $4 = ANY(c.tags))`
	rows, err := s.DB.Query(r.Context(), `SELECT `+customerCols+` FROM customers c `+customerStats+` WHERE `+where+` ORDER BY `+sort+`, c.id LIMIT $5 OFFSET $6`,
		t.RestaurantID, search, digits, q.Get("tag"), per+1, (page-1)*per)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, scanCustomer)
	if err != nil {
		return err
	}
	more := len(list) > per
	if more {
		list = list[:per]
	}
	var total int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM customers c WHERE `+where, t.RestaurantID, search, digits, q.Get("tag")).Scan(&total); err != nil {
		return err
	}
	var tags []string
	if err := s.DB.QueryRow(r.Context(), `SELECT coalesce(array_agg(DISTINCT tg ORDER BY tg), '{}') FROM customers, unnest(tags) tg WHERE restaurant_id=$1 AND erased_at IS NULL`, t.RestaurantID).Scan(&tags); err != nil {
		return err
	}
	return ok(w, map[string]any{"customers": list, "total": total, "page": page, "more": more, "tags": tags})
}

// lookupCustomer is the POS's phone search: exact phone first, then names.
func (s *Server) lookupCustomer(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	digits := nonDigit.ReplaceAllString(search, "")
	if len(search) < 2 {
		return ok(w, map[string]any{"customers": []customerOut{}})
	}
	rows, err := s.DB.Query(r.Context(), `SELECT `+customerCols+` FROM customers c `+customerStats+`
		WHERE c.restaurant_id=$1 AND c.erased_at IS NULL AND ((length($3) >= 3 AND c.phone LIKE '%' || $3 || '%') OR lower(c.name) LIKE lower($2) || '%')
		ORDER BY (c.phone = $3) DESC, s.last_visit DESC NULLS LAST LIMIT 8`, t.RestaurantID, search, digits)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, scanCustomer)
	if err != nil {
		return err
	}
	// Saved addresses, for delivery.
	out := make([]map[string]any, 0, len(list))
	for _, c := range list {
		rows, err := s.DB.Query(r.Context(), `SELECT address, landmark FROM customer_addresses WHERE customer_id=$1 ORDER BY last_used DESC LIMIT 3`, c.ID)
		if err != nil {
			return err
		}
		addrs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]any, error) {
			var a string
			var l *string
			err := r.Scan(&a, &l)
			return map[string]any{"address": a, "landmark": l}, err
		})
		if err != nil {
			return err
		}
		out = append(out, map[string]any{"customer": c, "addresses": addrs})
	}
	return ok(w, map[string]any{"customers": out})
}

func (s *Server) getCustomer(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `SELECT `+customerCols+` FROM customers c `+customerStats+` WHERE c.id::text=$1 AND c.restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	c, err := pgx.CollectExactlyOneRow(rows, scanCustomer)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That customer")
	}
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT o.id, o.number, o.type, o.status, o.total, o.payment_status, o.bill_no, o.created_at, b.name,
			(SELECT string_agg(i.quantity || '× ' || i.name, ', ' ORDER BY i.sort) FROM order_items i WHERE i.order_id=o.id AND i.voided_at IS NULL)
		FROM orders o JOIN branches b ON b.id=o.branch_id WHERE o.customer_id=$1 ORDER BY o.created_at DESC LIMIT 100`, c.ID)
	if err != nil {
		return err
	}
	type orderRow struct {
		ID            string    `json:"id"`
		Number        int       `json:"number"`
		Type          string    `json:"type"`
		Status        string    `json:"status"`
		Total         int64     `json:"total"`
		PaymentStatus string    `json:"paymentStatus"`
		BillNo        *string   `json:"billNo"`
		CreatedAt     time.Time `json:"createdAt"`
		Branch        string    `json:"branch"`
		Items         *string   `json:"items"`
	}
	orders, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (orderRow, error) {
		var o orderRow
		return o, r.Scan(&o.ID, &o.Number, &o.Type, &o.Status, &o.Total, &o.PaymentStatus, &o.BillNo, &o.CreatedAt, &o.Branch, &o.Items)
	})
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT id, starts_at, party_size, status FROM reservations WHERE customer_id=$1 ORDER BY starts_at DESC LIMIT 50`, c.ID)
	if err != nil {
		return err
	}
	bookings, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var id, status string
		var at time.Time
		var size int
		err := r.Scan(&id, &at, &size, &status)
		return map[string]any{"id": id, "startsAt": at, "partySize": size, "status": status}, err
	})
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT id, label, address, landmark FROM customer_addresses WHERE customer_id=$1 ORDER BY last_used DESC`, c.ID)
	if err != nil {
		return err
	}
	addrs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var id, label, address string
		var landmark *string
		err := r.Scan(&id, &label, &address, &landmark)
		return map[string]any{"id": id, "label": label, "address": address, "landmark": landmark}, err
	})
	if err != nil {
		return err
	}
	// Favourite dishes, for the staff to suggest.
	rows, err = s.DB.Query(ctx, `SELECT i.name, sum(i.quantity) FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE o.customer_id=$1 AND i.voided_at IS NULL AND o.status <> 'cancelled' GROUP BY i.name ORDER BY 2 DESC LIMIT 5`, c.ID)
	if err != nil {
		return err
	}
	favs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var name string
		var n int
		err := r.Scan(&name, &n)
		return map[string]any{"name": name, "count": n}, err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"customer": c, "orders": orders, "reservations": bookings, "addresses": addrs, "favourites": favs})
}

type customerIn struct {
	Name        string   `json:"name"`
	Phone       string   `json:"phone"`
	Email       string   `json:"email"`
	Birthday    string   `json:"birthday"`
	Anniversary string   `json:"anniversary"`
	Notes       string   `json:"notes"`
	Tags        []string `json:"tags"`
	MarketingOK bool     `json:"marketingOk"`
}

func (in *customerIn) check() error {
	in.Name, in.Email, in.Notes = strings.TrimSpace(in.Name), strings.ToLower(strings.TrimSpace(in.Email)), strings.TrimSpace(in.Notes)
	if in.Name == "" || len(in.Name) > 80 {
		return invalid("name", "Enter a name.")
	}
	if strings.TrimSpace(in.Phone) != "" && normPhone(in.Phone) == "" {
		return invalid("phone", "Enter a phone number with 6 to 15 digits.")
	}
	in.Phone = normPhone(in.Phone)
	if in.Email != "" && (!strings.Contains(in.Email, "@") || len(in.Email) > 120) {
		return invalid("email", "Enter a valid email address.")
	}
	for _, d := range []*string{&in.Birthday, &in.Anniversary} {
		if *d == "" {
			continue
		}
		if _, err := time.Parse("2006-01-02", *d); err != nil {
			return invalid("birthday", "Enter dates as YYYY-MM-DD.")
		}
	}
	clean := []string{}
	seen := map[string]bool{}
	for _, tg := range in.Tags {
		tg = strings.TrimSpace(tg)
		if tg == "" || seen[strings.ToLower(tg)] {
			continue
		}
		if len(tg) > 24 {
			return invalid("tags", "Keep tags under 24 characters.")
		}
		seen[strings.ToLower(tg)] = true
		clean = append(clean, tg)
	}
	if len(clean) > 10 {
		return invalid("tags", "Up to 10 tags.")
	}
	in.Tags = clean
	if len(in.Notes) > 1000 {
		return invalid("notes", "Keep notes under 1000 characters.")
	}
	return nil
}

func dateOrNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (s *Server) saveCustomer(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var in customerIn
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := in.check(); err != nil {
		return err
	}
	id := r.PathValue("id")
	var err error
	if id == "" {
		err = s.DB.QueryRow(ctx, `INSERT INTO customers (restaurant_id, name, phone, email, birthday, anniversary, notes, tags, marketing_ok) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9) RETURNING id`,
			t.RestaurantID, in.Name, nullable(in.Phone), nullable(in.Email), dateOrNil(in.Birthday), dateOrNil(in.Anniversary), nullable(in.Notes), in.Tags, in.MarketingOK).Scan(&id)
	} else {
		var tag interface{ RowsAffected() int64 }
		tag, err = s.DB.Exec(ctx, `UPDATE customers SET name=$3, phone=$4, email=$5, birthday=$6::date, anniversary=$7::date, notes=$8, tags=$9, marketing_ok=$10, updated_at=now()
			WHERE id::text=$1 AND restaurant_id=$2 AND erased_at IS NULL`, id, t.RestaurantID, in.Name, nullable(in.Phone), nullable(in.Email), dateOrNil(in.Birthday), dateOrNil(in.Anniversary), nullable(in.Notes), in.Tags, in.MarketingOK)
		if err == nil && tag.RowsAffected() == 0 {
			return notFound("That customer")
		}
	}
	if isUnique(err) {
		return invalid("phone", "Another customer already has this phone number.")
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "customer.saved", map[string]any{"customerId": id})
	return ok(w, map[string]any{"id": id})
}

// eraseCustomer removes a guest's personal data on request. Their orders stay for the books, without the name or phone.
func (s *Server) eraseCustomer(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE customers SET name=NULL, phone=NULL, email=NULL, birthday=NULL, anniversary=NULL, notes=NULL, tags='{}', marketing_ok=false, erased_at=now()
		WHERE id::text=$1 AND restaurant_id=$2 AND erased_at IS NULL`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That customer")
	}
	for _, q := range []string{
		`DELETE FROM customer_addresses WHERE customer_id::text=$1`,
		`UPDATE orders SET customer_name=NULL, customer_phone=NULL, delivery_address=CASE WHEN delivery_address IS NULL THEN NULL ELSE '(erased)' END, delivery_landmark=NULL WHERE customer_id::text=$1`,
		`UPDATE reservations SET name='(erased)', phone='', email=NULL, notes=NULL WHERE customer_id::text=$1`,
	} {
		if _, err := tx.Exec(ctx, q, r.PathValue("id")); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "customer.erased", map[string]any{"customerId": r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) exportCustomers(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	rows, err := s.DB.Query(r.Context(), `SELECT `+customerCols+` FROM customers c `+customerStats+` WHERE c.restaurant_id=$1 AND c.erased_at IS NULL ORDER BY lower(c.name)`, t.RestaurantID)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, scanCustomer)
	if err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "customers.exported", map[string]any{"count": len(list)})
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="customers-%s.csv"`, localNow(t.Timezone).Format("2006-01-02")))
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"Name", "Phone", "Email", "Birthday", "Anniversary", "Tags", "Marketing OK", "Visits", "Spent", "Last visit", "Notes"})
	str := func(p *string) string {
		if p == nil {
			return ""
		}
		// A leading = + - @ would run as a formula in a spreadsheet.
		if v := *p; v != "" && strings.ContainsRune("=+-@", rune(v[0])) {
			return "'" + v
		}
		return *p
	}
	for _, c := range list {
		last := ""
		if c.LastVisit != nil {
			last = c.LastVisit.In(localNow(t.Timezone).Location()).Format("2006-01-02")
		}
		_ = cw.Write([]string{str(c.Name), str(c.Phone), str(c.Email), str(c.Birthday), str(c.Anniversary), strings.Join(c.Tags, "; "), strconv.FormatBool(c.MarketingOK),
			strconv.Itoa(c.Visits), fmt.Sprintf("%.2f", float64(c.Spent)/100), last, str(c.Notes)})
	}
	cw.Flush()
	return cw.Error()
}
