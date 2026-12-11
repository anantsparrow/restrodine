package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

// kotStyle is how the restaurant's kitchen tickets look. Stored as JSON in billing_settings.kot_style; keys
// left out keep their default, so new options never change a ticket the restaurant already set up.
type kotStyle struct {
	Token      string `json:"token"`      // "off", "takeaway" (takeaway and delivery) or "all": the order number, printed big
	Header     string `json:"header"`     // a line at the top, like KITCHEN COPY
	Station    bool   `json:"station"`    // the kitchen station
	Time       bool   `json:"time"`       // when the ticket was sent
	Guest      bool   `json:"guest"`      // the guest's name
	Covers     bool   `json:"covers"`     // how many guests at the table
	SentBy     bool   `json:"sentBy"`     // who sent it to the kitchen
	ItemSize   string `json:"itemSize"`   // "large" (tall letters) or "normal"
	ItemCount  bool   `json:"itemCount"`  // the number of items at the bottom
	OrderNote  bool   `json:"orderNote"`  // the order's note
	Restaurant bool   `json:"restaurant"` // the restaurant's name at the bottom
	Footer     string `json:"footer"`     // a line at the bottom, like Thank you!
	Feed       int    `json:"feed"`       // blank lines before the cut, 0 to 6
}

func defaultKotStyle() kotStyle {
	return kotStyle{Token: "off", Station: true, Time: true, Guest: true, ItemSize: "large", OrderNote: true, Restaurant: true, Footer: "Thank you!", Feed: 2}
}

// hasToken says whether an order (at a table or not) gets a token.
func (k kotStyle) hasToken(atTable bool) bool { return tokenFor(k.Token, atTable) }

func tokenFor(mode string, atTable bool) bool {
	return mode == "all" || (mode == "takeaway" && !atTable)
}

// clean keeps every value in range.
func (k *kotStyle) clean() {
	if k.Token != "takeaway" && k.Token != "all" {
		k.Token = "off"
	}
	if k.ItemSize != "normal" {
		k.ItemSize = "large"
	}
	k.Header = truncate(strings.TrimSpace(k.Header), 60)
	k.Footer = truncate(strings.TrimSpace(k.Footer), 120)
	k.Feed = min(max(k.Feed, 0), 6)
}

// parseKotStyle reads the stored JSON over the defaults.
func parseKotStyle(raw []byte) kotStyle {
	k := defaultKotStyle()
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &k)
	}
	k.clean()
	return k
}

func (s *Server) loadKotStyle(ctx context.Context, restaurantID string) kotStyle {
	var raw []byte
	_ = s.DB.QueryRow(ctx, `SELECT kot_style FROM billing_settings WHERE restaurant_id=$1`, restaurantID).Scan(&raw)
	return parseKotStyle(raw)
}

func (s *Server) getKotStyle(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	return ok(w, map[string]any{"style": s.loadKotStyle(r.Context(), t.RestaurantID), "defaults": defaultKotStyle(), "restaurant": t.Name})
}

