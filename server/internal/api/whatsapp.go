package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// Restrodine's own WhatsApp Business number. The platform admin connects it once (Meta app, WhatsApp
// Business Account, phone number ID, a system user's permanent token) and submits Restrodine's message
// templates to Meta from the admin page. Restaurants then switch WhatsApp on under Messages without a Meta
// account of their own: guest messages, bills after payment and sales reports to the owner all go out from
// this number, each naming the restaurant.

const graphVersion = "v21.0"

type platformWA struct {
	Enabled       bool       `json:"enabled"`
	AppID         string     `json:"appId"`
	BusinessID    string     `json:"businessId"`
	WabaID        string     `json:"wabaId"`
	PhoneNumberID string     `json:"phoneNumberId"`
	DisplayPhone  string     `json:"displayPhone"`
	CheckedAt     *time.Time `json:"checkedAt"`
	CheckError    *string    `json:"checkError"`
	token         []byte
}

func loadPlatformWA(ctx context.Context, q dbtx) (*platformWA, error) {
	p := &platformWA{}
	var app, biz, waba, phone, display, token *string
	err := q.QueryRow(ctx, `SELECT enabled, app_id, business_id, waba_id, phone_number_id, display_phone, token, checked_at, check_error FROM platform_whatsapp WHERE id`).
		Scan(&p.Enabled, &app, &biz, &waba, &phone, &display, &token, &p.CheckedAt, &p.CheckError)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, nil
	}
	if err != nil {
		return nil, err
	}
	p.AppID, p.BusinessID, p.WabaID, p.PhoneNumberID, p.DisplayPhone = deref(app), deref(biz), deref(waba), deref(phone), deref(display)
	if token != nil {
		p.token, _ = base64.StdEncoding.DecodeString(*token)
	}
	return p, nil
}

// The sender reads the platform number for every message; a short cache keeps that off the database.
var platformCache struct {
	sync.Mutex
	at time.Time
	p  *platformWA
}

func (s *Server) platformWhatsApp(ctx context.Context) (*platformWA, error) {
	platformCache.Lock()
	defer platformCache.Unlock()
	if platformCache.p != nil && time.Since(platformCache.at) < 30*time.Second {
		return platformCache.p, nil
	}
	p, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return nil, err
	}
	platformCache.p, platformCache.at = p, time.Now()
	return p, nil
}

func forgetPlatformWA() {
	platformCache.Lock()
	platformCache.p = nil
	platformCache.Unlock()
}

// ---------------------------------------------------------------- Restrodine's templates

type waButton struct {
	Text    string `json:"text"`
	URL     string `json:"url"`     // ends in {{1}} when each message adds its own part
	Example string `json:"example"` // a full example link, for a URL with {{1}}
}

type waTemplateDef struct {
	Name     string    `json:"name"`
	Header   string    `json:"header"` // "DOCUMENT": each message attaches a PDF (the bill)
	Purpose  string    `json:"purpose"`
	Body     string    `json:"body"`
	Footer   string    `json:"footer"`
	Examples []string  `json:"examples"`
	Button   *waButton `json:"button"`
}

const platformLang = "en"

