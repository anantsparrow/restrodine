package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// Plan payments through PayU. The browser goes to PayU with a signed form (see checkout), comes back to
// payuReturn, and PayU also calls payuWebhook. Both only trigger settlePayU, which asks PayU directly and
// marks the plan paid when PayU confirms success for exactly the amount we charged.

var digitsOnly = regexp.MustCompile(`\D`)

// payuPhone is the restaurant's phone as PayU wants it: 10 digits for an Indian number.
func payuPhone(raw string) string {
	d := digitsOnly.ReplaceAllString(raw, "")
	if len(d) > 10 && strings.HasPrefix(d, "91") {
		d = d[len(d)-10:]
	}
	return d
}

// settlePayU decides a PayU payment from PayU's own record. Safe to call any number of times.
func (s *Server) settlePayU(ctx context.Context, paymentID string) (string, error) {
	var status, ref string
	var amount int64
	err := s.DB.QueryRow(ctx, `SELECT status, coalesce(gateway_ref,''), amount FROM payments WHERE id::text=$1 AND gateway='payu'`, paymentID).Scan(&status, &ref, &amount)
	if err != nil {
		return "", err
	}
	if status != "pending" || s.PayU == nil || ref == "" {
		return status, nil
	}
	v, err := s.PayU.Verify(ctx, ref)
	if err != nil {
		return status, err
	}
	switch v.Status {
	case "success":
		if v.Amount != amount {
			// Never credit a different amount; leave it for a person to look at.
			log.Printf("payu: amount mismatch on payment %s (txn %s): charged %d, PayU says %d", paymentID, ref, amount, v.Amount)
			_, _ = s.DB.Exec(ctx, `UPDATE payments SET note=$2 WHERE id::text=$1 AND status='pending'`, paymentID, fmt.Sprintf("PayU amount %d differs from %d: check before crediting", v.Amount, amount))
			return status, nil
		}
		if err := s.settle(ctx, paymentID, v.MihpayID); err != nil {
			return status, err
		}
		return "paid", nil
	case "failure":
		reason := v.Error
		if reason == "" {
			reason = "Declined at PayU"
		}
		_, err := s.DB.Exec(ctx, `UPDATE payments SET status='failed', note=$2 WHERE id::text=$1 AND status='pending'`, paymentID, truncate(reason, 300))
		return "failed", err
	}
	return status, nil
}

func (s *Server) payuPaymentByTxn(ctx context.Context, txnid string) (string, error) {
	var id string
	err := s.DB.QueryRow(ctx, `SELECT id::text FROM payments WHERE gateway='payu' AND gateway_ref=$1`, txnid).Scan(&id)
	return id, err
}

// payuReturn is where PayU sends the restaurant's browser back, after paying or giving up.
func (s *Server) payuReturn(w http.ResponseWriter, r *http.Request) error {
	f := formMap(r)
	back := s.Cfg.WebURL + "/app/billing"
	id, err := s.payuPaymentByTxn(r.Context(), f["txnid"])
	if err != nil {
		http.Redirect(w, r, back, http.StatusSeeOther)
		return nil
	}
	if s.PayU != nil && !s.PayU.ValidResponse(f) {
		log.Printf("payu: return for %s has a bad hash; deciding from verify_payment only", f["txnid"])
	}
	if _, err := s.settlePayU(context.WithoutCancel(r.Context()), id); err != nil {
		log.Printf("payu: settle on return failed for %s, the billing page will check again: %v", id, err)
	}
	http.Redirect(w, r, back+"?payment="+url.QueryEscape(id), http.StatusSeeOther)
	return nil
}

// payuWebhook is PayU's server-to-server notice. It carries a txnid; what it says about the payment is not used.
func (s *Server) payuWebhook(w http.ResponseWriter, r *http.Request) error {
	var txnid string
	if strings.Contains(r.Header.Get("Content-Type"), "application/json") {
		var b map[string]any
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&b)
		if v, ok := b["txnid"]; ok && v != nil {
			txnid = fmt.Sprint(v)
		}
	} else {
		txnid = formMap(r)["txnid"]
	}
	id, err := s.payuPaymentByTxn(r.Context(), txnid)
	if errors.Is(err, pgx.ErrNoRows) || txnid == "" {
		return ok(w, map[string]any{"received": true})
	}
	if err != nil {
		return err
	}
	status, err := s.settlePayU(r.Context(), id)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"received": true, "status": status})
}

