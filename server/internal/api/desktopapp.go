package api

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// DesktopRelease describes the newest Restrodine for Windows installer (latest.json next to the files).
type DesktopRelease struct {
	Version     string `json:"version"`
	URL         string `json:"url"`
	Size        int64  `json:"size"`
	SHA256      string `json:"sha256"`
	PublishedAt string `json:"publishedAt"`
	Notes       string `json:"notes,omitempty"`
}

var desktopRelease struct {
	sync.Mutex
	rel *DesktopRelease
	at  time.Time
}

// GET /public/desktop-app: the newest Windows app, read from the release manifest and kept for 5 minutes.
func (s *Server) desktopApp(w http.ResponseWriter, r *http.Request) error {
	desktopRelease.Lock()
	defer desktopRelease.Unlock()
	if desktopRelease.rel == nil || time.Since(desktopRelease.at) > 5*time.Minute {
		rel, err := fetchDesktopRelease(r, s.Cfg.DesktopManifest)
		if err != nil {
			if desktopRelease.rel == nil {
				return Err(http.StatusServiceUnavailable, "unavailable", "The Windows app download can't be reached right now. Try again in a minute.")
			}
		} else {
			desktopRelease.rel, desktopRelease.at = rel, time.Now()
		}
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, http.StatusOK, desktopRelease.rel)
	return nil
}

func fetchDesktopRelease(r *http.Request, url string) (*DesktopRelease, error) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	res, err := (&http.Client{Timeout: 8 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, Err(502, "bad_gateway", res.Status)
	}
	var rel DesktopRelease
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&rel); err != nil {
		return nil, err
	}
	if rel.Version == "" || !strings.HasPrefix(rel.URL, "https://") {
		return nil, Err(502, "bad_gateway", "release manifest is incomplete")
	}
	return &rel, nil
}
