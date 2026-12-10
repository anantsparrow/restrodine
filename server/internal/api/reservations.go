package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type resSettings struct {
	Online          bool                   `json:"online"`
	AutoConfirm     bool                   `json:"autoConfirm"`
	SlotMinutes     int                    `json:"slotMinutes"`
	DurationMinutes int                    `json:"durationMinutes"`
	MinParty        int                    `json:"minParty"`
	MaxParty        int                    `json:"maxParty"`
	LeadMinutes     int                    `json:"leadMinutes"`
	DaysAhead       int                    `json:"daysAhead"`
	MaxCoversSlot   *int                   `json:"maxCoversSlot"`
	Hours           map[string][][2]string `json:"hours"` // weekday (0 = Sunday) → [open, close] pairs
	Note            string                 `json:"note"`
}

func loadResSettings(ctx context.Context, q dbtx, restaurantID string) (*resSettings, error) {
	r := &resSettings{}
	var hours []byte
	err := q.QueryRow(ctx, `SELECT online, auto_confirm, slot_minutes, duration_minutes, min_party, max_party, lead_minutes, days_ahead, max_covers_slot, hours, note
		FROM reservation_settings WHERE restaurant_id=$1`, restaurantID).Scan(&r.Online, &r.AutoConfirm, &r.SlotMinutes, &r.DurationMinutes, &r.MinParty, &r.MaxParty, &r.LeadMinutes, &r.DaysAhead, &r.MaxCoversSlot, &hours, &r.Note)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := q.Exec(ctx, `SELECT rd_seed_phase4($1)`, restaurantID); err != nil {
			return nil, err
		}
		return loadResSettings(ctx, q, restaurantID)
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(hours, &r.Hours)
	return r, nil
}

var resStatuses = []string{"requested", "confirmed", "seated", "completed", "cancelled", "no_show"}

var resNext = map[string][]string{
	"requested": {"confirmed", "cancelled"},
	"confirmed": {"seated", "cancelled", "no_show"},
	"seated":    {"completed"},
	"no_show":   {"confirmed"},
	"cancelled": {"confirmed"},
}

type reservationOut struct {
	ID         string    `json:"id"`
	BranchID   string    `json:"branchId"`
	CustomerID *string   `json:"customerId"`
	Name       string    `json:"name"`
	Phone      string    `json:"phone"`
	Email      *string   `json:"email"`
	PartySize  int       `json:"partySize"`
	StartsAt   time.Time `json:"startsAt"`
	EndsAt     time.Time `json:"endsAt"`
	TableID    *string   `json:"tableId"`
	Table      *string   `json:"table"`
	Status     string    `json:"status"`
	Source     string    `json:"source"`
	Occasion   *string   `json:"occasion"`
	Notes      *string   `json:"notes"`
	Visits     int       `json:"visits"`
	CreatedAt  time.Time `json:"createdAt"`
}

const resCols = `r.id, r.branch_id, r.customer_id, r.name, r.phone, r.email, r.party_size, r.starts_at, r.ends_at, r.table_id, t.name, r.status, r.source, r.occasion, r.notes,
	(SELECT count(*) FROM orders o WHERE o.customer_id=r.customer_id AND o.status <> 'cancelled'), r.created_at`

func scanRes(row pgx.CollectableRow) (reservationOut, error) {
	var x reservationOut
	return x, row.Scan(&x.ID, &x.BranchID, &x.CustomerID, &x.Name, &x.Phone, &x.Email, &x.PartySize, &x.StartsAt, &x.EndsAt, &x.TableID, &x.Table, &x.Status, &x.Source, &x.Occasion, &x.Notes, &x.Visits, &x.CreatedAt)
}

// dayRange is local midnight to midnight for a YYYY-MM-DD date in the restaurant's time zone.
func dayRange(tz, day string) (time.Time, time.Time, error) {
	loc := localNow(tz).Location()
	d, err := time.ParseInLocation("2006-01-02", day, loc)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	return d, d.AddDate(0, 0, 1), nil
}

