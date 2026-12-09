package api

import (
	"context"
	"crypto/rand"
	"encoding/csv"
	"errors"
	"math/big"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Standee codes are QR codes printed in bulk before anyone knows which restaurant they're for. The printed
// link is WebURL/q/CODE; scanning it sends the guest to whatever restaurant (or table) the code is linked to.

// codeAlphabet leaves out look-alikes (0/O, 1/I/L, U/V) so a code read aloud or typed from the sticker works.
const codeAlphabet = "23456789ABCDEFGHJKMNPQRSTWXYZ"
const codeLen = 7

var codeRe = regexp.MustCompile(`^[` + codeAlphabet + `]{7}$`)

func newCode() string {
	b := make([]byte, codeLen)
	max := big.NewInt(int64(len(codeAlphabet)))
	for i := range b {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			panic(err)
		}
		b[i] = codeAlphabet[n.Int64()]
	}
	return string(b)
}

// normCode reads a code as typed or scanned: case and spaces don't matter.
func normCode(v string) string {
	return strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(v), " ", ""))
}

func (s *Server) codeLink(code string) string { return s.Cfg.WebURL + "/q/" + code }

// ---------------------------------------------------------------- public: a guest scans a standee

// publicStandee says where a scanned code goes. Each scan is counted once per phone per code per 30 minutes.
func (s *Server) publicStandee(w http.ResponseWriter, r *http.Request) error {
	code := normCode(r.PathValue("code"))
	if !codeRe.MatchString(code) {
		return ok(w, map[string]any{"status": "unknown", "code": code})
	}
	ctx := r.Context()
	var rid, slug, name, tableToken, domain *string
	var disabled *time.Time
	var purpose string
	err := s.DB.QueryRow(ctx, `
		SELECT q.disabled_at, q.purpose, re.id::text, re.slug, re.name, t.qr_token,
		       (SELECT d.hostname FROM custom_domains d WHERE d.restaurant_id=re.id AND d.verified_at IS NOT NULL LIMIT 1)
		FROM qr_codes q LEFT JOIN restaurants re ON re.id=q.restaurant_id LEFT JOIN tables t ON t.id=q.table_id AND t.restaurant_id=q.restaurant_id
		WHERE q.code=$1`, code).Scan(&disabled, &purpose, &rid, &slug, &name, &tableToken, &domain)
	if errors.Is(err, pgx.ErrNoRows) {
		return ok(w, map[string]any{"status": "unknown", "code": code})
	}
	if err != nil {
		return err
	}
	switch {
	case disabled != nil:
		return ok(w, map[string]any{"status": "disabled", "code": code})
	case rid == nil:
		return ok(w, map[string]any{"status": "unlinked", "code": code})
	}
	if s.allow("scan:"+clientIP(r)+":"+code, 1, 30*time.Minute) {
		// A missed count never blocks the guest.
		_, _ = s.DB.Exec(ctx, `UPDATE qr_codes SET scans=scans+1, last_scan_at=now() WHERE code=$1`, code)
		_, _ = s.DB.Exec(ctx, `INSERT INTO qr_scan_days (code, day, n) VALUES ($1, current_date, 1) ON CONFLICT (code, day) DO UPDATE SET n=qr_scan_days.n+1`, code)
	}
	// path is where on the restaurant's guest site the code lands: the menu, the waitlist or the booking page.
	path := map[string]string{"wait": "/wait", "book": "/book"}[purpose]
	return ok(w, map[string]any{"status": "linked", "code": code, "slug": slug, "name": name, "tableToken": tableToken, "domain": domain, "path": path})
}

// ---------------------------------------------------------------- the platform's sales staff

// requireSales lets in sales staff and platform admins.
func (s *Server) requireSales(fn handler) handler {
	return s.requireUser(func(w http.ResponseWriter, r *http.Request) error {
		u := userOf(r)
		if !u.IsSales && !u.IsSuperadmin {
			return Err(403, "forbidden", "This page is for Restrodine's sales team.")
		}
		if u.IsSuperadmin && s.adminNeeds2FA() && !u.TwoFactor {
			return Err(403, "two_factor_required", "Turn on two-step sign-in to use the admin panel.")
		}
		return fn(w, r)
	})
}