// formMap reads a urlencoded or multipart form into a flat map.
func formMap(r *http.Request) map[string]string {
	r.Body = http.MaxBytesReader(nil, r.Body, 1<<20)
	_ = r.ParseMultipartForm(1 << 20)
	out := map[string]string{}
	for k, v := range r.Form {
		if len(v) > 0 {
			out[k] = v[0]
		}
	}
	return out
}

// ---------------------------------------------------------------- fake PayU (PAYU_SIMULATOR=true, never production)

var payuSim = struct {
	sync.Mutex
	m map[string]map[string]string
}{m: map[string]map[string]string{}}

func hiddenInputs(f map[string]string) string {
	var b strings.Builder
	for k, v := range f {
		fmt.Fprintf(&b, `<input type="hidden" name="%s" value="%s">`, html.EscapeString(k), html.EscapeString(v))
	}
	return b.String()
}

func (s *Server) payuSimPay(w http.ResponseWriter, r *http.Request) error {
	f := formMap(r)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PayU (test)</title>
<style>body{font:15px system-ui;margin:0;background:#f4f4f2;color:#111;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border:1px solid #ddd;border-radius:10px;padding:28px;width:min(380px,90vw)}p{margin:0 0 6px}
.amt{font-size:28px;font-weight:600;margin:12px 0 20px}button{font:inherit;padding:10px 14px;border-radius:8px;border:1px solid #bbb;background:#fff;cursor:pointer;margin-right:8px}
button.pay{background:#1d8a55;border-color:#1d8a55;color:#fff}.note{color:#666;font-size:13px;margin-top:18px}</style>
<main><p><b>PayU test checkout</b> · local development</p><p>%s</p><p>%s</p><div class="amt">₹%s</div>
<form method="post" action="/api/dev/payu/complete">%s<button class="pay" name="outcome" value="success">Pay</button><button name="outcome" value="failure">Decline</button></form>
<p class="note">No money moves. This page exists only with PAYU_SIMULATOR=true.</p></main>`,
		html.EscapeString(f["productinfo"]), html.EscapeString(f["txnid"]), html.EscapeString(f["amount"]), hiddenInputs(f))
	return nil
}

func (s *Server) payuSimComplete(w http.ResponseWriter, r *http.Request) error {
	f := formMap(r)
	status := "failure"
	if f["outcome"] == "success" {
		status = "success"
	}
	mihpayid := fmt.Sprintf("SIM%d", time.Now().UnixMilli())
	payuSim.Lock()
	payuSim.m[f["txnid"]] = map[string]string{"status": status, "amt": f["amount"], "mihpayid": mihpayid, "mode": "UPI", "error_Message": map[bool]string{true: "", false: "Declined in the test checkout"}[status == "success"]}
	payuSim.Unlock()
	back := map[string]string{"status": status, "txnid": f["txnid"], "amount": f["amount"], "productinfo": f["productinfo"], "firstname": f["firstname"], "email": f["email"], "udf1": f["udf1"], "mihpayid": mihpayid, "mode": "UPI"}
	back["hash"] = s.PayU.ResponseHash(back)
	target := f["furl"]
	if status == "success" {
		target = f["surl"]
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><title>Returning</title><form id="f" method="post" action="%s">%s</form><script>document.getElementById("f").submit()</script>`, html.EscapeString(target), hiddenInputs(back))
	return nil
}

func (s *Server) payuSimVerify(w http.ResponseWriter, r *http.Request) error {
	txnid := formMap(r)["var1"]
	payuSim.Lock()
	rec, found := payuSim.m[txnid]
	payuSim.Unlock()
	if !found {
		return ok(w, map[string]any{"status": 0, "transaction_details": map[string]any{txnid: map[string]any{"status": "Not Found"}}})
	}
	return ok(w, map[string]any{"status": 1, "transaction_details": map[string]any{txnid: rec}})
}
