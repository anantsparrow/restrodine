package api

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- cash register

type movementOut struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Amount    int64     `json:"amount"`
	Reason    string    `json:"reason"`
	By        *string   `json:"by"`
	CreatedAt time.Time `json:"createdAt"`
}

type methodTotal struct {
	Method   string `json:"method"`
	Payments int64  `json:"payments"`
	Refunds  int64  `json:"refunds"` // negative
	Count    int    `json:"count"`
}

type zReport struct {
	ID           string        `json:"id"`
	Number       int           `json:"number"`
	BranchID     string        `json:"branchId"`
	Branch       string        `json:"branch"`
	OpenedBy     *string       `json:"openedBy"`
	OpenedAt     time.Time     `json:"openedAt"`
	ClosedBy     *string       `json:"closedBy"`
	Terminal     *string       `json:"terminal"`
	ClosedAt     *time.Time    `json:"closedAt"`
	OpeningFloat int64         `json:"openingFloat"`
	CashIn       int64         `json:"cashIn"`
	CashOut      int64         `json:"cashOut"`
	CashSales    int64         `json:"cashSales"`
	CashRefunds  int64         `json:"cashRefunds"`
	Expected     int64         `json:"expectedCash"`
	Counted      *int64        `json:"countedCash"`
	Variance     *int64        `json:"variance"`
	CloseNote    *string       `json:"closeNote"`
	Methods      []methodTotal `json:"methods"`
	Movements    []movementOut `json:"movements"`
	Sales        struct {
		Orders        int       `json:"orders"`
		Guests        int       `json:"dineIn"`
		Takeaway      int       `json:"takeaway"`
		Subtotal      int64     `json:"subtotal"`
		Discounts     int64     `json:"discounts"`
		DiscountCount int       `json:"discountCount"`
		Service       int64     `json:"serviceCharge"`
		Taxes         []taxLine `json:"taxes"`
		TaxTotal      int64     `json:"taxTotal"`
		Rounding      int64     `json:"rounding"`
		Total         int64     `json:"total"`
		Cancelled     int       `json:"cancelled"`
		CancelledVal  int64     `json:"cancelledValue"`
		Voids         int       `json:"voids"`
		VoidsVal      int64     `json:"voidsValue"`
		Unpaid        int       `json:"unpaidOrders"`
		UnpaidVal     int64     `json:"unpaidValue"`
	} `json:"sales"`
}

