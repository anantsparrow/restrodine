package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
)

// The AI menu maker: photos of a printed menu, a PDF or pasted text become a draft menu the owner
// reviews before anything is saved. It runs on Claude through the Anthropic API (ANTHROPIC_API_KEY).

func (s *Server) aiClient() (*anthropic.Client, error) {
	if s.Cfg.AnthropicKey == "" {
		return nil, Err(503, "ai_off", "The AI menu maker isn't set up on this server yet.")
	}
	c := anthropic.NewClient(option.WithAPIKey(s.Cfg.AnthropicKey), option.WithRequestTimeout(3*time.Minute))
	return &c, nil
}

// aiJSON asks Claude for JSON matching schema and decodes it into out.
func (s *Server) aiJSON(ctx context.Context, effort anthropic.BetaOutputConfigEffort, maxTokens int64, system string, content []anthropic.BetaContentBlockParamUnion, schema map[string]any, out any) error {
	c, err := s.aiClient()
	if err != nil {
		return err
	}
	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(s.Cfg.AIModel),
		MaxTokens: maxTokens,
		System:    []anthropic.BetaTextBlockParam{{Text: system}},
		Messages:  []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(content...)},
		OutputConfig: anthropic.BetaOutputConfigParam{
			Effort: effort,
			Format: anthropic.BetaJSONOutputFormatParam{Schema: schema},
		},
	}
	// Haiku has no server-side fallback (the API rejects or ignores it); larger models retry a declined
	// request on a fallback model in the same call.
	if !strings.Contains(s.Cfg.AIModel, "haiku") {
		params.Fallbacks = anthropic.BetaFallbacksParamOfDefault()
		params.Betas = []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01}
	}
	msg, err := c.Beta.Messages.New(ctx, params)
	if err != nil {
		var apiErr *anthropic.Error
		if errors.As(err, &apiErr) {
			slog.Error("ai request", "status", apiErr.StatusCode, "err", err)
			if apiErr.StatusCode == 429 || apiErr.StatusCode == 529 {
				return Err(503, "ai_busy", "The AI is busy right now. Try again in a minute.")
			}
			return Err(502, "ai_failed", "The AI couldn't read that. Try again, or try a clearer photo.")
		}
		slog.Error("ai request", "err", err)
		return Err(502, "ai_failed", "Couldn't reach the AI. Try again in a minute.")
	}
	switch msg.StopReason {
	case anthropic.BetaStopReasonRefusal:
		return Err(422, "ai_declined", "The AI declined to read this. Check it's a menu and try again.")
	case anthropic.BetaStopReasonMaxTokens:
		return Err(422, "ai_too_long", "That menu is too long to read in one go. Send fewer pages at a time.")
	}
	var text strings.Builder
	for _, b := range msg.Content {
		if t, ok := b.AsAny().(anthropic.BetaTextBlock); ok {
			text.WriteString(t.Text)
		}
	}
	if err := json.Unmarshal([]byte(text.String()), out); err != nil {
		slog.Error("ai json", "err", err)
		return Err(502, "ai_failed", "The AI's answer came back broken. Try again.")
	}
	return nil
}

// ---------------------------------------------------------------- reading a menu

type aiFile struct {
	MediaType string `json:"mediaType"`
	Data      string `json:"data"` // base64
}

type aiReadBody struct {
	Files        []aiFile `json:"files"`
	Text         string   `json:"text"`
	Describe     bool     `json:"describe"` // write short descriptions for dishes that have none
	CuisineHints string   `json:"cuisine"`
}

type aiVariant struct {
	Name  string  `json:"name"`
	Price float64 `json:"price"`
}
type aiItem struct {
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Price       float64     `json:"price"`
	Variants    []aiVariant `json:"variants"`
	Diet        string      `json:"diet"`
	Written     bool        `json:"descriptionWritten"`
}
type aiCategory struct {
	Name  string   `json:"name"`
	Items []aiItem `json:"items"`
}
type aiMenu struct {
	Categories []aiCategory `json:"categories"`
	Currency   string       `json:"currency"`
	Notes      string       `json:"notes"`
}

