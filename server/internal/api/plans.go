package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"restrodine/server/internal/catalog"
)

type Plan struct {
	ID           string         `json:"id"`
	Slug         string         `json:"slug"`
	Name         string         `json:"name"`
	Description  string         `json:"description"`
	Currency     string         `json:"currency"`
	PriceMonthly *int64         `json:"priceMonthly"`
	PriceYearly  *int64         `json:"priceYearly"`
	TrialDays    int            `json:"trialDays"`
	Features     []string       `json:"features"`
	Limits       map[string]int `json:"limits"`
	IsPublic     bool           `json:"isPublic"`
	IsDefault    bool           `json:"isDefault"`
	Sort         int            `json:"sort"`
	ArchivedAt   *time.Time     `json:"archivedAt"`
	Restaurants  int            `json:"restaurants,omitempty"`
}

func (p *Plan) Price(cycle string) *int64 {
	switch cycle {
	case "monthly":
		return p.PriceMonthly
	case "yearly":
		return p.PriceYearly
	}
	return nil
}

const planCols = `id, slug, name, description, currency, price_monthly, price_yearly, trial_days, features, limits, is_public, is_default, sort, archived_at`

func scanPlan(row pgx.Row, extra ...any) (*Plan, error) {
	var p Plan
	var limits []byte
	dest := append([]any{&p.ID, &p.Slug, &p.Name, &p.Description, &p.Currency, &p.PriceMonthly, &p.PriceYearly, &p.TrialDays, &p.Features, &limits, &p.IsPublic, &p.IsDefault, &p.Sort, &p.ArchivedAt}, extra...)
	if err := row.Scan(dest...); err != nil {
		return nil, err
	}
	p.Limits = map[string]int{}
	_ = json.Unmarshal(limits, &p.Limits)
	return &p, nil
}