func (s *Server) listReservations(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	branch, branches, err := s.branchList(ctx, t, r.URL.Query().Get("branchId"))
	if err != nil {
		return err
	}
	day := r.URL.Query().Get("date")
	if day == "" {
		day = localNow(t.Timezone).Format("2006-01-02")
	}
	from, to, err := dayRange(t.Timezone, day)
	if err != nil {
		return invalid("date", "Choose a date.")
	}
	rows, err := s.DB.Query(ctx, `SELECT `+resCols+` FROM reservations r LEFT JOIN tables t ON t.id=r.table_id
		WHERE r.branch_id=$1 AND r.starts_at >= $2 AND r.starts_at < $3 ORDER BY r.starts_at, r.created_at`, branch, from, to)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, scanRes)
	if err != nil {
		return err
	}
	rows, err = s.DB.Query(ctx, `SELECT t.id, t.name, t.seats, a.name FROM tables t LEFT JOIN areas a ON a.id=t.area_id WHERE t.branch_id=$1 AND t.is_active ORDER BY a.sort NULLS FIRST, t.sort, t.name`, branch)
	if err != nil {
		return err
	}
	tables, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (map[string]any, error) {
		var id, name string
		var seats int
		var area *string
		err := r.Scan(&id, &name, &seats, &area)
		return map[string]any{"id": id, "name": name, "seats": seats, "area": area}, err
	})
	if err != nil {
		return err
	}
	settings, err := loadResSettings(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	var slug string
	_ = s.DB.QueryRow(ctx, `SELECT slug FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&slug)
	return ok(w, map[string]any{"branchId": branch, "branches": branches, "date": day, "reservations": list, "tables": tables, "settings": settings, "slug": slug})
}

type resIn struct {
	BranchID  string `json:"branchId"`
	Name      string `json:"name"`
	Phone     string `json:"phone"`
	Email     string `json:"email"`
	PartySize int    `json:"partySize"`
	Date      string `json:"date"`
	Time      string `json:"time"`
	Duration  int    `json:"durationMinutes"`
	TableID   string `json:"tableId"`
	Source    string `json:"source"`
	Occasion  string `json:"occasion"`
	Notes     string `json:"notes"`
}

func (in *resIn) check(tz string) (time.Time, error) {
	in.Name, in.Email = strings.TrimSpace(in.Name), strings.ToLower(strings.TrimSpace(in.Email))
	if in.Name == "" || len(in.Name) > 80 {
		return time.Time{}, invalid("name", "Enter the guest's name.")
	}
	if normPhone(in.Phone) == "" {
		return time.Time{}, invalid("phone", "Enter a phone number so the restaurant can reach you.")
	}
	if in.Email != "" && !strings.Contains(in.Email, "@") {
		return time.Time{}, invalid("email", "Enter a valid email address.")
	}
	if in.PartySize < 1 || in.PartySize > 200 {
		return time.Time{}, invalid("partySize", "How many guests?")
	}
	if len(in.Notes) > 500 || len(in.Occasion) > 60 {
		return time.Time{}, invalid("notes", "Keep notes shorter.")
	}
	at, err := time.ParseInLocation("2006-01-02 15:04", in.Date+" "+in.Time, localNow(tz).Location())
	if err != nil {
		return time.Time{}, invalid("time", "Choose a date and time.")
	}
	return at, nil
}

// tableFree reports whether a table can take a booking: right branch, enough seats is a warning, not a rule.
func (s *Server) checkTable(ctx context.Context, branch, tableID string) (*string, error) {
	if tableID == "" {
		return nil, nil
	}
	var id string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM tables WHERE id::text=$1 AND branch_id=$2`, tableID, branch).Scan(&id); err != nil {
		return nil, invalid("tableId", "Choose a table at this branch.")
	}
	return &id, nil
}

func overlapErr(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23P01" {
		return invalid("tableId", "That table is already booked at this time. Choose another table or time.")
	}
	return err
}

