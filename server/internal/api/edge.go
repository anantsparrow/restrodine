package api

import (
	"net/http"
	"regexp"
)

// EdgeDeviceCode is set when this API runs on a Restrodine for Windows computer (the local copy used
// while the internet is down). Bills made here then take the computer's own series: "D1-25-26/00001".
var EdgeDeviceCode string

// What a computer may change while offline: the day's work. Everything else (menu, prices, tables, staff,
// taxes, settings) is read-only until the internet is back, so the cloud stays the one place it is edited.
var edgeWrites = []*regexp.Regexp{
	regexp.MustCompile(`^POST /auth/logout$`),
	regexp.MustCompile(`^POST /till/(switch|lock)$`),
	regexp.MustCompile(`^POST /(pos|captain)/orders$`),
	regexp.MustCompile(`^POST /orders/[^/]+/(status|paid|payments|refund|discount|gst|bill|items|customer|covers|move|merge|split|coupon|complimentary|print|delivery)$`),
	regexp.MustCompile(`^POST /order-items/[^/]+/void$`),
	regexp.MustCompile(`^POST /order-payments/[^/]+/void$`),
	regexp.MustCompile(`^POST /kots/[^/]+/(status|print)$`),
	regexp.MustCompile(`^POST /register/open$`),
	regexp.MustCompile(`^POST /register/[^/]+/(movements|close)$`),
	regexp.MustCompile(`^POST /expenses$`),
	regexp.MustCompile(`^DELETE /expenses/[^/]+$`),
	regexp.MustCompile(`^(POST /customers|PATCH /customers/[^/]+)$`),
	regexp.MustCompile(`^POST /display$`),
	regexp.MustCompile(`^POST /waiter-requests/[^/]+/done$`),
	regexp.MustCompile(`^POST /day-close$`),
	regexp.MustCompile(`^POST /agent/jobs/[^/]+$`),
	regexp.MustCompile(`^POST /agent/printers$`),
}

// EdgeGuard wraps the API on a computer: reads pass, the day's work passes, every other change is refused
// with a plain explanation.
func EdgeGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}
		key := r.Method + " " + r.URL.Path
		if key == "POST /auth/login" || key == "POST /auth/login/2fa" || key == "POST /auth/signup" {
			writeErr(w, Err(503, "offline", "Signing in with your email needs internet. Use your till PIN, or connect and try again."))
			return
		}
		for _, re := range edgeWrites {
			if re.MatchString(key) {
				next.ServeHTTP(w, r)
				return
			}
		}
		writeErr(w, Err(409, "offline_read_only", "You're offline, so this can't be changed right now. Billing, kitchen tickets and the cash register keep working; settings can be changed once you're back online."))
	})
}