type standeeCode struct {
	Code           string     `json:"code"`
	Link           string     `json:"link"`
	BatchID        *string    `json:"batchId"`
	BatchName      *string    `json:"batchName"`
	Own            bool       `json:"own"`
	AssignedTo     *string    `json:"assignedTo"`
	AssignedName   *string    `json:"assignedName"`
	RestaurantID   *string    `json:"restaurantId"`
	RestaurantName *string    `json:"restaurantName"`
	RestaurantSlug *string    `json:"restaurantSlug"`
	TableID        *string    `json:"tableId"`
	TableName      *string    `json:"tableName"`
	LinkedBy       *string    `json:"linkedBy"`
	LinkedByName   *string    `json:"linkedByName"`
	LinkedAt       *time.Time `json:"linkedAt"`
	DisabledAt     *time.Time `json:"disabledAt"`
	Scans          int64      `json:"scans"`
	LastScanAt     *time.Time `json:"lastScanAt"`
}

const standeeSelect = `SELECT q.code, b.id, b.name, q.own, b.assigned_to, au.name, q.restaurant_id, re.name, re.slug, q.table_id, t.name,
	q.linked_by, lu.name, q.linked_at, q.disabled_at, q.scans, q.last_scan_at
	FROM qr_codes q LEFT JOIN qr_batches b ON b.id=q.batch_id
	LEFT JOIN users au ON au.id=b.assigned_to LEFT JOIN users lu ON lu.id=q.linked_by
	LEFT JOIN restaurants re ON re.id=q.restaurant_id LEFT JOIN tables t ON t.id=q.table_id `

func (s *Server) scanStandees(rows pgx.Rows) ([]standeeCode, error) {
	defer rows.Close()
	out := []standeeCode{}
	for rows.Next() {
		var c standeeCode
		if err := rows.Scan(&c.Code, &c.BatchID, &c.BatchName, &c.Own, &c.AssignedTo, &c.AssignedName, &c.RestaurantID, &c.RestaurantName, &c.RestaurantSlug,
			&c.TableID, &c.TableName, &c.LinkedBy, &c.LinkedByName, &c.LinkedAt, &c.DisabledAt, &c.Scans, &c.LastScanAt); err != nil {
			return nil, err
		}
		c.Link = s.codeLink(c.Code)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Server) findStandee(ctx context.Context, code string) (*standeeCode, error) {
	code = normCode(code)
	if !codeRe.MatchString(code) {
		return nil, Err(404, "not_found", "That isn't a standee code. Codes are 7 letters and numbers, printed under the QR.")
	}
	rows, err := s.DB.Query(ctx, standeeSelect+`WHERE q.code=$1`, code)
	if err != nil {
		return nil, err
	}
	list, err := s.scanStandees(rows)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, Err(404, "not_found", "No standee has the code "+code+". Check the letters under the QR.")
	}
	return &list[0], nil
}

// salesMe is the salesperson's home: their batches and the restaurants they set up recently.
func (s *Server) salesMe(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	u := userOf(r)
	var assigned, linkedFree, mine, mineMonth int
	_ = s.DB.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE q.restaurant_id IS NULL AND q.disabled_at IS NULL)
		FROM qr_codes q JOIN qr_batches b ON b.id=q.batch_id WHERE b.assigned_to=$1`, u.ID).Scan(&assigned, &linkedFree)
	_ = s.DB.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE linked_at >= date_trunc('month', now())) FROM qr_codes WHERE linked_by=$1`, u.ID).Scan(&mine, &mineMonth)
	rows, err := s.DB.Query(ctx, standeeSelect+`WHERE q.linked_by=$1 ORDER BY q.linked_at DESC LIMIT 30`, u.ID)
	if err != nil {
		return err
	}
	recent, err := s.scanStandees(rows)
	if err != nil {
		return err
	}
	// What to collect for a new Digital menu restaurant, tax included, so the salesperson quotes the right amount.
	var collect map[string]any
	if p, err := scanPlan(s.DB.QueryRow(ctx, `SELECT `+planCols+` FROM plans WHERE slug='digital-menu' AND archived_at IS NULL`)); err == nil && p.PriceYearly != nil {
		st, _ := s.loadSettings(ctx)
		bp := s.gstRateBP(st.DefaultCountry)
		tax := (*p.PriceYearly*int64(bp) + 5000) / 10000
		collect = map[string]any{"price": *p.PriceYearly, "tax": tax, "total": *p.PriceYearly + tax, "currency": p.Currency, "taxRateBp": bp}
	}
	return ok(w, map[string]any{"assigned": assigned, "unused": linkedFree, "linked": mine, "linkedThisMonth": mineMonth, "recent": recent, "collect": collect})
}

