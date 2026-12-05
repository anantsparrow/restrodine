package billing

import (
	"context"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// PayU takes a restaurant's plan payment on PayU's hosted checkout (UPI, cards, netbanking, wallets).
// The browser is sent to PayU with a signed form; PayU sends it back to our return URL and also calls our
// webhook. Neither is trusted on its own: a payment counts only once PayU's verify_payment says it succeeded
// for the amount we asked for.
type PayU struct {
	Key, Salt, PaymentURL, VerifyURL string
}

// PayUForm is what the browser posts to PayU.
type PayUForm struct {
	URL    string            `json:"url"`
	Fields map[string]string `json:"fields"`
}

func sha512hex(s string) string {
	h := sha512.Sum512([]byte(s))
	return hex.EncodeToString(h[:])
}

// PayUAmount writes minor units the way PayU expects: rupees with two decimals.
func PayUAmount(minor int64) string {
	return strconv.FormatInt(minor/100, 10) + "." + fmt.Sprintf("%02d", minor%100)
}

// PayUTxnID is a fresh transaction id: PayU allows at most 25 characters.
func PayUTxnID(random string) string {
	var b strings.Builder
	for _, c := range strings.ToUpper(random) {
		if (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') {
			b.WriteRune(c)
		}
	}
	id := "RD" + b.String()
	if len(id) > 25 {
		id = id[:25]
	}
	return id
}

// Form builds the signed checkout form. Hash: sha512(key|txnid|amount|productinfo|firstname|email|udf1..udf5||||||salt)
func (p *PayU) Form(txnid string, amount int64, productInfo, firstName, email, phone, returnURL, udf1 string) PayUForm {
	amt := PayUAmount(amount)
	hash := sha512hex(strings.Join([]string{p.Key, txnid, amt, productInfo, firstName, email, udf1, "", "", "", "", "", "", "", "", "", p.Salt}, "|"))
	return PayUForm{URL: p.PaymentURL, Fields: map[string]string{
		"key": p.Key, "txnid": txnid, "amount": amt, "productinfo": productInfo, "firstname": firstName, "email": email,
		"phone": phone, "udf1": udf1, "surl": returnURL, "furl": returnURL, "hash": hash,
	}}
}

// ResponseHash is the hash PayU posts back:
// sha512([additionalCharges|]salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
func (p *PayU) ResponseHash(r map[string]string) string {
	parts := []string{p.Salt, r["status"], "", "", "", "", "", r["udf5"], r["udf4"], r["udf3"], r["udf2"], r["udf1"], r["email"], r["firstname"], r["productinfo"], r["amount"], r["txnid"], p.Key}
	if ac := r["additionalCharges"]; ac != "" {
		parts = append([]string{ac}, parts...)
	}
	return sha512hex(strings.Join(parts, "|"))
}

// ValidResponse checks the hash on what PayU posted back. It only says the post came from PayU;
// Verify still decides whether money arrived.
func (p *PayU) ValidResponse(r map[string]string) bool {
	return r["hash"] != "" && strings.EqualFold(r["hash"], p.ResponseHash(r))
}

// PayUStatus is PayU's own answer about a transaction.
type PayUStatus struct {
	Status   string // success | failure | pending | not_found
	Amount   int64  // minor units
	MihpayID string
	Mode     string
	Error    string
}

// Verify asks PayU, server to server, what happened to a transaction.
func (p *PayU) Verify(ctx context.Context, txnid string) (*PayUStatus, error) {
	const cmd = "verify_payment"
	form := url.Values{"key": {p.Key}, "command": {cmd}, "var1": {txnid}, "hash": {sha512hex(p.Key + "|" + cmd + "|" + txnid + "|" + p.Salt)}}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, p.VerifyURL, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("payu: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("payu: HTTP %d", res.StatusCode)
	}
	var j struct {
		Details map[string]map[string]any `json:"transaction_details"`
	}
	if err := json.NewDecoder(res.Body).Decode(&j); err != nil {
		return nil, fmt.Errorf("payu: invalid JSON: %w", err)
	}
	t := j.Details[txnid]
	str := func(k string) string {
		if v, ok := t[k]; ok && v != nil {
			return fmt.Sprint(v)
		}
		return ""
	}
	if t == nil || str("status") == "Not Found" {
		return &PayUStatus{Status: "not_found"}, nil
	}
	out := &PayUStatus{MihpayID: str("mihpayid"), Mode: str("mode"), Error: str("error_Message")}
	switch strings.ToLower(str("status")) {
	case "success":
		out.Status = "success"
	case "failure", "failed", "usercancelled":
		out.Status = "failure"
	default:
		out.Status = "pending"
	}
	amt := str("amt")
	if amt == "" {
		amt = str("transaction_amount")
	}
	if f, err := strconv.ParseFloat(amt, 64); err == nil {
		out.Amount = int64(f*100 + 0.5)
	}
	return out, nil
}