// buildZ adds up one register shift. Sales are the bills issued at the branch during the shift;
// money is what went through this drawer and the other payment methods during it.
func buildZ(ctx context.Context, q dbtx, sessionID string) (*zReport, error) {
	z := &zReport{Methods: []methodTotal{}, Movements: []movementOut{}}
	if err := q.QueryRow(ctx, `SELECT rs.id, rs.number, rs.branch_id, b.name, uo.name, rs.opened_at, uc.name, rs.closed_at, rs.opening_float, rs.counted_cash, rs.close_note, pt.name
		FROM register_sessions rs JOIN branches b ON b.id=rs.branch_id LEFT JOIN users uo ON uo.id=rs.opened_by LEFT JOIN users uc ON uc.id=rs.closed_by
		LEFT JOIN pos_terminals pt ON pt.id=rs.terminal_id
		WHERE rs.id::text=$1`, sessionID).Scan(&z.ID, &z.Number, &z.BranchID, &z.Branch, &z.OpenedBy, &z.OpenedAt, &z.ClosedBy, &z.ClosedAt, &z.OpeningFloat, &z.Counted, &z.CloseNote, &z.Terminal); err != nil {
		return nil, err
	}
	end := time.Now()
	if z.ClosedAt != nil {
		end = *z.ClosedAt
	}
	rows, err := q.Query(ctx, `SELECT method, coalesce(sum(amount) FILTER (WHERE kind='payment'),0), coalesce(sum(amount) FILTER (WHERE kind='refund'),0), count(*)
		FROM order_payments WHERE session_id::text=$1 AND voided_at IS NULL GROUP BY method ORDER BY method`, sessionID)
	if err != nil {
		return nil, err
	}
	if z.Methods, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (methodTotal, error) {
		var m methodTotal
		return m, r.Scan(&m.Method, &m.Payments, &m.Refunds, &m.Count)
	}); err != nil {
		return nil, err
	}
	for _, m := range z.Methods {
		if m.Method == "cash" {
			z.CashSales, z.CashRefunds = m.Payments, m.Refunds
		}
	}
	rows, err = q.Query(ctx, `SELECT m.id, m.kind, m.amount, m.reason, u.name, m.created_at FROM cash_movements m LEFT JOIN users u ON u.id=m.created_by WHERE m.session_id::text=$1 ORDER BY m.created_at`, sessionID)
	if err != nil {
		return nil, err
	}
	if z.Movements, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (movementOut, error) {
		var m movementOut
		return m, r.Scan(&m.ID, &m.Kind, &m.Amount, &m.Reason, &m.By, &m.CreatedAt)
	}); err != nil {
		return nil, err
	}
	for _, m := range z.Movements {
		if m.Kind == "in" {
			z.CashIn += m.Amount
		} else {
			z.CashOut += m.Amount
		}
	}
	z.Expected = z.OpeningFloat + z.CashSales + z.CashRefunds + z.CashIn - z.CashOut
	if z.Counted != nil {
		v := *z.Counted - z.Expected
		z.Variance = &v
	}

	sl := &z.Sales
	if err := q.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE type='dine_in'), count(*) FILTER (WHERE type<>'dine_in'),
			coalesce(sum(subtotal),0), coalesce(sum(discount_amount),0), count(*) FILTER (WHERE discount_amount>0), coalesce(sum(service_charge),0),
			coalesce(sum(tax_total),0), coalesce(sum(rounding),0), coalesce(sum(total),0),
			count(*) FILTER (WHERE payment_status NOT IN ('paid','refunded')), coalesce(sum(total-paid_amount) FILTER (WHERE payment_status NOT IN ('paid','refunded')),0)
		FROM orders WHERE branch_id=$1 AND billed_at >= $2 AND billed_at < $3 AND status <> 'cancelled'`, z.BranchID, z.OpenedAt, end).
		Scan(&sl.Orders, &sl.Guests, &sl.Takeaway, &sl.Subtotal, &sl.Discounts, &sl.DiscountCount, &sl.Service, &sl.TaxTotal, &sl.Rounding, &sl.Total, &sl.Unpaid, &sl.UnpaidVal); err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `SELECT t.name, t.rate_bp, sum(t.base), sum(t.amount) FROM order_taxes t JOIN orders o ON o.id=t.order_id
		WHERE o.branch_id=$1 AND o.billed_at >= $2 AND o.billed_at < $3 AND o.status <> 'cancelled' GROUP BY 1,2 ORDER BY 2 DESC, 1`, z.BranchID, z.OpenedAt, end)
	if err != nil {
		return nil, err
	}
	if sl.Taxes, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (taxLine, error) {
		var t taxLine
		return t, r.Scan(&t.Name, &t.RateBp, &t.Base, &t.Amount)
	}); err != nil {
		return nil, err
	}
	if err := q.QueryRow(ctx, `SELECT count(*), coalesce(sum(o.total),0) FROM order_events e JOIN orders o ON o.id=e.order_id
		WHERE o.branch_id=$1 AND e.status='cancelled' AND e.created_at >= $2 AND e.created_at < $3`, z.BranchID, z.OpenedAt, end).Scan(&sl.Cancelled, &sl.CancelledVal); err != nil {
		return nil, err
	}
	if err := q.QueryRow(ctx, `SELECT count(*), coalesce(sum(i.line_total),0) FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE o.branch_id=$1 AND i.voided_at >= $2 AND i.voided_at < $3`, z.BranchID, z.OpenedAt, end).Scan(&sl.Voids, &sl.VoidsVal); err != nil {
		return nil, err
	}
	return z, nil
}

func (s *Server) sessionInTenant(ctx context.Context, q dbtx, t *Tenant, id string, lock bool) (branch string, closed bool, err error) {
	sql := `SELECT branch_id, closed_at IS NOT NULL FROM register_sessions WHERE id::text=$1 AND restaurant_id=$2`
	if lock {
		sql += ` FOR UPDATE`
	}
	err = q.QueryRow(ctx, sql, id, t.RestaurantID).Scan(&branch, &closed)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !t.CanBranch(branch)) {
		return "", false, notFound("That register shift")
	}
	return
}

// branchFor picks the branch a request is about: the one asked for, or the member's first.
func (s *Server) branchList(ctx context.Context, t *Tenant, asked string) (string, []map[string]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT id::text, name FROM branches WHERE restaurant_id=$1 AND ($2::text[] IS NULL OR id::text = ANY($2)) ORDER BY is_default DESC, name`, t.RestaurantID, t.BranchIDs)
	if err != nil {
		return "", nil, err
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]string, error) {
		var id, name string
		err := r.Scan(&id, &name)
		return map[string]string{"id": id, "name": name}, err
	})
	if err != nil {
		return "", nil, err
	}
	if len(list) == 0 {
		return "", nil, Err(403, "no_branch", "You aren't assigned to a branch.")
	}
	for _, b := range list {
		if b["id"] == asked {
			return asked, list, nil
		}
	}
	if asked != "" {
		return "", nil, notFound("That branch")
	}
	return list[0]["id"], list, nil
}