func (s *Server) salesGetCode(w http.ResponseWriter, r *http.Request) error {
	c, err := s.findStandee(r.Context(), r.PathValue("code"))
	if err != nil {
		return err
	}
	return ok(w, c)
}

// salesRestaurants finds restaurants to link a standee to, by name, slug or owner email.
func (s *Server) salesRestaurants(w http.ResponseWriter, r *http.Request) error {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(q)) < 2 {
		return ok(w, map[string]any{"restaurants": []any{}})
	}
	like := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(strings.ToLower(q)) + "%"
	rows, err := s.DB.Query(r.Context(), `
		SELECT re.id, re.name, re.slug, p.name, re.status, re.phone,
		       (SELECT count(*) FROM qr_codes q WHERE q.restaurant_id=re.id)
		FROM restaurants re JOIN plans p ON p.id=re.plan_id JOIN users u ON u.id=re.owner_id
		WHERE lower(re.name) LIKE $1 OR re.slug LIKE $1 OR lower(u.email) LIKE $1
		ORDER BY re.created_at DESC LIMIT 15`, like)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, slug, plan, status string
		var phone *string
		var standees int
		if err := rows.Scan(&id, &name, &slug, &plan, &status, &phone, &standees); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "slug": slug, "plan": plan, "status": status, "phone": phone, "standees": standees})
	}
	return ok(w, map[string]any{"restaurants": out})
}

func (s *Server) salesTables(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT t.id, t.name, coalesce(a.name, '') FROM tables t LEFT JOIN areas a ON a.id=t.area_id
		WHERE t.restaurant_id::text=$1 AND t.is_active ORDER BY a.sort NULLS FIRST, t.sort, t.name`, r.PathValue("id"))
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, area string
		if err := rows.Scan(&id, &name, &area); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "area": area})
	}
	return ok(w, map[string]any{"tables": out})
}

// linkStandee points a code at a restaurant (and optionally one of its tables). Sales staff may link only
// unused codes, and only from a batch that is theirs or nobody's; an admin may relink anything.
func (s *Server) linkStandee(ctx context.Context, u *User, ip, code, restaurantID, tableID string) (*standeeCode, error) {
	c, err := s.findStandee(ctx, code)
	if err != nil {
		return nil, err
	}
	if c.DisabledAt != nil {
		return nil, Err(409, "disabled", "This standee was switched off as lost or damaged. Use another one.")
	}
	if c.Own {
		return nil, Err(409, "own_code", "This is "+deref(c.RestaurantName)+"'s own QR code from Print studio. It can't be moved.")
	}
	if !u.IsSuperadmin {
		if c.RestaurantID != nil {
			return nil, Err(409, "already_linked", "This standee is already linked to "+deref(c.RestaurantName)+". Ask an admin to move it.")
		}
		if c.AssignedTo != nil && *c.AssignedTo != u.ID {
			return nil, Err(403, "not_your_batch", "This standee is from "+deref(c.AssignedName)+"'s batch. Ask an admin to move it to you.")
		}
	}
	var name string
	if err := s.DB.QueryRow(ctx, `SELECT name FROM restaurants WHERE id::text=$1`, restaurantID).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, invalid("restaurantId", "Choose a restaurant.")
		}
		return nil, err
	}
	var table *string
	if tableID != "" {
		var ok bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM tables WHERE id::text=$1 AND restaurant_id::text=$2)`, tableID, restaurantID).Scan(&ok); err != nil {
			return nil, err
		}
		if !ok {
			return nil, invalid("tableId", "That table isn't in this restaurant.")
		}
		table = &tableID
	}
	// The WHERE repeats the checks above so two people linking the same code at once can't both win.
	tag, err := s.DB.Exec(ctx, `UPDATE qr_codes SET restaurant_id=$2::uuid, table_id=$3::uuid, linked_by=$4, linked_at=now()
		WHERE code=$1 AND disabled_at IS NULL AND ($5 OR restaurant_id IS NULL)`, c.Code, restaurantID, table, u.ID, u.IsSuperadmin)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, Err(409, "already_linked", "Someone linked this standee a moment ago. Refresh and check.")
	}
	s.audit(ctx, &restaurantID, &u.ID, ip, "standee.linked", map[string]any{"code": c.Code, "tableId": table, "from": c.RestaurantID})
	return s.findStandee(ctx, c.Code)
}