func (s *Server) createReservation(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var in resIn
	if err := decode(r, &in); err != nil {
		return err
	}
	at, err := in.check(t.Timezone)
	if err != nil {
		return err
	}
	branch, _, err := s.branchList(ctx, t, in.BranchID)
	if err != nil {
		return err
	}
	settings, err := loadResSettings(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	dur := in.Duration
	if dur == 0 {
		dur = settings.DurationMinutes
	}
	if dur < 15 || dur > 720 {
		return invalid("durationMinutes", "Choose how long they'll stay.")
	}
	if !slices.Contains([]string{"staff", "phone", "walk_in"}, in.Source) {
		in.Source = "phone"
	}
	if apiKeyOf(r) != nil {
		in.Source = "api"
	}
	table, err := s.checkTable(ctx, branch, in.TableID)
	if err != nil {
		return err
	}
	status := "confirmed"
	if in.Source == "walk_in" {
		status = "seated"
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	cust, err := linkCustomer(ctx, tx, t.RestaurantID, in.Name, in.Phone)
	if err != nil {
		return err
	}
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO reservations (restaurant_id, branch_id, customer_id, name, phone, email, party_size, starts_at, ends_at, table_id, status, source, occasion, notes, guest_token, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
		t.RestaurantID, branch, cust, in.Name, normPhone(in.Phone), nullable(in.Email), in.PartySize, at, at.Add(time.Duration(dur)*time.Minute), table, status, in.Source,
		nullable(strings.TrimSpace(in.Occasion)), nullable(strings.TrimSpace(in.Notes)), randomToken(18), u.ID).Scan(&id)
	if err != nil {
		return overlapErr(err)
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "reservation.created", map[string]any{"id": id})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "reservation", ID: id})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) resInTenant(ctx context.Context, t *Tenant, id string) (branch, status string, err error) {
	err = s.DB.QueryRow(ctx, `SELECT branch_id, status FROM reservations WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID).Scan(&branch, &status)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !t.CanBranch(branch)) {
		return "", "", notFound("That booking")
	}
	return
}

func (s *Server) updateReservation(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	branch, _, err := s.resInTenant(ctx, t, id)
	if err != nil {
		return err
	}
	var in resIn
	if err := decode(r, &in); err != nil {
		return err
	}
	at, err := in.check(t.Timezone)
	if err != nil {
		return err
	}
	if in.Duration < 15 || in.Duration > 720 {
		return invalid("durationMinutes", "Choose how long they'll stay.")
	}
	table, err := s.checkTable(ctx, branch, in.TableID)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `UPDATE reservations SET name=$2, phone=$3, email=$4, party_size=$5, starts_at=$6, ends_at=$7, table_id=$8, occasion=$9, notes=$10, updated_at=now() WHERE id::text=$1`,
		id, in.Name, normPhone(in.Phone), nullable(in.Email), in.PartySize, at, at.Add(time.Duration(in.Duration)*time.Minute), table, nullable(strings.TrimSpace(in.Occasion)), nullable(strings.TrimSpace(in.Notes)))
	if err != nil {
		return overlapErr(err)
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "reservation.updated", map[string]any{"id": id})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "reservation", ID: id})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) setReservationStatus(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		Status  string `json:"status"`
		Reason  string `json:"reason"`
		TableID string `json:"tableId"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	branch, cur, err := s.resInTenant(ctx, t, id)
	if err != nil {
		return err
	}
	if !slices.Contains(resNext[cur], b.Status) {
		return Err(409, "bad_transition", "A "+strings.ReplaceAll(cur, "_", "-")+" booking can't be marked "+strings.ReplaceAll(b.Status, "_", "-")+". Refresh to see its latest state.")
	}
	table, err := s.checkTable(ctx, branch, b.TableID)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `UPDATE reservations SET status=$2, cancel_reason=CASE WHEN $2='cancelled' THEN $3 ELSE cancel_reason END, table_id=coalesce($4, table_id), updated_at=now() WHERE id::text=$1`,
		id, b.Status, nullable(truncate(strings.TrimSpace(b.Reason), 200)), table)
	if err != nil {
		return overlapErr(err)
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "reservation."+b.Status, map[string]any{"id": id})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "reservation", ID: id})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) getResSettings(w http.ResponseWriter, r *http.Request) error {
	rs, err := loadResSettings(r.Context(), s.DB, tenantOf(r).RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, rs)
}

