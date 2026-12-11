package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- what gets printed

// renderKOT lays out a kitchen ticket in the restaurant's KOT style: big table name (or token), then each
// line with its add-ons and notes.
func (s *Server) renderKOT(ctx context.Context, kotID string, width int) ([]byte, error) {
	ks, err := s.kotsFor(ctx, `k.id::text=$1`, kotID)
	if err != nil {
		return nil, err
	}
	if len(ks) == 0 {
		return nil, pgx.ErrNoRows
	}
	k := ks[0]
	var tz, restaurant, restaurantID string
	var sentBy *string
	var covers *int
	_ = s.DB.QueryRow(ctx, `SELECT re.timezone, re.name, re.id, u.name, o.covers FROM kots k JOIN restaurants re ON re.id=k.restaurant_id
		JOIN orders o ON o.id=k.order_id LEFT JOIN users u ON u.id=k.created_by WHERE k.id::text=$1`, kotID).Scan(&tz, &restaurant, &restaurantID, &sentBy, &covers)
	st := s.loadKotStyle(ctx, restaurantID)
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	return kotTicket(k, st, restaurant, deref(sentBy), covers, loc, width), nil
}

// kotTicket draws the ticket. Kept apart from the database so the style editor's choices map one to one.
func kotTicket(k *kotOut, st kotStyle, restaurant, sentBy string, covers *int, loc *time.Location, width int) []byte {
	e := newESCPOS(width)
	e.align(1)
	if st.Header != "" {
		e.bold(true).wrapped(st.Header, width).bold(false)
	}
	head := "TAKEAWAY"
	switch {
	case k.Table != nil:
		head = "TABLE " + strings.ToUpper(*k.Table)
	case k.Type == "delivery":
		head = "DELIVERY"
	}
	if st.hasToken(k.Table != nil) {
		// The token is what the counter calls out: as big as the printer goes.
		e.bold(true).size(1, 1).line("TOKEN").size(3, 3).line(strconv.Itoa(k.OrderNumber)).size(1, 1).line(head).bold(false)
	} else {
		e.bold(true).size(2, 2).wrapped(head, width/2).size(1, 1).bold(false)
	}
	if st.Station && k.Station != nil {
		e.bold(true).line(strings.ToUpper(*k.Station)).bold(false)
	}
	e.line("KOT " + strconv.Itoa(k.Number) + "  -  Order #" + strconv.Itoa(k.OrderNumber))
	if st.Time {
		e.line(k.CreatedAt.In(loc).Format("02 Jan 15:04"))
	}
	if st.Guest && k.Customer != nil && *k.Customer != "" {
		e.wrapped(*k.Customer, width)
	}
	if st.Covers && covers != nil && *covers > 0 {
		e.line("Guests: " + strconv.Itoa(*covers))
	}
	if st.SentBy && sentBy != "" {
		e.wrapped("By "+sentBy, width)
	}
	e.align(0).rule('=')
	count := 0
	for _, it := range k.Items {
		if it.Voided {
			e.bold(true).pair("CANCEL "+it.Name, "x"+strconv.Itoa(it.Quantity)).bold(false)
			continue
		}
		count += it.Quantity
		name := it.Name
		if it.Variant != nil {
			name += " (" + *it.Variant + ")"
		}
		if st.ItemSize == "large" {
			e.bold(true).size(1, 2).pair(name, "x"+strconv.Itoa(it.Quantity)).size(1, 1).bold(false)
		} else {
			e.bold(true).pair(name, "x"+strconv.Itoa(it.Quantity)).bold(false)
		}
		for _, m := range it.Modifiers {
			var mod struct{ Name string }
			if json.Unmarshal(m, &mod) == nil && mod.Name != "" {
				e.wrapped("  + "+mod.Name, width)
			}
		}
		if it.Note != nil && *it.Note != "" {
			e.bold(true).wrapped("  ** "+*it.Note, width).bold(false)
		}
	}
	if st.ItemCount {
		e.rule('-').pair("Items", strconv.Itoa(count))
	}
	if st.OrderNote && k.OrderNote != nil && *k.OrderNote != "" {
		e.rule('-').bold(true).wrapped("NOTE: "+*k.OrderNote, width).bold(false)
	}
	e.rule('=')
	if (st.Restaurant && restaurant != "") || st.Footer != "" {
		e.align(1).feed(1)
		if st.Restaurant && restaurant != "" {
			e.bold(true).wrapped(restaurant, width).bold(false)
		}
		if st.Footer != "" {
			e.wrapped(st.Footer, width)
		}
	}
	if st.Feed > 0 {
		e.feed(st.Feed)
	}
	e.cut()
	return e.bytes()
}