func (s *Server) salesLink(w http.ResponseWriter, r *http.Request) error {
	var b struct {
		RestaurantID string `json:"restaurantId"`
		TableID      string `json:"tableId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	c, err := s.linkStandee(r.Context(), userOf(r), clientIP(r), r.PathValue("code"), b.RestaurantID, b.TableID)
	if err != nil {
		return err
	}
	return ok(w, c)
}

// salesUnlink undoes a salesperson's own mistake: a code they linked in the last 24 hours. Older links,
// and anyone else's, are an admin's to change.
func (s *Server) salesUnlink(w http.ResponseWriter, r *http.Request) error {
	u := userOf(r)
	c, err := s.findStandee(r.Context(), r.PathValue("code"))
	if err != nil {
		return err
	}
	if c.RestaurantID == nil {
		return ok(w, c)
	}
	if !u.IsSuperadmin && (c.LinkedBy == nil || *c.LinkedBy != u.ID || c.LinkedAt == nil || time.Since(*c.LinkedAt) > 24*time.Hour) {
		return Err(403, "forbidden", "Only the person who linked it can undo it, within a day. Ask an admin.")
	}
	return s.unlinkStandee(w, r, c)
}

func (s *Server) unlinkStandee(w http.ResponseWriter, r *http.Request, c *standeeCode) error {
	if _, err := s.DB.Exec(r.Context(), `UPDATE qr_codes SET restaurant_id=NULL, table_id=NULL, linked_by=NULL, linked_at=NULL WHERE code=$1`, c.Code); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), c.RestaurantID, &u.ID, clientIP(r), "standee.unlinked", map[string]any{"code": c.Code})
	c, err := s.findStandee(r.Context(), c.Code)
	if err != nil {
		return err
	}
	return ok(w, c)
}

// salesCreateRestaurant signs up a restaurant on the Digital menu plan at its table. If the salesperson took
// the money there and then, it's recorded as a payment and the year starts today; if not, the restaurant has
// 14 days to pay before the usual grace period starts.
func (s *Server) salesCreateRestaurant(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	u := userOf(r)
	var b struct {
		RestaurantName string `json:"restaurantName"`
		OwnerName      string `json:"ownerName"`
		Email          string `json:"email"`
		Phone          string `json:"phone"`
		Collected      string `json:"collected"` // "", "cash" or "upi"
		Reference      string `json:"reference"`
		SendEmail      bool   `json:"sendEmail"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("sales-create:"+u.ID, 40, 24*time.Hour); err != nil {
		return err
	}
	rname, err := requireName("restaurantName", b.RestaurantName, 80)
	if err != nil {
		return err
	}
	oname, err := requireName("ownerName", b.OwnerName, 80)
	if err != nil {
		return err
	}
	email, err := normalizeEmail("email", b.Email)
	if err != nil {
		return err
	}
	phone := strings.TrimSpace(b.Phone)
	if phone == "" || len(phone) > 30 {
		return invalid("phone", "Enter the owner's phone number.")
	}
	if b.Collected != "" && b.Collected != "cash" && b.Collected != "upi" {
		return invalid("collected", "Choose cash or UPI.")
	}
	if b.Collected == "upi" && strings.TrimSpace(b.Reference) == "" {
		return invalid("reference", "Enter the UPI reference number from the payment.")
	}
	var p *Plan
	p, err = scanPlan(s.DB.QueryRow(ctx, `SELECT `+planCols+` FROM plans WHERE slug='digital-menu' AND archived_at IS NULL`))
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(503, "no_plan", "The Digital menu plan isn't set up. Ask an admin.")
	}
	if err != nil {
		return err
	}
	until := time.Now().Add(14 * 24 * time.Hour)
	if b.Collected != "" {
		until = time.Now() // the payment below starts the year from today
	}
	res, err := s.createManagedRestaurant(ctx, managedRestaurant{Name: rname, OwnerName: oname, Email: email, Phone: phone, Plan: p, PaidUntil: until, SendEmail: b.SendEmail},
		u.ID, clientIP(r), "sales.restaurant_created")
	if err != nil {
		return err
	}
	if b.Collected != "" && p.PriceYearly != nil {
		tax, err := s.taxOn(ctx, res.ID, *p.PriceYearly)
		if err != nil {
			return err
		}
		note := truncate("Collected by "+u.Name+" in "+map[string]string{"cash": "cash", "upi": "UPI"}[b.Collected]+refNote(b.Reference), 300)
		var paymentID string
		if err := s.DB.QueryRow(ctx, insertPaymentSQL, paymentArgs(res.ID, p.ID, "yearly", p.Currency, "manual", u.ID, &note, tax)...).Scan(&paymentID); err != nil {
			return err
		}
		if err := s.settle(ctx, paymentID, "manual"); err != nil {
			return err
		}
		s.audit(ctx, &res.ID, &u.ID, clientIP(r), "sales.payment_collected", map[string]any{"paymentId": paymentID, "method": b.Collected, "amount": tax.Total()})
	}
	return ok(w, res)
}

