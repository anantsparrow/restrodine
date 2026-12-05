package api

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------------------------------------------------------- email verification

// sendVerification emails a link that proves the user owns their address. Valid for 48 hours.
func (s *Server) sendVerification(ctx context.Context, userID, email, name string) error {
	token := randomToken(32)
	if _, err := s.DB.Exec(ctx, `INSERT INTO email_verifications (token_hash, user_id, email, expires_at) VALUES ($1,$2,$3, now() + interval '48 hours')`,
		sha256hex(token), userID, email); err != nil {
		return err
	}
	link := s.Cfg.WebURL + "/verify?token=" + token
	return s.Mail.Send(email, "Confirm your email for Restrodine",
		"Hi "+name+",\n\nConfirm your email address to start using Restrodine:\n"+link+"\n\nThe link works for 48 hours. If you didn't sign up, ignore this email.\n")
}

func (s *Server) verifyEmail(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Token string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("verify:"+clientIP(r), 30, 15*time.Minute); err != nil {
		return err
	}
	var userID string
	err := s.DB.QueryRow(r.Context(), `
		WITH v AS (
		  UPDATE email_verifications SET used_at=now()
		  WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING user_id, email)
		UPDATE users u SET email_verified_at=coalesce(u.email_verified_at, now())
		FROM v WHERE u.id=v.user_id AND u.email=v.email RETURNING u.id`, sha256hex(b.Token)).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(400, "invalid_token", "This link has expired or was already used. Sign in and ask for a new one.")
	}
	if err != nil {
		return err
	}
	s.audit(r.Context(), nil, &userID, clientIP(r), "user.email_verified", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) resendVerification(w http.ResponseWriter, r *http.Request) error {
	u := userOf(r)
	if u.EmailVerified {
		return ok(w, map[string]any{"ok": true, "verified": true})
	}
	if err := s.rateLimit("resend:"+u.ID, 3, 15*time.Minute); err != nil {
		return err
	}
	if err := s.sendVerification(r.Context(), u.ID, u.Email, u.Name); err != nil {
		return err
	}
	return ok(w, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s)

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func totpAt(secret []byte, step int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	n := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", n%1_000_000)
}

// totpMatch returns the step the code belongs to (now, or one step either side for clock drift), or -1.
func totpMatch(secret []byte, code string, now time.Time) int64 {
	code = strings.ReplaceAll(strings.TrimSpace(code), " ", "")
	if len(code) != 6 {
		return -1
	}
	step := now.Unix() / 30
	for _, d := range []int64{0, -1, 1} {
		if hmac.Equal([]byte(totpAt(secret, step+d)), []byte(code)) {
			return step + d
		}
	}
	return -1
}

func newRecoveryCodes() []string {
	const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
	codes := make([]string, 10)
	for i := range codes {
		b := make([]byte, 10)
		_, _ = rand.Read(b)
		var sb strings.Builder
		for j, c := range b {
			if j == 5 {
				sb.WriteByte('-')
			}
			sb.WriteByte(alphabet[int(c)%len(alphabet)])
		}
		codes[i] = sb.String()
	}
	return codes
}

func normalizeRecovery(c string) string {
	c = strings.ToLower(strings.ReplaceAll(strings.TrimSpace(c), " ", ""))
	if len(c) == 10 && !strings.Contains(c, "-") {
		c = c[:5] + "-" + c[5:]
	}
	return c
}

// checkSecondFactor accepts a TOTP code (once per step) or an unused recovery code.
func (s *Server) checkSecondFactor(ctx context.Context, userID, code string) (bool, error) {
	var sealed []byte
	var last *int64
	if err := s.DB.QueryRow(ctx, `SELECT totp_secret, totp_last_step FROM users WHERE id=$1 AND totp_enabled_at IS NOT NULL`, userID).Scan(&sealed, &last); err != nil {
		return false, err
	}
	plain, err := s.open(sealed)
	if err != nil {
		return false, err
	}
	secret, err := b32.DecodeString(plain)
	if err != nil {
		return false, err
	}
	if step := totpMatch(secret, code, time.Now()); step >= 0 {
		tag, err := s.DB.Exec(ctx, `UPDATE users SET totp_last_step=$2 WHERE id=$1 AND (totp_last_step IS NULL OR totp_last_step < $2)`, userID, step)
		if err != nil {
			return false, err
		}
		return tag.RowsAffected() == 1, nil
	}
	tag, err := s.DB.Exec(ctx, `UPDATE recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL`, userID, sha256hex(normalizeRecovery(code)))
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 1 {
		s.audit(ctx, nil, &userID, "", "user.recovery_code_used", nil)
		return true, nil
	}
	return false, nil
}

// loginSecondStep finishes a sign-in that needed a code.
func (s *Server) loginSecondStep(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Challenge, Code string }
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("2fa:"+clientIP(r), 30, 15*time.Minute); err != nil {
		return err
	}
	ctx := r.Context()
	var userID string
	err := s.DB.QueryRow(ctx, `UPDATE login_challenges SET attempts=attempts+1 WHERE token_hash=$1 AND expires_at > now() AND attempts < 5 RETURNING user_id`,
		sha256hex(b.Challenge)).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Err(400, "challenge_expired", "This sign-in has timed out. Enter your email and password again.")
	}
	if err != nil {
		return err
	}
	good, err := s.checkSecondFactor(ctx, userID, b.Code)
	if err != nil {
		return err
	}
	if !good {
		return invalid("code", "That code isn't right. Use the current code from your app, or a recovery code.")
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM login_challenges WHERE token_hash=$1 OR expires_at < now()`, sha256hex(b.Challenge))
	var restaurantID *string
	_ = s.DB.QueryRow(ctx, `SELECT restaurant_id FROM memberships WHERE user_id=$1 AND disabled_at IS NULL ORDER BY created_at LIMIT 1`, userID).Scan(&restaurantID)
	if err := s.startSession(ctx, w, r, userID, restaurantID); err != nil {
		return err
	}
	s.audit(ctx, restaurantID, &userID, clientIP(r), "user.login", map[string]any{"twoFactor": true})
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) twoFactorStatus(w http.ResponseWriter, r *http.Request) error {
	u := userOf(r)
	var left int
	if err := s.DB.QueryRow(r.Context(), `SELECT count(*) FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL`, u.ID).Scan(&left); err != nil {
		return err
	}
	return ok(w, map[string]any{"enabled": u.TwoFactor, "recoveryLeft": left, "required": u.IsSuperadmin && s.adminNeeds2FA()})
}

// twoFactorSetup makes a new secret to scan. It only becomes active after a code from it is confirmed.
func (s *Server) twoFactorSetup(w http.ResponseWriter, r *http.Request) error {
	u := userOf(r)
	if u.TwoFactor {
		return Err(409, "already_enabled", "Two-step sign-in is already on. Turn it off first to move it to a new phone.")
	}
	raw := make([]byte, 20)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	secret := b32.EncodeToString(raw)
	sealed, err := s.seal(secret)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE users SET totp_pending=$2 WHERE id=$1`, u.ID, sealed); err != nil {
		return err
	}
	label := url.PathEscape("Restrodine:" + u.Email)
	uri := "otpauth://totp/" + label + "?secret=" + secret + "&issuer=Restrodine&algorithm=SHA1&digits=6&period=30"
	return ok(w, map[string]any{"secret": secret, "uri": uri})
}

