package billing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// In-store payment devices a restaurant connects with its own account: Pine Labs and Razorpay POS card
// machines, and Razorpay's single-use UPI QR codes. Each one is started for an exact amount, then asked
// what happened until it says paid, failed or cancelled.

// DeviceResult is a provider's answer about one payment.
type DeviceResult struct {
	Status  string            // pending | paid | failed | cancelled
	Method  string            // card | upi, once known
	Amount  int64             // minor units actually paid
	Ref     string            // the provider's id for the money (RRN, payment id)
	Message string            // what the provider said, for staff
	Data    map[string]string // the provider's details, kept on the record
}

// ---------------------------------------------------------------- Pine Labs (Plutus cloud integration)

// PineLabs drives a Pine Labs card machine through Plutus Cloud. MerchantID, SecurityToken and StoreID are
// allotted to the merchant by Pine Labs; ClientID picks the machine (Pine Labs calls it "Client Id of terminal").
type PineLabs struct {
	MerchantID, SecurityToken, StoreID, ClientID string
	Live                                         bool // production server; false: Pine Labs' UAT server
}

func (p *PineLabs) base() string {
	if p.Live {
		return "https://www.plutuscloudservice.in:8201/API/CloudBasedIntegration/V1/"
	}
	return "https://www.plutuscloudserviceuat.in:8201/API/CloudBasedIntegration/V1/"
}

// num sends a numeric id as a JSON number, as Pine Labs' field tables type them ("N").
func num(s string) any {
	if n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil {
		return n
	}
	return s
}

type plutusReply struct {
	ResponseCode    json.Number `json:"ResponseCode"`
	ResponseMessage string      `json:"ResponseMessage"`
	PTRN            json.Number `json:"PlutusTransactionReferenceID"`
	TransactionData []struct {
		Tag   string `json:"Tag"`
		Value string `json:"Value"`
	} `json:"TransactionData"`
}

func (p *PineLabs) call(ctx context.Context, op string, body map[string]any) (*plutusReply, error) {
	body["MerchantID"] = num(p.MerchantID)
	body["SecurityToken"] = p.SecurityToken
	b, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, p.base()+op, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("pine labs: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("pine labs: HTTP %d", res.StatusCode)
	}
	var out plutusReply
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("pine labs: unexpected reply: %w", err)
	}
	return &out, nil
}

// PineLabsMode is Pine Labs' AllowedPaymentMode: 0 every mode on the machine, 1 card, 10 UPI sale.
func PineLabsMode(method string) string {
	switch method {
	case "card":
		return "1"
	case "upi":
		return "10"
	}
	return "0"
}

// Upload sends the amount to the machine (UploadBilledTransaction) and returns Pine Labs' reference for it.
func (p *PineLabs) Upload(ctx context.Context, txnNumber string, amount int64, method, cashier string) (string, error) {
	body := map[string]any{
		"TransactionNumber":           txnNumber,
		"SequenceNumber":              1,
		"AllowedPaymentMode":          PineLabsMode(method),
		"Amount":                      amount,
		"UserID":                      cashier,
		"StoreId":                     num(p.StoreID),
		"TotalInvoiceAmount":          amount,
		"AutoCancelDurationInMinutes": 5,
	}
	if p.ClientID != "" {
		body["ClientId"] = num(p.ClientID)
	}
	r, err := p.call(ctx, "UploadBilledTransaction", body)
	if err != nil {
		return "", err
	}
	if r.ResponseCode.String() != "0" {
		return "", errors.New("Pine Labs: " + strings.TrimSpace(r.ResponseMessage))
	}
	return r.PTRN.String(), nil
}

