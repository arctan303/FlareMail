package httpserver

import (
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"

	"github.com/arctan303/flaremail/bridge/internal/config"
	"github.com/arctan303/flaremail/bridge/internal/syncer"
)

type Server struct {
	secret string
	syncer *syncer.Coordinator
}

func New(secret string, coord *syncer.Coordinator) *Server {
	return &Server{
		secret: secret,
		syncer: coord,
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/notify", s.handleNotify)
	return mux
}

func (s *Server) validSecret(r *http.Request) bool {
	provided := r.Header.Get("X-Bridge-Secret")
	if provided == "" || s.secret == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(s.secret)) == 1
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.validSecret(r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":      true,
		"version": config.Version,
	})
}

func (s *Server) handleNotify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.validSecret(r) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var payload struct {
		UserID  int64  `json:"userId"`
		EmailID int64  `json:"emailId"`
		Event   string `json:"event"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&payload)
	log.Printf("[notify] user=%d email=%d event=%s", payload.UserID, payload.EmailID, payload.Event)
	if s.syncer != nil {
		s.syncer.NotifyUser(payload.UserID)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}