// platformTemplates are submitted to Meta as Utility templates. The body's {{n}} are filled by
// platformParams, in this order.
func (s *Server) platformTemplates() []waTemplateDef {
	web := strings.TrimRight(s.Cfg.WebURL, "/")
	return []waTemplateDef{
		{Name: "rd_order_ready", Purpose: "Order ready",
			Body:     "Your order #{{1}} at {{2}} is ready. {{3}}\n\nThank you for ordering with us.",
			Examples: []string{"47", "Spice Route Cafe", "Please collect it at the counter."}, Footer: "Sent by Restrodine"},
		{Name: "rd_out_for_delivery", Purpose: "Out for delivery",
			Body:     "Your order #{{1}} from {{2}} is on its way. {{3}}\n\nPlease keep your phone nearby for the delivery.",
			Examples: []string{"47", "Spice Route Cafe", "Your delivery partner is Ravi."}, Footer: "Sent by Restrodine"},
		{Name: "rd_booking_confirmed", Purpose: "Booking confirmed",
			Body:     "Your table at {{1}} is booked for {{2}} people on {{3}}.\n\nIf your plans change, please let the restaurant know.",
			Examples: []string{"Spice Route Cafe", "4", "Fri 6 Dec, 8:00 pm"}, Footer: "Sent by Restrodine"},
		{Name: "rd_table_ready", Purpose: "Waitlist: table ready",
			Body:     "Hi {{1}}, your table at {{2}} is ready. Please come to the host stand.\n\nThank you for waiting.",
			Examples: []string{"Priya", "Spice Route Cafe"}, Footer: "Sent by Restrodine"},
		{Name: "rd_invoice", Purpose: "Bill after payment, with the PDF", Header: "DOCUMENT",
			Body:     "Thank you for visiting {{1}}. Your bill {{2}} for {{3}} is ready.\n\nTap the button below to see the full bill.",
			Examples: []string{"Spice Route Cafe", "B-1042", "₹1,180.00"}, Footer: "Sent by Restrodine",
			Button: &waButton{Text: "View bill", URL: web + "/r/{{1}}", Example: web + "/r/spice-route-cafe/order/7f3a9c2e"}},
		{Name: "rd_report_pdf", Purpose: "Sales report to the owner, with the PDF", Header: "DOCUMENT",
			Body:     "Here is your {{1}} sales report for {{2}} ({{3}}).\n\nSales: {{4}}\nBills: {{5}}\nAverage bill: {{6}}\nTop item: {{7}}\n\nThe full report is attached as a PDF. You get it because it is switched on in Restrodine under Messages.",
			Examples: []string{"monthly", "Spice Route Cafe", "November 2026", "₹13,15,965.00", "2412", "₹545.59", "Paneer Tikka"}, Footer: "Sent by Restrodine",
			Button: &waButton{Text: "Open reports", URL: web + "/app/reports"}},
	}
}

// platformTemplateFor names the template an event is sent with from Restrodine's number.
func platformTemplateFor(event string) string {
	if strings.HasPrefix(event, "report_") {
		return "rd_report_pdf"
	}
	if event == "bill_sent" {
		return "rd_invoice"
	}
	return "rd_" + event
}

// platformParams orders an event's values for Restrodine's template (see platformTemplates). Meta refuses an
// empty parameter, so every value is filled.
func platformParams(event, restaurant, p1, p2, p3 string) []string {
	switch event {
	case "order_ready":
		where := "Please collect it at the counter."
		switch p2 {
		case "dine_in":
			where = "It's on its way to your table."
		case "delivery":
			where = "It will leave with a driver shortly."
		}
		return []string{p1, restaurant, where}
	case "out_for_delivery":
		who := "It will reach you soon."
		if p2 != "" {
			who = "Your delivery partner is " + p2 + "."
		}
		return []string{p1, restaurant, who}
	case "booking_confirmed":
		return []string{restaurant, p1, p2}
	case "table_ready":
		return []string{nonEmpty(p1, "there"), restaurant}
	}
	return []string{restaurant}
}

func nonEmpty(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}

// ---------------------------------------------------------------- Meta's Graph API

type graphError struct {
	Error struct {
		Message  string `json:"message"`
		UserMsg  string `json:"error_user_msg"`
		UserHead string `json:"error_user_title"`
		Code     int    `json:"code"`
	} `json:"error"`
}

// graph calls Meta's Graph API with the platform token and decodes the answer into out.
func graph(ctx context.Context, method, path, token string, body, out any) error {
	var rd *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	} else {
		rd = bytes.NewReader(nil)
	}
	req, _ := http.NewRequestWithContext(ctx, method, providerBase("RD_WHATSAPP_BASE", "https://graph.facebook.com")+"/"+graphVersion+"/"+path, rd)
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	var ge graphError
	res, err := msgClient.Do(req)
	if err != nil {
		return fmt.Errorf("couldn't reach Meta: %w", err)
	}
	defer res.Body.Close()
	raw := new(bytes.Buffer)
	_, _ = raw.ReadFrom(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		_ = json.Unmarshal(raw.Bytes(), &ge)
		msg := ge.Error.UserMsg
		if msg == "" {
			msg = ge.Error.Message
		}
		if msg == "" {
			msg = fmt.Sprintf("Meta answered %d", res.StatusCode)
		}
		return errors.New(msg)
	}
	if out != nil {
		return json.Unmarshal(raw.Bytes(), out)
	}
	return nil
}