// Status asks Pine Labs what happened (GetCloudBasedTxnStatus). 0 is approved and 1008 voided. Pine Labs'
// guide lists no code for "still waiting", so anything else stays pending, with Pine Labs' words shown to
// staff, until it's approved, cancelled here, or the machine's own five-minute auto-cancel ends it.
func (p *PineLabs) Status(ctx context.Context, ptrn, txnNumber string) (*DeviceResult, error) {
	body := map[string]any{"StoreID": num(p.StoreID), "PlutusTransactionReferenceID": num(ptrn), "TransactionNumber": txnNumber}
	if p.ClientID != "" {
		body["ClientID"] = num(p.ClientID)
	}
	r, err := p.call(ctx, "GetCloudBasedTxnStatus", body)
	if err != nil {
		return nil, err
	}
	data := map[string]string{}
	for _, t := range r.TransactionData {
		data[t.Tag] = t.Value
	}
	out := &DeviceResult{Status: "pending", Message: strings.TrimSpace(r.ResponseMessage), Data: data}
	switch r.ResponseCode.String() {
	case "0":
		out.Status = "paid"
		out.Ref = first(data, "RRN", "ApprovalCode", "TransactionLogId")
		if a, err := strconv.ParseInt(first(data, "AmountInPaisa"), 10, 64); err == nil {
			out.Amount = a
		}
		mode := strings.ToUpper(first(data, "PaymentMode", "Payment Mode"))
		if strings.Contains(mode, "UPI") || strings.Contains(mode, "QR") {
			out.Method = "upi"
		} else {
			out.Method = "card"
		}
	case "1008":
		out.Status = "cancelled"
	default:
		m := strings.ToUpper(out.Message)
		if strings.Contains(m, "DECLINE") || strings.Contains(m, "CANCEL") || strings.Contains(m, "FAIL") || strings.Contains(m, "INVALID") {
			out.Status = "failed"
		}
	}
	return out, nil
}

// Cancel withdraws an amount the guest hasn't paid yet (CancelTransaction: only while it's still open).
func (p *PineLabs) Cancel(ctx context.Context, ptrn string, amount int64) error {
	body := map[string]any{"StoreID": num(p.StoreID), "PlutusTransactionReferenceID": num(ptrn), "Amount": amount}
	if p.ClientID != "" {
		body["ClientID"] = num(p.ClientID)
	}
	r, err := p.call(ctx, "CancelTransaction", body)
	if err != nil {
		return err
	}
	if r.ResponseCode.String() != "0" {
		return errors.New("Pine Labs: " + strings.TrimSpace(r.ResponseMessage))
	}
	return nil
}

func first(m map[string]string, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(m[k]); v != "" {
			return v
		}
	}
	return ""
}

// ---------------------------------------------------------------- Razorpay POS (billing integration, wireless push)

// RazorpayPOS pushes a checkout to a Razorpay POS machine over the internet. The keys are the merchant's own;
// the device id comes from Razorpay's POS team.
type RazorpayPOS struct {
	KeyID, KeySecret, DeviceID string
}

const razorpayAPI = "https://api.razorpay.com/v1/"

func (r *RazorpayPOS) req(ctx context.Context, method, path string, body any, withSecret bool, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	}
	req, _ := http.NewRequestWithContext(ctx, method, razorpayAPI+path, rd)
	// Orders take key id and secret; the device activity API takes the key id alone.
	if withSecret {
		req.SetBasicAuth(r.KeyID, r.KeySecret)
	} else {
		req.SetBasicAuth(r.KeyID, "")
	}
	req.Header.Set("Content-Type", "application/json")
	if err := do(req, out); err != nil {
		return fmt.Errorf("razorpay: %w", err)
	}
	return nil
}

// Start creates a Razorpay order for the amount and sends it to the machine. Returns the order id.
func (r *RazorpayPOS) Start(ctx context.Context, amount int64, receipt, business, description, method string) (string, error) {
	var order struct {
		ID string `json:"id"`
	}
	if err := r.req(ctx, http.MethodPost, "orders", map[string]any{"amount": amount, "currency": "INR", "receipt": truncate(receipt, 40)}, true, &order); err != nil {
		return "", err
	}
	checkout := map[string]any{"amount": amount, "currency": "INR", "order_id": order.ID, "type": "in_person", "name": business, "description": description}
	if method == "card" || method == "upi" {
		checkout["prefill"] = map[string]any{"method": method}
	}
	var act struct {
		ID string `json:"id"`
	}
	if err := r.req(ctx, http.MethodPost, "devices/activity", map[string]any{"device_id": r.DeviceID, "action": "initiate_checkout", "initiate_checkout": checkout}, false, &act); err != nil {
		return "", err
	}
	return order.ID, nil
}

// Status reads the order's payments: card success is "authorized", UPI success "captured".
func (r *RazorpayPOS) Status(ctx context.Context, orderID string) (*DeviceResult, error) {
	var o struct {
		Status   string `json:"status"`
		Payments struct {
			Items []rzpPayment `json:"items"`
		} `json:"payments"`
	}
	if err := r.req(ctx, http.MethodGet, "orders/"+url.PathEscape(orderID)+"?expand[]=payments", nil, true, &o); err != nil {
		return nil, err
	}
	return fromPayments(o.Payments.Items), nil
}

