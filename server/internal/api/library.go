package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

// The dish photo library: a few hundred common dishes, each photographed on a light and a dark table, that any
// restaurant can use for its menu. The files live in DISH_LIBRARY_DIR (manifest.json plus <set>/<slug>/<n>.webp);
// the list is read into memory, so searching needs nothing from the database. Using a photo copies it into the
// restaurant's own images, so printing, the guest menu and the Windows app treat it like an uploaded one.

type libImage struct {
	Look  string `json:"look"` // light or dark
	File  string `json:"-"`    // path under the library folder
	Thumb string `json:"-"`
}

type libDish struct {
	Slug   string
	Name   string
	Set    string
	Veg    bool
	Images []libImage
	words  []string // normalised words of the name
}

type dishLibrary struct {
	mu      sync.RWMutex
	dishes  []*libDish
	bySlug  map[string]*libDish
	mtime   time.Time
	checked time.Time
}

var library dishLibrary

// lib returns the library, re-reading the manifest when it has changed (checked at most once a minute).
func (s *Server) lib() *dishLibrary {
	dir := s.Cfg.DishLibraryDir
	if dir == "" {
		return &library
	}
	library.mu.RLock()
	fresh := time.Since(library.checked) < time.Minute
	library.mu.RUnlock()
	if fresh {
		return &library
	}
	library.mu.Lock()
	defer library.mu.Unlock()
	library.checked = time.Now()
	st, err := os.Stat(filepath.Join(dir, "manifest.json"))
	if err != nil || st.ModTime().Equal(library.mtime) {
		return &library
	}
	raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return &library
	}
	var m struct {
		Base   string `json:"base"`
		Dishes map[string]struct {
			Name   string `json:"name"`
			Set    string `json:"set"`
			Veg    bool   `json:"veg"`
			Images []struct {
				URL, Thumb, Look string
			} `json:"images"`
		} `json:"dishes"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return &library
	}
	rel := func(u string) string { return strings.TrimPrefix(strings.TrimPrefix(u, m.Base), "/") }
	list := []*libDish{}
	by := map[string]*libDish{}
	for slug, d := range m.Dishes {
		x := &libDish{Slug: slug, Name: d.Name, Set: d.Set, Veg: d.Veg, words: dishWords(d.Name)}
		for _, im := range d.Images {
			f, t := rel(im.URL), rel(im.Thumb)
			if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
				continue // not copied to this server yet
			}
			x.Images = append(x.Images, libImage{Look: im.Look, File: f, Thumb: t})
		}
		if len(x.Images) > 0 {
			list = append(list, x)
			by[slug] = x
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	library.dishes, library.bySlug, library.mtime = list, by, st.ModTime()
	return &library
}

// ---------------------------------------------------------------- words

var nonWord = regexp.MustCompile(`[^a-z0-9]+`)
var bracketed = regexp.MustCompile(`\([^)]*\)`)
var digits = regexp.MustCompile(`^[0-9]+$`)

// sameWord maps spellings and forms that mean the same thing on Indian menus to one word.
var sameWord = map[string]string{
	"milkshake": "shake", "milkshakes": "shake", "shakes": "shake", "kebab": "kabab", "kebabs": "kabab", "kababs": "kabab", "kabob": "kabab",
	"chowmin": "chowmein", "chowmien": "chowmein", "fried": "fry", "fries": "fry", "frys": "fry", "momo": "momos", "rolls": "roll", "burgers": "burger",
	"pizzas": "pizza", "sandwiches": "sandwich", "sandwhich": "sandwich", "shwarma": "shawarma", "shawerma": "shawarma", "shawama": "shawarma",
	"mojitos": "mojito", "paneer": "paneer", "panner": "paneer", "chiken": "chicken", "chkn": "chicken", "tikka": "tikka", "tika": "tikka",
	"briyani": "biryani", "biriyani": "biryani", "biriyani's": "biryani", "noodle": "noodles", "manchuria": "manchurian", "lassi": "lassi",
	"choclate": "chocolate", "choco": "chocolate", "coffe": "coffee", "masaala": "masala", "dosai": "dosa", "idly": "idli", "vada": "vada", "wada": "vada",
	"n": "and", "crispy": "crispy", "strip": "strips", "wing": "wings", "legs": "leg", "pc": "", "pcs": "", "piece": "", "pieces": "",
}

// stopWords say nothing about which dish it is.
var stopWords = map[string]bool{"and": true, "with": true, "the": true, "of": true, "in": true, "a": true, "special": true, "classic": true, "house": true, "our": true, "style": true, "plate": false, "full": true, "half": true, "regular": true, "large": true, "small": true}

// proteins decide what a dish is: a chicken roll is never a paneer roll.
var proteins = map[string]bool{"chicken": true, "mutton": true, "egg": true, "fish": true, "prawn": true, "prawns": true, "paneer": true, "mushroom": true, "keema": true, "veg": true, "aloo": true, "lamb": true, "beef": true, "pork": true, "soya": true, "corn": true}

// softWords barely change what a dish looks like.
var softWords = map[string]bool{"classic": true, "double": true, "plain": true, "special": true, "regular": true, "tangy": true, "french": true, "spl": true, "desi": true, "homestyle": true, "signature": true}

// kinds are the dish types a category name often carries ("Veg Pizza", "Shawarma & Rolls").
var kinds = map[string]bool{"pizza": true, "burger": true, "sandwich": true, "roll": true, "shake": true, "mojito": true, "shawarma": true, "momos": true, "chowmein": true, "noodles": true, "biryani": true, "fry": true, "kabab": true, "dosa": true, "soup": true, "salad": true, "pasta": true, "rice": true, "tea": true, "coffee": true, "lassi": true, "wrap": true, "tikka": false}

func dishWords(s string) []string {
	s = bracketed.ReplaceAllString(strings.ToLower(s), " ")
	s = strings.ReplaceAll(s, "&", " and ")
	out := []string{}
	for _, w := range strings.Fields(nonWord.ReplaceAllString(s, " ")) {
		if v, ok := sameWord[w]; ok {
			w = v
		}
		if w == "" || stopWords[w] || (len(w) < 2 && w != "n") {
			continue
		}
		if digits.MatchString(w) { // "10 strips", "1 pc"
			continue
		}
		out = append(out, w)
	}
	return out
}

func has(ws []string, w string) bool {
	for _, x := range ws {
		if x == w {
			return true
		}
	}
	return false
}

// matchScore says how well a library dish fits a menu item: 1 or more is the same dish. The item's own words count
// double; the category's words ("Veg Pizza") help choose between close dishes; dish words the item doesn't
// explain, and a different main ingredient, count against.
func matchScore(item, cat []string, d *libDish) float64 {
	if len(item) == 0 {
		return 0
	}
	// Filler words ("Double Egg Roll", "Plain Paratha", "Classic …") cost only a hair, so an exact name still wins.
	soft, dropped := 0, 0
	core := []string{}
	for _, w := range item {
		if (softWords[w] || (w == "veg" && d.Veg)) && !has(d.words, w) {
			dropped++ // "Veg Cheese Burger" is a cheese burger that happens to be veg
			continue
		}
		core = append(core, w)
	}
	if len(core) == 0 {
		return 0
	}
	item = core
	ctx := []string{}
	nonVeg := has(cat, "non")
	for _, w := range cat {
		if !has(item, w) && w != "non" && !(nonVeg && w == "veg") { // "Non Veg Burgers" says nothing about veg
			ctx = append(ctx, w)
		}
	}
	itemKind, itemProtein := false, false
	for _, w := range item {
		itemKind = itemKind || kinds[w]
		itemProtein = itemProtein || proteins[w]
	}
	setWords := dishWords(strings.ReplaceAll(d.Set, "-", " "))
	mi, mc, extra := 0, 0, 0
	for _, w := range d.words {
		switch {
		case has(item, w):
			mi++
		case softWords[w]:
			soft++
		case has(ctx, w):
			mc++ // explained by the category ("Paneer Tikka" under "Veg Pizza" is a paneer tikka pizza)
		default:
			extra++
		}
	}
	// Words the category explains are neither a bonus nor a cost; a hair less than the same name, so
	// "Classic Chicken Shawarma" beats "Chicken Shawarma Roll" under "Shawarma & Rolls".
	score := float64(2*mi)/float64(2*len(item)+extra) - 0.01*float64(mc) - 0.01*float64(soft) - 0.03*float64(dropped)
	for _, w := range item {
		if !has(d.words, w) && !(w == "veg" && d.Veg) {
			score *= 0.6 // the menu says french, strawberry or cheese; the photo doesn't
			if proteins[w] {
				score *= 0.5 // and a different main ingredient is worse
			}
		}
	}
	if !itemProtein {
		for _, w := range ctx {
			if proteins[w] && !has(d.words, w) && !(w == "veg" && d.Veg) {
				score -= 0.02 // "French Fries" under "Chicken Fry" is still fries
			}
		}
	}
	for _, w := range d.words {
		if proteins[w] && !has(item, w) && !has(ctx, w) {
			score *= 0.5 // the photo shows chicken, the menu didn't say so
		}
	}
	for _, w := range item {
		if kinds[w] && !has(d.words, w) && !has(setWords, w) {
			score *= 0.6 // the menu says pizza, but this photo is no pizza
		}
	}
	if !itemKind {
		// A category may name several kinds ("Shawarma & Rolls"): the photo has to be one of them.
		want, ok := 0, false
		for _, w := range ctx {
			if kinds[w] {
				want++
				ok = ok || has(d.words, w) || has(setWords, w)
			}
		}
		if want > 0 && !ok {
			score *= 0.6 // a pizza category, but this photo is no pizza
		}
	}
	return score
}

type libHit struct {
	d     *libDish
	score float64
}

// candidates are the best library dishes for a menu item, best first.
func (l *dishLibrary) candidates(name, category string, diet *string, n int) []libHit {
	l.mu.RLock()
	defer l.mu.RUnlock()
	iw, cw := dishWords(name), dishWords(category)
	hits := []libHit{}
	for _, d := range l.dishes {
		if diet != nil && (*diet == "veg" || *diet == "vegan") && !d.Veg {
			continue
		}
		if diet != nil && *diet == "non_veg" && d.Veg {
			continue
		}
		if sc := matchScore(iw, cw, d); sc > 0.3 {
			hits = append(hits, libHit{d, sc})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].score > hits[j].score })
	if len(hits) > n {
		hits = hits[:n]
	}
	return hits
}

// search is the add-a-dish box: every word typed must start a word of the dish (or its section).
func (l *dishLibrary) search(q, set string, n int) []*libDish {
	l.mu.RLock()
	defer l.mu.RUnlock()
	// What's typed: whole words are normalised like dish names; the last one may be half typed, so it stays as is.
	raw := strings.Fields(nonWord.ReplaceAllString(strings.ToLower(strings.ReplaceAll(q, "&", " ")), " "))
	qw := []string{}
	for i, w := range raw {
		if v, ok := sameWord[w]; ok && v != "" && (i < len(raw)-1 || len(w) >= 5) { // a long last word is finished

			w = v
		}
		if i < len(raw)-1 && stopWords[w] {
			continue
		}
		qw = append(qw, w)
	}
	type hit struct {
		d     *libDish
		score int
	}
	hits := []hit{}
	for _, d := range l.dishes {
		if set != "" && d.Set != set {
			continue
		}
		if len(qw) == 0 {
			hits = append(hits, hit{d, 0})
			continue
		}
		words := append(append([]string{}, d.words...), dishWords(strings.ReplaceAll(d.Set, "-", " "))...)
		used := make([]bool, len(words))
		score, okAll := 0, true
		for i, q := range qw {
			found := false
			for j, w := range words {
				// Each typed word matches a different word of the dish ("chicken ch" is not chicken twice).
				if used[j] || !(strings.HasPrefix(w, q) || (len(q) >= 4 && strings.HasPrefix(q, w) && len(w) >= 4)) {
					continue
				}
				used[j] = true
				found = true
				score += 10
				if w == q {
					score += 5
				}
				if j < len(d.words) && j == i {
					score += 3 // in the same place as typed
				}
				if j >= len(d.words) {
					score -= 6 // matched the section, not the dish
				}
				break
			}
			if !found {
				okAll = false
				break
			}
		}
		if okAll {
			hits = append(hits, hit{d, score*10 - len(d.words)})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].score > hits[j].score })
	out := []*libDish{}
	for i := 0; i < len(hits) && i < n; i++ {
		out = append(out, hits[i].d)
	}
	return out
}

func (l *dishLibrary) get(slug string) *libDish {
	l.mu.RLock()
	defer l.mu.RUnlock()
	return l.bySlug[slug]
}

// ---------------------------------------------------------------- JSON

func libURL(rel string) string { return "/api/public/dish-library/" + rel }

func (d *libDish) out() map[string]any {
	ims := []map[string]any{}
	for _, im := range d.Images {
		ims = append(ims, map[string]any{"look": im.Look, "url": libURL(im.File), "thumb": libURL(im.Thumb)})
	}
	return map[string]any{"slug": d.Slug, "name": d.Name, "set": d.Set, "setName": setName(d.Set), "veg": d.Veg, "images": ims}
}

func setName(set string) string {
	names := map[string]string{"tea-coffee": "Tea & Coffee", "indo-chinese": "Indo-Chinese", "south-indian": "South Indian", "north-indian": "North Indian",
		"street-food": "Street Food", "indian-sweets": "Indian Sweets", "fried-chicken": "Fried Chicken & Fries", "shakes": "Shakes", "mocktails": "Mocktails & Mojitos"}
	if n, ok := names[set]; ok {
		return n
	}
	w := strings.Split(set, "-")
	for i := range w {
		if w[i] != "" {
			w[i] = strings.ToUpper(w[i][:1]) + w[i][1:]
		}
	}
	return strings.Join(w, " ")
}

// pickLook chooses the photo for the restaurant's menu: the dark one for dark menu themes.
func (s *Server) pickLook(ctx context.Context, restaurantID, look string) string {
	if look == "light" || look == "dark" {
		return look
	}
	var theme string
	_ = s.DB.QueryRow(ctx, `SELECT theme FROM ordering_settings WHERE restaurant_id=$1`, restaurantID).Scan(&theme)
	if theme == "night" || theme == "chalk" {
		return "dark"
	}
	return "light"
}

// copyLibraryImage puts a copy of the dish's photo among the restaurant's images and returns its media name.
func (s *Server) copyLibraryImage(d *libDish, look string) (string, error) {
	im := d.Images[0]
	for _, x := range d.Images {
		if x.Look == look {
			im = x
		}
	}
	raw, err := os.ReadFile(filepath.Join(s.Cfg.DishLibraryDir, im.File))
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(s.Cfg.MediaDir, 0o755); err != nil {
		return "", err
	}
	name := randomToken(18) + filepath.Ext(im.File)
	return name, os.WriteFile(filepath.Join(s.Cfg.MediaDir, name), raw, 0o644)
}

// ---------------------------------------------------------------- handlers

// serveLibraryImage serves the library photos (public: they are the same for everyone).
func (s *Server) serveLibraryImage(w http.ResponseWriter, r *http.Request) {
	rel := filepath.Clean("/" + r.PathValue("path"))
	if s.Cfg.DishLibraryDir == "" || !strings.HasSuffix(rel, ".webp") || strings.Contains(rel, "..") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Type", "image/webp")
	http.ServeFile(w, r, filepath.Join(s.Cfg.DishLibraryDir, rel))
}

func (s *Server) librarySearch(w http.ResponseWriter, r *http.Request) error {
	l := s.lib()
	q := truncate(strings.TrimSpace(r.URL.Query().Get("q")), 60)
	set := r.URL.Query().Get("set")
	n := 12
	if set != "" {
		n = 200
	}
	list := []map[string]any{}
	if q != "" || set != "" {
		for _, d := range l.search(q, set, n) {
			list = append(list, d.out())
		}
	}
	l.mu.RLock()
	counts := map[string]int{}
	for _, d := range l.dishes {
		counts[d.Set]++
	}
	total := len(l.dishes)
	l.mu.RUnlock()
	sets := []map[string]any{}
	for k, c := range counts {
		sets = append(sets, map[string]any{"set": k, "name": setName(k), "count": c})
	}
	sort.Slice(sets, func(i, j int) bool { return sets[i]["name"].(string) < sets[j]["name"].(string) })
	return ok(w, map[string]any{"dishes": list, "sets": sets, "total": total})
}

// libraryUse copies one library photo into the restaurant's images, for the dish being edited.
func (s *Server) libraryUse(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct{ Slug, Look string }
	if err := decode(r, &b); err != nil {
		return err
	}
	d := s.lib().get(b.Slug)
	if d == nil {
		return invalid("slug", "That photo isn't in the library any more.")
	}
	name, err := s.copyLibraryImage(d, s.pickLook(r.Context(), t.RestaurantID, b.Look))
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"image": name, "imageUrl": mediaURL(&name)})
}

type libSuggestion struct {
	ItemID     string           `json:"itemId"`
	Name       string           `json:"name"`
	Category   string           `json:"category"`
	Match      map[string]any   `json:"match"` // the suggested dish, or nil
	Sure       bool             `json:"sure"`  // same dish by name, or confirmed by the AI
	Candidates []map[string]any `json:"candidates"`
}

// suggest finds a library photo for each dish: clear name matches directly, the rest checked by the AI when it's on.
func (s *Server) suggest(ctx context.Context, items []libQuery) []libSuggestion {
	l := s.lib()
	out := make([]libSuggestion, len(items))
	unsure := []int{}
	cands := make([][]libHit, len(items))
	for i, it := range items {
		hits := l.candidates(it.Name, it.Category, it.Diet, 6)
		cands[i] = hits
		o := libSuggestion{ItemID: it.ID, Name: it.Name, Category: it.Category, Candidates: []map[string]any{}}
		for _, h := range hits {
			o.Candidates = append(o.Candidates, h.d.out())
		}
		if len(hits) > 0 && hits[0].score >= 0.96 && (len(hits) == 1 || hits[1].score < hits[0].score-0.005) {
			o.Match, o.Sure = hits[0].d.out(), true
		} else if len(hits) > 0 {
			unsure = append(unsure, i)
		}
		out[i] = o
	}
	if len(unsure) > 0 && s.aiEnabled() {
		picks := s.aiPickPhotos(ctx, items, cands, unsure)
		for _, i := range unsure {
			if slug, okp := picks[i]; okp && slug != "" {
				if d := l.get(slug); d != nil {
					out[i].Match, out[i].Sure = d.out(), true
				}
			}
		}
	} else {
		// Without the AI, offer a close name match for the owner to confirm.
		for _, i := range unsure {
			if cands[i][0].score >= 0.75 {
				out[i].Match = cands[i][0].d.out()
			}
		}
	}
	return out
}

type libQuery struct {
	ID, Name, Category string
	Diet               *string
}

var pickSchema = obj(map[string]any{"picks": map[string]any{"type": "array", "items": obj(map[string]any{
	"n":    map[string]any{"type": "integer"},
	"slug": map[string]any{"type": "string"},
}, "n", "slug")}}, "picks")

// aiPickPhotos asks the AI which candidate photo shows each dish, or none. One short call for the whole menu.
func (s *Server) aiPickPhotos(ctx context.Context, items []libQuery, cands [][]libHit, idx []int) map[int]string {
	var sb strings.Builder
	sb.WriteString("For each menu dish, choose the library photo that shows the same dish, or an empty slug when none does.\n\n")
	for _, i := range idx {
		it := items[i]
		sb.WriteString("n=" + itoa(i) + " dish: " + it.Name + " | menu section: " + it.Category + "\n")
		for _, h := range cands[i] {
			v := "non-veg"
			if h.d.Veg {
				v = "veg"
			}
			sb.WriteString("   slug=" + h.d.Slug + " (" + h.d.Name + ", " + setName(h.d.Set) + ", " + v + ")\n")
		}
	}
	system := `You match dishes on a restaurant menu to stock photos. A photo fits only when a guest would see the same dish:
the same main ingredient (chicken, paneer, egg, mutton, veg) and the same kind of dish (a pizza is not a kebab, a shake is not a mojito).
Use the menu section to understand short names ("Paneer Tikka" under "Veg Pizza" is a paneer tikka pizza). Flavours must match
("Mango Mojito" needs a mango mojito). Portions and sizes don't matter: "Paratha (1 pc)" is a plain paratha and "Double Egg
Roll" looks like an egg roll. When unsure, give an empty slug: no photo is better than a wrong one.`
	var out struct {
		Picks []struct {
			N    int    `json:"n"`
			Slug string `json:"slug"`
		} `json:"picks"`
	}
	c, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if err := s.aiJSON(c, anthropic.BetaOutputConfigEffortLow, 8000, system, []anthropic.BetaContentBlockParamUnion{anthropic.NewBetaTextBlock(sb.String())}, pickSchema, &out); err != nil {
		return nil
	}
	res := map[int]string{}
	for _, p := range out.Picks {
		if p.N < 0 || p.N >= len(cands) {
			continue
		}
		for _, h := range cands[p.N] {
			if h.d.Slug == p.Slug {
				res[p.N] = p.Slug // only a photo we offered
			}
		}
	}
	return res
}

// libraryMatch suggests photos for the menu's dishes that have none.
func (s *Server) libraryMatch(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `SELECT i.id, i.name, c.name, i.diet FROM menu_items i JOIN menu_categories c ON c.id=i.category_id
		WHERE i.restaurant_id=$1 AND (i.image IS NULL OR i.image='') ORDER BY c.sort, i.sort`, t.RestaurantID)
	if err != nil {
		return err
	}
	items := []libQuery{}
	for rows.Next() {
		var q libQuery
		if err := rows.Scan(&q.ID, &q.Name, &q.Category, &q.Diet); err != nil {
			return err
		}
		items = append(items, q)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(items) > 400 {
		items = items[:400]
	}
	if len(items) > 0 && s.aiEnabled() {
		if err := s.rateLimit("ai-photos:"+t.RestaurantID, 20, 24*time.Hour); err != nil {
			return Err(429, "rate_limited", "You've matched photos 20 times today. Try again tomorrow.")
		}
	}
	sug := s.suggest(ctx, items)
	s.noteMisses(ctx, sug)
	return ok(w, map[string]any{"items": sug, "look": s.pickLook(ctx, t.RestaurantID, ""), "ai": s.aiEnabled(), "libraryTotal": len(s.lib().dishes)})
}