type metaTemplate struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Language string `json:"language"`
	Category string `json:"category"`
	Reason   string `json:"rejected_reason"`
}

func metaTemplates(ctx context.Context, p *platformWA, token string) (map[string]metaTemplate, error) {
	var out struct {
		Data []metaTemplate `json:"data"`
	}
	if err := graph(ctx, "GET", url.PathEscape(p.WabaID)+"/message_templates?fields=name,status,language,category,rejected_reason&limit=200", token, nil, &out); err != nil {
		return nil, err
	}
	m := map[string]metaTemplate{}
	for _, t := range out.Data {
		if t.Language == platformLang || m[t.Name].Name == "" {
			m[t.Name] = t
		}
	}
	return m, nil
}

// ---------------------------------------------------------------- platform admin

var digitsID = regexp.MustCompile(`^[0-9]{5,25}$`)

func (s *Server) adminGetWhatsApp(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return err
	}
	type tplOut struct {
		waTemplateDef
		Status string `json:"status"` // "" not submitted, APPROVED, PENDING, REJECTED, PAUSED, DISABLED
		Reason string `json:"reason"`
	}
	defs := s.platformTemplates()
	list := make([]tplOut, 0, len(defs))
	var metaErr string
	var found map[string]metaTemplate
	if token, _ := s.open(p.token); token != "" && p.WabaID != "" {
		ctx2, cancel := context.WithTimeout(ctx, 10*time.Second)
		found, err = metaTemplates(ctx2, p, token)
		cancel()
		if err != nil {
			metaErr = err.Error()
		}
	}
	for _, d := range defs {
		t := tplOut{waTemplateDef: d}
		if m, ok := found[d.Name]; ok {
			t.Status, t.Reason = m.Status, m.Reason
		}
		list = append(list, t)
	}
	var using int
	var sent30 int
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM messaging_settings WHERE wa_enabled AND wa_via='restrodine'`).Scan(&using)
	_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM message_outbox x JOIN messaging_settings m ON m.restaurant_id=x.restaurant_id
		WHERE x.channel='whatsapp' AND m.wa_via='restrodine' AND x.status='sent' AND x.sent_at > now() - interval '30 days'`).Scan(&sent30)
	return ok(w, map[string]any{"settings": p, "hasToken": len(p.token) > 0, "canStore": len(s.Cfg.AppSecret) >= 32,
		"templates": list, "metaError": metaErr, "restaurantsUsing": using, "sent30": sent30, "language": platformLang})
}