func (s *Server) getRegister(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, branches, err := s.branchList(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	terminal, err := s.terminalFor(ctx, s.DB, t, branch, r.URL.Query().Get("terminalId"))
	if err != nil {
		return err
	}
	terminals, err := s.terminalList(ctx, t, branch)
	if err != nil {
		return err
	}
	out := map[string]any{"branchId": branch, "branches": branches, "session": nil, "terminalId": terminal, "terminals": terminals}
	if sid, err := openSession(ctx, s.DB, branch, terminal); err != nil {
		return err
	} else if sid != nil {
		z, err := buildZ(ctx, s.DB, *sid)
		if err != nil {
			return err
		}
		out["session"] = z
	}
	rows, err := s.DB.Query(ctx, `SELECT rs.id, rs.number, rs.opened_at, rs.closed_at, uc.name, rs.expected_cash, rs.counted_cash
		FROM register_sessions rs LEFT JOIN users uc ON uc.id=rs.closed_by WHERE rs.branch_id=$1 AND rs.terminal_id IS NOT DISTINCT FROM $2::uuid AND rs.closed_at IS NOT NULL ORDER BY rs.closed_at DESC LIMIT 30`, branch, terminal)
	if err != nil {
		return err
	}
	type past struct {
		ID       string     `json:"id"`
		Number   int        `json:"number"`
		OpenedAt time.Time  `json:"openedAt"`
		ClosedAt *time.Time `json:"closedAt"`
		ClosedBy *string    `json:"closedBy"`
		Expected *int64     `json:"expectedCash"`
		Counted  *int64     `json:"countedCash"`
	}
	history, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (past, error) {
		var p past
		return p, r.Scan(&p.ID, &p.Number, &p.OpenedAt, &p.ClosedAt, &p.ClosedBy, &p.Expected, &p.Counted)
	})
	if err != nil {
		return err
	}
	out["history"] = history
	var last *int64
	_ = s.DB.QueryRow(ctx, `SELECT counted_cash - coalesce((SELECT sum(amount) FROM cash_movements WHERE session_id=rs.id AND kind='out' AND reason='Banked at close'),0)
		FROM register_sessions rs WHERE branch_id=$1 AND terminal_id IS NOT DISTINCT FROM $2::uuid AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1`, branch, terminal).Scan(&last)
	out["suggestedFloat"] = last
	return ok(w, out)
}

