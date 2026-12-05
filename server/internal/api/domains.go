package api

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Custom domains: a restaurant serves its menu, ordering and booking pages on its own hostname,
// such as order.spiceroute.in. The owner adds a TXT record proving they control the name and a CNAME
// pointing it at us. The web server asks /public/domains/allowed before issuing a certificate for it,
// and the Next middleware asks /public/domains/resolve which restaurant a hostname belongs to.

var hostRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

type domainOut struct {
	ID         string     `json:"id"`
	Hostname   string     `json:"hostname"`
	Token      string     `json:"token"`
	TXTName    string     `json:"txtName"`
	Target     string     `json:"target"`
	VerifiedAt *time.Time `json:"verifiedAt"`
	CheckedAt  *time.Time `json:"checkedAt"`
	LastError  *string    `json:"lastError"`
}

func (s *Server) domainFor(ctx context.Context, rid string) (*domainOut, error) {
	var d domainOut
	err := s.DB.QueryRow(ctx, `SELECT id, hostname, token, verified_at, checked_at, last_error FROM custom_domains WHERE restaurant_id=$1 ORDER BY created_at LIMIT 1`, rid).
		Scan(&d.ID, &d.Hostname, &d.Token, &d.VerifiedAt, &d.CheckedAt, &d.LastError)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	d.TXTName = "_restrodine." + d.Hostname
	d.Target = s.Cfg.DomainTarget
	return &d, nil
}

func (s *Server) getDomain(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	d, err := s.domainFor(r.Context(), t.RestaurantID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"domain": d, "target": s.Cfg.DomainTarget, "slug": t.Slug, "webUrl": s.Cfg.WebURL})
}

// cleanHost takes what an owner pastes (a URL, a name with a trailing dot, capitals) and returns a bare hostname.
func cleanHost(in string) string {
	h := strings.ToLower(strings.TrimSpace(in))
	if strings.Contains(h, "://") {
		if u, err := url.Parse(h); err == nil {
			h = u.Hostname()
		}
	}
	h = strings.TrimSuffix(strings.SplitN(h, "/", 2)[0], ".")
	return h
}

func (s *Server) addDomain(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var b struct {
		Hostname string `json:"hostname"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	h := cleanHost(b.Hostname)
	own := ""
	if pu, err := url.Parse(s.Cfg.WebURL); err == nil {
		own = pu.Hostname()
	}
	switch {
	case len(h) > 253 || !hostRe.MatchString(h):
		return invalid("hostname", "Enter a domain name, such as order.yourrestaurant.com.")
	case strings.Count(h, ".") < 2:
		return invalid("hostname", "Use a subdomain, such as order."+h+". A bare domain can't point at us with a CNAME record.")
	case h == own || strings.HasSuffix(h, "."+own) || h == s.Cfg.DomainTarget || strings.HasSuffix(h, ".restrodine.com"):
		return invalid("hostname", "That's one of our own addresses. Enter a domain your restaurant owns.")
	}
	if d, err := s.domainFor(ctx, t.RestaurantID); err != nil {
		return err
	} else if d != nil {
		return Err(409, "domain_exists", "Remove "+d.Hostname+" before adding another domain.")
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO custom_domains (restaurant_id, hostname, token) VALUES ($1,$2,$3)`, t.RestaurantID, h, "rd-verify-"+randomToken(20))
	if isUnique(err) {
		return invalid("hostname", "Another restaurant has already added "+h+". If it's yours, contact support.")
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "domain.added", map[string]any{"hostname": h})
	return s.getDomain(w, r)
}

func (s *Server) removeDomain(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	ctx := r.Context()
	var h string
	err := s.DB.QueryRow(ctx, `DELETE FROM custom_domains WHERE restaurant_id=$1 RETURNING hostname`, t.RestaurantID).Scan(&h)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("A custom domain")
	}
	if err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "domain.removed", map[string]any{"hostname": h})
	return ok(w, map[string]any{})
}

