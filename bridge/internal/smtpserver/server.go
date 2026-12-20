package smtpserver

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/client"
	"github.com/arctan303/flaremail/bridge/internal/config"
	"github.com/arctan303/flaremail/bridge/internal/mimeutil"
	"github.com/arctan303/flaremail/bridge/internal/syncer"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

type Backend struct {
	cfg    *config.Config
	api    *client.Client
	syncer *syncer.Coordinator
}

func NewBackend(cfg *config.Config, api *client.Client, coord *syncer.Coordinator) *Backend {
	return &Backend{cfg: cfg, api: api, syncer: coord}
}

func NewServer(cfg *config.Config, api *client.Client, coord *syncer.Coordinator, tlsCfg *tls.Config) *smtp.Server {
	s := smtp.NewServer(NewBackend(cfg, api, coord))
	s.Domain = cfg.BridgeDomain
	if s.Domain == "" {
		s.Domain = "localhost"
	}
	s.ReadTimeout = 60 * time.Second
	s.WriteTimeout = 60 * time.Second
	s.MaxMessageBytes = 25 * 1024 * 1024
	s.MaxRecipients = 50
	s.AllowInsecureAuth = cfg.AllowInsecureTest
	s.TLSConfig = tlsCfg
	return s
}

func (b *Backend) NewSession(_ *smtp.Conn) (smtp.Session, error) {
	return &session{backend: b}, nil
}

type session struct {
	backend *Backend

	authed          bool
	token           string
	primaryEmail    string
	loginEmail      string
	scopedAccountID *int64
	userKey         string

	mailFrom string
	rcptTo   []string
}

func (s *session) AuthMechanisms() []string {
	return []string{sasl.Plain, sasl.Login}
}

func (s *session) Auth(mech string) (sasl.Server, error) {
	switch mech {
	case sasl.Plain:
		return sasl.NewPlainServer(func(identity, username, password string) error {
			return s.authenticate(username, password)
		}), nil
	case sasl.Login:
		return &loginServer{auth: s.authenticate}, nil
	default:
		return nil, smtp.ErrAuthUnsupported
	}
}

type loginServer struct {
	step     int
	username string
	auth     func(username, password string) error
}

func (l *loginServer) Next(response []byte) (challenge []byte, done bool, err error) {
	switch l.step {
	case 0:
		l.step++
		return []byte("Username:"), false, nil
	case 1:
		l.username = string(response)
		l.step++
		return []byte("Password:"), false, nil
	default:
		return nil, true, l.auth(l.username, string(response))
	}
}