func (s *Server) twoFactorEnable(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Code string }
	if err := decode(r, &b); err != nil {
		return err
	}
	u := userOf(r)
	if err := s.rateLimit("2fa-setup:"+u.ID, 10, 15*time.Minute); err != nil {
		return err
	}
	ctx := r.Context()
	var sealed []byte
	if err := s.DB.QueryRow(ctx, `SELECT totp_pending FROM users WHERE id=$1`, u.ID).Scan(&sealed); err != nil {
		return err
	}
	if sealed == nil {
		return Err(400, "no_setup", "Start the setup again.")
	}
	plain, err := s.open(sealed)
	if err != nil {
		return err
	}
	secret, _ := b32.DecodeString(plain)
	step := totpMatch(secret, b.Code, time.Now())
	if step < 0 {
		return invalid("code", "That code isn't right. Check the time on your phone is set automatically, then try the newest code.")
	}
	codes := newRecoveryCodes()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE users SET totp_secret=totp_pending, totp_pending=NULL, totp_enabled_at=now(), totp_last_step=$2 WHERE id=$1`, u.ID, step); err != nil {
		return err
	}
	if err := replaceRecovery(ctx, tx, u.ID, codes); err != nil {
		return err
	}
	// Sign out other devices: they signed in without the second step.
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1 AND id<>$2`, u.ID, sessionOf(r).ID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, sessionOf(r).RestaurantID, &u.ID, clientIP(r), "user.2fa_enabled", nil)
	return ok(w, map[string]any{"ok": true, "recoveryCodes": codes})
}

