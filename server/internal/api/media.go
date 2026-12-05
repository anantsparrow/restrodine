package api

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const maxImageBytes = 5 << 20

var mediaName = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}\.(jpg|png|webp)$`)

// uploadImage stores a menu photo, logo or cover. The file type is read from its bytes, not its name,
// and files are served from a random name so one restaurant can't guess another's.
func (s *Server) uploadImage(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	if err := s.rateLimit("upload:"+t.RestaurantID, 120, time.Hour); err != nil {
		return err
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxImageBytes+64<<10)
	f, _, err := r.FormFile("file")
	if err != nil {
		return Err(400, "invalid_file", "Choose an image under 5 MB.")
	}
	defer f.Close()
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[http.DetectContentType(head[:n])]
	if ext == "" {
		return Err(400, "invalid_file", "Use a JPG, PNG or WebP image.")
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := os.MkdirAll(s.Cfg.MediaDir, 0o755); err != nil {
		return err
	}
	name := randomToken(18) + "." + ext
	out, err := os.OpenFile(filepath.Join(s.Cfg.MediaDir, name), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	written, err := io.Copy(out, io.LimitReader(f, maxImageBytes+1))
	out.Close()
	if err != nil || written > maxImageBytes {
		os.Remove(filepath.Join(s.Cfg.MediaDir, name))
		if err != nil {
			return err
		}
		return Err(400, "invalid_file", "Choose an image under 5 MB.")
	}
	return ok(w, map[string]any{"name": name, "url": "/api/media/" + name})
}

func (s *Server) serveMedia(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !mediaName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	http.ServeFile(w, r, filepath.Join(s.Cfg.MediaDir, name))
}

// mediaURL turns a stored file name into the URL the web app loads it from.
func mediaURL(name *string) *string {
	if name == nil || *name == "" {
		return nil
	}
	u := "/api/media/" + *name
	return &u
}

// checkMedia accepts an empty value (no image) or the name of an uploaded file.
func (s *Server) checkMedia(field string, name *string) (*string, error) {
	if name == nil || *name == "" {
		return nil, nil
	}
	if !mediaName.MatchString(*name) {
		return nil, invalid(field, "Upload the image again.")
	}
	if _, err := os.Stat(filepath.Join(s.Cfg.MediaDir, *name)); err != nil {
		return nil, invalid(field, "Upload the image again.")
	}
	return name, nil
}
