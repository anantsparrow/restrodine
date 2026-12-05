// Package billing talks to Stripe and Razorpay for subscription payments. Each payment buys one period
// (a month or a year) up front; renewals are new payments. With no keys configured the simulator
// stands in, so the whole flow works locally.
package billing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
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

// Checkout is what the browser needs to pay.
type Checkout struct {
	Gateway string `json:"gateway"`
	// Stripe and simulator: send the browser here.
	URL string `json:"url,omitempty"`
	// Razorpay: open Razorpay Checkout with these.
	Razorpay *RazorpayOrder `json:"razorpay,omitempty"`
	// PayU: post this form to PayU.
	PayU *PayUForm `json:"payu,omitempty"`
	Ref  string    `json:"-"`
}

type RazorpayOrder struct {
	KeyID    string `json:"keyId"`
	OrderID  string `json:"orderId"`
	Amount   int64  `json:"amount"`
	Currency string `json:"currency"`
}

type Request struct {
	PaymentID   string
	Amount      int64
	Currency    string
	Description string
	Email       string
	SuccessURL  string
	CancelURL   string
}

var client = &http.Client{Timeout: 20 * time.Second}

// ---------------------------------------------------------------- Stripe

type Stripe struct {
	Secret        string
	WebhookSecret string
}

// Checkout creates a one-time Stripe Checkout Session. The payment id rides along as client_reference_id.
func (s *Stripe) Checkout(ctx context.Context, r Request) (*Checkout, error) {
	form := url.Values{
		"mode":                                   {"payment"},
		"client_reference_id":                    {r.PaymentID},
		"customer_email":                         {r.Email},
		"success_url":                            {r.SuccessURL},
		"cancel_url":                             {r.CancelURL},
		"line_items[0][quantity]":                {"1"},
		"line_items[0][price_data][currency]":    {strings.ToLower(r.Currency)},
		"line_items[0][price_data][unit_amount]": {strconv.FormatInt(r.Amount, 10)},
		"line_items[0][price_data][product_data][name]": {r.Description},
		"metadata[payment_id]":                          {r.PaymentID},
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://api.stripe.com/v1/checkout/sessions", strings.NewReader(form.Encode()))
	req.SetBasicAuth(s.Secret, "")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var out struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	}
	if err := do(req, &out); err != nil {
		return nil, fmt.Errorf("stripe: %w", err)
	}
	return &Checkout{Gateway: "stripe", URL: out.URL, Ref: out.ID}, nil
}

// SessionPaid asks Stripe whether a Checkout Session has been paid, returning its payment intent id.
func (s *Stripe) SessionPaid(ctx context.Context, sessionID string) (bool, string, error) {
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://api.stripe.com/v1/checkout/sessions/"+url.PathEscape(sessionID), nil)
	req.SetBasicAuth(s.Secret, "")
	var out struct {
		PaymentStatus string `json:"payment_status"`
		PaymentIntent string `json:"payment_intent"`
	}
	if err := do(req, &out); err != nil {
		return false, "", err
	}
	return out.PaymentStatus == "paid", out.PaymentIntent, nil
}

// StripeEvent is the part of a webhook event we act on.
type StripeEvent struct {
	Type string `json:"type"`
	Data struct {
		Object struct {
			ID                string `json:"id"`
			PaymentStatus     string `json:"payment_status"`
			PaymentIntent     string `json:"payment_intent"`
			ClientReferenceID string `json:"client_reference_id"`
			AmountTotal       int64  `json:"amount_total"`
			Currency          string `json:"currency"`
		} `json:"object"`
	} `json:"data"`
}