// renderBill lays out the customer's bill from the same document the browser print page uses.
func (s *Server) renderBill(ctx context.Context, restaurantID, orderID string, width int) ([]byte, error) {
	doc, err := s.billDocument(ctx, restaurantID, orderID)
	if err != nil {
		return nil, err
	}
	bill := doc["bill"].(*billOut)
	items := doc["items"].([]orderItemOut)
	re := doc["restaurant"].(map[string]any)
	o := doc["order"].(map[string]any)
	cur := doc["currency"].(string)
	str := func(v any) string {
		if p, ok := v.(*string); ok && p != nil {
			return *p
		}
		if s, ok := v.(string); ok {
			return s
		}
		return ""
	}
	loc, err := time.LoadLocation(str(re["timezone"]))
	if err != nil {
		loc = time.UTC
	}
	m := func(v int64) string { return billNumber(v, cur) } // 1,124.00, as on the browser print and the PDF
	st, _ := doc["style"].(billStyle)

	e := newESCPOS(width)
	if name, _ := doc["logo"].(string); name != "" {
		// Font A is 12 dots wide, so the paper is width*12 dots (384 on 58 mm, 576 on 80 mm).
		e.align(0).raster(s.billLogo(name, width*12))
	}
	if st.NameSize == "normal" {
		e.align(1).bold(true).wrapped(str(re["name"]), width).bold(false)
	} else {
		e.align(1).bold(true).size(2, 2).wrapped(str(re["name"]), width/2).size(1, 1).bold(false)
	}
	if a := str(re["address"]); a != "" {
		e.wrapped(a, width)
	}
	if p := str(re["phone"]); p != "" {
		e.line("Tel " + p)
	}
	gst := doc["gst"].(map[string]any)
	india := str(re["country"]) == "IN"
	if l := str(gst["legalName"]); l != "" && l != str(re["name"]) {
		e.wrapped(l, width)
	}
	if t := str(re["taxId"]); t != "" {
		label := "Tax no. "
		if india {
			label = "GSTIN "
		}
		e.line(label + t)
	}
	if f := str(gst["fssai"]); f != "" {
		e.line("FSSAI Lic. No. " + f)
	}
	if h := doc["header"].(string); h != "" {
		e.wrapped(h, width)
	}
	e.bold(true).line(doc["docType"].(string))
	if doc["duplicate"].(bool) {
		e.line("DUPLICATE COPY")
	}
	if tok, _ := doc["token"].(int); tok > 0 {
		e.line("TOKEN").size(3, 3).line(strconv.Itoa(tok)).size(1, 1)
	}
	e.bold(false)
	if india && gst["scheme"] == "composition" {
		e.wrapped("Composition taxable person, not eligible to collect tax on supplies", width)
	}
	e.align(0).rule('-')
	// The same lines, in the same order, as the browser print and the PDF.
	when := o["createdAt"].(time.Time)
	if bill.BilledAt != nil {
		when = *bill.BilledAt
	}
	billNo := ""
	if bill.BillNo != nil {
		billNo = *bill.BillNo
	}
	e.pair("Bill "+billNo, when.In(loc).Format("02/01/06, 15:04"))
	where := "Takeaway"
	switch {
	case str(o["table"]) != "":
		where = "Table " + str(o["table"])
	case o["type"] == "delivery":
		where = "Delivery"
	}
	e.pair(where, "Order #"+strconv.Itoa(o["number"].(int)))
	if c := str(o["cashier"]); c != "" {
		e.wrapped("Served by "+c, width)
	}
	if c := str(o["customerName"]); c != "" {
		label := "Guest"
		if str(o["deliveryAddress"]) != "" {
			label = "Deliver to"
		}
		t := label + " " + c
		if ph := str(o["customerPhone"]); ph != "" {
			t += " - " + guestPhone(ph)
		}
		e.wrapped(t, width)
	}
	if a := str(o["deliveryAddress"]); a != "" {
		if l := str(o["deliveryLandmark"]); l != "" {
			a += ", " + l
		}
		e.wrapped(a, width)
	}
	if d := str(o["driver"]); d != "" {
		e.wrapped("Driver "+d, width)
	}
	if c := str(gst["customerGstin"]); c != "" {
		e.wrapped("Billed to "+str(gst["customerCompany"]), width)
		e.line("GSTIN " + c)
		e.wrapped("Place of supply "+str(gst["state"])+" ("+str(gst["stateCode"])+")", width)
	}
	e.rule('-')
	// Item, Qty, (Rate,) Amount: the amount column is as wide as the longest amount, with a space before it.
	amtW, qtyW, rateW := len("Amount")+1, 4, 0
	if st.Rate {
		rateW = len("Rate") + 1
	}
	count := 0
	for _, it := range items {
		if !it.Voided {
			amtW = max(amtW, len(asciiOnly(m(it.Total)))+1)
			qtyW = max(qtyW, len(strconv.Itoa(it.Quantity))+1)
			if st.Rate {
				rateW = max(rateW, len(asciiOnly(m(it.Unit)))+1)
			}
			count += it.Quantity
		}
	}
	nameW := width - amtW - qtyW - rateW
	rate := func(s string) string {
		if !st.Rate {
			return ""
		}
		return padLeft(s, rateW)
	}
	e.bold(true).line(padRight("Item", nameW) + padLeft("Qty", qtyW) + rate("Rate") + padLeft("Amount", amtW)).bold(false)
	for _, it := range items {
		if it.Voided {
			continue
		}
		name := it.Name
		if it.Variant != nil {
			name += " (" + *it.Variant + ")"
		}
		lines := wrapText(asciiOnly(name), nameW-1)
		for i, l := range lines {
			if i == 0 {
				e.line(padRight(l, nameW) + padLeft(strconv.Itoa(it.Quantity), qtyW) + rate(asciiOnly(m(it.Unit))) + padLeft(asciiOnly(m(it.Total)), amtW))
			} else {
				e.line(l)
			}
		}
		mods := []string{}
		for _, raw := range it.Modifiers {
			var mod struct{ Name string }
			if json.Unmarshal(raw, &mod) == nil && mod.Name != "" {
				mods = append(mods, mod.Name)
			}
		}
		if len(mods) > 0 && st.AddOns {
			for _, l := range wrapText(asciiOnly("+ "+strings.Join(mods, ", ")), nameW-2) {
				e.line("  " + l)
			}
		}
	}
	if st.ItemCount {
		e.line("Total items: " + strconv.Itoa(count))
	}
	if sac := str(gst["sac"]); sac != "" {
		e.line("SAC " + sac + " (restaurant service)")
	}
	e.rule('-')
	e.pair("Subtotal", m(bill.Subtotal))
	if bill.DiscountAmount > 0 {
		label := "Discount"
		if bill.Complimentary {
			label = "Complimentary"
			if bill.CompReason != nil && *bill.CompReason != "" {
				label += " (" + *bill.CompReason + ")"
			}
		} else if bill.DiscountReason != nil && *bill.DiscountReason != "" {
			label += " (" + *bill.DiscountReason + ")"
		}
		e.pair(label, "-"+m(bill.DiscountAmount))
	}
	if bill.ServiceCharge > 0 {
		e.pair("Service charge", m(bill.ServiceCharge))
	}
	if bill.DeliveryFee > 0 {
		e.pair("Delivery", m(bill.DeliveryFee))
	}
	if bill.Packaging > 0 {
		e.pair("Packaging", m(bill.Packaging))
	}
	for _, t := range bill.Taxes {
		label := t.Name + " " + billPct(t.RateBp)
		if bill.TaxInclusive {
			label += " incl."
		}
		// "on 1,124.00" only when it fits on the line: wrapped, the base and the tax would read as two amounts.
		if base, _ := doc["taxBase"].(bool); base && len(asciiOnly(label+" on "+m(t.Base)))+len(asciiOnly(m(t.Amount)))+1 <= width {
			label += " on " + m(t.Base)
		}
		e.pair(label, m(t.Amount))
	}
	if bill.Rounding != 0 {
		e.pair("Round off", m(bill.Rounding))
	}
	e.rule('=').bold(true).size(1, 2).pair("TOTAL "+cur, m(bill.Total)).size(1, 1).bold(false)
	if st.Savings && bill.DiscountAmount > 0 && !bill.Complimentary {
		e.align(1).bold(true).line("You saved " + cur + " " + m(bill.DiscountAmount)).bold(false).align(0)
	}
	// Without the payment lines (bill design), a balance still due is shown all the same.
	paid := slices.ContainsFunc(bill.Payments, func(p paymentOut) bool { return !p.Voided })
	if paid && (st.Payments || bill.Balance > 0) {
		e.rule('-')
	}
	for _, p := range bill.Payments {
		if !st.Payments {
			break
		}
		if p.Voided {
			continue
		}
		method := billMethods[p.Method]
		if method == "" {
			method = p.Method
		}
		label := "Paid " + method
		if p.Kind == "refund" {
			label = "Refund " + method
		}
		e.pair(label, m(p.Amount))
	}
	for _, p := range bill.Payments {
		if st.Payments && !p.Voided && p.Method == "cash" && p.Tendered != nil && *p.Tendered > p.Amount {
			e.pair("Cash given", m(*p.Tendered))
			e.pair("Change", m(*p.Tendered-p.Amount))
		}
	}
	if bill.Balance > 0 && paid {
		e.bold(true).pair("Balance due", m(bill.Balance)).bold(false)
	}
	e.rule('-').align(1)
	if u, _ := doc["payUrl"].(string); u != "" {
		if l, _ := doc["qrLabel"].(string); l != "" {
			e.bold(true).line(l).bold(false)
		}
		e.qr(u).feed(1)
	}
	if f := doc["footer"].(string); f != "" {
		e.wrapped(f, width)
	}
	e.cut()
	return e.bytes(), nil
}