func (s *Server) putResSettings(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b resSettings
	if err := decode(r, &b); err != nil {
		return err
	}
	switch {
	case b.SlotMinutes != 15 && b.SlotMinutes != 30 && b.SlotMinutes != 60:
		return invalid("slotMinutes", "Choose 15, 30 or 60 minutes.")
	case b.DurationMinutes < 30 || b.DurationMinutes > 360:
		return invalid("durationMinutes", "From 30 minutes to 6 hours.")
	case b.MinParty < 1 || b.MaxParty < b.MinParty || b.MaxParty > 200:
		return invalid("maxParty", "Check the party sizes.")
	case b.LeadMinutes < 0 || b.LeadMinutes > 7*24*60:
		return invalid("leadMinutes", "Up to a week's notice.")
	case b.DaysAhead < 1 || b.DaysAhead > 365:
		return invalid("daysAhead", "From 1 to 365 days.")
	case b.MaxCoversSlot != nil && (*b.MaxCoversSlot < 1 || *b.MaxCoversSlot > 1000):
		return invalid("maxCoversSlot", "Enter a number of guests, or leave it empty.")
	}
	for d, ranges := range b.Hours {
		if len(d) != 1 || d[0] < '0' || d[0] > '6' || len(ranges) > 4 {
			return invalid("hours", "Check the opening hours.")
		}
		for _, rg := range ranges {
			if !hhmm.MatchString(rg[0]) || !hhmm.MatchString(rg[1]) || rg[0] == rg[1] {
				return invalid("hours", "Enter times like 12:00 to 15:00.")
			}
		}
	}
	hours, _ := json.Marshal(b.Hours)
	if _, err := s.DB.Exec(r.Context(), `UPDATE reservation_settings SET online=$2, auto_confirm=$3, slot_minutes=$4, duration_minutes=$5, min_party=$6, max_party=$7, lead_minutes=$8, days_ahead=$9,
		max_covers_slot=$10, hours=$11, note=$12, updated_at=now() WHERE restaurant_id=$1`, t.RestaurantID, b.Online, b.AutoConfirm, b.SlotMinutes, b.DurationMinutes, b.MinParty, b.MaxParty,
		b.LeadMinutes, b.DaysAhead, b.MaxCoversSlot, hours, truncate(strings.TrimSpace(b.Note), 300)); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- online booking

// slotsFor lists bookable start times on a day: inside opening hours (a booking may run past closing),
// after the notice period, with room in the slot's guest cap, and with a free table that seats the party.
func (s *Server) slotsFor(ctx context.Context, q dbtx, restaurantID, branch, tz string, rs *resSettings, day string, party int) ([]string, error) {
	from, to, err := dayRange(tz, day)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	if from.After(now.AddDate(0, 0, rs.DaysAhead)) || to.Before(now) {
		return []string{}, nil
	}
	ranges := rs.Hours[string(rune('0'+int(from.Weekday())))]
	type tbl struct {
		id    string
		seats int
	}
	rows, err := q.Query(ctx, `SELECT id, seats FROM tables WHERE branch_id=$1 AND is_active AND seats >= $2 ORDER BY seats`, branch, party)
	if err != nil {
		return nil, err
	}
	tables, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (tbl, error) {
		var x tbl
		return x, r.Scan(&x.id, &x.seats)
	})
	if err != nil {
		return nil, err
	}
	type booking struct {
		table      *string
		start, end time.Time
		size       int
	}
	rows, err = q.Query(ctx, `SELECT table_id::text, starts_at, ends_at, party_size FROM reservations WHERE branch_id=$1 AND status IN ('requested','confirmed','seated') AND starts_at < $3 AND ends_at > $2`,
		branch, from.Add(-12*time.Hour), to.Add(12*time.Hour))
	if err != nil {
		return nil, err
	}
	books, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (booking, error) {
		var x booking
		return x, r.Scan(&x.table, &x.start, &x.end, &x.size)
	})
	if err != nil {
		return nil, err
	}
	dur := time.Duration(rs.DurationMinutes) * time.Minute
	step := time.Duration(rs.SlotMinutes) * time.Minute
	earliest := now.Add(time.Duration(rs.LeadMinutes) * time.Minute)
	out := []string{}
	for _, rg := range ranges {
		open, err1 := time.ParseInLocation("2006-01-02 15:04", day+" "+rg[0], from.Location())
		close, err2 := time.ParseInLocation("2006-01-02 15:04", day+" "+rg[1], from.Location())
		if err1 != nil || err2 != nil {
			continue
		}
		if !close.After(open) {
			close = close.AddDate(0, 0, 1) // past midnight
		}
		// The last booking starts an hour before closing, or at opening for short sittings.
		last := close.Add(-min(dur, time.Hour))
		for at := open; !at.After(last); at = at.Add(step) {
			if at.Before(earliest) {
				continue
			}
			end := at.Add(dur)
			covers := 0
			busy := map[string]bool{}
			untabled := 0
			for _, b := range books {
				if b.start.Before(end) && b.end.After(at) {
					if b.table != nil {
						busy[*b.table] = true
					} else {
						untabled++
					}
				}
				if !b.start.Before(at) && b.start.Before(at.Add(step)) {
					covers += b.size
				}
			}
			if rs.MaxCoversSlot != nil && covers+party > *rs.MaxCoversSlot {
				continue
			}
			free := 0
			for _, tb := range tables {
				if !busy[tb.id] {
					free++
				}
			}
			// Bookings without a table yet still need one, so they hold a table each.
			if free-untabled <= 0 {
				continue
			}
			out = append(out, at.Format("15:04"))
		}
	}
	return out, nil
}