func (s *session) authenticate(username, password string) error {
	username = strings.ToLower(strings.TrimSpace(username))
	password = strings.TrimSpace(password)
	if username == "" || password == "" {
		return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Authentication credentials invalid"}
	}
	if !s.backend.cfg.IsEmailDomainAllowed(username) {
		return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Domain not allowed on this bridge"}
	}
	if s.backend.syncer != nil && !s.backend.syncer.AllowAuth(username) {
		return &smtp.SMTPError{Code: 454, EnhancedCode: smtp.EnhancedCode{4, 7, 0}, Message: "Too many failed authentication attempts; try again later"}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	overview, err := s.backend.api.Overview(ctx, password)
	if err != nil {
		if s.backend.syncer != nil {
			s.backend.syncer.RecordAuthFailure(username)
		}
		return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Authentication failed"}
	}

	primary := strings.ToLower(strings.TrimSpace(overview.Email))
	var matchedAcc *client.AccountInfo
	for i := range overview.Accounts {
		if strings.ToLower(strings.TrimSpace(overview.Accounts[i].Email)) == username {
			matchedAcc = &overview.Accounts[i]
			break
		}
	}
	if username != primary && matchedAcc == nil {
		if s.backend.syncer != nil {
			s.backend.syncer.RecordAuthFailure(username)
		}
		return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Username does not belong to token owner"}
	}
	if s.backend.syncer != nil {
		s.backend.syncer.ClearAuthFailures(username)
	}

	s.authed = true
	s.token = password
	s.primaryEmail = primary
	s.loginEmail = username
	if username != primary && matchedAcc != nil {
		id := matchedAcc.ID
		s.scopedAccountID = &id
	} else {
		s.scopedAccountID = nil
	}
	s.userKey = syncer.UserKey(primary, s.scopedAccountID)
	return nil
}

func (s *session) Mail(from string, _ *smtp.MailOptions) error {
	if !s.authed {
		return smtp.ErrAuthRequired
	}
	s.mailFrom = strings.ToLower(strings.TrimSpace(from))
	s.rcptTo = nil
	return nil
}

func (s *session) Rcpt(to string, _ *smtp.RcptOptions) error {
	if !s.authed {
		return smtp.ErrAuthRequired
	}
	addr := strings.ToLower(strings.TrimSpace(to))
	if addr == "" {
		return &smtp.SMTPError{Code: 501, EnhancedCode: smtp.EnhancedCode{5, 1, 3}, Message: "Invalid recipient"}
	}
	s.rcptTo = append(s.rcptTo, addr)
	return nil
}

func (s *session) Data(r io.Reader) error {
	if !s.authed {
		return smtp.ErrAuthRequired
	}
	parsed, err := mimeutil.ParseOutgoing(r)
	if err != nil {
		return &smtp.SMTPError{Code: 554, EnhancedCode: smtp.EnhancedCode{5, 6, 0}, Message: fmt.Sprintf("Failed to parse MIME message: %v", err)}
	}

	// Compute BCC recipients = envelope RCPT TO minus header To & Cc
	headerRecipients := map[string]struct{}{}
	for _, a := range parsed.To {
		headerRecipients[a] = struct{}{}
	}
	for _, a := range parsed.CC {
		headerRecipients[a] = struct{}{}
	}
	var bcc []string
	for _, a := range s.rcptTo {
		if _, ok := headerRecipients[a]; !ok {
			bcc = append(bcc, a)
		}
	}
	toList := parsed.To
	if len(toList) == 0 {
		toList = s.rcptTo
		bcc = nil
	}

	req := &client.SendRequest{
		From:        parsed.From,
		FromName:    parsed.FromName,
		To:          toList,
		CC:          parsed.CC,
		BCC:         bcc,
		Subject:     parsed.Subject,
		Text:        parsed.Text,
		HTML:        parsed.HTML,
		InReplyTo:   parsed.InReplyTo,
		References:  parsed.References,
		Attachments: parsed.Attachments,
	}
	if req.From == "" {
		req.From = s.mailFrom
	}

	if s.scopedAccountID != nil {
		// Single-alias login: pin sender to scoped alias and disable auto-follow.
		req.AccountID = s.scopedAccountID
		req.From = s.loginEmail
		f := false
		req.AutoFollowReply = &f
	} else {
		// Unified login: allow Worker to auto-follow original received alias on reply.
		t := true
		req.AutoFollowReply = &t
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := s.backend.api.SendEmail(ctx, s.token, req); err != nil {
		if errors.Is(err, client.ErrUnauthorized) {
			return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Token expired or revoked"}
		}
		if errors.Is(err, client.ErrForbidden) {
			return &smtp.SMTPError{Code: 550, EnhancedCode: smtp.EnhancedCode{5, 7, 1}, Message: "Sender alias or send scope not permitted"}
		}
		return &smtp.SMTPError{Code: 554, EnhancedCode: smtp.EnhancedCode{5, 0, 0}, Message: err.Error()}
	}

	// Trigger immediate sync so IMAP Sent reflects the newly sent message right away.
	// Capture values before spawning goroutine so concurrent Logout() cannot race.
	if s.backend.syncer != nil {
		userKey := s.userKey
		token := s.token
		var scopedID *int64
		if s.scopedAccountID != nil {
			v := *s.scopedAccountID
			scopedID = &v
		}
		go func() {
			syncCtx, syncCancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer syncCancel()
			_ = s.backend.syncer.SyncNow(syncCtx, userKey, token, scopedID, 0)
		}()
	}
	return nil
}

func (s *session) Reset() {
	s.mailFrom = ""
	s.rcptTo = nil
}

func (s *session) Logout() error {
	s.token = ""
	s.authed = false
	return nil
}