func renderTest(name, role, address string, width int) []byte {
	e := newESCPOS(width)
	e.align(1).bold(true).size(2, 2).line("Restrodine").size(1, 1).bold(false)
	e.line("Test print").rule('-').align(0)
	e.pair("Printer", name).pair("Use", role).pair("Address", address).pair("Width", strconv.Itoa(width)+" characters")
	e.rule('-').line(strings.Repeat("0123456789", 5)[:width])
	e.align(1).line("If you can read this, printing works.").cut()
	return e.bytes()
}

// ---------------------------------------------------------------- queueing jobs

// queuePrint adds a job for each printer that matches and wakes its agent. Returns how many were queued.
// printerFilter is fixed SQL from this file; any value in it is passed as $5 and up, never pasted in.
func (s *Server) queuePrint(ctx context.Context, restaurantID, branchID, kind, refID, printerFilter string, args ...any) (int, error) {
	tag, err := s.DB.Exec(ctx, `INSERT INTO print_jobs (restaurant_id, printer_id, kind, ref_id)
		SELECT p.restaurant_id, p.id, $3, nullif($4,'')::uuid FROM printers p
		WHERE p.restaurant_id=$1 AND p.branch_id=$2::uuid AND p.agent_id IS NOT NULL AND `+printerFilter,
		append([]any{restaurantID, branchID, kind, refID}, args...)...)
	if err != nil {
		return 0, err
	}
	if n := int(tag.RowsAffected()); n > 0 {
		_, _ = s.DB.Exec(ctx, `SELECT rd_print_nudge($1, $2::uuid)`, restaurantID, branchID)
		return n, nil
	}
	return 0, nil
}