type bookingPlace struct {
	RestaurantID, Name, Slug, Timezone, Branch, Accent string
	Logo                                               *string
	Settings                                           *resSettings
	Features                                           []string
	Status                                             string
}

func (s *Server) findBookingPlace(ctx context.Context, slug string, branch ...string) (*bookingPlace, error) {
	p := &bookingPlace{}
	err := s.DB.QueryRow(ctx, `SELECT re.id, re.name, re.slug, re.timezone, re.status, p.features, (SELECT id FROM branches WHERE restaurant_id=re.id ORDER BY is_default DESC, name LIMIT 1),
			coalesce(os.accent, '#0e7470'), os.logo
		FROM restaurants re JOIN plans p ON p.id=re.plan_id LEFT JOIN ordering_settings os ON os.restaurant_id=re.id WHERE re.slug=$1`, slug).
		Scan(&p.RestaurantID, &p.Name, &p.Slug, &p.Timezone, &p.Status, &p.Features, &p.Branch, &p.Accent, &p.Logo)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound("This restaurant")
	}
	if err != nil {
		return nil, err
	}
	if len(branch) > 0 && branch[0] != "" {
		// A booking link for one branch carries ?b=<branch id>.
		var id string
		if err := s.DB.QueryRow(ctx, `SELECT id FROM branches WHERE id::text=$1 AND restaurant_id=$2`, branch[0], p.RestaurantID).Scan(&id); err != nil {
			return nil, notFound("This branch")
		}
		p.Branch = id
	}
	if p.Settings, err = loadResSettings(ctx, s.DB, p.RestaurantID); err != nil {
		return nil, err
	}
	if !p.Settings.Online || !slices.Contains(p.Features, "reservations") || p.Status == "expired" || p.Status == "suspended" {
		return nil, Err(404, "booking_closed", "This restaurant doesn't take bookings online. Please call them.")
	}
	return p, nil
}

func (s *Server) publicBooking(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, err := s.findBookingPlace(ctx, r.PathValue("slug"), r.URL.Query().Get("b"))
	if err != nil {
		return err
	}
	q := r.URL.Query()
	out := map[string]any{"restaurant": map[string]any{"name": p.Name, "slug": p.Slug, "accent": p.Accent, "logoUrl": mediaURL(p.Logo)},
		"minParty": p.Settings.MinParty, "maxParty": p.Settings.MaxParty, "daysAhead": p.Settings.DaysAhead, "note": p.Settings.Note,
		"today": localNow(p.Timezone).Format("2006-01-02"), "durationMinutes": p.Settings.DurationMinutes}
	if day := q.Get("date"); day != "" {
		party := atoiOr(q.Get("party"), 2)
		if party < p.Settings.MinParty || party > p.Settings.MaxParty {
			return invalid("party", "Choose the number of guests.")
		}
		slots, err := s.slotsFor(ctx, s.DB, p.RestaurantID, p.Branch, p.Timezone, p.Settings, day, party)
		if err != nil {
			return invalid("date", "Choose a date.")
		}
		out["slots"] = slots
	}
	return ok(w, out)
}