// libraryApply puts the chosen photos on the dishes. Dishes that got a photo in the meantime keep theirs.
func (s *Server) libraryApply(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b struct {
		Look  string `json:"look"`
		Items []struct {
			ItemID string `json:"itemId"`
			Slug   string `json:"slug"`
			Look   string `json:"look"`
		} `json:"items"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	if len(b.Items) == 0 || len(b.Items) > 1000 {
		return invalid("items", "Choose the photos to add.")
	}
	l := s.lib()
	done := 0
	for _, it := range b.Items {
		d := l.get(it.Slug)
		if d == nil {
			continue
		}
		look := it.Look
		if look == "" {
			look = b.Look
		}
		name, err := s.copyLibraryImage(d, s.pickLook(ctx, t.RestaurantID, look))
		if err != nil {
			return err
		}
		tag, err := s.DB.Exec(ctx, `UPDATE menu_items SET image=$3, updated_at=now() WHERE id::text=$1 AND restaurant_id=$2 AND (image IS NULL OR image='')`, it.ItemID, t.RestaurantID, name)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			_ = os.Remove(filepath.Join(s.Cfg.MediaDir, name))
			continue
		}
		done++
	}
	s.audit(ctx, &t.RestaurantID, &userOf(r).ID, clientIP(r), "menu.library_photos", map[string]any{"added": done})
	return ok(w, map[string]any{"added": done})
}

// noteMisses remembers dishes the library has no photo for, so the next batch of photos covers what menus sell.
func (s *Server) noteMisses(ctx context.Context, sug []libSuggestion) {
	for _, x := range sug {
		if x.Match != nil {
			continue
		}
		_, _ = s.DB.Exec(ctx, `INSERT INTO dish_library_misses (name, category) VALUES (lower($1), lower($2))
			ON CONFLICT (name, category) DO UPDATE SET seen = dish_library_misses.seen + 1, last_seen = now()`, truncate(x.Name, 80), truncate(x.Category, 60))
	}
}