// afterPayment opens the cash drawer on cash and prints the bill when it becomes fully paid, where set up.
func (s *Server) afterPayment(ctx context.Context, restaurantID, branchID, orderID, method string, bill *billOut) {
	if method == "cash" {
		if _, err := s.queuePrint(ctx, restaurantID, branchID, "drawer", orderID, `p.role='receipt' AND p.open_drawer`); err != nil {
			log.Printf("print drawer: %v", err)
		}
	}
	if bill != nil && bill.Balance <= 0 {
		if _, err := s.queuePrint(ctx, restaurantID, branchID, "bill", orderID, `p.role='receipt' AND p.auto_bill`); err != nil {
			log.Printf("print bill: %v", err)
		}
	}
}

// printOrderBill sends the bill to the branch's receipt printers. queued=0 tells the screen to use the browser instead.
func (s *Server) printOrderBill(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	id := r.PathValue("id")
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
		return Err(409, "cancelled", "A cancelled order has no bill.")
	}
	if _, err := assignBill(ctx, tx, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE orders SET bill_prints = bill_prints + 1 WHERE id::text=$1`, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	n, err := s.queuePrint(ctx, t.RestaurantID, branch, "bill", id, `p.role='receipt'`)
	if err != nil {
		return err
	}
	if n > 0 {
		u := userOf(r)
		s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "bill.printed", map[string]any{"orderId": id, "printer": true})
	}
	return ok(w, map[string]any{"queued": n})
}

// printKot reprints a kitchen ticket on the kitchen printers that take its station.
func (s *Server) printKot(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var branch string
	var station *string
	if err := s.DB.QueryRow(r.Context(), `SELECT branch_id, station_id FROM kots WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&branch, &station); err != nil {
		return err
	}
	if !t.CanBranch(branch) {
		return notFound("That ticket")
	}
	n, err := s.queuePrint(r.Context(), t.RestaurantID, branch, "kot", r.PathValue("id"), `p.role='kitchen' AND (p.station_id IS NULL OR p.station_id = $5::uuid)`, station)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"queued": n})
}

// ---------------------------------------------------------------- settings: agents and printers

type printerIn struct {
	BranchID   string  `json:"branchId"`
	AgentID    *string `json:"agentId"`
	Name       string  `json:"name"`
	Role       string  `json:"role"`
	Address    string  `json:"address"`
	Width      int     `json:"width"`
	StationID  *string `json:"stationId"`
	AutoKot    bool    `json:"autoKot"`
	AutoBill   bool    `json:"autoBill"`
	OpenDrawer bool    `json:"openDrawer"`
	Copies     int     `json:"copies"`
}

func (s *Server) checkPrinter(ctx context.Context, t *Tenant, p *printerIn) error {
	var err error
	if p.Name, err = requireName("name", p.Name, 60); err != nil {
		return err
	}
	if p.Role != "receipt" && p.Role != "kitchen" {
		return invalid("role", "Choose what this printer is for.")
	}
	p.Address = strings.TrimSpace(p.Address)
	if addr, kind, ok := deviceAddress(p.Address); ok {
		// A Bluetooth printer (paired with a Windows computer or an Android device), or one on a phone's USB
		// port: only the device it's paired with or plugged into reaches it.
		if addr == "" {
			if kind == "bluetooth" {
				return invalid("address", "Choose a Bluetooth printer paired with the computer, phone or tablet.")
			}
			return invalid("address", "Choose a printer plugged into the phone or tablet.")
		}
		if p.AgentID == nil || *p.AgentID == "" {
			return invalid("address", "Choose the computer, phone or tablet this printer is connected to, under \"Print agent\".")
		}
		p.Address = addr
	} else if name, ok := strings.CutPrefix(p.Address, "windows:"); ok {
		// A printer installed in Windows (USB, or shared): only the Restrodine for Windows computer reaches it.
		name = strings.TrimSpace(name)
		if name == "" || len(name) > 200 || strings.ContainsAny(name, "\x00\r\n") {
			return invalid("address", "Choose a printer installed on the computer.")
		}
		if p.AgentID == nil || *p.AgentID == "" {
			return invalid("address", "A printer plugged into a computer needs that computer chosen under \"Printed by\".")
		}
		p.Address = "windows:" + name
	} else if err := checkNetworkAddress(p); err != nil {
		return err
	}
	return s.checkPrinterRest(ctx, t, p)
}