func replaceRecovery(ctx context.Context, tx pgx.Tx, userID string, codes []string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, userID); err != nil {
		return err
	}
	for _, c := range codes {
		if _, err := tx.Exec(ctx, `INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1,$2)`, userID, sha256hex(c)); err != nil {
			return err
		}
	}
	return nil
}

// reauth checks the password and, when 2FA is on, a code: needed to turn 2FA off or make new recovery codes.
func (s *Server) reauth(ctx context.Context, u *User, password, code string) error {
	var hash string
	if err := s.DB.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, u.ID).Scan(&hash); err != nil {
		return err
	}
	if !checkPassword(hash, password) {
		return invalid("password", "Your password is wrong.")
	}
	if u.TwoFactor {
		good, err := s.checkSecondFactor(ctx, u.ID, code)
		if err != nil {
			return err
		}
		if !good {
			return invalid("code", "That code isn't right.")
		}
	}
	return nil
}

func (s *Server) twoFactorDisable(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Password, Code string }
	if err := decode(r, &b); err != nil {
		return err
	}
	u := userOf(r)
	if err := s.rateLimit("2fa-off:"+u.ID, 10, 15*time.Minute); err != nil {
		return err
	}
	if !u.TwoFactor {
		return ok(w, map[string]any{"ok": true})
	}
	if u.IsSuperadmin && s.adminNeeds2FA() {
		return Err(403, "two_factor_required", "Platform admins must keep two-step sign-in on.")
	}
	if err := s.reauth(r.Context(), u, b.Password, b.Code); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE users SET totp_secret=NULL, totp_pending=NULL, totp_enabled_at=NULL, totp_last_step=NULL WHERE id=$1`, u.ID); err != nil {
		return err
	}
	_, _ = s.DB.Exec(r.Context(), `DELETE FROM recovery_codes WHERE user_id=$1`, u.ID)
	s.audit(r.Context(), sessionOf(r).RestaurantID, &u.ID, clientIP(r), "user.2fa_disabled", nil)
	return ok(w, map[string]any{"ok": true})
}

func (s *Server) twoFactorRecovery(w http.ResponseWriter, r *http.Request) error {
	var b struct{ Password, Code string }
	if err := decode(r, &b); err != nil {
		return err
	}
	u := userOf(r)
	if err := s.rateLimit("2fa-off:"+u.ID, 10, 15*time.Minute); err != nil {
		return err
	}
	if !u.TwoFactor {
		return Err(400, "not_enabled", "Turn on two-step sign-in first.")
	}
	if err := s.reauth(r.Context(), u, b.Password, b.Code); err != nil {
		return err
	}
	codes := newRecoveryCodes()
	tx, err := s.DB.Begin(r.Context())
	if err != nil {
		return err
	}
	defer tx.Rollback(r.Context())
	if err := replaceRecovery(r.Context(), tx, u.ID, codes); err != nil {
		return err
	}
	if err := tx.Commit(r.Context()); err != nil {
		return err
	}
	s.audit(r.Context(), sessionOf(r).RestaurantID, &u.ID, clientIP(r), "user.recovery_codes_replaced", nil)
	return ok(w, map[string]any{"ok": true, "recoveryCodes": codes})
}

// adminNeeds2FA: platform admins must use two-step sign-in in production (ADMIN_REQUIRE_2FA=false turns it off).
func (s *Server) adminNeeds2FA() bool {
	return s.Cfg.AdminRequire2FA
}

// ---------------------------------------------------------------- Cloudflare Turnstile

// checkHuman verifies a Turnstile token when TURNSTILE_SECRET is set. It's optional: without it the
// forms show no captcha and rely on the per-IP and per-email rate limits.
func (s *Server) checkHuman(r *http.Request, token string) error {
	if s.Cfg.TurnstileSecret == "" {
		return nil
	}
	if strings.TrimSpace(token) == "" {
		return Err(400, "captcha_required", "Complete the check that you're a person, then try again.")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	form := url.Values{"secret": {s.Cfg.TurnstileSecret}, "response": {token}, "remoteip": {clientIP(r)}}
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://challenges.cloudflare.com/turnstile/v0/siteverify", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		log.Printf("turnstile: %v", err)
		return Err(503, "captcha_unavailable", "We couldn't check that you're a person just now. Try again in a moment.")
	}
	defer res.Body.Close()
	var out struct {
		Success bool     `json:"success"`
		Codes   []string `json:"error-codes"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return err
	}
	if !out.Success {
		log.Printf("turnstile rejected: %s", strings.Join(out.Codes, ","))
		return Err(400, "captcha_failed", "The check that you're a person didn't pass. Try again.")
	}
	return nil
}