func (s *Server) openRegister(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID     string `json:"branchId"`
		TerminalID   string `json:"terminalId"`
		OpeningFloat int64  `json:"openingFloat"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, _, err := s.branchList(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	if b.OpeningFloat < 0 {
		return invalid("openingFloat", "Enter the cash in the drawer, or 0.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Shift numbers count up per restaurant; the advisory lock keeps two openings from taking the same one.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('register:' || $1))`, t.RestaurantID); err != nil {
		return err
	}
	terminal, err := s.terminalFor(ctx, tx, t, branch, b.TerminalID)
	if err != nil {
		return err
	}
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO register_sessions (restaurant_id, branch_id, number, opened_by, opening_float, terminal_id)
		VALUES ($1,$2,(SELECT coalesce(max(number),0)+1 FROM register_sessions WHERE restaurant_id=$1),$3,$4,$5) RETURNING id`, t.RestaurantID, branch, u.ID, b.OpeningFloat, terminal).Scan(&id)
	if isUnique(err) {
		if terminal != nil {
			return Err(409, "already_open", "This terminal's register is already open.")
		}
		return Err(409, "already_open", "The register at this branch is already open.")
	}
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "register.opened", map[string]any{"sessionId": id, "float": b.OpeningFloat})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "register", ID: id})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) addMovement(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Kind   string `json:"kind"`
		Amount int64  `json:"amount"`
		Reason string `json:"reason"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	reason := strings.TrimSpace(b.Reason)
	if b.Kind != "in" && b.Kind != "out" {
		return invalid("kind", "Choose cash in or cash out.")
	}
	if b.Amount <= 0 {
		return invalid("amount", "Enter an amount.")
	}
	if reason == "" {
		return invalid("reason", "Say what the cash is for.")
	}
	branch, closed, err := s.sessionInTenant(ctx, s.DB, t, r.PathValue("id"), false)
	if err != nil {
		return err
	}
	if closed {
		return Err(409, "closed", "This shift is closed.")
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO cash_movements (session_id, kind, amount, reason, created_by) VALUES ($1::uuid,$2,$3,$4,$5)`, r.PathValue("id"), b.Kind, b.Amount, truncate(reason, 200), u.ID); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "register.cash_"+b.Kind, map[string]any{"sessionId": r.PathValue("id"), "amount": b.Amount, "reason": reason})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "register", ID: r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) closeRegister(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Counted *int64 `json:"countedCash"`
		Banked  int64  `json:"banked"` // taken out to the safe or bank; the rest stays as tomorrow's float
		Note    string `json:"note"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.Counted == nil || *b.Counted < 0 {
		return invalid("countedCash", "Count the cash in the drawer and enter it.")
	}
	if b.Banked < 0 || b.Banked > *b.Counted {
		return invalid("banked", "You can't bank more than is in the drawer.")
	}
	id := r.PathValue("id")
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	branch, closed, err := s.sessionInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	if closed {
		return Err(409, "closed", "This shift is already closed.")
	}
	z, err := buildZ(ctx, tx, id)
	if err != nil {
		return err
	}
	note := strings.TrimSpace(b.Note)
	if *b.Counted != z.Expected && note == "" {
		return invalid("note", "The count doesn't match. Add a note saying why.")
	}
	if b.Banked > 0 {
		if _, err := tx.Exec(ctx, `INSERT INTO cash_movements (session_id, kind, amount, reason, created_by) VALUES ($1::uuid,'out',$2,'Banked at close',$3)`, id, b.Banked, u.ID); err != nil {
			return err
		}
		// The count was taken before banking, so the expected figure is compared before this movement.
	}
	if _, err := tx.Exec(ctx, `UPDATE register_sessions SET closed_at=now(), closed_by=$2, expected_cash=$3, counted_cash=$4, close_note=$5 WHERE id::text=$1`,
		id, u.ID, z.Expected, *b.Counted, nullable(truncate(note, 500))); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "register.closed", map[string]any{"sessionId": id, "expected": z.Expected, "counted": *b.Counted})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "register", ID: id})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) getZ(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	if _, _, err := s.sessionInTenant(ctx, s.DB, t, r.PathValue("id"), false); err != nil {
		return err
	}
	z, err := buildZ(ctx, s.DB, r.PathValue("id"))
	if err != nil {
		return err
	}
	// The banked movement is written at close, after the count; show expected as it was at the count.
	if z.ClosedAt != nil {
		var stored *int64
		_ = s.DB.QueryRow(ctx, `SELECT expected_cash FROM register_sessions WHERE id::text=$1`, z.ID).Scan(&stored)
		if stored != nil {
			z.Expected = *stored
			if z.Counted != nil {
				v := *z.Counted - z.Expected
				z.Variance = &v
			}
		}
	}
	var name string
	var taxID *string
	_ = s.DB.QueryRow(ctx, `SELECT name, tax_id FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&name, &taxID)
	return ok(w, map[string]any{"z": z, "restaurant": name, "taxId": taxID, "currency": t.Currency, "timezone": t.Timezone})
}

// ---------------------------------------------------------------- expenses

type expenseOut struct {
	ID         string    `json:"id"`
	BranchID   string    `json:"branchId"`
	CategoryID *string   `json:"categoryId"`
	Category   *string   `json:"category"`
	SpentOn    string    `json:"spentOn"`
	Amount     int64     `json:"amount"`
	Vendor     *string   `json:"vendor"`
	Note       *string   `json:"note"`
	PaidWith   string    `json:"paidWith"`
	By         *string   `json:"by"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (s *Server) listExpenses(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	q := r.URL.Query()
	today := localNow(t.Timezone)
	from, to := q.Get("from"), q.Get("to")
	if _, err := time.Parse("2006-01-02", from); err != nil {
		from = today.AddDate(0, 0, -29).Format("2006-01-02")
	}
	if _, err := time.Parse("2006-01-02", to); err != nil {
		to = today.Format("2006-01-02")
	}
	rows, err := s.DB.Query(ctx, `SELECT e.id, e.branch_id, e.category_id, c.name, e.spent_on::text, e.amount, e.vendor, e.note, e.paid_with, u.name, e.created_at
		FROM expenses e LEFT JOIN expense_categories c ON c.id=e.category_id LEFT JOIN users u ON u.id=e.created_by
		WHERE e.restaurant_id=$1 AND e.deleted_at IS NULL AND e.spent_on BETWEEN $2::date AND $3::date AND ($4::text[] IS NULL OR e.branch_id::text = ANY($4))
		AND ($5 = '' OR e.branch_id::text = $5)
		ORDER BY e.spent_on DESC, e.created_at DESC LIMIT 1000`, t.RestaurantID, from, to, t.BranchIDs, q.Get("branchId"))
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (expenseOut, error) {
		var e expenseOut
		return e, r.Scan(&e.ID, &e.BranchID, &e.CategoryID, &e.Category, &e.SpentOn, &e.Amount, &e.Vendor, &e.Note, &e.PaidWith, &e.By, &e.CreatedAt)
	})
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT id::text, name FROM expense_categories WHERE restaurant_id=$1 ORDER BY name`, t.RestaurantID)
	if err != nil {
		return err
	}
	cats, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]string, error) {
		var id, name string
		err := r.Scan(&id, &name)
		return map[string]string{"id": id, "name": name}, err
	})
	if err != nil {
		return err
	}
	_, branches, err := s.branchList(ctx, t, "")
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"expenses": list, "categories": cats, "branches": branches, "from": from, "to": to})
}

var expenseMethods = []string{"register", "cash", "card", "bank", "upi", "other"}

func (s *Server) createExpense(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		BranchID   string `json:"branchId"`
		CategoryID string `json:"categoryId"`
		SpentOn    string `json:"spentOn"`
		Amount     int64  `json:"amount"`
		Vendor     string `json:"vendor"`
		Note       string `json:"note"`
		PaidWith   string `json:"paidWith"`
		TerminalID string `json:"terminalId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, _, err := s.branchList(ctx, t, b.BranchID)
	if err != nil {
		return err
	}
	day, err := time.Parse("2006-01-02", b.SpentOn)
	if err != nil {
		return invalid("spentOn", "Choose the date.")
	}
	if day.After(localNow(t.Timezone).AddDate(0, 0, 1)) {
		return invalid("spentOn", "The date can't be in the future.")
	}
	if b.Amount <= 0 {
		return invalid("amount", "Enter an amount.")
	}
	if !slices.Contains(expenseMethods, b.PaidWith) {
		return invalid("paidWith", "Choose how it was paid.")
	}
	var cat *string
	if b.CategoryID != "" {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM expense_categories WHERE id::text=$1 AND restaurant_id=$2`, b.CategoryID, t.RestaurantID).Scan(&n); err != nil || n == 0 {
			return invalid("categoryId", "Choose a category.")
		}
		cat = &b.CategoryID
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var movement *string
	if b.PaidWith == "register" {
		terminal, err := s.terminalFor(ctx, tx, t, branch, b.TerminalID)
		if err != nil {
			return err
		}
		sid, err := openSession(ctx, tx, branch, terminal)
		if err != nil {
			return err
		}
		if sid == nil {
			return invalid("paidWith", "That register is closed. Choose another way it was paid.")
		}
		var mid string
		reason := "Expense"
		if v := strings.TrimSpace(b.Vendor); v != "" {
			reason += ": " + v
		}
		if err := tx.QueryRow(ctx, `INSERT INTO cash_movements (session_id, kind, amount, reason, created_by) VALUES ($1,'out',$2,$3,$4) RETURNING id`, *sid, b.Amount, truncate(reason, 200), u.ID).Scan(&mid); err != nil {
			return err
		}
		movement = &mid
	}
	var id string
	if err := tx.QueryRow(ctx, `INSERT INTO expenses (restaurant_id, branch_id, category_id, spent_on, amount, vendor, note, paid_with, movement_id, created_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10) RETURNING id`,
		t.RestaurantID, branch, cat, b.SpentOn, b.Amount, nullable(truncate(strings.TrimSpace(b.Vendor), 120)), nullable(truncate(strings.TrimSpace(b.Note), 500)), b.PaidWith, movement, u.ID).Scan(&id); err != nil {
		return err
	}
	if movement != nil {
		if _, err := tx.Exec(ctx, `UPDATE cash_movements SET expense_id=$2 WHERE id=$1`, *movement, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "expense.created", map[string]any{"expenseId": id, "amount": b.Amount})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deleteExpense(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var branch string
	var movement *string
	var shiftClosed bool
	err = tx.QueryRow(ctx, `SELECT e.branch_id, e.movement_id, coalesce(rs.closed_at IS NOT NULL, false) FROM expenses e
		LEFT JOIN cash_movements m ON m.id=e.movement_id LEFT JOIN register_sessions rs ON rs.id=m.session_id
		WHERE e.id::text=$1 AND e.restaurant_id=$2 AND e.deleted_at IS NULL FOR UPDATE OF e`, r.PathValue("id"), t.RestaurantID).Scan(&branch, &movement, &shiftClosed)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !t.CanBranch(branch)) {
		return notFound("That expense")
	}
	if err != nil {
		return err
	}
	if shiftClosed {
		return Err(409, "shift_closed", "This was paid from a register shift that is closed. Record cash in on today's shift to correct it.")
	}
	if movement != nil {
		if _, err := tx.Exec(ctx, `DELETE FROM cash_movements WHERE id=$1`, *movement); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE expenses SET deleted_at=now() WHERE id::text=$1`, r.PathValue("id")); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "expense.deleted", map[string]any{"expenseId": r.PathValue("id")})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) createExpenseCategory(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct{ Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	name := strings.TrimSpace(b.Name)
	if name == "" || len(name) > 60 {
		return invalid("name", "Enter a name up to 60 characters.")
	}
	var id string
	err := s.DB.QueryRow(r.Context(), `INSERT INTO expense_categories (restaurant_id, name) VALUES ($1,$2) RETURNING id`, t.RestaurantID, name).Scan(&id)
	if isUnique(err) {
		return invalid("name", "There's already a category with this name.")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

// ---------------------------------------------------------------- taxes and bill settings

var upiID = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$`)

var gstin = regexp.MustCompile(`^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]Z[0-9A-Z]$`)

type taxGroupOut struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	IsDefault  bool      `json:"isDefault"`
	Components []taxRate `json:"components"`
	Items      int       `json:"items"`
}

func (s *Server) taxGroups(ctx context.Context, restaurantID string) ([]taxGroupOut, error) {
	rows, err := s.DB.Query(ctx, `SELECT g.id, g.name, g.is_default,
			coalesce((SELECT jsonb_agg(jsonb_build_object('name',c.name,'rateBp',c.rate_bp) ORDER BY c.sort) FROM tax_components c WHERE c.group_id=g.id),'[]'),
			(SELECT count(*) FROM menu_items mi WHERE mi.restaurant_id=g.restaurant_id AND (mi.tax_group_id=g.id OR (g.is_default AND mi.tax_group_id IS NULL)))
		FROM tax_groups g WHERE g.restaurant_id=$1 ORDER BY g.is_default DESC, g.name`, restaurantID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (taxGroupOut, error) {
		var g taxGroupOut
		return g, r.Scan(&g.ID, &g.Name, &g.IsDefault, &g.Components, &g.Items)
	})
}

func (s *Server) getBillingSettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	bs, err := loadBillingSettings(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	groups, err := s.taxGroups(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	var taxID *string
	if err := s.DB.QueryRow(ctx, `SELECT tax_id FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&taxID); err != nil {
		return err
	}
	var google *string
	_ = s.DB.QueryRow(ctx, `SELECT google_review_url FROM feedback_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&google)
	return ok(w, map[string]any{"settings": bs, "taxGroups": groups, "taxId": taxID, "country": t.Country, "googleReview": google != nil && *google != ""})
}

func (s *Server) putBillingSettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		billingSettings
		TaxID string `json:"taxId"`
	}
	// A client from before the logo switch leaves it out; that must not turn the logo off.
	b.PrintLogo = true
	if err := decode(r, &b); err != nil {
		return err
	}
	if b.ServiceChargeBp < 0 || b.ServiceChargeBp > 3000 {
		return invalid("serviceChargeBp", "Service charge can be from 0 to 30%.")
	}
	for _, x := range b.ServiceChargeTypes {
		if x != "dine_in" && x != "takeaway" && x != "delivery" {
			return invalid("serviceChargeTypes", "Choose which orders pay a service charge.")
		}
	}
	if b.ServiceChargeTypes == nil {
		b.ServiceChargeTypes = []string{}
	}
	if b.FYStartMonth < 1 || b.FYStartMonth > 12 {
		return invalid("fyStartMonth", "Choose the month your financial year starts.")
	}
	prefix := strings.TrimSpace(b.BillPrefix)
	if len(prefix) > 12 || strings.ContainsAny(prefix, " /") {
		return invalid("billPrefix", "Up to 12 characters, no spaces or slashes.")
	}
	taxID := strings.ToUpper(strings.TrimSpace(b.TaxID))
	if len(taxID) > 30 {
		return invalid("taxId", "That's too long for a tax number.")
	}
	if t.Country == "IN" && taxID != "" && !gstin.MatchString(taxID) {
		return invalid("taxId", "A GSTIN is 15 characters, like 29ABCDE1234F1Z5.")
	}
	upi := strings.TrimSpace(b.UpiID)
	if upi != "" && !upiID.MatchString(upi) {
		return invalid("upiId", "A UPI ID looks like name@bank.")
	}
	// A client from before the bill options leaves them out: keep what is saved.
	if b.BillQR == "" {
		old, err := loadBillingSettings(ctx, s.DB, t.RestaurantID)
		if err != nil {
			return err
		}
		b.BillQR, b.BillQRLabel, b.BillQRURL = old.BillQR, old.BillQRLabel, old.BillQRURL
		b.ShowCashier, b.ShowGuest, b.ShowTaxBase, b.ShowSAC = old.ShowCashier, old.ShowGuest, old.ShowTaxBase, old.ShowSAC
	}
	b.BillQRLabel, b.BillQRURL = strings.TrimSpace(b.BillQRLabel), strings.TrimSpace(b.BillQRURL)
	if len([]rune(b.BillQRLabel)) > 60 {
		return invalid("billQrLabel", "Keep the words above the QR to 60 characters.")
	}
	switch b.BillQR {
	case "none", "order", "menu":
	case "review":
		var google *string
		_ = s.DB.QueryRow(ctx, `SELECT google_review_url FROM feedback_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&google)
		if google == nil || *google == "" {
			return invalid("billQr", "Add your Google review link under Feedback first.")
		}
	case "upi":
		if t.Country != "IN" {
			return invalid("billQr", "UPI is for restaurants in India.")
		}
		if upi == "" {
			return invalid("billQr", "Enter your UPI ID to print a UPI QR.")
		}
	case "custom":
		u, err := url.Parse(b.BillQRURL)
		if b.BillQRURL == "" || err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(b.BillQRURL) > 300 {
			return invalid("billQrUrl", "Enter the full link, starting with https://")
		}
		if b.BillQRLabel == "" {
			return invalid("billQrLabel", "Say what the QR is for, like \"Follow us on Instagram\".")
		}
	default:
		return invalid("billQr", "Choose what the QR code on the bill does.")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE billing_settings SET upi_id=$12, prices_include_tax=$2, service_charge_bp=$3, service_charge_types=$4, service_charge_taxable=$5, round_total=$6,
		bill_prefix=$7, fy_start_month=$8, bill_header=$9, bill_footer=$10, require_register=$11, pay_at_table=$13, auto_close=$14, print_logo=$15,
		bill_qr=$16, bill_qr_label=$17, bill_qr_url=$18, bill_show_cashier=$19, bill_show_guest=$20, bill_show_tax_base=$21, bill_show_sac=$22, updated_at=now() WHERE restaurant_id=$1`,
		t.RestaurantID, b.PricesIncludeTax, b.ServiceChargeBp, b.ServiceChargeTypes, b.ServiceChargeTaxable, b.RoundTotal, prefix, b.FYStartMonth,
		truncate(strings.TrimSpace(b.BillHeader), 300), truncate(strings.TrimSpace(b.BillFooter), 300), b.RequireRegister, nullable(upi), b.PayAtTable, b.AutoClose, b.PrintLogo,
		b.BillQR, b.BillQRLabel, b.BillQRURL, b.ShowCashier, b.ShowGuest, b.ShowTaxBase, b.ShowSAC); err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE restaurants SET tax_id=$2 WHERE id=$1`, t.RestaurantID, nullable(taxID)); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "billing_settings.updated", nil)
	return ok(w, map[string]any{"ok": true})
}

