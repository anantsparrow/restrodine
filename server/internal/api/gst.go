package api

import (
	"context"
	"net/http"
	"regexp"
	"strings"
)

/*
GST: who issues the bill. In India a restaurant has one GST registration (GSTIN) per state, so a branch in another
state carries its own GSTIN, legal name and bill series; branches without one bill under the restaurant's. Composition
dealers issue a "Bill of Supply" and may not charge GST. The bill keeps a snapshot of the seller's GSTIN and scheme
when it is numbered, so returns and reprints never change when settings do.
*/

var (
	gstinRe  = regexp.MustCompile(`^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`)
	fssaiRe  = regexp.MustCompile(`^[0-9]{14}$`)
	prefixRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,5}$`)
)

// SAC for restaurant service: "services provided by restaurants, cafes and similar eating facilities".
const restaurantSAC = "996331"

// gstStates names each GST state code (the first two digits of a GSTIN).
var gstStates = map[string]string{
	"01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
	"07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
	"14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
	"21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
	"27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
	"35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
}

// checkGSTIN validates the format, the state code and the check digit of a GSTIN.
func checkGSTIN(field, v string) (string, error) {
	g := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(v), " ", ""))
	if g == "" {
		return "", nil
	}
	if !gstinRe.MatchString(g) {
		return "", invalid(field, "A GSTIN is 15 characters, like 29ABCDE1234F1ZW.")
	}
	if _, ok := gstStates[g[:2]]; !ok {
		return "", invalid(field, "The first two digits of this GSTIN aren't a state code.")
	}
	const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	sum := 0
	for i := 0; i < 14; i++ {
		p := strings.IndexByte(chars, g[i]) * (1 + i%2)
		sum += p/36 + p%36
	}
	if chars[(36-sum%36)%36] != g[14] {
		return "", invalid(field, "This GSTIN has a typo: its last character doesn't match. Check it against your GST certificate.")
	}
	return g, nil
}

func checkFSSAI(field, v string) (string, error) {
	f := strings.ReplaceAll(strings.TrimSpace(v), " ", "")
	if f != "" && !fssaiRe.MatchString(f) {
		return "", invalid(field, "An FSSAI licence number is 14 digits.")
	}
	return f, nil
}

func stateOf(gstin *string) (code, name string) {
	if gstin == nil || len(*gstin) < 2 {
		return "", ""
	}
	return (*gstin)[:2], gstStates[(*gstin)[:2]]
}

// ---------------------------------------------------------------- settings

type gstBranch struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	IsDefault  bool    `json:"isDefault"`
	GSTIN      *string `json:"gstin"`
	LegalName  *string `json:"legalName"`
	FSSAI      *string `json:"fssai"`
	BillPrefix *string `json:"billPrefix"`
}

func (s *Server) getGST(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var name, scheme, country string
	var legal, gstin, fssai *string
	if err := s.DB.QueryRow(ctx, `SELECT name, legal_name, tax_id, fssai, gst_scheme, country FROM restaurants WHERE id=$1`, t.RestaurantID).Scan(&name, &legal, &gstin, &fssai, &scheme, &country); err != nil {
		return err
	}
	branches, err := s.gstBranches(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	bs, err := loadBillingSettings(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	var charging bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM tax_components c JOIN tax_groups g ON g.id=c.group_id WHERE g.restaurant_id=$1 AND c.rate_bp > 0)`, t.RestaurantID).Scan(&charging); err != nil {
		return err
	}
	return ok(w, map[string]any{
		"restaurant": map[string]any{"name": name, "legalName": legal, "gstin": gstin, "fssai": fssai, "scheme": scheme, "country": country},
		"branches":   branches, "billPrefix": bs.BillPrefix, "chargesTax": charging, "sac": restaurantSAC,
	})
}