var (
	btMAC  = regexp.MustCompile(`^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$`)
	usbIDs = regexp.MustCompile(`^[0-9a-f]{4}:[0-9a-f]{4}$`)
)

// deviceAddress recognises printers an Android device reaches itself: "bt:<MAC>" (Bluetooth, paired with
// the device) and "usb:<vendor>:<product>" (on its USB port, through an OTG cable). It returns the
// address in its one spelling ("" when the rest is malformed), its kind, and whether it is one at all.
func deviceAddress(a string) (string, string, bool) {
	if mac, ok := strings.CutPrefix(a, "bt:"); ok {
		mac = strings.ToUpper(strings.TrimSpace(mac))
		if !btMAC.MatchString(mac) {
			return "", "bluetooth", true
		}
		return "bt:" + mac, "bluetooth", true
	}
	if ids, ok := strings.CutPrefix(a, "usb:"); ok {
		ids = strings.ToLower(strings.TrimSpace(ids))
		if !usbIDs.MatchString(ids) {
			return "", "usb", true
		}
		return "usb:" + ids, "usb", true
	}
	return "", "", false
}

func checkNetworkAddress(p *printerIn) error {
	if !strings.Contains(p.Address, ":") {
		p.Address += ":9100"
	}
	host, port, err := net.SplitHostPort(p.Address)
	if err != nil || host == "" || strings.ContainsAny(host, " /") {
		return invalid("address", "Enter the printer's IP address on your network, like 192.168.1.50.")
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return invalid("address", "The port should be a number, usually 9100.")
	}
	return nil
}

func (s *Server) checkPrinterRest(ctx context.Context, t *Tenant, p *printerIn) error {
	if p.Width != 32 && p.Width != 42 && p.Width != 48 {
		p.Width = 48
	}
	if p.Copies < 1 || p.Copies > 3 {
		p.Copies = 1
	}
	if !t.CanBranch(p.BranchID) {
		return invalid("branchId", "Choose a branch.")
	}
	var ok bool
	if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM branches WHERE id::text=$1 AND restaurant_id=$2)`, p.BranchID, t.RestaurantID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return invalid("branchId", "Choose a branch.")
	}
	if p.AgentID != nil && *p.AgentID == "" {
		p.AgentID = nil
	}
	if p.AgentID != nil {
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM print_agents WHERE id::text=$1 AND restaurant_id=$2 AND branch_id::text=$3)`, *p.AgentID, t.RestaurantID, p.BranchID).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid("agentId", "Choose a print agent at the same branch.")
		}
	}
	if p.StationID != nil && *p.StationID == "" {
		p.StationID = nil
	}
	if p.Role != "kitchen" {
		p.StationID = nil
	}
	if p.StationID != nil {
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM kitchen_stations WHERE id::text=$1 AND restaurant_id=$2)`, *p.StationID, t.RestaurantID).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid("stationId", "Choose a station.")
		}
	}
	return nil
}

func (s *Server) getPrinting(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	agents := []map[string]any{}
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.branch_id, a.name, a.token_hint, a.version, a.last_seen_at, a.last_ip, a.created_at, a.found, a.found_at,
		EXISTS (SELECT 1 FROM desktop_devices d WHERE d.print_agent_id=a.id AND d.revoked_at IS NULL)
		FROM print_agents a WHERE a.restaurant_id=$1 ORDER BY a.created_at`, t.RestaurantID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, branch, name, hint string
		var version, ip *string
		var seen, foundAt *time.Time
		var created time.Time
		var found json.RawMessage
		var desktop bool
		if err := rows.Scan(&id, &branch, &name, &hint, &version, &seen, &ip, &created, &found, &foundAt, &desktop); err != nil {
			rows.Close()
			return err
		}
		online := seen != nil && time.Since(*seen) < 90*time.Second
		agents = append(agents, map[string]any{"id": id, "branchId": branch, "name": name, "tokenHint": hint, "version": version, "lastSeenAt": seen, "lastIp": ip, "online": online, "createdAt": created,
			"found": found, "foundAt": foundAt, "desktop": desktop})
	}
	rows.Close()
	printers := []map[string]any{}
	rows, err = s.DB.Query(ctx, `SELECT id, branch_id, agent_id, name, role, address, width, station_id, auto_kot, auto_bill, open_drawer, copies FROM printers WHERE restaurant_id=$1 ORDER BY role DESC, name`, t.RestaurantID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var p printerIn
		var id string
		if err := rows.Scan(&id, &p.BranchID, &p.AgentID, &p.Name, &p.Role, &p.Address, &p.Width, &p.StationID, &p.AutoKot, &p.AutoBill, &p.OpenDrawer, &p.Copies); err != nil {
			rows.Close()
			return err
		}
		printers = append(printers, map[string]any{"id": id, "branchId": p.BranchID, "agentId": p.AgentID, "name": p.Name, "role": p.Role, "address": p.Address, "width": p.Width,
			"stationId": p.StationID, "autoKot": p.AutoKot, "autoBill": p.AutoBill, "openDrawer": p.OpenDrawer, "copies": p.Copies})
	}
	rows.Close()
	jobs := []map[string]any{}
	rows, err = s.DB.Query(ctx, `SELECT j.id, p.name, j.kind, j.status, j.attempts, j.error, j.created_at, j.done_at FROM print_jobs j JOIN printers p ON p.id=j.printer_id
		WHERE j.restaurant_id=$1 ORDER BY j.created_at DESC LIMIT 25`, t.RestaurantID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, printer, kind, status string
		var attempts int
		var errText *string
		var created time.Time
		var done *time.Time
		if err := rows.Scan(&id, &printer, &kind, &status, &attempts, &errText, &created, &done); err != nil {
			rows.Close()
			return err
		}
		jobs = append(jobs, map[string]any{"id": id, "printer": printer, "kind": kind, "status": status, "attempts": attempts, "error": errText, "createdAt": created, "doneAt": done})
	}
	rows.Close()
	branches, err := s.namedList(ctx, `SELECT id, name FROM branches WHERE restaurant_id=$1 ORDER BY is_default DESC, name`, t.RestaurantID)
	if err != nil {
		return err
	}
	stations := []map[string]any{}
	if t.Has("multi_kitchen") {
		if stations, err = s.namedList(ctx, `SELECT id, name FROM kitchen_stations WHERE restaurant_id=$1 ORDER BY sort, name`, t.RestaurantID); err != nil {
			return err
		}
	}
	return ok(w, map[string]any{"agents": agents, "printers": printers, "jobs": jobs, "branches": branches, "stations": stations,
		"apiUrl": s.Cfg.APIURL, "downloadBase": s.Cfg.APIURL + "/downloads/print-agent"})
}