func (s *Server) getPlan(ctx context.Context, id string) (*Plan, error) {
	p, err := scanPlan(s.DB.QueryRow(ctx, `SELECT `+planCols+` FROM plans WHERE id::text=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound("That plan")
	}
	return p, err
}

// publicPlans are the plans a restaurant can choose, cheapest first.
func (s *Server) publicPlans(ctx context.Context) ([]*Plan, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+planCols+` FROM plans WHERE is_public AND archived_at IS NULL ORDER BY sort, coalesce(price_monthly, price_yearly/12)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Plan{}
	for rows.Next() {
		p, err := scanPlan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Server) handlePublicPlans(w http.ResponseWriter, r *http.Request) error {
	plans, err := s.publicPlans(r.Context())
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"plans": plans, "features": catalog.Features, "limits": catalog.Limits})
}

// ---------------------------------------------------------------- admin: plans

type planBody struct {
	Slug         string         `json:"slug"`
	Name         string         `json:"name"`
	Description  string         `json:"description"`
	Currency     string         `json:"currency"`
	PriceMonthly *int64         `json:"priceMonthly"`
	PriceYearly  *int64         `json:"priceYearly"`
	TrialDays    int            `json:"trialDays"`
	Features     []string       `json:"features"`
	Limits       map[string]int `json:"limits"`
	IsPublic     bool           `json:"isPublic"`
	IsDefault    bool           `json:"isDefault"`
	Sort         int            `json:"sort"`
}

func (b *planBody) validate() error {
	var err error
	if b.Name, err = requireName("name", b.Name, 40); err != nil {
		return err
	}
	b.Slug = slugify(b.Slug)
	if strings.TrimSpace(b.Slug) == "" || b.Slug == "restaurant" {
		b.Slug = slugify(b.Name)
	}
	if len(b.Description) > 300 {
		return invalid("description", "Keep the description under 300 characters.")
	}
	b.Currency = strings.ToUpper(strings.TrimSpace(b.Currency))
	if _, ok := catalog.Currencies[b.Currency]; !ok {
		return invalid("currency", "Choose a supported currency.")
	}
	if b.PriceMonthly == nil && b.PriceYearly == nil {
		return invalid("priceMonthly", "Set at least one price. Use 0 for a free plan.")
	}
	for f, p := range map[string]*int64{"priceMonthly": b.PriceMonthly, "priceYearly": b.PriceYearly} {
		if p != nil && (*p < 0 || *p > 100_000_000_00) {
			return invalid(f, "Enter a price between 0 and 100,000,000.")
		}
	}
	if b.TrialDays < 0 || b.TrialDays > 365 {
		return invalid("trialDays", "Use 0 to 365 days.")
	}
	seen := map[string]bool{}
	feats := []string{}
	for _, f := range b.Features {
		if !catalog.IsFeature(f) {
			return invalid("features", "Unknown feature: "+f)
		}
		if !seen[f] {
			seen[f] = true
			feats = append(feats, f)
		}
	}
	b.Features = feats
	if b.Limits == nil {
		b.Limits = map[string]int{}
	}
	for k, v := range b.Limits {
		if !catalog.IsLimit(k) {
			return invalid("limits", "Unknown limit: "+k)
		}
		if v < 0 || v > 1_000_000 {
			return invalid("limits", "Limits must be between 0 and 1,000,000.")
		}
	}
	if b.IsDefault && !b.IsPublic {
		return invalid("isDefault", "The starting plan must be visible on the pricing page.")
	}
	return nil
}

func (s *Server) adminListPlans(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT `+planCols+`, (SELECT count(*) FROM restaurants re WHERE re.plan_id = plans.id) FROM plans ORDER BY archived_at NULLS FIRST, sort, name`)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*Plan{}
	for rows.Next() {
		var n int
		p, err := scanPlan(rows, &n)
		if err != nil {
			return err
		}
		p.Restaurants = n
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"plans": out, "features": catalog.Features, "limits": catalog.Limits, "currencies": currencyList()})
}

func (s *Server) adminSavePlan(w http.ResponseWriter, r *http.Request) error {
	var b planBody
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := b.validate(); err != nil {
		return err
	}
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if b.IsDefault {
		if _, err := tx.Exec(ctx, `UPDATE plans SET is_default=false WHERE is_default`); err != nil {
			return err
		}
	}
	limits, _ := json.Marshal(b.Limits)
	id := r.PathValue("id")
	if id == "" {
		err = tx.QueryRow(ctx, `INSERT INTO plans (slug, name, description, currency, price_monthly, price_yearly, trial_days, features, limits, is_public, is_default, sort)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
			b.Slug, b.Name, b.Description, b.Currency, b.PriceMonthly, b.PriceYearly, b.TrialDays, b.Features, limits, b.IsPublic, b.IsDefault, b.Sort).Scan(&id)
	} else {
		var tag interface{ RowsAffected() int64 }
		tag, err = tx.Exec(ctx, `UPDATE plans SET slug=$2, name=$3, description=$4, currency=$5, price_monthly=$6, price_yearly=$7, trial_days=$8, features=$9, limits=$10, is_public=$11, is_default=$12, sort=$13, updated_at=now()
			WHERE id::text=$1 AND archived_at IS NULL`,
			id, b.Slug, b.Name, b.Description, b.Currency, b.PriceMonthly, b.PriceYearly, b.TrialDays, b.Features, limits, b.IsPublic, b.IsDefault, b.Sort)
		if err == nil && tag.RowsAffected() == 0 {
			return notFound("That plan")
		}
	}
	if isUnique(err) {
		return invalid("slug", "Another plan already uses this slug.")
	}
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "plan.saved", map[string]any{"id": id, "name": b.Name})
	return ok(w, map[string]any{"id": id})
}