func (s *Server) gstBranches(ctx context.Context, rid string) ([]gstBranch, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, name, is_default, gstin, legal_name, fssai, bill_prefix FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, rid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []gstBranch{}
	for rows.Next() {
		var b gstBranch
		if err := rows.Scan(&b.ID, &b.Name, &b.IsDefault, &b.GSTIN, &b.LegalName, &b.FSSAI, &b.BillPrefix); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Server) putGST(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		LegalName string `json:"legalName"`
		GSTIN     string `json:"gstin"`
		FSSAI     string `json:"fssai"`
		Scheme    string `json:"scheme"`
		Branches  []struct {
			ID         string `json:"id"`
			GSTIN      string `json:"gstin"`
			LegalName  string `json:"legalName"`
			FSSAI      string `json:"fssai"`
			BillPrefix string `json:"billPrefix"`
		} `json:"branches"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(strings.TrimSpace(b.LegalName)) > 120 {
		return invalid("legalName", "Keep the legal name under 120 characters.")
	}
	gstin, err := checkGSTIN("gstin", b.GSTIN)
	if err != nil {
		return err
	}
	fssai, err := checkFSSAI("fssai", b.FSSAI)
	if err != nil {
		return err
	}
	if b.Scheme != "regular" && b.Scheme != "composition" {
		return invalid("scheme", "Choose regular or composition.")
	}
	if b.Scheme == "composition" {
		var charging bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM tax_components c JOIN tax_groups g ON g.id=c.group_id WHERE g.restaurant_id=$1 AND c.rate_bp > 0)`, t.RestaurantID).Scan(&charging); err != nil {
			return err
		}
		if charging {
			return invalid("scheme", "Composition dealers can't charge GST on bills. Set every tax group to 0% in Taxes and bills first.")
		}
	}
	bs, err := loadBillingSettings(ctx, s.DB, t.RestaurantID)
	if err != nil {
		return err
	}
	existing, err := s.gstBranches(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	known := map[string]bool{}
	for _, e := range existing {
		known[e.ID] = true
	}
	prefixes := map[string]bool{}
	type row struct{ id, gstin, legal, fssai, prefix string }
	rows := []row{}
	for i, br := range b.Branches {
		if !known[br.ID] {
			return notFound("That branch")
		}
		f := func(k string) string { return "branches." + itoa(i) + "." + k }
		g, err := checkGSTIN(f("gstin"), br.GSTIN)
		if err != nil {
			return err
		}
		if g == gstin {
			g = "" // same registration as the restaurant: bills under the restaurant's series
		}
		fs, err := checkFSSAI(f("fssai"), br.FSSAI)
		if err != nil {
			return err
		}
		if len(strings.TrimSpace(br.LegalName)) > 120 {
			return invalid(f("legalName"), "Keep the legal name under 120 characters.")
		}
		p := strings.TrimSpace(br.BillPrefix)
		if g != "" {
			// Each GST registration numbers its own invoices, and bill numbers stay unique across the restaurant.
			switch {
			case p == "":
				return invalid(f("billPrefix"), "A branch with its own GSTIN needs its own bill prefix, like BLR or B2.")
			case !prefixRe.MatchString(p):
				return invalid(f("billPrefix"), "Use up to 5 letters, digits or dashes. GST allows 16 characters in a bill number.")
			case strings.EqualFold(p, bs.BillPrefix) || prefixes[strings.ToUpper(p)]:
				return invalid(f("billPrefix"), "Each GST registration needs a different bill prefix.")
			}
			prefixes[strings.ToUpper(p)] = true
		} else {
			p = ""
		}
		rows = append(rows, row{br.ID, g, strings.TrimSpace(br.LegalName), fs, p})
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE restaurants SET legal_name=$2, tax_id=$3, fssai=$4, gst_scheme=$5 WHERE id=$1`, t.RestaurantID,
		nullable(strings.TrimSpace(b.LegalName)), nullable(gstin), nullable(fssai), b.Scheme); err != nil {
		return err
	}
	for _, rw := range rows {
		if _, err := tx.Exec(ctx, `UPDATE branches SET gstin=$3, legal_name=$4, fssai=$5, bill_prefix=$6 WHERE id::text=$1 AND restaurant_id=$2`, rw.id, t.RestaurantID,
			nullable(rw.gstin), nullable(rw.legal), nullable(rw.fssai), nullable(rw.prefix)); err != nil {
			return err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "gst.updated", map[string]any{"scheme": b.Scheme})
	return s.getGST(w, r)
}

// setOrderGST records a business guest's GSTIN, so the bill is a B2B invoice they can claim credit on.
func (s *Server) setOrderGST(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
	var b struct {
		GSTIN   string `json:"gstin"`
		Company string `json:"company"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	g, err := checkGSTIN("gstin", b.GSTIN)
	if err != nil {
		return err
	}
	company := strings.TrimSpace(b.Company)
	if g != "" && company == "" {
		return invalid("company", "Add the business name as it is on their GST registration.")
	}
	if len(company) > 120 {
		return invalid("company", "Keep the business name under 120 characters.")
	}
	if g == "" {
		company = ""
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	branch, status, _, err := s.orderInTenant(ctx, tx, t, id, true)
	if err != nil {
		return err
	}
	if status == "cancelled" {
		return Err(409, "cancelled", "This order is cancelled.")
	}
	var billed bool
	if err := tx.QueryRow(ctx, `SELECT bill_no IS NOT NULL FROM orders WHERE id::text=$1`, id).Scan(&billed); err != nil {
		return err
	}
	if billed && !t.Can("orders.cancel") {
		return Err(403, "needs_manager", "The bill is already printed. Ask a manager to add the GSTIN and reprint it.")
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET customer_gstin=$2, customer_company=$3, updated_at=now() WHERE id::text=$1`, id, nullable(g), nullable(company)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	u := userOf(r)
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "order.gstin", map[string]any{"orderId": id, "gstin": g})
	s.notify(ctx, Event{RestaurantID: t.RestaurantID, BranchID: branch, Kind: "order", ID: id})
	return s.respondBill(w, ctx, id)
}
