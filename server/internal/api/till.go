package api

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

/*
Shared tills. A manager marks a tablet at the counter as a shared till; from then on staff switch to themselves on it
with a 4 to 6 digit PIN instead of an email and password, and lock it when they step away. Every order and payment
is still recorded against the person who took it. Owners always sign in with their password: their account can
change billing, staff and money settings, too much to sit behind a short PIN.
*/

const tillCookie = "rd_till"

var pinRe = regexp.MustCompile(`^\d{4,6}$`)

func weakPIN(p string) bool {
	if strings.Count(p, p[:1]) == len(p) {
		return true // 0000, 111111
	}
	return strings.Contains("01234567890", p) || strings.Contains("09876543210", p) // 1234, 4321
}

// tillOf is the shared-till device this browser belongs to, if any.
func (s *Server) tillOf(r *http.Request) (id, restaurantID, name string, err error) {
	c, cerr := r.Cookie(tillCookie)
	if cerr != nil || c.Value == "" {
		return "", "", "", Err(404, "no_till", "This device isn't a shared till.")
	}
	err = s.DB.QueryRow(r.Context(), `SELECT d.id, d.restaurant_id, d.name FROM till_devices d JOIN restaurants re ON re.id=d.restaurant_id WHERE d.token_hash=$1`, sha256hex(c.Value)).Scan(&id, &restaurantID, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", Err(404, "no_till", "This device isn't a shared till any more.")
	}
	return
}

// GET /till: the till's restaurant and the staff who can switch in with a PIN.
func (s *Server) getTill(w http.ResponseWriter, r *http.Request) error {
	id, rid, name, err := s.tillOf(r)
	if err != nil {
		return err
	}
	var restaurant string
	if err := s.DB.QueryRow(r.Context(), `SELECT name FROM restaurants WHERE id=$1`, rid).Scan(&restaurant); err != nil {
		return err
	}
	staff, err := s.namedList(r.Context(), `SELECT u.id, u.name FROM memberships m JOIN users u ON u.id=m.user_id JOIN roles ro ON ro.id=m.role_id
		WHERE m.restaurant_id=$1 AND m.disabled_at IS NULL AND u.disabled_at IS NULL AND m.pin_hash IS NOT NULL AND NOT ro.is_owner ORDER BY u.name`, rid)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"id": id, "name": name, "restaurant": restaurant, "staff": staff})
}

