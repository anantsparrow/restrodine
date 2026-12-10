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
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// SMS and WhatsApp messages to guests: "your order is ready", "your order is on its way", "your table is booked".
//
// Nothing sends a message directly. A worker reads the order and booking history every few seconds and queues
// one message per event and channel (a unique index makes that exactly once), then sends what is due through
// the restaurant's own Twilio, MSG91 or WhatsApp Cloud API account, retrying failures with back-off.
// Reading the history rather than hooking each code path means every way an order becomes ready is covered.

var messageEvents = []struct{ Key, Label, Example string }{
	{"order_ready", "Order ready", "Spice Route Cafe: your order #47 is ready. Please collect it at the counter."},
	{"out_for_delivery", "Out for delivery", "Spice Route Cafe: your order #47 is on its way."},
	{"booking_confirmed", "Booking confirmed", "Spice Route Cafe: your table for 4 is booked for Fri 6 Dec, 8:00 pm."},
	{"table_ready", "Waitlist: table ready", "Spice Route Cafe: Priya, your table is ready. Please come to the host stand."},
	{"bill_sent", "Bill after payment (WhatsApp)", "Thank you for visiting Spice Route Cafe. Your bill B-1042 for ₹1,180.00 is ready. [View bill]"},
}

const messagesPerDay = 2000 // a restaurant's cap, so a mistake can't run up a large bill with their provider

type msgTemplate struct {
	Name string `json:"name"`
	Lang string `json:"lang"`
}

type messagingSettings struct {
	SMSEnabled   bool                   `json:"smsEnabled"`
	SMSProvider  string                 `json:"smsProvider"`
	SMSAccount   string                 `json:"smsAccount"`
	SMSSender    string                 `json:"smsSender"`
	SMSTemplates map[string]string      `json:"smsTemplates"` // MSG91: event -> template id
	WAEnabled    bool                   `json:"waEnabled"`
	WAPhoneID    string                 `json:"waPhoneId"`
	WATemplates  map[string]msgTemplate `json:"waTemplates"`
	Events       []string               `json:"events"`
	WAVia        string                 `json:"waVia"` // "restrodine": Restrodine's number; "own": the restaurant's Meta account
	ReportFreqs  []string               `json:"reportFreqs"`
	ReportPhones []string               `json:"reportPhones"`
	ReportHour   int                    `json:"reportHour"`
	billsSince   *time.Time
	smsSecret    []byte
	waToken      []byte
}

func loadMessaging(ctx context.Context, q dbtx, rid string) (*messagingSettings, error) {
	m := &messagingSettings{SMSTemplates: map[string]string{}, WATemplates: map[string]msgTemplate{}, Events: []string{"order_ready", "booking_confirmed", "out_for_delivery", "table_ready"},
		WAVia: "restrodine", ReportFreqs: []string{}, ReportPhones: []string{}, ReportHour: 9}
	var provider, account, sender, phoneID, smsSecret, waToken *string
	var waT, smsT []byte
	err := q.QueryRow(ctx, `SELECT sms_enabled, sms_provider, sms_account, sms_secret, sms_sender, wa_enabled, wa_phone_id, wa_token, wa_templates, sms_templates, events,
			wa_via, report_freqs, report_phones, report_hour, bills_since
		FROM messaging_settings WHERE restaurant_id=$1`, rid).
		Scan(&m.SMSEnabled, &provider, &account, &smsSecret, &sender, &m.WAEnabled, &phoneID, &waToken, &waT, &smsT, &m.Events,
			&m.WAVia, &m.ReportFreqs, &m.ReportPhones, &m.ReportHour, &m.billsSince)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	m.SMSProvider, m.SMSAccount, m.SMSSender, m.WAPhoneID = deref(provider), deref(account), deref(sender), deref(phoneID)
	_ = json.Unmarshal(waT, &m.WATemplates)
	_ = json.Unmarshal(smsT, &m.SMSTemplates)
	if smsSecret != nil {
		m.smsSecret, _ = base64.StdEncoding.DecodeString(*smsSecret)
	}
	if waToken != nil {
		m.waToken, _ = base64.StdEncoding.DecodeString(*waToken)
	}
	return m, nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// ---------------------------------------------------------------- staff: settings and history

type outboxOut struct {
	ID      string     `json:"id"`
	Channel string     `json:"channel"`
	To      string     `json:"to"`
	Event   string     `json:"event"`
	Body    string     `json:"body"`
	Status  string     `json:"status"`
	Error   *string    `json:"error"`
	Tries   int        `json:"attempts"`
	At      time.Time  `json:"createdAt"`
	SentAt  *time.Time `json:"sentAt"`
}

func (s *Server) getMessaging(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	m, err := loadMessaging(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT id, channel, to_phone, event, body, status, error, attempts, created_at, sent_at FROM message_outbox
		WHERE restaurant_id=$1 ORDER BY created_at DESC LIMIT 50`, t.RestaurantID)
	if err != nil {
		return err
	}
	recent, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (outboxOut, error) {
		var o outboxOut
		return o, r.Scan(&o.ID, &o.Channel, &o.To, &o.Event, &o.Body, &o.Status, &o.Error, &o.Tries, &o.At, &o.SentAt)
	})
	if err != nil {
		return err
	}
	var sent, failed int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status='sent'), count(*) FILTER (WHERE status='failed') FROM message_outbox
		WHERE restaurant_id=$1 AND created_at > now() - interval '30 days'`, t.RestaurantID).Scan(&sent, &failed); err != nil {
		return err
	}
	events := []map[string]string{}
	for _, e := range messageEvents {
		events = append(events, map[string]string{"key": e.Key, "label": e.Label, "example": strings.ReplaceAll(e.Example, "Spice Route Cafe", t.Name)})
	}
	pw, err := s.platformWhatsApp(ctx)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{
		"platformWhatsapp": map[string]any{"live": pw.Enabled, "number": pw.DisplayPhone},
		"settings":         m, "hasSmsSecret": len(m.smsSecret) > 0, "hasWaToken": len(m.waToken) > 0,
		"planSms": t.Has("sms"), "planWhatsapp": t.Has("whatsapp"), "canStore": len(s.Cfg.AppSecret) >= 32,
		"events": events, "recent": recent, "sent30": sent, "failed30": failed, "dailyCap": messagesPerDay,
	})
}