// VerifyWebhook checks the Stripe-Signature header (t=...,v1=...) within five minutes.
func (s *Stripe) VerifyWebhook(body []byte, header string) (*StripeEvent, error) {
	var ts string
	var sigs []string
	for _, part := range strings.Split(header, ",") {
		k, v, _ := strings.Cut(strings.TrimSpace(part), "=")
		switch k {
		case "t":
			ts = v
		case "v1":
			sigs = append(sigs, v)
		}
	}
	t, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || len(sigs) == 0 {
		return nil, errors.New("malformed signature header")
	}
	if d := time.Since(time.Unix(t, 0)); d > 5*time.Minute || d < -5*time.Minute {
		return nil, errors.New("signature too old")
	}
	want := hmacHex(s.WebhookSecret, ts+"."+string(body))
	for _, sig := range sigs {
		if subtle.ConstantTimeCompare([]byte(sig), []byte(want)) == 1 {
			var ev StripeEvent
			if err := json.Unmarshal(body, &ev); err != nil {
				return nil, err
			}
			return &ev, nil
		}
	}
	return nil, errors.New("signature mismatch")
}

// ---------------------------------------------------------------- Razorpay

type Razorpay struct {
	KeyID         string
	KeySecret     string
	WebhookSecret string
}

func (rp *Razorpay) Checkout(ctx context.Context, r Request) (*Checkout, error) {
	body, _ := json.Marshal(map[string]any{"amount": r.Amount, "currency": r.Currency, "receipt": r.PaymentID, "notes": map[string]string{"payment_id": r.PaymentID}})
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://api.razorpay.com/v1/orders", strings.NewReader(string(body)))
	req.SetBasicAuth(rp.KeyID, rp.KeySecret)
	req.Header.Set("Content-Type", "application/json")
	var out struct {
		ID string `json:"id"`
	}
	if err := do(req, &out); err != nil {
		return nil, fmt.Errorf("razorpay: %w", err)
	}
	return &Checkout{Gateway: "razorpay", Ref: out.ID, Razorpay: &RazorpayOrder{KeyID: rp.KeyID, OrderID: out.ID, Amount: r.Amount, Currency: r.Currency}}, nil
}

// VerifyPayment checks the signature Razorpay Checkout hands back to the browser.
func (rp *Razorpay) VerifyPayment(orderID, paymentID, signature string) bool {
	want := hmacHex(rp.KeySecret, orderID+"|"+paymentID)
	return subtle.ConstantTimeCompare([]byte(want), []byte(signature)) == 1
}

type RazorpayEvent struct {
	Event   string `json:"event"`
	Payload struct {
		Payment struct {
			Entity struct {
				ID      string `json:"id"`
				OrderID string `json:"order_id"`
				Status  string `json:"status"`
			} `json:"entity"`
		} `json:"payment"`
	} `json:"payload"`
}

func (rp *Razorpay) VerifyWebhook(body []byte, signature string) (*RazorpayEvent, error) {
	if rp.WebhookSecret == "" {
		return nil, errors.New("webhook secret not set")
	}
	if subtle.ConstantTimeCompare([]byte(hmacHex(rp.WebhookSecret, string(body))), []byte(signature)) != 1 {
		return nil, errors.New("signature mismatch")
	}
	var ev RazorpayEvent
	if err := json.Unmarshal(body, &ev); err != nil {
		return nil, err
	}
	return &ev, nil
}

// ---------------------------------------------------------------- helpers

func hmacHex(secret, msg string) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(msg))
	return hex.EncodeToString(m.Sum(nil))
}

func do(req *http.Request, out any) error {
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error struct {
				Message     string `json:"message"`
				Description string `json:"description"`
			} `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		msg := e.Error.Message
		if msg == "" {
			msg = e.Error.Description
		}
		if msg == "" {
			msg = res.Status
		}
		return errors.New(msg)
	}
	return json.Unmarshal(b, out)
}

// PeriodEnd is when a period bought at from ends.
func PeriodEnd(from time.Time, cycle string) *time.Time {
	var t time.Time
	switch cycle {
	case "monthly":
		t = from.AddDate(0, 1, 0)
	case "yearly":
		t = from.AddDate(1, 0, 0)
	default:
		return nil
	}
	return &t
}