// Cancel closes the open checkout on the machine.
func (r *RazorpayPOS) Cancel(ctx context.Context) error {
	var act map[string]any
	return r.req(ctx, http.MethodPost, "devices/activity", map[string]any{"device_id": r.DeviceID, "action": "close_checkout"}, false, &act)
}

type rzpPayment struct {
	ID               string `json:"id"`
	Amount           int64  `json:"amount"`
	Status           string `json:"status"`
	Method           string `json:"method"`
	VPA              string `json:"vpa"`
	ErrorDescription string `json:"error_description"`
	AcquirerData     struct {
		RRN      string `json:"rrn"`
		AuthCode string `json:"auth_code"`
	} `json:"acquirer_data"`
}

// fromPayments: one successful payment means paid; failures alone leave it pending, as the guest can try again.
func fromPayments(items []rzpPayment) *DeviceResult {
	out := &DeviceResult{Status: "pending", Data: map[string]string{}}
	for _, p := range items {
		if p.Status == "authorized" || p.Status == "captured" {
			out.Status, out.Amount, out.Ref = "paid", p.Amount, p.ID
			out.Method = "card"
			if p.Method == "upi" {
				out.Method = "upi"
			}
			out.Data = map[string]string{"payment_id": p.ID, "method": p.Method, "rrn": p.AcquirerData.RRN, "auth_code": p.AcquirerData.AuthCode, "vpa": p.VPA}
			return out
		}
		if p.Status == "failed" && p.ErrorDescription != "" {
			out.Message = p.ErrorDescription
		}
	}
	return out
}

// ---------------------------------------------------------------- Razorpay UPI QR (single use, fixed amount)

// RazorpayQR makes a QR code that takes exactly one payment of exactly the amount, then closes itself.
// Razorpay switches QR codes on for an account on request.
type RazorpayQR struct {
	KeyID, KeySecret string
}

func (q *RazorpayQR) pos() *RazorpayPOS { return &RazorpayPOS{KeyID: q.KeyID, KeySecret: q.KeySecret} }

// Create returns the QR's id and its image link. It closes itself after 30 minutes if nobody pays.
func (q *RazorpayQR) Create(ctx context.Context, amount int64, name, description string, notes map[string]string) (id, image string, err error) {
	var out struct {
		ID       string `json:"id"`
		ImageURL string `json:"image_url"`
	}
	err = q.pos().req(ctx, http.MethodPost, "payments/qr_codes", map[string]any{
		"type": "upi_qr", "name": truncate(name, 60), "usage": "single_use", "fixed_amount": true, "payment_amount": amount,
		"description": truncate(description, 100), "close_by": time.Now().Add(30 * time.Minute).Unix(), "notes": notes,
	}, true, &out)
	return out.ID, out.ImageURL, err
}

// Status reads the QR's payments.
func (q *RazorpayQR) Status(ctx context.Context, id string) (*DeviceResult, error) {
	var out struct {
		Items []rzpPayment `json:"items"`
	}
	if err := q.pos().req(ctx, http.MethodGet, "payments/qr_codes/"+url.PathEscape(id)+"/payments", nil, true, &out); err != nil {
		// Razorpay answers "no payments yet" with an error; the QR is simply still waiting.
		var st struct {
			Status      string `json:"status"`
			CloseReason string `json:"close_reason"`
		}
		if e2 := q.pos().req(ctx, http.MethodGet, "payments/qr_codes/"+url.PathEscape(id), nil, true, &st); e2 != nil {
			return nil, err
		}
		if st.Status == "closed" && st.CloseReason != "paid" {
			return &DeviceResult{Status: "cancelled", Message: "The QR code closed without a payment."}, nil
		}
		return &DeviceResult{Status: "pending"}, nil
	}
	r := fromPayments(out.Items)
	if r.Status == "paid" {
		r.Method = "upi"
	}
	return r, nil
}

// Close stops the QR taking payments.
func (q *RazorpayQR) Close(ctx context.Context, id string) error {
	var out map[string]any
	return q.pos().req(ctx, http.MethodPost, "payments/qr_codes/"+url.PathEscape(id)+"/close", nil, true, &out)
}

// Check makes a harmless authenticated call, to tell the restaurant its keys work.
func (q *RazorpayQR) Check(ctx context.Context) error {
	var out map[string]any
	return q.pos().req(ctx, http.MethodGet, "orders?count=1", nil, true, &out)
}

func truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