func (s *Server) putMessaging(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		messagingSettings
		SMSSecret string `json:"smsSecret"` // empty: keep the stored one
		WAToken   string `json:"waToken"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	old, err := loadMessaging(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	b.SMSAccount, b.SMSSender, b.WAPhoneID = strings.TrimSpace(b.SMSAccount), strings.TrimSpace(b.SMSSender), strings.TrimSpace(b.WAPhoneID)
	b.SMSSecret, b.WAToken = strings.TrimSpace(b.SMSSecret), strings.TrimSpace(b.WAToken)
	if b.SMSEnabled && !t.Has("sms") {
		return Err(403, "feature", "SMS isn't on your plan.")
	}
	if b.WAEnabled && !t.Has("whatsapp") {
		return Err(403, "feature", "WhatsApp messages aren't on your plan.")
	}
	events := []string{}
	for _, e := range b.Events {
		if slices.ContainsFunc(messageEvents, func(x struct{ Key, Label, Example string }) bool { return x.Key == e }) && !slices.Contains(events, e) {
			events = append(events, e)
		}
	}
	if b.SMSProvider != "" && b.SMSProvider != "twilio" && b.SMSProvider != "msg91" {
		return invalid("smsProvider", "Choose Twilio or MSG91.")
	}
	if len(b.SMSAccount) > 100 || len(b.SMSSender) > 30 || len(b.WAPhoneID) > 40 || len(b.SMSSecret) > 300 || len(b.WAToken) > 600 {
		return invalid("smsAccount", "One of the values is too long. Paste it again.")
	}
	if b.SMSEnabled {
		switch {
		case b.SMSProvider == "":
			return invalid("smsProvider", "Choose the SMS provider you have an account with.")
		case b.SMSProvider == "twilio" && !strings.HasPrefix(b.SMSAccount, "AC"):
			return invalid("smsAccount", "Enter your Twilio account SID. It starts with AC.")
		case b.SMSProvider == "twilio" && b.SMSSender == "":
			return invalid("smsSender", "Enter the Twilio number or sender ID messages come from.")
		case b.SMSSecret == "" && len(old.smsSecret) == 0:
			return invalid("smsSecret", map[string]string{"twilio": "Enter your Twilio auth token.", "msg91": "Enter your MSG91 auth key."}[b.SMSProvider])
		}
		if b.SMSProvider == "msg91" {
			for _, e := range events {
				if strings.TrimSpace(b.SMSTemplates[e]) == "" {
					return invalid("smsTemplates", "MSG91 sends approved templates only. Enter a template ID for each message you switched on.")
				}
			}
		}
	}
	if b.WAVia != "own" {
		b.WAVia = "restrodine"
	}
	if b.ReportHour < 0 || b.ReportHour > 23 {
		return invalid("reportHour", "Choose an hour.")
	}
	freqs := []string{}
	for _, f := range b.ReportFreqs {
		if (f == "daily" || f == "weekly" || f == "monthly") && !slices.Contains(freqs, f) {
			freqs = append(freqs, f)
		}
	}
	phones := []string{}
	for _, ph := range b.ReportPhones {
		if strings.TrimSpace(ph) == "" {
			continue
		}
		e := e164(ph, t.Country)
		if e == "" {
			return invalid("reportPhones", ph+" isn't a mobile number.")
		}
		if !slices.Contains(phones, e) {
			phones = append(phones, e)
		}
	}
	if len(phones) > 5 {
		return invalid("reportPhones", "Send reports to up to 5 numbers.")
	}
	if len(freqs) > 0 && len(phones) == 0 {
		return invalid("reportPhones", "Enter the number the reports go to.")
	}
	if len(freqs) > 0 && !b.WAEnabled {
		return invalid("reportFreqs", "Reports come on WhatsApp: switch WhatsApp on too.")
	}
	if b.WAEnabled && b.WAVia == "restrodine" {
		pw, err := s.platformWhatsApp(ctx)
		if err != nil {
			return err
		}
		if !pw.Enabled {
			return invalid("waVia", "Restrodine's WhatsApp number isn't ready yet. Use your own WhatsApp account, or try again later.")
		}
	}
	if b.WAEnabled && b.WAVia == "own" {
		switch {
		case b.WAPhoneID == "":
			return invalid("waPhoneId", "Enter the phone number ID from WhatsApp Manager.")
		case b.WAToken == "" && len(old.waToken) == 0:
			return invalid("waToken", "Enter a WhatsApp access token.")
		}
		need := append([]string{}, events...)
		if len(freqs) > 0 {
			need = append(need, "report")
		}
		for _, e := range need {
			if e == "table_ready" {
				continue // goes by SMS with your own account
			}
			if strings.TrimSpace(b.WATemplates[e].Name) == "" {
				return invalid("waTemplates", "WhatsApp sends approved templates only. Enter a template name for each message you switched on.")
			}
		}
	}
	smsSecret, waToken := sealedText(old.smsSecret), sealedText(old.waToken)
	if b.SMSSecret != "" {
		if smsSecret, err = s.sealText(b.SMSSecret); err != nil {
			return Err(500, "cannot_store", "Keys can't be stored on this server yet. Ask support to set APP_SECRET.")
		}
	}
	if b.WAToken != "" {
		if waToken, err = s.sealText(b.WAToken); err != nil {
			return Err(500, "cannot_store", "Keys can't be stored on this server yet. Ask support to set APP_SECRET.")
		}
	}
	waT, _ := json.Marshal(cleanTemplates(b.WATemplates))
	smsT, _ := json.Marshal(cleanIDs(b.SMSTemplates))
	// Bills go out only for bills made after sending them was switched on.
	billsSince := old.billsSince
	billsOn := b.WAEnabled && slices.Contains(events, "bill_sent")
	if !billsOn {
		billsSince = nil
	} else if billsSince == nil {
		now := time.Now()
		billsSince = &now
	}
	_, err = s.DB.Exec(ctx, `INSERT INTO messaging_settings (restaurant_id, sms_enabled, sms_provider, sms_account, sms_secret, sms_sender, wa_enabled, wa_phone_id, wa_token, wa_templates, sms_templates, events,
			wa_via, report_freqs, report_phones, report_hour, bills_since, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now())
		ON CONFLICT (restaurant_id) DO UPDATE SET sms_enabled=$2, sms_provider=$3, sms_account=$4, sms_secret=$5, sms_sender=$6, wa_enabled=$7, wa_phone_id=$8, wa_token=$9,
			wa_templates=$10, sms_templates=$11, events=$12, wa_via=$13, report_freqs=$14, report_phones=$15, report_hour=$16, bills_since=$17, updated_at=now()`,
		t.RestaurantID, b.SMSEnabled, nullable(b.SMSProvider), nullable(b.SMSAccount), smsSecret, nullable(b.SMSSender), b.WAEnabled, nullable(b.WAPhoneID), waToken, waT, smsT, events,
		b.WAVia, freqs, phones, b.ReportHour, billsSince)
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "messaging.settings", map[string]any{"sms": b.SMSEnabled, "provider": b.SMSProvider, "whatsapp": b.WAEnabled, "via": b.WAVia, "events": events, "reports": freqs,
		"smsKeyChanged": b.SMSSecret != "", "waTokenChanged": b.WAToken != ""})
	return ok(w, map[string]any{"ok": true})
}

func cleanTemplates(in map[string]msgTemplate) map[string]msgTemplate {
	out := map[string]msgTemplate{}
	for k, v := range in {
		v.Name, v.Lang = strings.TrimSpace(v.Name), strings.TrimSpace(v.Lang)
		if v.Lang == "" {
			v.Lang = "en"
		}
		if v.Name != "" && len(v.Name) <= 120 && len(v.Lang) <= 10 {
			out[k] = v
		}
	}
	return out
}

func cleanIDs(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		if v = strings.TrimSpace(v); v != "" && len(v) <= 80 {
			out[k] = v
		}
	}
	return out
}

func (s *Server) sealText(plain string) (*string, error) {
	b, err := s.seal(plain)
	if err != nil {
		return nil, err
	}
	v := base64.StdEncoding.EncodeToString(b)
	return &v, nil
}

func sealedText(b []byte) *string {
	if len(b) == 0 {
		return nil
	}
	v := base64.StdEncoding.EncodeToString(b)
	return &v
}

// testMessage sends one message now and reports what the provider said, so a wrong key shows up at once.
func (s *Server) testMessage(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	if err := s.rateLimit("msgtest:"+t.RestaurantID, 10, time.Hour); err != nil {
		return err
	}
	var b struct {
		Channel string `json:"channel"`
		Phone   string `json:"phone"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	m, err := loadMessaging(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	to := e164(b.Phone, t.Country)
	if to == "" {
		return invalid("phone", "Enter a mobile number to send the test to.")
	}
	msg := outMessage{Channel: b.Channel, To: to, Event: "order_ready", Params: []string{t.Name, "1"}, Body: t.Name + ": this is a test message from Restrodine. Your messages are set up."}
	if b.Channel == "whatsapp" && m.WAVia == "restrodine" {
		msg.Params = platformParams("order_ready", t.Name, "1", "takeaway", "")
	}
	switch b.Channel {
	case "sms":
		if !m.SMSEnabled {
			return invalid("channel", "Switch SMS on and save first.")
		}
	case "whatsapp":
		if !m.WAEnabled {
			return invalid("channel", "Switch WhatsApp on and save first.")
		}
	default:
		return invalid("channel", "Choose SMS or WhatsApp.")
	}
	providerID, err := s.deliver(ctx, m, msg)
	if err != nil {
		return Err(502, "provider_error", "The provider didn't accept the message: "+err.Error())
	}
	return ok(w, map[string]any{"providerId": providerID})
}

// ---------------------------------------------------------------- the worker

// RunMessaging queues messages for new events and sends what is due, every few seconds.
func (s *Server) RunMessaging(ctx context.Context) {
	t := time.NewTicker(8 * time.Second)
	defer t.Stop()
	for {
		if err := s.queueMessages(ctx); err != nil && ctx.Err() == nil {
			log.Printf("messaging queue: %v", err)
		}
		if err := s.sendDue(ctx); err != nil && ctx.Err() == nil {
			log.Printf("messaging send: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// queueMessages turns recent events into outbox rows. Events older than 30 minutes are never messaged,
// so switching messages on doesn't text guests about yesterday.
func (s *Server) queueMessages(ctx context.Context) error {
	rows, err := s.DB.Query(ctx, `
		WITH ms AS (
			SELECT m.*, re.name AS rname, re.country, re.timezone, re.slug, re.currency, p.features FROM messaging_settings m
			JOIN restaurants re ON re.id=m.restaurant_id JOIN plans p ON p.id=re.plan_id
			WHERE ((m.sms_enabled AND 'sms' = ANY(p.features)) OR (m.wa_enabled AND 'whatsapp' = ANY(p.features))) AND re.status IN ('trialing','active','past_due')
		)
		SELECT ms.restaurant_id, ms.rname, ms.country, ms.timezone, ms.features, ms.sms_enabled, ms.wa_enabled, ms.wa_via, ev.event, ev.ref_id, ev.phone, ev.p1, ev.p2, ev.p3, ev.p4, ev.at
		FROM ms JOIN LATERAL (
			SELECT 'order_ready' AS event, o.id AS ref_id, coalesce(o.customer_phone, c.phone) AS phone, o.number::text AS p1, o.type AS p2, ''::text AS p3, ''::text AS p4, e.created_at AS at
			FROM order_events e JOIN orders o ON o.id=e.order_id LEFT JOIN customers c ON c.id=o.customer_id
			WHERE e.status='ready' AND e.created_at > now() - interval '30 minutes' AND o.restaurant_id=ms.restaurant_id AND 'order_ready' = ANY(ms.events)
			UNION ALL
			SELECT 'out_for_delivery', o.id, coalesce(o.customer_phone, c.phone), o.number::text, coalesce(d.name,''), '', '', e.created_at
			FROM order_events e JOIN orders o ON o.id=e.order_id LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN drivers d ON d.id=o.driver_id
			WHERE e.status='delivery_picked_up' AND e.created_at > now() - interval '30 minutes' AND o.restaurant_id=ms.restaurant_id AND 'out_for_delivery' = ANY(ms.events)
			UNION ALL
			SELECT 'booking_confirmed', r.id, r.phone, r.party_size::text, to_char(r.starts_at AT TIME ZONE ms.timezone, 'Dy FMDD Mon, FMHH12:MI am'), '', '', r.updated_at
			FROM reservations r
			WHERE r.status='confirmed' AND r.updated_at > now() - interval '30 minutes' AND r.starts_at > now() AND r.restaurant_id=ms.restaurant_id AND 'booking_confirmed' = ANY(ms.events)
			UNION ALL
			SELECT 'table_ready', w.id, w.phone, w.name, '', '', '', w.called_at
			FROM waitlist w
			WHERE w.status='called' AND w.called_at > now() - interval '30 minutes' AND w.restaurant_id=ms.restaurant_id AND 'table_ready' = ANY(ms.events)
			UNION ALL
			-- Bills: paid, made after sending them was switched on, at most 6 hours ago (bills made offline arrive late).
			SELECT 'bill_sent', o.id, coalesce(o.customer_phone, c.phone), o.bill_no, o.total::text, ms.currency, ms.slug || '/order/' || o.guest_token, o.billed_at
			FROM orders o LEFT JOIN customers c ON c.id=o.customer_id
			WHERE o.restaurant_id=ms.restaurant_id AND 'bill_sent' = ANY(ms.events) AND ms.wa_enabled AND 'whatsapp' = ANY(ms.features) AND ms.bills_since IS NOT NULL
				AND o.payment_status='paid' AND o.status <> 'cancelled' AND o.bill_no IS NOT NULL
				AND o.billed_at > greatest(now() - interval '6 hours', ms.bills_since)
		) ev ON true
		WHERE ev.phone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM message_outbox x WHERE x.ref_id=ev.ref_id AND x.event=ev.event)
		ORDER BY ev.at
		LIMIT 500`)
	if err != nil {
		return err
	}
	type pending struct {
		rid, name, country, via, event, ref, phone, p1, p2, p3, p4 string
		features                                                   []string
		sms, wa                                                    bool
	}
	var list []pending
	for rows.Next() {
		var p pending
		var tz string
		var at time.Time
		var country *string
		if err := rows.Scan(&p.rid, &p.name, &country, &tz, &p.features, &p.sms, &p.wa, &p.via, &p.event, &p.ref, &p.phone, &p.p1, &p.p2, &p.p3, &p.p4, &at); err != nil {
			rows.Close()
			return err
		}
		p.country = deref(country)
		list = append(list, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Every event picked up leaves an outbox row, sent or not, so it is never picked up again and can't
	// crowd out other restaurants' messages.
	notSent := func(p pending, to, why string) error {
		ch := "whatsapp"
		if !p.wa || !slices.Contains(p.features, "whatsapp") {
			ch = "sms"
		}
		if to == "" {
			to = truncate(p.phone, 30)
		}
		_, err := s.DB.Exec(ctx, `INSERT INTO message_outbox (restaurant_id, channel, to_phone, event, params, body, ref_id, status, error) VALUES ($1,$2,$3,$4,'{}','',$5,'failed',$6)
			ON CONFLICT (ref_id, event, channel, to_phone) WHERE ref_id IS NOT NULL DO NOTHING`, p.rid, ch, to, p.event, p.ref, why)
		return err
	}
	for _, p := range list {
		to := e164(p.phone, p.country)
		if to == "" {
			if err := notSent(p, "", "Not a phone number we can message."); err != nil {
				return err
			}
			continue
		}
		queued := 0
		params, body := messageText(p.event, p.name, p.p1, p.p2, p.p3)
		for _, ch := range []struct {
			name string
			on   bool
			feat string
		}{{"whatsapp", p.wa, "whatsapp"}, {"sms", p.sms, "sms"}} {
			if !ch.on || !slices.Contains(p.features, ch.feat) {
				continue
			}
			if p.event == "table_ready" && ch.name != "sms" && p.via != "restrodine" {
				continue // with the restaurant's own account, waitlist calls go by SMS only
			}
			if p.event == "bill_sent" && ch.name != "whatsapp" {
				continue // bills go on WhatsApp only
			}
			chParams, button := params, ""
			if ch.name == "whatsapp" && p.via == "restrodine" && p.event != "bill_sent" {
				chParams = platformParams(p.event, p.name, p.p1, p.p2, p.p3)
			}
			if p.event == "bill_sent" {
				button = p.p4
			}
			if _, err := s.DB.Exec(ctx, `INSERT INTO message_outbox (restaurant_id, channel, to_phone, event, params, body, ref_id, button) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
				ON CONFLICT (ref_id, event, channel, to_phone) WHERE ref_id IS NOT NULL DO NOTHING`, p.rid, ch.name, to, p.event, chParams, body, p.ref, nullable(button)); err != nil {
				return err
			}
			queued++
		}
		if queued == 0 {
			if err := notSent(p, to, "No channel is switched on for this message."); err != nil {
				return err
			}
		}
	}
	return nil
}

// messageText gives the template parameters and the plain text for an event.
func messageText(event, restaurant, p1, p2, p3 string) ([]string, string) {
	switch event {
	case "order_ready":
		where := "Please collect it at the counter."
		switch p2 {
		case "dine_in":
			where = "It's on its way to your table."
		case "delivery":
			where = "It will leave with a driver shortly."
		}
		return []string{restaurant, p1}, fmt.Sprintf("%s: your order #%s is ready. %s", restaurant, p1, where)
	case "out_for_delivery":
		if p2 != "" {
			return []string{restaurant, p1, p2}, fmt.Sprintf("%s: your order #%s is on its way with %s.", restaurant, p1, p2)
		}
		return []string{restaurant, p1, ""}, fmt.Sprintf("%s: your order #%s is on its way.", restaurant, p1)
	case "table_ready":
		return []string{restaurant, p1}, fmt.Sprintf("%s: %s, your table is ready. Please come to the host stand.", restaurant, p1)
	case "booking_confirmed":
		return []string{restaurant, p1, p2}, fmt.Sprintf("%s: your table for %s is booked for %s.", restaurant, p1, p2)
	case "bill_sent":
		// p1 the bill number, p2 the total in minor units, p3 the currency.
		var minor int64
		fmt.Sscan(p2, &minor)
		amount := formatMoney(minor, p3)
		return []string{restaurant, p1, amount}, fmt.Sprintf("Thank you for visiting %s. Your bill %s for %s is ready.", restaurant, p1, amount)
	}
	return []string{restaurant}, restaurant
}

// callingCodes covers the countries restaurants sign up from. A number without one gets the restaurant's.
var callingCodes = map[string]string{"IN": "91", "US": "1", "CA": "1", "GB": "44", "AE": "971", "SA": "966", "QA": "974", "KW": "965", "OM": "968", "BH": "973",
	"SG": "65", "MY": "60", "AU": "61", "NZ": "64", "LK": "94", "NP": "977", "BD": "880", "PK": "92", "ZA": "27", "KE": "254", "NG": "234", "DE": "49", "FR": "33", "IE": "353"}

// e164 turns a stored phone (digits, maybe without a country code) into +<code><number>.
func e164(phone, country string) string {
	d := normPhone(phone)
	if d == "" {
		return ""
	}
	if strings.HasPrefix(strings.TrimSpace(phone), "+") || strings.HasPrefix(d, "00") {
		d = strings.TrimPrefix(d, "00")
		return "+" + d
	}
	code := callingCodes[strings.ToUpper(country)]
	if code == "" {
		code = "91"
	}
	d = strings.TrimLeft(d, "0")
	// Ten digits or fewer is a national number; longer ones already carry their country code.
	if len(d) <= 10 {
		d = code + d
	}
	if len(d) < 8 || len(d) > 15 {
		return ""
	}
	return "+" + d
}

type outMessage struct {
	Channel string
	To      string
	Event   string
	Params  []string
	Body    string
	Button  string // the URL button's own part, for templates whose link ends in {{1}}
	// A PDF attached as the template's header (the bill): where WhatsApp fetches it, and its file name.
	Document, DocumentName string
}

// sendDue sends queued messages that are due. Rows are claimed with SKIP LOCKED so two API servers never send one twice.
func (s *Server) sendDue(ctx context.Context) error {
	// A message left "sending" by a crash goes back in the queue.
	if _, err := s.DB.Exec(ctx, `UPDATE message_outbox SET status='queued' WHERE status='sending' AND next_try_at < now() - interval '5 minutes'`); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `UPDATE message_outbox SET status='sending', attempts=attempts+1, next_try_at=now()
		WHERE id IN (SELECT id FROM message_outbox WHERE status='queued' AND next_try_at <= now() ORDER BY next_try_at LIMIT 25 FOR UPDATE SKIP LOCKED)
		RETURNING id, restaurant_id, channel, to_phone, event, params, body, attempts, coalesce(button,''), coalesce(document,'')`)
	if err != nil {
		return err
	}
	type job struct {
		id, rid  string
		msg      outMessage
		attempts int
	}
	var jobs []job
	for rows.Next() {
		var j job
		if err := rows.Scan(&j.id, &j.rid, &j.msg.Channel, &j.msg.To, &j.msg.Event, &j.msg.Params, &j.msg.Body, &j.attempts, &j.msg.Button, &j.msg.Document); err != nil {
			rows.Close()
			return err
		}
		jobs = append(jobs, j)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	settings := map[string]*messagingSettings{}
	for _, j := range jobs {
		m, okm := settings[j.rid]
		if !okm {
			if m, err = loadMessaging(ctx, s.DB, j.rid); err != nil {
				return err
			}
			settings[j.rid] = m
		}
		var sentToday int
		_ = s.DB.QueryRow(ctx, `SELECT count(*) FROM message_outbox WHERE restaurant_id=$1 AND status='sent' AND sent_at > now() - interval '1 day'`, j.rid).Scan(&sentToday)
		var providerID string
		var sendErr error
		switch {
		case sentToday >= messagesPerDay:
			sendErr = fmt.Errorf("the daily limit of %d messages was reached", messagesPerDay)
			j.attempts = 99
		case (j.msg.Channel == "sms" && !m.SMSEnabled) || (j.msg.Channel == "whatsapp" && !m.WAEnabled):
			sendErr = errors.New("switched off before it was sent")
			j.attempts = 99
		default:
			providerID, sendErr = s.deliver(ctx, m, j.msg)
		}
		if sendErr == nil {
			_, err = s.DB.Exec(ctx, `UPDATE message_outbox SET status='sent', sent_at=now(), provider_id=$2, error=NULL WHERE id=$1`, j.id, nullable(providerID))
		} else if j.attempts >= 4 || errors.Is(sendErr, errPermanent) {
			_, err = s.DB.Exec(ctx, `UPDATE message_outbox SET status='failed', error=$2 WHERE id=$1`, j.id, truncate(sendErr.Error(), 300))
		} else {
			// 1, 5 and 20 minutes between tries.
			wait := []time.Duration{time.Minute, 5 * time.Minute, 20 * time.Minute}[j.attempts-1]
			_, err = s.DB.Exec(ctx, `UPDATE message_outbox SET status='queued', error=$2, next_try_at=now()+$3::interval WHERE id=$1`, j.id, truncate(sendErr.Error(), 300), wait.String())
		}
		if err != nil {
			return err
		}
	}
	return nil
}

var errPermanent = errors.New("permanent")

type providerErr struct {
	msg       string
	permanent bool
}

func (e providerErr) Error() string        { return e.msg }
func (e providerErr) Is(target error) bool { return target == errPermanent && e.permanent }

// Provider addresses. Outside production they can point at a local stand-in for testing.
func providerBase(env, def string) string {
	if v := os.Getenv(env); v != "" && os.Getenv("APP_ENV") != "production" {
		return strings.TrimRight(v, "/")
	}
	return def
}

var msgClient = &http.Client{Timeout: 15 * time.Second}

func (s *Server) deliver(ctx context.Context, m *messagingSettings, msg outMessage) (string, error) {
	switch msg.Channel {
	case "sms":
		secret, err := s.open(m.smsSecret)
		if err != nil || secret == "" {
			return "", providerErr{"the SMS key can't be read. Enter it again under Messages", true}
		}
		if m.SMSProvider == "msg91" {
			return msg91Send(ctx, secret, m.SMSTemplates[msg.Event], m.SMSSender, msg)
		}
		return twilioSend(ctx, m.SMSAccount, secret, m.SMSSender, msg)
	case "whatsapp":
		if m.WAVia == "restrodine" {
			p, err := s.platformWhatsApp(ctx)
			if err != nil {
				return "", err
			}
			token, _ := s.open(p.token)
			if !p.Enabled || token == "" || p.PhoneNumberID == "" {
				return "", providerErr{"Restrodine's WhatsApp number is switched off for now", false}
			}
			if strings.HasPrefix(msg.Event, "report_") && msg.Document != "" {
				// For reports the outbox keeps the PDF's link in document and its file name in button.
				msg.DocumentName, msg.Button = msg.Button, ""
			}
			if msg.Event == "bill_sent" && msg.Button != "" {
				// The button's part is "<slug>/order/<guest token>"; the PDF is served by that token.
				if i := strings.LastIndex(msg.Button, "/"); i >= 0 {
					msg.Document = strings.TrimRight(s.Cfg.WebURL, "/") + "/api/public/orders/" + msg.Button[i+1:] + "/bill.pdf"
					name := "bill"
					if len(msg.Params) > 1 {
						name = "Bill " + strings.NewReplacer("/", "-", "\\", "-").Replace(msg.Params[1])
					}
					msg.DocumentName = name + ".pdf"
				}
			}
			return whatsappSend(ctx, p.PhoneNumberID, token, msgTemplate{Name: platformTemplateFor(msg.Event), Lang: platformLang}, msg)
		}
		token, err := s.open(m.waToken)
		if err != nil || token == "" {
			return "", providerErr{"the WhatsApp token can't be read. Enter it again under Messages", true}
		}
		key := msg.Event
		if strings.HasPrefix(key, "report_") {
			key = "report"
			msg.Button = "" // the file name, for Restrodine's template
		}
		msg.Document = "" // their own templates have no PDF header
		return whatsappSend(ctx, m.WAPhoneID, token, m.WATemplates[key], msg)
	}
	return "", providerErr{"unknown channel", true}
}

func twilioSend(ctx context.Context, sid, token, from string, msg outMessage) (string, error) {
	form := url.Values{"To": {msg.To}, "From": {from}, "Body": {msg.Body}}
	req, _ := http.NewRequestWithContext(ctx, "POST", providerBase("RD_TWILIO_BASE", "https://api.twilio.com")+"/2010-04-01/Accounts/"+url.PathEscape(sid)+"/Messages.json", strings.NewReader(form.Encode()))
	req.SetBasicAuth(sid, token)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var out struct {
		SID     string `json:"sid"`
		Message string `json:"message"`
	}
	return out.SID, call(req, &out, func() string { return out.Message })
}

func msg91Send(ctx context.Context, authKey, templateID, sender string, msg outMessage) (string, error) {
	if templateID == "" {
		return "", providerErr{"no MSG91 template ID for this message", true}
	}
	rcpt := map[string]string{"mobiles": strings.TrimPrefix(msg.To, "+")}
	for i, p := range msg.Params {
		rcpt[fmt.Sprintf("var%d", i+1)] = p
	}
	body, _ := json.Marshal(map[string]any{"template_id": templateID, "sender": sender, "short_url": "0", "recipients": []any{rcpt}})
	req, _ := http.NewRequestWithContext(ctx, "POST", providerBase("RD_MSG91_BASE", "https://control.msg91.com")+"/api/v5/flow/", bytes.NewReader(body))
	req.Header.Set("authkey", authKey)
	req.Header.Set("Content-Type", "application/json")
	var out struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	}
	if err := call(req, &out, func() string { return out.Message }); err != nil {
		return "", err
	}
	if out.Type == "error" {
		return "", providerErr{out.Message, true}
	}
	return out.Message, nil
}

func whatsappSend(ctx context.Context, phoneID, token string, tpl msgTemplate, msg outMessage) (string, error) {
	if tpl.Name == "" {
		return "", providerErr{"no WhatsApp template for this message", true}
	}
	params := []map[string]string{}
	for _, p := range msg.Params {
		if p != "" {
			params = append(params, map[string]string{"type": "text", "text": p})
		}
	}
	components := []any{}
	if msg.Document != "" {
		components = append(components, map[string]any{"type": "header", "parameters": []any{map[string]any{"type": "document",
			"document": map[string]string{"link": msg.Document, "filename": msg.DocumentName}}}})
	}
	if len(params) > 0 {
		components = append(components, map[string]any{"type": "body", "parameters": params})
	}
	if msg.Button != "" {
		components = append(components, map[string]any{"type": "button", "sub_type": "url", "index": "0", "parameters": []any{map[string]string{"type": "text", "text": msg.Button}}})
	}
	payload := map[string]any{"messaging_product": "whatsapp", "to": strings.TrimPrefix(msg.To, "+"), "type": "template",
		"template": map[string]any{"name": tpl.Name, "language": map[string]string{"code": tpl.Lang}, "components": components}}
	body, _ := json.Marshal(payload)
	req, _ := http.NewRequestWithContext(ctx, "POST", providerBase("RD_WHATSAPP_BASE", "https://graph.facebook.com")+"/v21.0/"+url.PathEscape(phoneID)+"/messages", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	var out struct {
		Messages []struct {
			ID string `json:"id"`
		} `json:"messages"`
		Error struct {
			Message string `json:"message"`
			Details struct {
				Details string `json:"details"`
			} `json:"error_data"`
		} `json:"error"`
	}
	if err := call(req, &out, func() string {
		if out.Error.Details.Details != "" {
			return out.Error.Message + ": " + out.Error.Details.Details
		}
		return out.Error.Message
	}); err != nil {
		return "", err
	}
	if len(out.Messages) == 0 {
		return "", providerErr{"WhatsApp returned no message id", false}
	}
	return out.Messages[0].ID, nil
}

// call sends a provider request. 4xx answers are the restaurant's setup (wrong key, unapproved template)
// and aren't retried; network errors and 5xx are.
func call(req *http.Request, out any, msg func() string) error {
	res, err := msgClient.Do(req)
	if err != nil {
		return providerErr{"couldn't reach the provider: " + err.Error(), false}
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	_ = json.Unmarshal(raw, out)
	if res.StatusCode >= 300 {
		m := msg()
		if m == "" {
			m = fmt.Sprintf("the provider answered %d", res.StatusCode)
		}
		return providerErr{m, res.StatusCode < 500 && res.StatusCode != 429}
	}
	return nil
}