func (s *Server) adminPutWhatsApp(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var b struct {
		platformWA
		Token string `json:"token"` // empty: keep the saved one
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	old, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return err
	}
	b.AppID, b.BusinessID, b.WabaID, b.PhoneNumberID = strings.TrimSpace(b.AppID), strings.TrimSpace(b.BusinessID), strings.TrimSpace(b.WabaID), strings.TrimSpace(b.PhoneNumberID)
	b.DisplayPhone, b.Token = strings.TrimSpace(b.DisplayPhone), strings.TrimSpace(b.Token)
	for _, f := range []struct{ key, v, label string }{{"appId", b.AppID, "App ID"}, {"businessId", b.BusinessID, "Business ID"}, {"wabaId", b.WabaID, "WhatsApp Business Account ID"}, {"phoneNumberId", b.PhoneNumberID, "Phone number ID"}} {
		if f.v != "" && !digitsID.MatchString(f.v) {
			return invalid(f.key, "The "+f.label+" is a long number. Copy it again from Meta.")
		}
	}
	if len(b.DisplayPhone) > 30 {
		return invalid("displayPhone", "Enter the number as guests see it, such as +91 89368 87760.")
	}
	if len(b.Token) > 1000 || strings.ContainsAny(b.Token, " \n\t") {
		return invalid("token", "That doesn't look like an access token. Copy it again.")
	}
	if b.Enabled {
		switch {
		case b.WabaID == "":
			return invalid("wabaId", "Enter the WhatsApp Business Account ID.")
		case b.PhoneNumberID == "":
			return invalid("phoneNumberId", "Enter the phone number ID. Check connection lists the account's numbers with their IDs.")
		case b.Token == "" && len(old.token) == 0:
			return invalid("token", "Enter the access token.")
		}
	}
	token := sealedText(old.token)
	if b.Token != "" {
		if token, err = s.sealText(b.Token); err != nil {
			return Err(500, "cannot_store", "Keys can't be stored on this server yet. Set APP_SECRET.")
		}
	}
	_, err = s.DB.Exec(ctx, `INSERT INTO platform_whatsapp (id, enabled, app_id, business_id, waba_id, phone_number_id, display_phone, token, updated_at)
		VALUES (true,$1,$2,$3,$4,$5,$6,$7,now())
		ON CONFLICT (id) DO UPDATE SET enabled=$1, app_id=$2, business_id=$3, waba_id=$4, phone_number_id=$5, display_phone=$6, token=$7, updated_at=now()`,
		b.Enabled, nullable(b.AppID), nullable(b.BusinessID), nullable(b.WabaID), nullable(b.PhoneNumberID), nullable(b.DisplayPhone), token)
	if err != nil {
		return err
	}
	forgetPlatformWA()
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "whatsapp.platform", map[string]any{"enabled": b.Enabled, "wabaId": b.WabaID, "phoneNumberId": b.PhoneNumberID, "tokenChanged": b.Token != ""})
	return ok(w, map[string]any{"ok": true})
}

// adminCheckWhatsApp asks Meta about the saved account: its numbers (with their IDs) and the chosen number.
func (s *Server) adminCheckWhatsApp(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return err
	}
	token, _ := s.open(p.token)
	if token == "" || p.WabaID == "" {
		return invalid("wabaId", "Save the WhatsApp Business Account ID and the access token first.")
	}
	type number struct {
		ID       string `json:"id"`
		Display  string `json:"display_phone_number"`
		Name     string `json:"verified_name"`
		Quality  string `json:"quality_rating"`
		Status   string `json:"status"`
		NameOK   string `json:"name_status"`
		Platform string `json:"platform_type"`
	}
	var nums struct {
		Data []number `json:"data"`
	}
	problems := []string{}
	if err := graph(ctx, "GET", url.PathEscape(p.WabaID)+"/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,status,name_status,platform_type", token, nil, &nums); err != nil {
		problems = append(problems, "WhatsApp Business Account "+p.WabaID+": "+err.Error())
	}
	var phone *number
	if p.PhoneNumberID != "" {
		var n number
		if err := graph(ctx, "GET", url.PathEscape(p.PhoneNumberID)+"?fields=id,display_phone_number,verified_name,quality_rating,status,name_status,platform_type", token, nil, &n); err != nil {
			problems = append(problems, "Phone number ID "+p.PhoneNumberID+": "+err.Error())
		} else {
			phone = &n
		}
	}
	var checkErr *string
	if len(problems) > 0 {
		v := truncate(strings.Join(problems, " · "), 500)
		checkErr = &v
	}
	_, _ = s.DB.Exec(ctx, `UPDATE platform_whatsapp SET checked_at=now(), check_error=$1 WHERE id`, checkErr)
	if phone != nil && p.DisplayPhone == "" && phone.Display != "" {
		_, _ = s.DB.Exec(ctx, `UPDATE platform_whatsapp SET display_phone=$1 WHERE id`, phone.Display)
	}
	forgetPlatformWA()
	return ok(w, map[string]any{"numbers": nums.Data, "phone": phone, "problems": problems})
}