func refNote(ref string) string {
	if ref = strings.TrimSpace(ref); ref != "" {
		return ", ref " + ref
	}
	return ""
}

// ---------------------------------------------------------------- admin: batches, codes and the sales team

func (s *Server) adminListBatches(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `
		SELECT b.id, b.name, b.size, b.note, b.assigned_to, au.name, b.created_at,
		       count(q.code) FILTER (WHERE q.restaurant_id IS NOT NULL), count(q.code) FILTER (WHERE q.disabled_at IS NOT NULL), coalesce(sum(q.scans), 0)
		FROM qr_batches b LEFT JOIN users au ON au.id=b.assigned_to LEFT JOIN qr_codes q ON q.batch_id=b.id
		GROUP BY b.id, au.name ORDER BY b.created_at DESC`)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, note string
		var size, linked, disabled int
		var scans int64
		var assigned, assignedName *string
		var at time.Time
		if err := rows.Scan(&id, &name, &size, &note, &assigned, &assignedName, &at, &linked, &disabled, &scans); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "size": size, "note": note, "assignedTo": assigned, "assignedName": assignedName, "createdAt": at, "linked": linked, "disabled": disabled, "scans": scans})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	team, err := s.salesTeam(r.Context())
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"batches": out, "team": team, "linkBase": s.Cfg.WebURL + "/q/"})
}