type taxGroupIn struct {
	Name       string    `json:"name"`
	Components []taxRate `json:"components"`
}

func (in *taxGroupIn) check() error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 40 {
		return invalid("name", "Enter a name up to 40 characters.")
	}
	if len(in.Components) > 5 {
		return invalid("components", "Up to 5 taxes in a group.")
	}
	total := 0
	for i := range in.Components {
		c := &in.Components[i]
		c.Name = strings.TrimSpace(c.Name)
		if c.Name == "" || len(c.Name) > 20 {
			return invalid("components", "Give each tax a short name, like CGST or VAT.")
		}
		if c.RateBp < 0 || c.RateBp > 10000 {
			return invalid("components", "Rates go from 0 to 100%.")
		}
		total += c.RateBp
	}
	if total > 10000 {
		return invalid("components", "The rates add up to more than 100%.")
	}
	return nil
}

func saveComponents(ctx context.Context, q dbtx, groupID string, cs []taxRate) error {
	if _, err := q.Exec(ctx, `DELETE FROM tax_components WHERE group_id::text=$1`, groupID); err != nil {
		return err
	}
	for i, c := range cs {
		if _, err := q.Exec(ctx, `INSERT INTO tax_components (group_id, name, rate_bp, sort) VALUES ($1::uuid,$2,$3,$4)`, groupID, c.Name, c.RateBp, i); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) createTaxGroup(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var in taxGroupIn
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := in.check(); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO tax_groups (restaurant_id, name) VALUES ($1,$2) RETURNING id`, t.RestaurantID, in.Name).Scan(&id)
	if isUnique(err) {
		return invalid("name", "There's already a tax group with this name.")
	}
	if err != nil {
		return err
	}
	if err := saveComponents(ctx, tx, id, in.Components); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) updateTaxGroup(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var in taxGroupIn
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := in.check(); err != nil {
		return err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE tax_groups SET name=$3 WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID, in.Name)
	if isUnique(err) {
		return invalid("name", "There's already a tax group with this name.")
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That tax group")
	}
	if err := saveComponents(ctx, tx, r.PathValue("id"), in.Components); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "tax_group.updated", map[string]any{"id": r.PathValue("id"), "components": in.Components})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) deleteTaxGroup(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var def bool
	if err := s.DB.QueryRow(r.Context(), `SELECT is_default FROM tax_groups WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&def); err != nil {
		return notFound("That tax group")
	}
	if def {
		return Err(409, "default", "Make another group the default before deleting this one.")
	}
	// Items in this group fall back to the default group.
	if _, err := s.DB.Exec(r.Context(), `DELETE FROM tax_groups WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) defaultTaxGroup(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE tax_groups SET is_default=false WHERE restaurant_id=$1 AND is_default`, t.RestaurantID); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE tax_groups SET is_default=true WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That tax group")
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}