// adminSubmitTemplate sends one of Restrodine's templates to Meta for review.
func (s *Server) adminSubmitTemplate(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return err
	}
	token, _ := s.open(p.token)
	if token == "" || p.WabaID == "" {
		return invalid("wabaId", "Save the WhatsApp Business Account ID and the access token first.")
	}
	var def *waTemplateDef
	for _, d := range s.platformTemplates() {
		if d.Name == r.PathValue("name") {
			def = &d
			break
		}
	}
	if def == nil {
		return Err(404, "not_found", "No such template.")
	}
	body := map[string]any{"type": "BODY", "text": def.Body}
	if len(def.Examples) > 0 {
		body["example"] = map[string]any{"body_text": [][]string{def.Examples}}
	}
	components := []any{}
	if def.Header == "DOCUMENT" {
		if p.AppID == "" {
			return invalid("appId", "Save the App ID first: Meta needs it to take the sample PDF.")
		}
		sample, err := s.renderBillPDF(sampleBillDoc())
		sampleName := "sample-bill.pdf"
		if def.Name == "rd_report_pdf" {
			sample, err = s.renderReportPDF(sampleReportDoc())
			sampleName = "sample-sales-report.pdf"
		}
		if err != nil {
			return err
		}
		handle, err := metaUpload(ctx, p.AppID, token, sampleName, "application/pdf", sample)
		if err != nil {
			return Err(502, "meta_error", "Meta didn't take the sample PDF: "+err.Error())
		}
		components = append(components, map[string]any{"type": "HEADER", "format": "DOCUMENT", "example": map[string]any{"header_handle": []string{handle}}})
	}
	components = append(components, body)
	if def.Footer != "" {
		components = append(components, map[string]any{"type": "FOOTER", "text": def.Footer})
	}
	if def.Button != nil {
		btn := map[string]any{"type": "URL", "text": def.Button.Text, "url": def.Button.URL}
		if strings.Contains(def.Button.URL, "{{1}}") {
			btn["example"] = []string{def.Button.Example}
		}
		components = append(components, map[string]any{"type": "BUTTONS", "buttons": []any{btn}})
	}
	var out struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if err := graph(ctx, "POST", url.PathEscape(p.WabaID)+"/message_templates", token,
		map[string]any{"name": def.Name, "language": platformLang, "category": "UTILITY", "components": components}, &out); err != nil {
		return Err(502, "meta_error", "Meta didn't accept the template: "+err.Error())
	}
	u := userOf(r)
	s.audit(ctx, nil, &u.ID, clientIP(r), "whatsapp.template_submitted", map[string]any{"name": def.Name, "status": out.Status})
	return ok(w, map[string]any{"status": out.Status})
}