func (s *Server) adminCreateBatch(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		Name       string  `json:"name"`
		Size       int     `json:"size"`
		Note       string  `json:"note"`
		AssignedTo *string `json:"assignedTo"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	if b.Size < 1 || b.Size > 5000 {
		return invalid("size", "Make between 1 and 5,000 codes at a time.")
	}
	assigned, err := s.checkSalesUser(ctx, b.AssignedTo)
	if err != nil {
		return err
	}
	u := userOf(r)
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	if err := tx.QueryRow(ctx, `INSERT INTO qr_batches (name, size, note, assigned_to, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
		name, b.Size, truncate(strings.TrimSpace(b.Note), 300), assigned, u.ID).Scan(&id); err != nil {
		return err
	}
	// Random codes; a clash with an existing code is skipped and drawn again.
	made := 0
	for tries := 0; made < b.Size; tries++ {
		if tries > b.Size*3+50 {
			return Err(500, "codes_exhausted", "Couldn't draw enough unique codes. Try again.")
		}
		tag, err := tx.Exec(ctx, `INSERT INTO qr_codes (code, batch_id) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING`, newCode(), id)
		if err != nil {
			return err
		}
		made += int(tag.RowsAffected())
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, nil, &u.ID, clientIP(r), "admin.standee_batch_created", map[string]any{"batchId": id, "size": b.Size})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) adminUpdateBatch(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		Name       string  `json:"name"`
		Note       string  `json:"note"`
		AssignedTo *string `json:"assignedTo"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	assigned, err := s.checkSalesUser(ctx, b.AssignedTo)
	if err != nil {
		return err
	}
	tag, err := s.DB.Exec(ctx, `UPDATE qr_batches SET name=$2, note=$3, assigned_to=$4 WHERE id::text=$1`, r.PathValue("id"), name, truncate(strings.TrimSpace(b.Note), 300), assigned)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That batch")
	}
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "admin.standee_batch_updated", map[string]any{"batchId": r.PathValue("id"), "assignedTo": assigned})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) checkSalesUser(ctx context.Context, id *string) (*string, error) {
	if id == nil || *id == "" {
		return nil, nil
	}
	var ok bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id::text=$1 AND (is_sales OR is_superadmin) AND disabled_at IS NULL)`, *id).Scan(&ok); err != nil {
		return nil, err
	}
	if !ok {
		return nil, invalid("assignedTo", "Choose someone on the sales team.")
	}
	return id, nil
}