// Archived plans stay on the restaurants already using them but can't be chosen any more.
func (s *Server) adminArchivePlan(w http.ResponseWriter, r *http.Request) error {
	archive := r.PathValue("action") == "archive"
	var def bool
	if err := s.DB.QueryRow(r.Context(), `SELECT is_default FROM plans WHERE id::text=$1`, r.PathValue("id")).Scan(&def); err != nil {
		return err
	}
	if archive && def {
		return Err(400, "default_plan", "Make another plan the starting plan before archiving this one.")
	}
	q := `UPDATE plans SET archived_at=NULL, updated_at=now() WHERE id::text=$1`
	if archive {
		q = `UPDATE plans SET archived_at=now(), updated_at=now() WHERE id::text=$1`
	}
	if _, err := s.DB.Exec(r.Context(), q, r.PathValue("id")); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

func currencyList() []string {
	out := make([]string, 0, len(catalog.Currencies))
	for c := range catalog.Currencies {
		out = append(out, c)
	}
	sortStrings(out)
	return out
}

func sortStrings(a []string) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j] < a[j-1]; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

// ---------------------------------------------------------------- platform settings

type Settings struct {
	PlatformName    string `json:"platformName"`
	SupportEmail    string `json:"supportEmail"`
	DefaultCountry  string `json:"defaultCountry"`
	DefaultCurrency string `json:"defaultCurrency"`
	DefaultTimezone string `json:"defaultTimezone"`
	SignupsOpen     bool   `json:"signupsOpen"`
	GraceDays       int    `json:"graceDays"`
}

func defaultSettings() Settings {
	return Settings{PlatformName: "Restrodine", SupportEmail: "", DefaultCountry: "IN", DefaultCurrency: "INR", DefaultTimezone: "Asia/Kolkata", SignupsOpen: true, GraceDays: 3}
}

func (s *Server) loadSettings(ctx context.Context) (Settings, error) {
	st := defaultSettings()
	var raw []byte
	err := s.DB.QueryRow(ctx, `SELECT value FROM platform_settings WHERE key='platform'`).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	_ = json.Unmarshal(raw, &st)
	return st, nil
}

func (s *Server) adminGetSettings(w http.ResponseWriter, r *http.Request) error {
	st, err := s.loadSettings(r.Context())
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"settings": st, "gateways": s.gateways(), "mailLive": s.Mail.Live(), "currencies": currencyList()})
}

func (s *Server) adminPutSettings(w http.ResponseWriter, r *http.Request) error {
	var b Settings
	if err := decode(r, &b); err != nil {
		return err
	}
	var err error
	if b.PlatformName, err = requireName("platformName", b.PlatformName, 40); err != nil {
		return err
	}
	if strings.TrimSpace(b.SupportEmail) != "" {
		if b.SupportEmail, err = normalizeEmail("supportEmail", b.SupportEmail); err != nil {
			return err
		}
	}
	b.DefaultCountry = strings.ToUpper(strings.TrimSpace(b.DefaultCountry))
	if !countryRe.MatchString(b.DefaultCountry) {
		return invalid("defaultCountry", "Choose a country.")
	}
	b.DefaultCurrency = strings.ToUpper(strings.TrimSpace(b.DefaultCurrency))
	if _, ok := catalog.Currencies[b.DefaultCurrency]; !ok {
		return invalid("defaultCurrency", "Choose a supported currency.")
	}
	if _, err := time.LoadLocation(b.DefaultTimezone); err != nil || b.DefaultTimezone == "" {
		return invalid("defaultTimezone", "Choose a valid time zone.")
	}
	if b.GraceDays < 0 || b.GraceDays > 30 {
		return invalid("graceDays", "Use 0 to 30 days.")
	}
	raw, _ := json.Marshal(b)
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO platform_settings (key, value) VALUES ('platform', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, raw); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), nil, &u.ID, clientIP(r), "settings.updated", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) publicConfig(w http.ResponseWriter, r *http.Request) error {
	st, err := s.loadSettings(r.Context())
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"platformName": st.PlatformName, "supportEmail": st.SupportEmail, "signupsOpen": st.SignupsOpen,
		"defaultCountry": st.DefaultCountry, "defaultCurrency": st.DefaultCurrency, "defaultTimezone": st.DefaultTimezone, "currencies": currencyList(), "turnstileSiteKey": s.Cfg.TurnstileSiteKey})
}