func (s *Server) putKotStyle(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	k := defaultKotStyle()
	if err := decode(r, &k); err != nil {
		return err
	}
	k.clean()
	raw, err := json.Marshal(k)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO billing_settings (restaurant_id, kot_style) VALUES ($1, $2)
		ON CONFLICT (restaurant_id) DO UPDATE SET kot_style=EXCLUDED.kot_style, updated_at=now()`, t.RestaurantID, raw); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "kot_style.updated", nil)
	return ok(w, map[string]any{"style": k})
}

// ---------------------------------------------------------------- the guest's bill

// billStyle is the optional part of how bills look, set on the bill design page. What a bill must show by
// law (name, address, tax number, FSSAI, bill number and date, items, each tax and its rate, the total,
// DUPLICATE COPY on reprints) isn't in here: it is always printed. The other bill options (logo, header,
// footer, QR, who served, guest, tax base, SAC) are columns of billing_settings from before.
type billStyle struct {
	Token     string `json:"token"`     // "off", "takeaway" or "all": the order number, big, for the guest to listen for
	NameSize  string `json:"nameSize"`  // the restaurant's name: "large" or "normal"
	Phone     bool   `json:"phone"`     // the restaurant's phone number
	AddOns    bool   `json:"addOns"`    // each item's add-ons under it
	Rate      bool   `json:"rate"`      // a Rate (price each) column on receipt paper; A4 always has it
	ItemCount bool   `json:"itemCount"` // how many items, under the list
	Savings   bool   `json:"savings"`   // "You saved" when there was a discount
	Payments  bool   `json:"payments"`  // how it was paid, cash given and change
}

func defaultBillStyle() billStyle {
	return billStyle{Token: "off", NameSize: "large", Phone: true, AddOns: true, Payments: true}
}

func (b *billStyle) clean() {
	if b.Token != "takeaway" && b.Token != "all" {
		b.Token = "off"
	}
	if b.NameSize != "normal" {
		b.NameSize = "large"
	}
}

func parseBillStyle(raw []byte) billStyle {
	b := defaultBillStyle()
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &b)
	}
	b.clean()
	return b
}

func (s *Server) loadBillStyle(ctx context.Context, restaurantID string) billStyle {
	var raw []byte
	_ = s.DB.QueryRow(ctx, `SELECT bill_style FROM billing_settings WHERE restaurant_id=$1`, restaurantID).Scan(&raw)
	return parseBillStyle(raw)
}

func (s *Server) getBillStyle(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	// The restaurant's real details, for the preview's header: the default branch's, as on its bills.
	var name, country, tz, currency, scheme string
	var address, phone, legal, fssai, gstin *string
	if err := s.DB.QueryRow(ctx, `SELECT re.name, coalesce(b.address, re.address), coalesce(b.phone, re.phone), coalesce(b.legal_name, re.legal_name), coalesce(b.fssai, re.fssai),
			coalesce(b.gstin, re.tax_id), re.gst_scheme, re.country, re.timezone, re.currency
		FROM restaurants re LEFT JOIN branches b ON b.restaurant_id=re.id AND b.is_default WHERE re.id=$1`, t.RestaurantID).
		Scan(&name, &address, &phone, &legal, &fssai, &gstin, &scheme, &country, &tz, &currency); err != nil {
		return err
	}
	docType := "BILL"
	if country == "IN" && scheme == "composition" {
		docType = "BILL OF SUPPLY"
	} else if gstin != nil && *gstin != "" {
		docType = "TAX INVOICE"
	}
	// What the bill's "Pay and rate" QR can do here: the page shows each part, so nothing is a surprise.
	var gateway, feedbackOn bool
	var google *string
	_ = s.DB.QueryRow(ctx, `SELECT gateway IS NOT NULL AND gateway_secret IS NOT NULL FROM ordering_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&gateway)
	if err := s.DB.QueryRow(ctx, `SELECT enabled, google_review_url FROM feedback_settings WHERE restaurant_id=$1`, t.RestaurantID).Scan(&feedbackOn, &google); err != nil {
		feedbackOn = true // the default until the restaurant changes it
	}
	qr := map[string]any{
		"onlinePlan": t.Has("online_payments"), "gateway": gateway,
		"feedbackPlan": t.Has("feedback"), "feedbackOn": feedbackOn, "googleReviewUrl": google,
	}
	return ok(w, map[string]any{"style": s.loadBillStyle(ctx, t.RestaurantID), "defaults": defaultBillStyle(), "qr": qr,
		"restaurant": map[string]any{"name": name, "address": address, "phone": phone, "legalName": legal, "fssai": fssai, "gstin": gstin, "scheme": scheme,
			"country": country, "timezone": tz, "currency": currency, "logoUrl": mediaURL(s.restaurantLogo(ctx, t.RestaurantID)), "docType": docType}})
}

func (s *Server) putBillStyle(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	b := defaultBillStyle()
	if err := decode(r, &b); err != nil {
		return err
	}
	b.clean()
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO billing_settings (restaurant_id, bill_style) VALUES ($1, $2)
		ON CONFLICT (restaurant_id) DO UPDATE SET bill_style=EXCLUDED.bill_style, updated_at=now()`, t.RestaurantID, raw); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "bill_style.updated", nil)
	return ok(w, map[string]any{"style": b})
}
