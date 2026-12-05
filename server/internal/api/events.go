package api

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"
)

// Event is pushed to staff screens when an order or a waiter request changes.
type Event struct {
	RestaurantID string `json:"-"`
	BranchID     string `json:"branchId"`
	Kind         string `json:"kind"` // order, waiter
	ID           string `json:"id"`
}

// Hub fans Postgres NOTIFY messages out to the open event streams. Using NOTIFY means every API
// process sees every change, so this keeps working when we run more than one.
type Hub struct {
	mu   sync.Mutex
	subs map[string]map[chan Event]struct{}
}

func newHub() *Hub { return &Hub{subs: map[string]map[chan Event]struct{}{}} }

func (h *Hub) subscribe(restaurantID string) chan Event {
	ch := make(chan Event, 32)
	h.mu.Lock()
	if h.subs[restaurantID] == nil {
		h.subs[restaurantID] = map[chan Event]struct{}{}
	}
	h.subs[restaurantID][ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

func (h *Hub) unsubscribe(restaurantID string, ch chan Event) {
	h.mu.Lock()
	delete(h.subs[restaurantID], ch)
	if len(h.subs[restaurantID]) == 0 {
		delete(h.subs, restaurantID)
	}
	h.mu.Unlock()
}

func (h *Hub) publish(e Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.subs[e.RestaurantID] {
		select {
		case ch <- e:
		default: // a slow screen misses a nudge; it reloads on the next one
		}
	}
}

// notify tells every API process that something changed.
func (s *Server) notify(ctx context.Context, e Event) {
	b, _ := json.Marshal(map[string]string{"r": e.RestaurantID, "b": e.BranchID, "k": e.Kind, "i": e.ID})
	if _, err := s.DB.Exec(ctx, `SELECT pg_notify('rd_events', $1)`, string(b)); err != nil {
		log.Printf("notify: %v", err)
	}
}

// RunListener holds one connection on LISTEN and reconnects when it drops.
func (s *Server) RunListener(ctx context.Context) {
	for ctx.Err() == nil {
		if err := s.listenOnce(ctx); err != nil && ctx.Err() == nil {
			log.Printf("listener: %v; reconnecting", err)
			time.Sleep(2 * time.Second)
		}
	}
}

func (s *Server) listenOnce(ctx context.Context) error {
	conn, err := s.DB.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `LISTEN rd_events`); err != nil {
		return err
	}
	for {
		n, err := conn.Conn().WaitForNotification(ctx)
		if err != nil {
			return err
		}
		var m map[string]string
		if json.Unmarshal([]byte(n.Payload), &m) == nil {
			s.hub.publish(Event{RestaurantID: m["r"], BranchID: m["b"], Kind: m["k"], ID: m["i"]})
		}
	}
}

// events streams changes to a staff screen (Server-Sent Events). The screen reloads what it shows
// when a nudge arrives, so a missed nudge costs at most one refresh.
func (s *Server) events(w http.ResponseWriter, r *http.Request) error {
	t := tenantOf(r)
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{}) // the stream outlives the server's write timeout
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	fmt.Fprint(w, "retry: 3000\n\n")
	_ = rc.Flush()
	ch := s.hub.subscribe(t.RestaurantID)
	defer s.hub.unsubscribe(t.RestaurantID, ch)
	beat := time.NewTicker(25 * time.Second)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return nil
		case <-beat.C:
			fmt.Fprint(w, ": ping\n\n")
		case e := <-ch:
			if t.BranchIDs != nil && !slices.Contains(t.BranchIDs, e.BranchID) {
				continue
			}
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
		if err := rc.Flush(); err != nil {
			return nil
		}
	}
}