// lookups are swapped out in tests; the real ones ask DNS with a short timeout.
var (
	lookupTXT = func(ctx context.Context, name string) ([]string, error) {
		return net.DefaultResolver.LookupTXT(ctx, name)
	}
	lookupCNAME = func(ctx context.Context, name string) (string, error) {
		return net.DefaultResolver.LookupCNAME(ctx, name)
	}
	lookupHost = func(ctx context.Context, name string) ([]string, error) {
		return net.DefaultResolver.LookupHost(ctx, name)
	}
)

// checkDNS says what is wrong with a domain's records, in words for the owner, or "" when both are right.
func (s *Server) checkDNS(ctx context.Context, d *domainOut) string {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	txts, err := lookupTXT(ctx, d.TXTName)
	found := false
	for _, v := range txts {
		if strings.TrimSpace(v) == d.Token {
			found = true
		}
	}
	if err != nil || !found {
		return "The TXT record " + d.TXTName + " wasn't found, or doesn't contain the code shown. DNS changes can take up to an hour to appear."
	}
	target := strings.TrimSuffix(strings.ToLower(s.Cfg.DomainTarget), ".")
	if cname, err := lookupCNAME(ctx, d.Hostname); err == nil && strings.TrimSuffix(strings.ToLower(cname), ".") == target {
		return ""
	}
	// Some DNS hosts flatten CNAMEs into A records; accept the same addresses as the target.
	want, err1 := lookupHost(ctx, target)
	got, err2 := lookupHost(ctx, d.Hostname)
	if err1 == nil && err2 == nil && len(got) > 0 {
		match := true
		for _, g := range got {
			inWant := false
			for _, x := range want {
				if g == x {
					inWant = true
				}
			}
			match = match && inWant
		}
		if match {
			return ""
		}
	}
	return "The TXT record is right. Now add a CNAME record for " + d.Hostname + " pointing to " + target + "."
}

func (s *Server) checkDomain(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	if err := s.rateLimit("domaincheck:"+t.RestaurantID, 30, time.Hour); err != nil {
		return err
	}
	d, err := s.domainFor(ctx, t.RestaurantID)
	if err != nil {
		return err
	}
	if d == nil {
		return notFound("A custom domain")
	}
	problem := s.checkDNS(ctx, d)
	if problem == "" {
		_, err = s.DB.Exec(ctx, `UPDATE custom_domains SET verified_at=coalesce(verified_at, now()), checked_at=now(), last_error=NULL WHERE id=$1`, d.ID)
	} else {
		// A domain that was working keeps working through a short DNS hiccup; it's only marked with the problem.
		_, err = s.DB.Exec(ctx, `UPDATE custom_domains SET checked_at=now(), last_error=$2 WHERE id=$1`, d.ID, problem)
	}
	if err != nil {
		return err
	}
	if problem == "" {
		u := userOf(r)
		s.audit(ctx, &t.RestaurantID, &u.ID, clientIP(r), "domain.verified", map[string]any{"hostname": d.Hostname})
	}
	return s.getDomain(w, r)
}

// resolveDomain tells the web app which restaurant a verified hostname belongs to.
func (s *Server) resolveDomain(w http.ResponseWriter, r *http.Request) error {
	var slug string
	err := s.DB.QueryRow(r.Context(), `SELECT re.slug FROM custom_domains d JOIN restaurants re ON re.id=d.restaurant_id JOIN plans p ON p.id=re.plan_id
		WHERE d.hostname=$1 AND d.verified_at IS NOT NULL AND 'custom_domain' = ANY(p.features) AND re.status IN ('trialing','active','past_due')`, cleanHost(r.URL.Query().Get("host"))).Scan(&slug)
	if errors.Is(err, pgx.ErrNoRows) {
		return notFound("That domain")
	}
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"slug": slug})
}

// domainAllowed answers the web server's question before it issues a TLS certificate on demand:
// only verified domains of restaurants on a plan with custom domains get one.
func (s *Server) domainAllowed(w http.ResponseWriter, r *http.Request) error {
	var n int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM custom_domains d JOIN restaurants re ON re.id=d.restaurant_id JOIN plans p ON p.id=re.plan_id
		WHERE d.hostname=$1 AND d.verified_at IS NOT NULL AND 'custom_domain' = ANY(p.features)`, cleanHost(r.URL.Query().Get("domain"))).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return notFound("That domain")
	}
	return ok(w, map[string]any{"ok": true})
}