func (s *Server) createPrintAgent(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct{ BranchID, Name string }
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 60)
	if err != nil {
		return err
	}
	if !t.CanBranch(b.BranchID) {
		return invalid("branchId", "Choose a branch.")
	}
	token := "rdp_" + randomToken(24)
	var id string
	err = s.DB.QueryRow(r.Context(), `INSERT INTO print_agents (restaurant_id, branch_id, name, token_hash, token_hint, created_by)
		SELECT $1, b.id, $3, $4, $5, $6 FROM branches b WHERE b.id::text=$2 AND b.restaurant_id=$1 RETURNING id`,
		t.RestaurantID, b.BranchID, name, sha256hex(token), token[len(token)-4:], userOf(r).ID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("branchId", "Choose a branch.")
	}
	if err != nil {
		return err
	}
	u := userOf(r)
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "print_agent.created", map[string]any{"name": name})
	return ok(w, map[string]any{"id": id, "token": token})
}

func (s *Server) deletePrintAgent(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	// A Windows computer's own print agent goes with the computer: deleting it alone leaves the app printing
	// with a key the cloud no longer knows, and its found printers never arrive.
	var desktop string
	err := s.DB.QueryRow(r.Context(), `SELECT name FROM desktop_devices WHERE print_agent_id::text=$1 AND restaurant_id=$2 AND revoked_at IS NULL`,
		r.PathValue("id"), t.RestaurantID).Scan(&desktop)
	if err == nil {
		return Err(409, "desktop_agent", "This is the Restrodine app on "+desktop+": it prints by itself. Remove the computer instead if it's no longer used.")
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM print_agents WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That print agent")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) savePrinter(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var p printerIn
	if err := decode(r, &p); err != nil {
		return err
	}
	id := r.PathValue("id")
	// "Both" is one printer for bills and kitchen tickets: it is saved as two printers at the same address,
	// one of each kind, so everything that picks printers by kind (and the apps' offline copies) works as before.
	both := id == "" && p.Role == "both"
	if both {
		p.Role = "kitchen" // checked as the kitchen printer, which keeps its station
	}
	if err := s.checkPrinter(r.Context(), t, &p); err != nil {
		return err
	}
	if both {
		tx, err := s.DB.Begin(r.Context())
		if err != nil {
			return err
		}
		defer tx.Rollback(r.Context())
		ids := []string{}
		for _, role := range []string{"receipt", "kitchen"} {
			station := p.StationID
			if role == "receipt" {
				station = nil
			}
			var pid string
			if err := tx.QueryRow(r.Context(), `INSERT INTO printers (restaurant_id, branch_id, agent_id, name, role, address, width, station_id, auto_kot, auto_bill, open_drawer, copies)
				VALUES ($1,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::uuid,$9,$10,$11,$12) RETURNING id`,
				t.RestaurantID, p.BranchID, p.AgentID, p.Name, role, p.Address, p.Width, station, p.AutoKot, p.AutoBill, p.OpenDrawer, p.Copies).Scan(&pid); err != nil {
				return err
			}
			ids = append(ids, pid)
		}
		if err := tx.Commit(r.Context()); err != nil {
			return err
		}
		return ok(w, map[string]any{"id": ids[0], "ids": ids})
	}
	if id == "" {
		err := s.DB.QueryRow(r.Context(), `INSERT INTO printers (restaurant_id, branch_id, agent_id, name, role, address, width, station_id, auto_kot, auto_bill, open_drawer, copies)
			VALUES ($1,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::uuid,$9,$10,$11,$12) RETURNING id`,
			t.RestaurantID, p.BranchID, p.AgentID, p.Name, p.Role, p.Address, p.Width, p.StationID, p.AutoKot, p.AutoBill, p.OpenDrawer, p.Copies).Scan(&id)
		if err != nil {
			return err
		}
		return ok(w, map[string]any{"id": id})
	}
	tag, err := s.DB.Exec(r.Context(), `UPDATE printers SET branch_id=$3::uuid, agent_id=$4::uuid, name=$5, role=$6, address=$7, width=$8, station_id=$9::uuid, auto_kot=$10, auto_bill=$11, open_drawer=$12, copies=$13
		WHERE id::text=$1 AND restaurant_id=$2`, id, t.RestaurantID, p.BranchID, p.AgentID, p.Name, p.Role, p.Address, p.Width, p.StationID, p.AutoKot, p.AutoBill, p.OpenDrawer, p.Copies)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That printer")
	}
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deletePrinter(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM printers WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That printer")
	}
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) testPrinter(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var branch string
	var agent *string
	if err := s.DB.QueryRow(r.Context(), `SELECT branch_id, agent_id FROM printers WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID).Scan(&branch, &agent); err != nil {
		return err
	}
	if agent == nil {
		return Err(409, "no_agent", "Choose the print agent that reaches this printer first.")
	}
	n, err := s.queuePrint(r.Context(), t.RestaurantID, branch, "test", "", `p.id::text = $5`, r.PathValue("id"))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"queued": n})
}

// ---------------------------------------------------------------- the agent's side

type agentCtx struct{ ID, RestaurantID, BranchID string }

func (s *Server) requireAgent(fn func(w http.ResponseWriter, r *http.Request, a agentCtx) error) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !strings.HasPrefix(tok, "rdp_") {
			return Err(401, "unauthenticated", "Send the print agent token as a Bearer token.")
		}
		if !s.allow("agent:"+sha256hex(tok)[:16], 600, time.Minute) {
			return Err(429, "rate_limited", "Too many requests from this agent.")
		}
		var a agentCtx
		err := s.DB.QueryRow(r.Context(), `UPDATE print_agents SET last_seen_at=now(), last_ip=$2, version=coalesce(nullif($3,''), version)
			WHERE token_hash=$1 RETURNING id, restaurant_id, branch_id`, sha256hex(tok), clientIP(r), truncate(r.Header.Get("X-Agent-Version"), 40)).Scan(&a.ID, &a.RestaurantID, &a.BranchID)
		if errors.Is(err, pgx.ErrNoRows) {
			return Err(401, "unknown_agent", "This print agent was removed. Add it again under Devices.")
		}
		if err != nil {
			return err
		}
		return fn(w, r, a)
	}
}

type agentJob struct {
	ID      string `json:"id"`
	Printer string `json:"printer"`
	Address string `json:"address"`
	Copies  int    `json:"copies"`
	Data    string `json:"data"` // base64 ESC/POS
}

// agentJobs hands the agent its waiting jobs, holding the request open up to 25 seconds when there are none.
func (s *Server) agentJobs(w http.ResponseWriter, r *http.Request, a agentCtx) error {
	ctx := r.Context()
	sub := s.hub.subscribe(a.RestaurantID)
	defer s.hub.unsubscribe(a.RestaurantID, sub)
	deadline := time.NewTimer(25 * time.Second)
	defer deadline.Stop()
	for {
		jobs, err := s.claimJobs(ctx, a)
		if err != nil {
			return err
		}
		if len(jobs) > 0 || r.URL.Query().Get("wait") == "0" {
			return ok(w, map[string]any{"jobs": jobs})
		}
		select {
		case <-ctx.Done():
			return nil
		case <-deadline.C:
			return ok(w, map[string]any{"jobs": []agentJob{}})
		case e := <-sub:
			if e.Kind != "print" {
				continue
			}
		case <-time.After(5 * time.Second): // a nudge can be missed; look again now and then
		}
	}
}

func (s *Server) claimJobs(ctx context.Context, a agentCtx) ([]agentJob, error) {
	// A job claimed but never answered (the agent restarted) goes back in the queue after a minute.
	if _, err := s.DB.Exec(ctx, `UPDATE print_jobs j SET status='queued' FROM printers p
		WHERE p.id=j.printer_id AND p.agent_id=$1 AND j.status='printing' AND j.claimed_at < now() - interval '60 seconds'`, a.ID); err != nil {
		return nil, err
	}
	// Anything older than 15 minutes is stale: a ticket that late helps nobody.
	if _, err := s.DB.Exec(ctx, `UPDATE print_jobs j SET status='failed', error='Not printed within 15 minutes', done_at=now() FROM printers p
		WHERE p.id=j.printer_id AND p.agent_id=$1 AND j.status='queued' AND j.created_at < now() - interval '15 minutes'`, a.ID); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, `UPDATE print_jobs j SET status='printing', claimed_at=now(), attempts=attempts+1
		FROM printers p WHERE p.id=j.printer_id AND j.id IN (
		  SELECT j2.id FROM print_jobs j2 JOIN printers p2 ON p2.id=j2.printer_id
		  WHERE p2.agent_id=$1 AND j2.status='queued' ORDER BY j2.created_at LIMIT 20 FOR UPDATE OF j2 SKIP LOCKED)
		RETURNING j.id, j.kind, j.ref_id, p.id, p.name, p.role, p.address, p.width, p.copies`, a.ID)
	if err != nil {
		return nil, err
	}
	type claimed struct {
		id, kind, printerID, name, role, address string
		ref                                      *string
		width, copies                            int
	}
	var list []claimed
	for rows.Next() {
		var c claimed
		if err := rows.Scan(&c.id, &c.kind, &c.ref, &c.printerID, &c.name, &c.role, &c.address, &c.width, &c.copies); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, c)
	}
	rows.Close()
	jobs := []agentJob{}
	for _, c := range list {
		var data []byte
		var err error
		switch c.kind {
		case "kot":
			data, err = s.renderKOT(ctx, deref(c.ref), c.width)
		case "bill":
			data, err = s.renderBill(ctx, a.RestaurantID, deref(c.ref), c.width)
		case "drawer":
			data = newESCPOS(c.width).drawer().bytes()
		case "test":
			data = renderTest(c.name, c.role, c.address, c.width)
		}
		if err != nil {
			_, _ = s.DB.Exec(ctx, `UPDATE print_jobs SET status='failed', error=$2, done_at=now() WHERE id=$1`, c.id, truncate("Couldn't lay out: "+err.Error(), 300))
			continue
		}
		copies := c.copies
		if c.kind == "drawer" || c.kind == "test" {
			copies = 1
		}
		jobs = append(jobs, agentJob{ID: c.id, Printer: c.name, Address: c.address, Copies: copies, Data: base64.StdEncoding.EncodeToString(data)})
	}
	return jobs, nil
}

func (s *Server) agentDone(w http.ResponseWriter, r *http.Request, a agentCtx) error {
	var b struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	q := `UPDATE print_jobs j SET status='done', error=NULL, done_at=now() FROM printers p WHERE p.id=j.printer_id AND p.agent_id=$2 AND j.id::text=$1`
	args := []any{r.PathValue("id"), a.ID}
	if !b.OK {
		// Three tries, then it shows as failed on the Devices page.
		q = `UPDATE print_jobs j SET status=CASE WHEN j.attempts >= 3 THEN 'failed' ELSE 'queued' END, error=$3,
			done_at=CASE WHEN j.attempts >= 3 THEN now() END FROM printers p WHERE p.id=j.printer_id AND p.agent_id=$2 AND j.id::text=$1`
		args = append(args, truncate(b.Error, 300))
	}
	if _, err := s.DB.Exec(r.Context(), q, args...); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// downloadAgent serves the print agent binaries built into the API image (AGENT_DIR).
func (s *Server) downloadAgent(w http.ResponseWriter, r *http.Request) {
	files := map[string]string{
		"windows":     "restrodine-print-windows-amd64.exe",
		"mac":         "restrodine-print-darwin-arm64",
		"mac-intel":   "restrodine-print-darwin-amd64",
		"linux":       "restrodine-print-linux-amd64",
		"linux-arm64": "restrodine-print-linux-arm64",
	}
	name, ok := files[r.PathValue("file")]
	if !ok {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(s.Cfg.AgentDir, name)
	if _, err := os.Stat(path); err != nil {
		writeErr(w, Err(404, "not_built", "This download isn't available on this server yet."))
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeFile(w, r, path)
}

// namedList reads id, name rows into [{id, name}].
func (s *Server) namedList(ctx context.Context, q string, args ...any) ([]map[string]any, error) {
	rows, err := s.DB.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "name": name})
	}
	return out, rows.Err()
}