func (s *Server) publicBook(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.guestLimit(r, "book", r.PathValue("slug"), 60, 200, 30*time.Minute); err != nil {
		return err
	}
	p, err := s.findBookingPlace(ctx, r.PathValue("slug"), r.URL.Query().Get("b"))
	if err != nil {
		return err
	}
	var in resIn
	if err := decode(r, &in); err != nil {
		return err
	}
	at, err := in.check(p.Timezone)
	if err != nil {
		return err
	}
	if in.PartySize < p.Settings.MinParty || in.PartySize > p.Settings.MaxParty {
		return invalid("partySize", "For this party size, please call the restaurant.")
	}
	// Check the slot is still open, inside the same lock as the insert.
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('book:' || $1))`, p.Branch); err != nil {
		return err
	}
	slots, err := s.slotsFor(ctx, tx, p.RestaurantID, p.Branch, p.Timezone, p.Settings, in.Date, in.PartySize)
	if err != nil {
		return err
	}
	if !slices.Contains(slots, in.Time) {
		return Err(409, "slot_taken", "That time was just taken. Please choose another.")
	}
	cust, err := linkCustomer(ctx, tx, p.RestaurantID, in.Name, in.Phone)
	if err != nil {
		return err
	}
	status := "requested"
	if p.Settings.AutoConfirm {
		status = "confirmed"
	}
	token := randomToken(18)
	var id string
	if err := tx.QueryRow(ctx, `INSERT INTO reservations (restaurant_id, branch_id, customer_id, name, phone, email, party_size, starts_at, ends_at, status, source, occasion, notes, guest_token)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'online',$11,$12,$13) RETURNING id`,
		p.RestaurantID, p.Branch, cust, in.Name, normPhone(in.Phone), nullable(in.Email), in.PartySize, at, at.Add(time.Duration(p.Settings.DurationMinutes)*time.Minute), status,
		nullable(strings.TrimSpace(in.Occasion)), nullable(strings.TrimSpace(in.Notes)), token).Scan(&id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: p.RestaurantID, BranchID: p.Branch, Kind: "reservation", ID: id})
	return ok(w, map[string]any{"token": token, "status": status})
}

func (s *Server) publicBookingView(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var x struct {
		Name, Status, Restaurant, Slug, Accent, Tz string
		Size                                       int
		At                                         time.Time
		Logo, Phone, Address                       *string
	}
	err := s.DB.QueryRow(ctx, `SELECT r.name, r.status, r.party_size, r.starts_at, re.name, re.slug, coalesce(os.accent,'#0e7470'), os.logo, re.timezone, coalesce(b.phone, re.phone), coalesce(b.address, re.address)
		FROM reservations r JOIN restaurants re ON re.id=r.restaurant_id JOIN branches b ON b.id=r.branch_id LEFT JOIN ordering_settings os ON os.restaurant_id=re.id WHERE r.guest_token=$1`, r.PathValue("token")).
		Scan(&x.Name, &x.Status, &x.Size, &x.At, &x.Restaurant, &x.Slug, &x.Accent, &x.Logo, &x.Tz, &x.Phone, &x.Address)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("This booking")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"name": x.Name, "status": x.Status, "partySize": x.Size, "startsAt": x.At, "timezone": x.Tz,
		"canCancel":  (x.Status == "requested" || x.Status == "confirmed") && x.At.After(time.Now()),
		"restaurant": map[string]any{"name": x.Restaurant, "slug": x.Slug, "accent": x.Accent, "logoUrl": mediaURL(x.Logo), "phone": x.Phone, "address": x.Address}})
}

func (s *Server) publicBookingCancel(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var rid, branch, id string
	err := s.DB.QueryRow(ctx, `UPDATE reservations SET status='cancelled', cancel_reason='Cancelled by the guest', updated_at=now()
		WHERE guest_token=$1 AND status IN ('requested','confirmed') AND starts_at > now() RETURNING restaurant_id, branch_id, id`, r.PathValue("token")).Scan(&rid, &branch, &id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(409, "not_cancellable", "This booking can't be cancelled online any more. Please call the restaurant.")
	}
	if err != nil {
		return err
	}
	s.notify(ctx, Event{RestaurantID: rid, BranchID: branch, Kind: "reservation", ID: id})
	return ok(w, map[string]any{"ok": true})
}

func atoiOr(v string, d int) int {
	n := 0
	for _, c := range v {
		if c < '0' || c > '9' {
			return d
		}
		n = n*10 + int(c-'0')
		if n > 100000 {
			return d
		}
	}
	if v == "" {
		return d
	}
	return n
}