// adminBatchCodes lists a batch's codes, as JSON for the print sheet or as CSV for a print shop.
func (s *Server) adminBatchCodes(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), standeeSelect+`WHERE q.batch_id::text=$1 ORDER BY q.created_at, q.code`, r.PathValue("id"))
	if err != nil {
		return err
	}
	list, err := s.scanStandees(rows)
	if err != nil {
		return err
	}
	if r.URL.Query().Get("format") == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="restrodine-standees-`+r.PathValue("id")[:8]+`.csv"`)
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{"number", "code", "link"})
		for i, c := range list {
			_ = cw.Write([]string{strconv.Itoa(i + 1), c.Code, c.Link})
		}
		cw.Flush()
		return cw.Error()
	}
	var name string
	_ = s.DB.QueryRow(r.Context(), `SELECT name FROM qr_batches WHERE id::text=$1`, r.PathValue("id")).Scan(&name)
	if name == "" {
		return notFound("That batch")
	}
	return ok(w, map[string]any{"name": name, "codes": list})
}

func (s *Server) adminFindCode(w http.ResponseWriter, r *http.Request) error {
	c, err := s.findStandee(r.Context(), r.PathValue("code"))
	if err != nil {
		return err
	}
	var days []map[string]any
	rows, err := s.DB.Query(r.Context(), `SELECT day, n FROM qr_scan_days WHERE code=$1 AND day > current_date - 30 ORDER BY day`, c.Code)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var d time.Time
		var n int
		if err := rows.Scan(&d, &n); err != nil {
			return err
		}
		days = append(days, map[string]any{"day": d.Format("2006-01-02"), "n": n})
	}
	return ok(w, map[string]any{"code": c, "days": days})
}

func (s *Server) adminLinkCode(w http.ResponseWriter, r *http.Request) error {
	return s.salesLink(w, r) // linkStandee lets an admin relink anything
}

func (s *Server) adminUnlinkCode(w http.ResponseWriter, r *http.Request) error {
	c, err := s.findStandee(r.Context(), r.PathValue("code"))
	if err != nil {
		return err
	}
	return s.unlinkStandee(w, r, c)
}

// adminDisableCode switches a lost or damaged standee off (or back on).
func (s *Server) adminDisableCode(w http.ResponseWriter, r *http.Request) error {
	var b struct {
		Disabled bool `json:"disabled"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	c, err := s.findStandee(r.Context(), r.PathValue("code"))
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE qr_codes SET disabled_at=CASE WHEN $2 THEN coalesce(disabled_at, now()) END WHERE code=$1`, c.Code, b.Disabled); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), c.RestaurantID, &u.ID, clientIP(r), "standee.disabled", map[string]any{"code": c.Code, "disabled": b.Disabled})
	c, err = s.findStandee(r.Context(), c.Code)
	if err != nil {
		return err
	}
	return ok(w, c)
}

func (s *Server) salesTeam(ctx context.Context) ([]map[string]any, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT u.id, u.name, u.email, u.is_superadmin, u.disabled_at IS NOT NULL, u.last_login_at,
		       (SELECT count(*) FROM qr_codes q WHERE q.linked_by=u.id),
		       (SELECT count(*) FROM qr_codes q WHERE q.linked_by=u.id AND q.linked_at >= date_trunc('month', now())),
		       (SELECT count(*) FROM audit_log a WHERE a.user_id=u.id AND a.action='sales.restaurant_created')
		FROM users u WHERE u.is_sales ORDER BY u.disabled_at NULLS FIRST, u.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, email string
		var admin, disabled bool
		var last *time.Time
		var linked, month, created int
		if err := rows.Scan(&id, &name, &email, &admin, &disabled, &last, &linked, &month, &created); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "name": name, "email": email, "disabled": disabled, "lastLoginAt": last,
			"linked": linked, "linkedThisMonth": month, "restaurantsCreated": created})
	}
	return out, rows.Err()
}

// adminAddSales adds someone to the sales team. A new person gets a set-password link (shown, and emailed if
// asked); someone who already has a login just gains sales access.
func (s *Server) adminAddSales(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		Name      string `json:"name"`
		Email     string `json:"email"`
		SendEmail bool   `json:"sendEmail"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 80)
	if err != nil {
		return err
	}
	email, err := normalizeEmail("email", b.Email)
	if err != nil {
		return err
	}
	var id string
	link := ""
	err = s.DB.QueryRow(ctx, `UPDATE users SET is_sales=true WHERE email=$1 AND disabled_at IS NULL RETURNING id`, email).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		hash, herr := hashPassword(randomToken(24))
		if herr != nil {
			return herr
		}
		if err := s.DB.QueryRow(ctx, `INSERT INTO users (email, name, password_hash, email_verified_at, is_sales) VALUES ($1,$2,$3, now(), true) ON CONFLICT (email) DO NOTHING RETURNING id`, email, name, hash).Scan(&id); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return invalid("email", "This email belongs to a disabled account.")
			}
			return err
		}
		token := randomToken(32)
		if _, err := s.DB.Exec(ctx, `INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '7 days')`, sha256hex(token), id); err != nil {
			return err
		}
		link = s.Cfg.WebURL + "/reset?welcome=1&token=" + token
	} else if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "admin.sales_added", map[string]any{"userId": id, "email": email})
	emailed := false
	if b.SendEmail {
		body := "Hi " + name + ",\n\nYou're on the Restrodine sales team.\n\n"
		if link != "" {
			body += "Choose your password with this link (it works for 7 days):\n" + link + "\n\n"
		}
		body += "Then open " + s.Cfg.WebURL + "/sales on your phone to set up standees.\n"
		emailed = s.Mail.Send(email, "Your Restrodine sales login", body) == nil
	}
	return ok(w, map[string]any{"id": id, "setPasswordLink": link, "emailed": emailed})
}