func obj(props map[string]any, required ...string) map[string]any {
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

var menuSchema = obj(map[string]any{
	"categories": map[string]any{"type": "array", "items": obj(map[string]any{
		"name": map[string]any{"type": "string"},
		"items": map[string]any{"type": "array", "items": obj(map[string]any{
			"name":        map[string]any{"type": "string"},
			"description": map[string]any{"type": "string"},
			"price":       map[string]any{"type": "number"},
			"variants": map[string]any{"type": "array", "items": obj(map[string]any{
				"name": map[string]any{"type": "string"}, "price": map[string]any{"type": "number"},
			}, "name", "price")},
			"diet":               map[string]any{"type": "string", "enum": []string{"veg", "non_veg", "egg", "vegan", "unknown"}},
			"descriptionWritten": map[string]any{"type": "boolean"},
		}, "name", "description", "price", "variants", "diet", "descriptionWritten")},
	}, "name", "items")},
	"currency": map[string]any{"type": "string"},
	"notes":    map[string]any{"type": "string"},
}, "categories", "currency", "notes")

const readMenuPrompt = `You turn a restaurant's menu into structured data for its point-of-sale system.

Copy what the menu says. Do not invent dishes, prices or sizes.
- Keep the menu's own section names and order as categories. If there are no sections, group dishes into sensible ones (Starters, Mains, Breads, Rice, Desserts, Drinks).
- Fix obvious spelling and capitalisation in names ("PANEER TIKKA" becomes "Paneer Tikka"), but keep local dish names as written; do not translate them.
- price is in the menu's currency, as a plain number (250, not "Rs. 250/-"). Use 0 when no price can be read.
- When a dish has several prices (Half/Full, Small/Medium/Large, Regular/Large, 30ml/60ml), put each one in variants and set price to the lowest. Otherwise variants is empty.
- Name sizes as the menu does. When a dish shows two prices without labels, reuse the labels other dishes in the same section use (often Half and Full); with no labels anywhere, use Half and Full for curries, dals and tandoori dishes, and Regular and Large otherwise. Never name sizes "Option 1".
- diet: veg, non_veg, egg or vegan only when the menu shows it (a green or red dot, a section like "Non-Veg", or the dish is plainly meat, fish or egg). Otherwise unknown.
- description: copy the menu's description if it has one, and set descriptionWritten to false.
- currency is the ISO code the prices are in: "Rs.", "Rs", "₹" and "/-" after a price mean INR; "$" alone means USD; "AED" or "Dhs" mean AED. Use an empty string only when nothing shows the currency.
- notes: one or two short sentences for the owner about anything you could not read or were unsure of, such as a blurred price or a price shown as MRP. Do not mention the currency or missing veg marks. Empty when everything was clear.`

const describeRule = `
- When a dish has no description on the menu, write one: at most 14 words, plain and appetising, saying what is in it (for example "Crisp rice crepe with spiced potato, served with sambar and coconut chutney"). No marketing words like "delicious" or "mouth-watering", no emoji. Set descriptionWritten to true for these.`

const noDescribeRule = `
- When a dish has no description on the menu, leave description empty.`

var aiTypes = map[string]bool{"image/jpeg": true, "image/png": true, "image/webp": true, "image/gif": true, "application/pdf": true}

// decodeLarge reads a JSON body of up to max bytes (photos are larger than the usual 1 MB cap).
func decodeLarge(r *http.Request, v any, max int64) error {
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if ct != "application/json" {
		return Err(415, "unsupported_media_type", "Send the request body as JSON.")
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	if err != nil {
		return Err(400, "invalid_json", "The request body could not be read.")
	}
	if int64(len(body)) > max {
		return Err(413, "too_large", "Those files are too big. Send fewer pages, or smaller photos.")
	}
	if err := json.Unmarshal(body, v); err != nil {
		return Err(400, "invalid_json", "The request body is not valid JSON.")
	}
	return nil
}

func (s *Server) aiReadMenu(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b aiReadBody
	if err := decodeLarge(r, &b, 24<<20); err != nil {
		return err
	}
	b.Text = strings.TrimSpace(b.Text)
	if len(b.Files) == 0 && b.Text == "" {
		return invalid("files", "Add a photo of your menu, or paste it as text.")
	}
	if len(b.Files) > 8 {
		return invalid("files", "Send at most 8 pages at a time.")
	}
	if len(b.Text) > 40_000 {
		return invalid("text", "That text is too long. Paste one part of the menu at a time.")
	}
	if err := s.rateLimit("ai-menu:"+t.RestaurantID, 30, 24*time.Hour); err != nil {
		return Err(429, "rate_limited", "You've read 30 menus with AI today. Try again tomorrow.")
	}
	content := []anthropic.BetaContentBlockParamUnion{}
	for i, f := range b.Files {
		if !aiTypes[f.MediaType] {
			return invalid("files", "Use photos (JPEG, PNG or WebP) or a PDF.")
		}
		raw, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil || len(raw) == 0 {
			return invalid("files", "One of the files could not be read.")
		}
		if len(raw) > 8<<20 {
			return invalid("files", "Page "+itoa(i+1)+" is over 8 MB. Use a smaller photo.")
		}
		if f.MediaType == "application/pdf" {
			content = append(content, anthropic.NewBetaDocumentBlock(anthropic.BetaBase64PDFSourceParam{Data: f.Data}))
		} else {
			content = append(content, anthropic.NewBetaImageBlock(anthropic.BetaBase64ImageSourceParam{Data: f.Data, MediaType: anthropic.BetaBase64ImageSourceMediaType(f.MediaType)}))
		}
	}
	ask := "Read this menu."
	if len(b.Files) > 1 {
		ask = "These are the pages of one menu, in order. Read them as one menu."
	}
	if b.Text != "" && len(b.Files) == 0 {
		ask = "The owner typed this. It is either a menu, or plain words saying which dishes to add (for example \"strawberry and mango mojito, 120 each, under Mojito\"). Turn it into the dishes to add, with the prices and sections it gives."
	}
	if b.Text != "" {
		ask += "\n\n<menu_text>\n" + b.Text + "\n</menu_text>"
	}
	if h := strings.TrimSpace(b.CuisineHints); h != "" && len(h) < 200 {
		ask += "\n\nThe restaurant describes its food as: " + h
	}
	content = append(content, anthropic.NewBetaTextBlock(ask))
	system := readMenuPrompt + noDescribeRule
	if b.Describe {
		system = readMenuPrompt + describeRule
	}
	var out aiMenu
	if err := s.aiJSON(r.Context(), anthropic.BetaOutputConfigEffortMedium, 32000, system, content, menuSchema, &out); err != nil {
		return err
	}
	// Prices come back in major units: convert to the minor units the menu stores, and tidy names.
	type itemOut struct {
		Name        string           `json:"name"`
		Description string           `json:"description"`
		Price       int64            `json:"price"`
		Variants    []map[string]any `json:"variants"`
		Diet        *string          `json:"diet"`
		Written     bool             `json:"descriptionWritten"`
		Photo       map[string]any   `json:"photo"` // suggested library photo, or nil
	}
	type catOut struct {
		Name  string    `json:"name"`
		Items []itemOut `json:"items"`
	}
	// The restaurant's currency decides the minor unit: fils have three digits, paise and cents two.
	scale := 100.0
	switch t.Currency {
	case "KWD", "BHD", "OMR":
		scale = 1000
	}
	minor := func(f float64) int64 {
		if f < 0 || math.IsNaN(f) || math.IsInf(f, 0) || f > float64(maxPrice)/scale {
			return 0
		}
		return int64(math.Round(f * scale))
	}
	cats := []catOut{}
	n := 0
	for _, c := range out.Categories {
		co := catOut{Name: truncate(strings.TrimSpace(c.Name), 60), Items: []itemOut{}}
		for _, it := range c.Items {
			name := truncate(strings.TrimSpace(it.Name), 80)
			if name == "" {
				continue
			}
			desc := strings.TrimSpace(it.Description)
			if it.Written {
				desc = strings.TrimSuffix(desc, ".") // the menu's own lines have no full stop either
			}
			o := itemOut{Name: name, Description: truncate(desc, 500), Price: minor(it.Price), Variants: []map[string]any{}, Written: it.Written && it.Description != ""}
			if diets[it.Diet] {
				d := it.Diet
				o.Diet = &d
			}
			for _, v := range it.Variants {
				if vn := truncate(strings.TrimSpace(v.Name), 40); vn != "" && len(o.Variants) < 20 {
					o.Variants = append(o.Variants, map[string]any{"name": vn, "price": minor(v.Price)})
				}
			}
			co.Items = append(co.Items, o)
			n++
		}
		if co.Name == "" {
			co.Name = "Menu"
		}
		if len(co.Items) > 0 {
			cats = append(cats, co)
		}
	}
	if n == 0 {
		return Err(422, "ai_empty", "No dishes could be read. Try a sharper, straight-on photo in good light.")
	}
	// Find a library photo for every dish; dishes the library doesn't have come in without one.
	qs := []libQuery{}
	for _, c := range cats {
		for _, it := range c.Items {
			qs = append(qs, libQuery{Name: it.Name, Category: c.Name, Diet: it.Diet})
		}
	}
	sug := s.suggest(r.Context(), qs)
	s.noteMisses(r.Context(), sug)
	k := 0
	for ci := range cats {
		for ii := range cats[ci].Items {
			cats[ci].Items[ii].Photo = sug[k].Match
			k++
		}
	}
	cur := strings.ToUpper(strings.TrimSpace(out.Currency))
	s.audit(r.Context(), &t.RestaurantID, &userOf(r).ID, clientIP(r), "menu.ai_read", map[string]any{"pages": len(b.Files), "items": n})
	return ok(w, map[string]any{"categories": cats, "notes": strings.TrimSpace(out.Notes), "currency": cur, "currencyMismatch": cur != "" && cur != t.Currency, "look": s.pickLook(r.Context(), t.RestaurantID, "")})
}

// ---------------------------------------------------------------- importing the reviewed draft

type aiImportBody struct {
	Categories []struct {
		Name  string `json:"name"`
		Items []struct {
			Name        string  `json:"name"`
			Description string  `json:"description"`
			Price       int64   `json:"price"`
			Diet        *string `json:"diet"`
			Photo       string  `json:"photo"` // library dish slug
			Look        string  `json:"look"`
			Variants    []struct {
				Name  string `json:"name"`
				Price int64  `json:"price"`
			} `json:"variants"`
		} `json:"items"`
	} `json:"categories"`
}

// aiImport adds the reviewed draft to the menu. Categories with the same name are reused, and a dish
// already in that category is skipped, so importing the same photo twice adds nothing.
func (s *Server) aiImport(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	ctx := r.Context()
	var b aiImportBody
	if err := decodeLarge(r, &b, 4<<20); err != nil {
		return err
	}
	total := 0
	for ci := range b.Categories {
		c := &b.Categories[ci]
		var err error
		if c.Name, err = requireName("categories", c.Name, 60); err != nil {
			return invalid("categories", "Give every category a name.")
		}
		for ii := range c.Items {
			it := &c.Items[ii]
			if it.Name, err = requireName("items", it.Name, 80); err != nil {
				return invalid("items", "Give every dish in "+c.Name+" a name.")
			}
			it.Description = truncate(strings.TrimSpace(it.Description), 500)
			if it.Price < 0 || it.Price > maxPrice {
				return invalid("items", "Check the price of "+it.Name+".")
			}
			if it.Diet != nil && !diets[*it.Diet] {
				it.Diet = nil
			}
			if len(it.Variants) > 20 {
				return invalid("items", it.Name+" has more than 20 sizes.")
			}
			for _, v := range it.Variants {
				if strings.TrimSpace(v.Name) == "" || v.Price < 0 || v.Price > maxPrice {
					return invalid("items", "Check the sizes of "+it.Name+".")
				}
			}
			total++
		}
	}
	if total == 0 {
		return invalid("categories", "Choose at least one dish to add.")
	}
	if total > 1000 {
		return invalid("categories", "Add at most 1,000 dishes at a time.")
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Lock the restaurant's menu so two imports at once can't pass the plan limit together.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('menu:'||$1))`, t.RestaurantID); err != nil {
		return err
	}
	var have int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM menu_items WHERE restaurant_id=$1`, t.RestaurantID).Scan(&have); err != nil {
		return err
	}
	added, skipped, newCats, photos := 0, 0, 0, 0
	lim, limited := t.Limit("menu_items")
	for _, c := range b.Categories {
		if len(c.Items) == 0 {
			continue
		}
		var catID string
		err := tx.QueryRow(ctx, `SELECT id FROM menu_categories WHERE restaurant_id=$1 AND lower(name)=lower($2) ORDER BY sort LIMIT 1`, t.RestaurantID, c.Name).Scan(&catID)
		if err != nil {
			if err := tx.QueryRow(ctx, `INSERT INTO menu_categories (restaurant_id, name, sort) VALUES ($1,$2, coalesce((SELECT max(sort)+1 FROM menu_categories WHERE restaurant_id=$1), 0)) RETURNING id`, t.RestaurantID, c.Name).Scan(&catID); err != nil {
				return err
			}
			newCats++
		}
		for _, it := range c.Items {
			var dup bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM menu_items WHERE category_id=$1 AND lower(name)=lower($2))`, catID, it.Name).Scan(&dup); err != nil {
				return err
			}
			if dup {
				skipped++
				continue
			}
			if limited && have+added >= lim {
				return Err(403, "limit_reached", "Your plan allows "+itoa(lim)+" menu items, and this would go over it. Untick some dishes or upgrade.")
			}
			var image *string
			if d := s.lib().get(it.Photo); d != nil {
				name, err := s.copyLibraryImage(d, s.pickLook(ctx, t.RestaurantID, it.Look))
				if err != nil {
					return err
				}
				image = &name
				photos++
			}
			var id string
			if err := tx.QueryRow(ctx, `INSERT INTO menu_items (restaurant_id, category_id, name, description, price, diet, image, allergens, sort)
				VALUES ($1,$2,$3,$4,$5,$6,$7,'{}', coalesce((SELECT max(sort)+1 FROM menu_items WHERE category_id=$2), 0)) RETURNING id`,
				t.RestaurantID, catID, it.Name, it.Description, it.Price, it.Diet, image).Scan(&id); err != nil {
				return err
			}
			seen := map[string]bool{}
			for i, v := range it.Variants {
				vn := truncate(strings.TrimSpace(v.Name), 40)
				if seen[strings.ToLower(vn)] {
					continue
				}
				seen[strings.ToLower(vn)] = true
				if _, err := tx.Exec(ctx, `INSERT INTO item_variants (item_id, name, price, sort) VALUES ($1,$2,$3,$4)`, id, vn, v.Price, i); err != nil {
					return err
				}
			}
			added++
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.audit(ctx, &t.RestaurantID, &userOf(r).ID, clientIP(r), "menu.ai_import", map[string]any{"added": added, "skipped": skipped, "categories": newCats, "photos": photos})
	return ok(w, map[string]any{"added": added, "skipped": skipped, "newCategories": newCats, "photos": photos})
}

// ---------------------------------------------------------------- one description

var describeSchema = obj(map[string]any{"description": map[string]any{"type": "string"}}, "description")

func (s *Server) aiDescribe(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	var b struct {
		Name     string `json:"name"`
		Category string `json:"category"`
		Diet     string `json:"diet"`
		Current  string `json:"current"`
	}
	if err := decode(r, &b); err != nil {
		return err
	}
	b.Name = strings.TrimSpace(b.Name)
	if b.Name == "" {
		return invalid("name", "Name the dish first.")
	}
	if len(b.Name) > 80 || len(b.Category) > 60 || len(b.Current) > 500 {
		return invalid("name", "That's too long.")
	}
	if err := s.rateLimit("ai-describe:"+t.RestaurantID, 300, 24*time.Hour); err != nil {
		return err
	}
	ask := "Dish: " + b.Name
	if c := strings.TrimSpace(b.Category); c != "" {
		ask += "\nMenu section: " + c
	}
	if diets[b.Diet] {
		ask += "\nFood type: " + strings.ReplaceAll(b.Diet, "_", "-")
	}
	if c := strings.TrimSpace(b.Current); c != "" {
		ask += "\nThe owner's current description, to improve: " + c
	}
	ask += "\nRestaurant: " + t.Name
	var out struct {
		Description string `json:"description"`
	}
	system := `You write one-line dish descriptions for a restaurant menu. At most 14 words, plain and appetising, saying what is in the dish and how it is made or served. No marketing words like "delicious", "mouth-watering" or "perfect", no exclamation marks, no emoji, no quotation marks. If you don't recognise the dish, describe it only from what its name makes clear.`
	if err := s.aiJSON(r.Context(), anthropic.BetaOutputConfigEffortLow, 2000, system, []anthropic.BetaContentBlockParamUnion{anthropic.NewBetaTextBlock(ask)}, describeSchema, &out); err != nil {
		return err
	}
	return ok(w, map[string]any{"description": truncate(strings.Trim(strings.TrimSpace(out.Description), `"`), 500)})
}

// aiEnabled tells the web app whether to show the AI buttons.
func (s *Server) aiEnabled() bool { return s.Cfg.AnthropicKey != "" }