// adminTestWhatsApp sends one approved template, filled with its examples, to a number now.
func (s *Server) adminTestWhatsApp(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if err := s.rateLimit("watest:platform", 20, time.Hour); err != nil {
		return err
	}
	var b struct {
		Phone    string `json:"phone"`
		Template string `json:"template"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	p, err := loadPlatformWA(ctx, s.DB)
	if err != nil {
		return err
	}
	token, _ := s.open(p.token)
	if token == "" || p.PhoneNumberID == "" {
		return invalid("phone", "Save the phone number ID and the access token first.")
	}
	to := e164(b.Phone, "IN")
	if to == "" {
		return invalid("phone", "Enter a mobile number with its country code.")
	}
	msg := outMessage{Channel: "whatsapp", To: to}
	tpl := msgTemplate{Name: b.Template, Lang: platformLang}
	if b.Template == "hello_world" {
		tpl.Lang = "en_US" // Meta's sample template, in every new account
	} else {
		found := false
		for _, d := range s.platformTemplates() {
			if d.Name == b.Template {
				found = true
				msg.Params = d.Examples
				if d.Name == "rd_invoice" {
					msg.Document, msg.DocumentName = strings.TrimRight(s.Cfg.WebURL, "/")+"/api/public/sample-bill.pdf", "Bill B-1042.pdf"
				}
				if d.Name == "rd_report_pdf" {
					msg.Document, msg.DocumentName = strings.TrimRight(s.Cfg.WebURL, "/")+"/api/public/sample-report.pdf", "Monthly sales report November 2026.pdf"
				}
				if d.Button != nil && strings.Contains(d.Button.URL, "{{1}}") {
					msg.Button = strings.TrimPrefix(d.Button.Example, strings.TrimSuffix(d.Button.URL, "{{1}}"))
				}
			}
		}
		if !found {
			return invalid("template", "Choose a template.")
		}
	}
	id, err := whatsappSend(ctx, p.PhoneNumberID, token, tpl, msg)
	if err != nil {
		return Err(502, "meta_error", "WhatsApp didn't send it: "+err.Error())
	}
	return ok(w, map[string]any{"providerId": id})
}

// ---------------------------------------------------------------- sales reports to the owner

var reportWords = map[string]string{"daily": "daily", "weekly": "weekly", "monthly": "monthly"}

// RunReports queues each restaurant's daily, weekly and monthly WhatsApp sales reports once their hour
// has come: daily for yesterday, weekly on Mondays for last week, monthly on the 1st for last month.
func (s *Server) RunReports(ctx context.Context) {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		if err := s.queueReports(ctx); err != nil && ctx.Err() == nil {
			log.Printf("reports: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Server) queueReports(ctx context.Context) error {
	rows, err := s.DB.Query(ctx, `SELECT m.restaurant_id, re.name, re.timezone, re.currency, m.report_freqs, m.report_phones, m.report_hour, re.country
		FROM messaging_settings m JOIN restaurants re ON re.id=m.restaurant_id JOIN plans p ON p.id=re.plan_id
		WHERE m.wa_enabled AND cardinality(m.report_freqs) > 0 AND cardinality(m.report_phones) > 0
			AND re.status IN ('trialing','active','past_due') AND 'whatsapp' = ANY(p.features)`)
	if err != nil {
		return err
	}
	type rest struct {
		id, name, tz, currency string
		country                *string
		freqs, phones          []string
		hour                   int
	}
	var list []rest
	for rows.Next() {
		var x rest
		if err := rows.Scan(&x.id, &x.name, &x.tz, &x.currency, &x.freqs, &x.phones, &x.hour, &x.country); err != nil {
			rows.Close()
			return err
		}
		list = append(list, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, x := range list {
		now := localNow(x.tz)
		if now.Hour() < x.hour {
			continue
		}
		today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
		for _, f := range x.freqs {
			var from time.Time
			switch f {
			case "daily":
				from = today.AddDate(0, 0, -1)
			case "weekly":
				if now.Weekday() != time.Monday {
					continue
				}
				from = today.AddDate(0, 0, -7)
			case "monthly":
				if now.Day() != 1 {
					continue
				}
				from = today.AddDate(0, -1, 0)
			default:
				continue
			}
			// One restaurant's trouble doesn't hold up everyone else's reports: it is tried again next tick.
			if err := s.queueReport(ctx, x.id, x.name, x.currency, deref(x.country), f, reportLabel(f, from, today), from, today, x.phones); err != nil {
				slog.Error("sales report", "restaurant", x.id, "freq", f, "err", err)
			}
		}
	}
	return nil
}

// queueReport sends one period's report once: the run and its messages are written together, so a failure
// part-way leaves nothing behind and the next tick tries again.
func (s *Server) queueReport(ctx context.Context, rid, name, currency, country, freq, label string, from, to time.Time, phones []string) error {
	var done bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM report_runs WHERE restaurant_id=$1 AND freq=$2 AND period_start=$3)`, rid, freq, from.Format("2006-01-02")).Scan(&done); err != nil || done {
		return err
	}
	sc := &reportScope{Restaurant: rid}
	tot, err := s.totals(ctx, sc, from, to)
	if err != nil {
		return err
	}
	wh, args := sc.where(from, to)
	top := "No sales"
	// Ranked by takings, like the PDF's top items.
	_ = s.DB.QueryRow(ctx, `SELECT i.name FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.voided_at IS NULL AND `+wh+`
		GROUP BY i.name ORDER BY sum(i.line_total) DESC LIMIT 1`, args...).Scan(&top)
	params := []string{reportWords[freq], name, label, formatMoney(tot.Net, currency), fmt.Sprint(tot.Bills), formatMoney(tot.Average, currency), top}
	body := fmt.Sprintf("%s %s sales report (%s): sales %s, %d bills, average %s, top item %s.", name, freq, label, params[3], tot.Bills, params[5], top)

	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	token := randomToken(24)
	var runID string
	err = tx.QueryRow(ctx, `INSERT INTO report_runs (restaurant_id, freq, period_start, period_end, token) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
		rid, freq, from.Format("2006-01-02"), to.Format("2006-01-02"), token).Scan(&runID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // another worker got there first
	}
	if err != nil {
		return err
	}
	doc := strings.TrimRight(s.Cfg.WebURL, "/") + "/api/public/reports/" + token + ".pdf"
	for _, ph := range phones {
		to := e164(ph, country)
		if to == "" {
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO message_outbox (restaurant_id, channel, to_phone, event, params, body, ref_id, document, button) VALUES ($1,'whatsapp',$2,$3,$4,$5,$6,$7,$8)
			ON CONFLICT (ref_id, event, channel, to_phone) WHERE ref_id IS NOT NULL DO NOTHING`, rid, to, "report_"+freq, params, body, runID, doc, reportFileName(freq, label)); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// metaUpload puts a file in Meta's resumable upload (for a template's example header) and returns its handle.
func metaUpload(ctx context.Context, appID, token, name, mime string, data []byte) (string, error) {
	var start struct {
		ID string `json:"id"`
	}
	q := url.Values{"file_name": {name}, "file_length": {fmt.Sprint(len(data))}, "file_type": {mime}}
	if err := graph(ctx, "POST", url.PathEscape(appID)+"/uploads?"+q.Encode(), token, nil, &start); err != nil {
		return "", err
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", providerBase("RD_WHATSAPP_BASE", "https://graph.facebook.com")+"/"+graphVersion+"/"+start.ID, bytes.NewReader(data))
	req.Header.Set("Authorization", "OAuth "+token)
	req.Header.Set("file_offset", "0")
	res, err := msgClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var out struct {
		H string `json:"h"`
		graphError
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	_ = json.Unmarshal(raw, &out)
	if out.H == "" {
		if out.Error.Message != "" {
			return "", errors.New(out.Error.Message)
		}
		return "", fmt.Errorf("Meta answered %d", res.StatusCode)
	}
	return out.H, nil
}

// sampleBillDoc is a made-up bill, for the PDF Meta reviews with the bill template and the admin's test.
func sampleBillDoc() map[string]any {
	str := func(v string) *string { return &v }
	billed := time.Date(2026, 12, 9, 20, 15, 0, 0, time.FixedZone("IST", 19800))
	bill := &billOut{BillNo: str("B-1042"), BilledAt: &billed, Subtotal: 112400, TaxTotal: 5620, Total: 118000, Paid: 118000,
		Taxes:    []taxLine{{Name: "CGST", RateBp: 250, Amount: 2810}, {Name: "SGST", RateBp: 250, Amount: 2810}},
		Rounding: -20, Payments: []paymentOut{{Method: "upi", Kind: "payment", Amount: 118000}}}
	items := []orderItemOut{
		{Name: "Paneer Tikka", Quantity: 2, Unit: 28000, Total: 56000},
		{Name: "Butter Naan", Quantity: 4, Unit: 6000, Total: 24000},
		{Name: "Dal Makhani", Quantity: 1, Unit: 26000, Total: 26000},
		{Name: "Masala Chai", Quantity: 2, Unit: 3200, Total: 6400},
	}
	return map[string]any{
		"docType": "TAX INVOICE", "duplicate": false, "logo": "", "currency": "INR", "header": "", "footer": "Thank you for dining with us!",
		"gst":        map[string]any{"legalName": "Spice Route Foods LLP", "fssai": "11223344556677", "scheme": "regular", "sac": restaurantSAC},
		"restaurant": map[string]any{"name": "Spice Route Cafe", "address": "12 MG Road, Bengaluru 560001", "phone": "+91 98765 43210", "taxId": "29ABCDE1234F1Z5", "country": "IN", "timezone": "Asia/Kolkata"},
		"order":      map[string]any{"number": 47, "type": "dine_in", "table": str("T4"), "customerName": str("Priya"), "createdAt": billed},
		"items":      items, "bill": bill,
	}
}

// sampleBillPDF serves the made-up bill: WhatsApp fetches it for the admin's test message.
func (s *Server) sampleBillPDF(w http.ResponseWriter, r *http.Request) error {
	b, err := samplePDF(&sampleBill, func() ([]byte, error) { return s.renderBillPDF(sampleBillDoc()) })
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Header().Set("Content-Disposition", `inline; filename="Bill B-1042.pdf"`)
	_, err = w.Write(b)
	return err
}