// adminRemoveSales takes sales access away. Codes they linked stay linked; batches assigned to them go back
// to the shared pool so someone else can use them.
func (s *Server) adminRemoveSales(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	tag, err := s.DB.Exec(ctx, `UPDATE users SET is_sales=false WHERE id::text=$1 AND is_sales`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That salesperson")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE qr_batches SET assigned_to=NULL WHERE assigned_to::text=$1`, id); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "admin.sales_removed", map[string]any{"userId": id})
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- the restaurant: its own standees

func (s *Server) restaurantStandees(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `
		SELECT q.code, t.name, q.purpose, q.own, q.scans, q.disabled_at IS NOT NULL,
		       coalesce((SELECT sum(n) FROM qr_scan_days d WHERE d.code=q.code AND d.day >= date_trunc('month', now())::date), 0)
		FROM qr_codes q LEFT JOIN tables t ON t.id=q.table_id WHERE q.restaurant_id=$1 AND q.disabled_at IS NULL ORDER BY q.own, t.name NULLS FIRST, q.linked_at`, t.RestaurantID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	var month int64
	for rows.Next() {
		var code, purpose string
		var table *string
		var scans, m int64
		var own, disabled bool
		if err := rows.Scan(&code, &table, &purpose, &own, &scans, &disabled, &m); err != nil {
			return err
		}
		month += m
		out = append(out, map[string]any{"code": code, "table": table, "purpose": purpose, "own": own, "scans": scans, "thisMonth": m, "disabled": disabled})
	}
	return ok(w, map[string]any{"standees": out, "scansThisMonth": month})
}

// qrLinks gives the restaurant the permanent /q/ links to print: its menu, every active table, the waitlist
// door and the booking page. Codes are made the first time they're asked for and then never change, so
// printed QR codes keep working whatever happens to the restaurant's address, domain or name.
func (s *Server) qrLinks(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	u := userOf(r)
	ensure := func(purpose string, tableID *string) (string, error) {
		code, err := s.ownCode(ctx, t.RestaurantID, u.ID, purpose, tableID)
		return s.codeLink(code), err
	}
	out := map[string]any{}
	var err error
	if out["menu"], err = ensure("menu", nil); err != nil {
		return err
	}
	if t.Has("waitlist") {
		if out["wait"], err = ensure("wait", nil); err != nil {
			return err
		}
	}
	if t.Has("reservations") {
		if out["book"], err = ensure("book", nil); err != nil {
			return err
		}
	}
	tables := map[string]string{}
	if t.HasAny("tables|qr_ordering") {
		rows, err := s.DB.Query(ctx, `SELECT id::text FROM tables WHERE restaurant_id=$1 AND is_active AND ($2::text[] IS NULL OR branch_id::text = ANY($2))`, t.RestaurantID, t.BranchIDs)
		if err != nil {
			return err
		}
		ids := []string{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		rows.Close()
		for _, id := range ids {
			id := id
			if tables[id], err = ensure("table", &id); err != nil {
				return err
			}
		}
	}
	out["tables"] = tables
	return ok(w, out)
}

// ownCode finds or makes the restaurant's own permanent code for a purpose (and table).
func (s *Server) ownCode(ctx context.Context, restaurantID, userID, purpose string, tableID *string) (string, error) {
	find := func() (string, error) {
		var code string
		err := s.DB.QueryRow(ctx, `SELECT code FROM qr_codes WHERE own AND disabled_at IS NULL AND restaurant_id=$1 AND purpose=$2 AND table_id IS NOT DISTINCT FROM $3::uuid`,
			restaurantID, purpose, tableID).Scan(&code)
		return code, err
	}
	for i := 0; i < 5; i++ {
		code, err := find()
		if err == nil {
			return code, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		// ON CONFLICT covers a clash on the code, and two requests at once (the unique own index).
		if _, err := s.DB.Exec(ctx, `INSERT INTO qr_codes (code, own, purpose, restaurant_id, table_id, linked_by, linked_at) VALUES ($1, true, $2, $3, $4::uuid, $5, now()) ON CONFLICT DO NOTHING`,
			newCode(), purpose, restaurantID, tableID, userID); err != nil {
			return "", err
		}
	}
	return "", Err(500, "codes_exhausted", "Couldn't make a QR code. Try again.")
}