// POST /till/switch {userId, pin}: start a session for that member on this till.
func (s *Server) tillSwitch(w http.ResponseWriter, r *http.Request) error {
	id, rid, _, err := s.tillOf(r)
	if err != nil {
		return err
	}
	var b struct {
		UserID string `json:"userId"`
		PIN    string `json:"pin"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	// Five wrong PINs for one person on one till locks them out for 15 minutes; a till gets 30 tries in all.
	if err := s.rateLimit("till:"+id+":"+b.UserID, 5, 15*time.Minute); err != nil {
		return err
	}
	if err := s.rateLimit("till:"+id, 30, 15*time.Minute); err != nil {
		return err
	}
	var hash *string
	err = s.DB.QueryRow(r.Context(), `SELECT m.pin_hash FROM memberships m JOIN users u ON u.id=m.user_id JOIN roles ro ON ro.id=m.role_id
		WHERE m.user_id::text=$1 AND m.restaurant_id=$2 AND m.disabled_at IS NULL AND u.disabled_at IS NULL AND NOT ro.is_owner`, b.UserID, rid).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && hash == nil) {
		checkPassword(string(dummyHash), b.PIN)
		return Err(401, "wrong_pin", "That PIN isn't right.")
	}
	if err != nil {
		return err
	}
	if !checkPassword(*hash, b.PIN) {
		return Err(401, "wrong_pin", "That PIN isn't right.")
	}
	// Whoever was on the till is signed out.
	if c, err := r.Cookie(SessionCookie); err == nil {
		_, _ = s.DB.Exec(r.Context(), `DELETE FROM sessions WHERE id=$1`, sha256hex(c.Value))
	}
	if err := s.startSession(r.Context(), w, r, b.UserID, &rid); err != nil {
		return err
	}
	_, _ = s.DB.Exec(r.Context(), `UPDATE till_devices SET last_used_at=now() WHERE id=$1`, id)
	s.audit(r.Context(), &rid, &b.UserID, clientIP(r), "user.till_switch", map[string]any{"till": id})
	return ok(w, map[string]any{"ok": true})
}

// POST /till/lock: sign out, back to the PIN screen.
func (s *Server) tillLock(w http.ResponseWriter, r *http.Request) error {
	if c, err := r.Cookie(SessionCookie); err == nil {
		_, _ = s.DB.Exec(r.Context(), `DELETE FROM sessions WHERE id=$1`, sha256hex(c.Value))
	}
	s.clearCookie(w)
	return ok(w, map[string]any{"ok": true})
}

// GET /till-devices and POST /till-devices {name}: make the device in hand a shared till (staff.manage).
func (s *Server) listTills(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	list, err := s.namedList(r.Context(), `SELECT id, name FROM till_devices WHERE restaurant_id=$1 ORDER BY created_at`, t.RestaurantID)
	if err != nil {
		return err
	}
	here := ""
	if id, rid, _, err := s.tillOf(r); err == nil && rid == t.RestaurantID {
		here = id
	}
	return ok(w, map[string]any{"tills": list, "thisDevice": here})
}

func (s *Server) createTill(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct {
		Name string `json:"name"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	name, err := requireName("name", b.Name, 40)
	if err != nil {
		return err
	}
	token := randomToken(32)
	var id string
	if err := s.DB.QueryRow(r.Context(), `INSERT INTO till_devices (restaurant_id, token_hash, name, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, t.RestaurantID, sha256hex(token), name, u.ID).Scan(&id); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{Name: tillCookie, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: s.Cfg.Production(), MaxAge: 400 * 24 * 3600})
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "till.created", map[string]any{"name": name})
	return ok(w, map[string]any{"id": id})
}

func (s *Server) deleteTill(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM till_devices WHERE id::text=$1 AND restaurant_id=$2`, r.PathValue("id"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That till")
	}
	return ok(w, map[string]any{"ok": true})
}

// PUT /me/pin {pin, password}: set your own PIN for this restaurant. An empty pin removes it.
func (s *Server) setMyPIN(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	var b struct {
		PIN      string `json:"pin"`
		Password string `json:"password"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if err := s.rateLimit("pw:"+u.ID, 10, 15*time.Minute); err != nil {
		return err
	}
	var hash string
	if err := s.DB.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id=$1`, u.ID).Scan(&hash); err != nil {
		return err
	}
	if !checkPassword(hash, b.Password) {
		return invalid("password", "Your password is wrong.")
	}
	var pinHash *string
	if b.PIN != "" {
		if t.IsOwner {
			return Err(403, "owner_pin", "Owners sign in with their password, even on a shared till.")
		}
		if !pinRe.MatchString(b.PIN) {
			return invalid("pin", "Use 4 to 6 digits.")
		}
		if weakPIN(b.PIN) {
			return invalid("pin", "That PIN is too easy to guess. Avoid repeats and runs like 1234.")
		}
		h, err := hashPassword(b.PIN)
		if err != nil {
			return err
		}
		pinHash = &h
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE memberships SET pin_hash=$3 WHERE user_id=$1 AND restaurant_id=$2`, u.ID, t.RestaurantID, pinHash); err != nil {
		return err
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "user.pin", map[string]any{"set": pinHash != nil})
	return ok(w, map[string]any{"ok": true, "hasPin": pinHash != nil})
}

// DELETE /staff/{userId}/pin: a manager clears someone's PIN (a forgotten or shared PIN).
func (s *Server) clearPIN(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	u := userOf(r)
	tag, err := s.DB.Exec(r.Context(), `UPDATE memberships SET pin_hash=NULL WHERE user_id::text=$1 AND restaurant_id=$2`, r.PathValue("userId"), t.RestaurantID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFound("That person")
	}
	s.audit(r.Context(), &t.RestaurantID, &u.ID, clientIP(r), "staff.pin_cleared", map[string]any{"userId": r.PathValue("userId")})
	return ok(w, map[string]any{"ok": true})
}
