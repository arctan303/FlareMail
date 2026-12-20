package test

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/smtp"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/cache"
	"github.com/arctan303/flaremail/bridge/internal/client"
	"github.com/arctan303/flaremail/bridge/internal/config"
	"github.com/arctan303/flaremail/bridge/internal/httpserver"
	"github.com/arctan303/flaremail/bridge/internal/imapserver"
	"github.com/arctan303/flaremail/bridge/internal/smtpserver"
	"github.com/arctan303/flaremail/bridge/internal/syncer"
	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

type mockWorker struct {
	mu           sync.Mutex
	bridgeSecret string
	validToken   string
	states       []client.EmailState
	details      map[int64]client.MessageDetail
	attachments  map[string][]byte
	sentRequests []client.SendRequest
}

func newMockWorker() *mockWorker {
	return &mockWorker{
		bridgeSecret: "br_test_secret_12345",
		validToken:   "cl_test_token_12345",
		states: []client.EmailState{
			{ID: 101, AccountID: 1, Type: 0, IsDel: false, Unread: true, Starred: false, CreateTime: "2026-12-20 10:00:00"},
			{ID: 102, AccountID: 2, Type: 0, IsDel: false, Unread: true, Starred: true, CreateTime: "2026-12-20 10:05:00"},
			{ID: 103, AccountID: 1, Type: 1, IsDel: false, Unread: false, Starred: false, CreateTime: "2026-12-20 10:10:00"},
		},
		details: map[int64]client.MessageDetail{
			101: {
				ID: 101, AccountID: 1, Mailbox: "me@example.com",
				SendEmail: "alice@external.test", FromName: "Alice",
				ToEmail: "me@example.com", ToName: "Me",
				Subject: "Primary Hello", Text: "Hello primary!", HTML: `<p>Hello primary!<img src="{{domain}}attachments/inline.png"><img data-remote-src="https://img.example.com/logo.png"></p>`,
				MessageID: "<msg-101@external.test>", Type: 0, Unread: true, CreateTime: "2026-12-20 10:00:00",
				Attachments: []client.AttachmentMeta{
					{AttID: 1, Key: "attachments/hello.txt", Filename: "hello.txt", MimeType: "text/plain", Size: 11, Type: 0},
					{AttID: 2, Key: "attachments/inline.png", Filename: "inline.png", MimeType: "image/png", Size: 8, Type: 1, Disposition: "inline", ContentID: "<img-1@test>"},
				},
			},
			102: {
				ID: 102, AccountID: 2, Mailbox: "work@alias.example.com",
				SendEmail: "boss@client.test", FromName: "Boss",
				ToEmail: "work@alias.example.com", ToName: "Work",
				Subject: "Alias Thread", Text: "Reply to work alias", HTML: "",
				MessageID: "<msg-102@client.test>", Type: 0, Unread: true, Starred: true, CreateTime: "2026-12-20 10:05:00",
			},
			103: {
				ID: 103, AccountID: 1, Mailbox: "me@example.com",
				SendEmail: "me@example.com", FromName: "Me",
				ToEmail: "bob@external.test", ToName: "Bob",
				Subject: "Sent Item", Text: "Already sent", Type: 1, Unread: false, CreateTime: "2026-12-20 10:10:00",
			},
		},
		attachments: map[string][]byte{
			"attachments/hello.txt":  []byte("hello world"),
			"attachments/inline.png": []byte("\x89PNG\r\n\x1a\n"),
		},
	}
}

func (m *mockWorker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Bridge-Secret") != m.bridgeSecret {
		http.Error(w, `{"code":401,"message":"Invalid bridge secret"}`, http.StatusUnauthorized)
		return
	}
	if r.Header.Get("Authorization") != "Bearer "+m.validToken {
		http.Error(w, `{"code":401,"message":"Invalid token"}`, http.StatusUnauthorized)
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	writeOK := func(data any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 200, "data": data})
	}

	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/bridge/overview":
		defID := int64(1)
		writeOK(client.Overview{
			UserID:               1,
			Email:                "me@example.com",
			SendCount:            1,
			SendLimit:            50,
			DefaultSendAccountID: &defID,
			Accounts: []client.AccountInfo{
				{ID: 1, Email: "me@example.com", Name: "Me", IsDefaultSend: true, IsPrimary: true, DomainEnabled: true},
				{ID: 2, Email: "work@alias.example.com", Name: "Work", IsDefaultSend: false, IsPrimary: false, DomainEnabled: true},
			},
		})
	case r.Method == http.MethodGet && r.URL.Path == "/api/bridge/sync":
		accFilter := r.URL.Query().Get("accountId")
		var filtered []client.EmailState
		for _, st := range m.states {
			if accFilter == "2" && st.AccountID != 2 {
				continue
			}
			filtered = append(filtered, st)
		}
		writeOK(client.SyncResponse{States: filtered, HasMore: false, NextAfterID: 103})
	case r.Method == http.MethodPost && r.URL.Path == "/api/bridge/messages/batch":
		var req struct {
			IDs []int64 `json:"ids"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var out []client.MessageDetail
		for _, id := range req.IDs {
			if d, ok := m.details[id]; ok {
				out = append(out, d)
			}
		}
		writeOK(client.BatchMessagesResponse{Messages: out})
	case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/bridge/attachments/"):
		key := strings.TrimPrefix(r.URL.Path, "/api/bridge/attachments/")
		if data, ok := m.attachments[key]; ok {
			_, _ = w.Write(data)
			return
		}
		http.NotFound(w, r)
	case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/bridge/emails/") && strings.HasSuffix(r.URL.Path, "/flags"):
		var body struct {
			Unread  *bool `json:"unread"`
			Starred *bool `json:"starred"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for i := range m.states {
			if strings.Contains(r.URL.Path, "/101/") && m.states[i].ID == 101 {
				if body.Unread != nil {
					m.states[i].Unread = *body.Unread
				}
				if body.Starred != nil {
					m.states[i].Starred = *body.Starred
				}
			}
		}
		writeOK(map[string]any{"updated": true})
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/trash"):
		for i := range m.states {
			if strings.Contains(r.URL.Path, "/101/") && m.states[i].ID == 101 {
				m.states[i].IsDel = true
			}
		}
		writeOK(map[string]any{"trashed": true})
	case r.Method == http.MethodPost && r.URL.Path == "/api/bridge/emails/send":
		var req client.SendRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.sentRequests = append(m.sentRequests, req)
		writeOK(client.SendResponse{ID: 200, Status: 1, From: req.From, AccountID: 2, RequestID: "req-1"})
	default:
		http.NotFound(w, r)
	}
}

func TestBridgeEndToEndIMAPAndSMTP(t *testing.T) {
	worker := newMockWorker()
	workerSrv := httptest.NewServer(worker)
	defer workerSrv.Close()

	cfg := &config.Config{
		FlareMailURL:      workerSrv.URL,
		BridgeDomain:      "bridge.example.com",
		BridgeSecret:      worker.bridgeSecret,
		DataDir:           t.TempDir(),
		CacheMaxBytes:     32 * 1024 * 1024,
		PollInterval:      time.Minute,
		AllowInsecureTest: true,
	}

	store, err := cache.Open(filepath.Join(cfg.DataDir, "bridge.db"), cfg.CacheMaxBytes)
	if err != nil {
		t.Fatalf("open cache: %v", err)
	}
	defer store.Close()

	api := client.New(cfg.FlareMailURL, cfg.BridgeSecret)
	coord := syncer.New(api, store, cfg.PollInterval)
	coord.Start()
	defer coord.Stop()

	// 1. Test /health and /notify HTTP endpoints
	httpSrv := httptest.NewServer(httpserver.New(cfg.BridgeSecret, coord).Handler())
	defer httpSrv.Close()

	resp, err := http.Get(httpSrv.URL + "/health")
	if err != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without secret, got %v / %v", resp, err)
	}
	req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/health", nil)
	req.Header.Set("X-Bridge-Secret", cfg.BridgeSecret)
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /health with secret, got %v / %v", resp, err)
	}
	resp.Body.Close()

	// 2. Start local IMAP server and connect with real imapclient
	imapSrv := imapserver.NewServer(cfg, api, store, coord, nil)
	imapLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("imap listen: %v", err)
	}
	go func() { _ = imapSrv.Serve(imapLn) }()
	defer imapSrv.Close()

	c, err := imapclient.DialInsecure(imapLn.Addr().String(), nil)
	if err != nil {
		t.Fatalf("imap dial: %v", err)
	}
	defer c.Close()

	// Bad credentials rejected
	if err := c.Login("me@example.com", "cl_wrong").Wait(); err == nil {
		t.Fatalf("expected login failure with wrong token")
	}

	// Unified login with primary email + valid CLI Token
	if err := c.Login("me@example.com", worker.validToken).Wait(); err != nil {
		t.Fatalf("imap login failed: %v", err)
	}

	// LIST folders
	mailboxes, err := c.List("", "*", nil).Collect()
	if err != nil {
		t.Fatalf("LIST failed: %v", err)
	}
	if len(mailboxes) != 3 {
		t.Fatalf("expected 3 mailboxes (INBOX, Sent, Trash), got %d", len(mailboxes))
	}

	// SELECT INBOX -> sees both primary (101) and alias (102)
	sel, err := c.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatalf("SELECT INBOX failed: %v", err)
	}
	if sel.NumMessages != 2 {
		t.Fatalf("expected 2 messages in unified INBOX, got %d", sel.NumMessages)
	}

	// FETCH UID 101 full RFC822 body (verifies synthesized MIME + attachment)
	var uidSet imap.UIDSet
	uidSet.AddNum(101)
	bodySec := &imap.FetchItemBodySection{Peek: true}
	fetched, err := c.Fetch(uidSet, &imap.FetchOptions{
		UID:         true,
		Flags:       true,
		Envelope:    true,
		BodySection: []*imap.FetchItemBodySection{bodySec},
	}).Collect()
	if err != nil || len(fetched) != 1 {
		t.Fatalf("FETCH UID 101 failed: %v (len=%d)", err, len(fetched))
	}
	if fetched[0].UID != 101 {
		t.Fatalf("expected UID 101, got %d", fetched[0].UID)
	}
	rawBody := string(fetched[0].FindBodySection(bodySec))
	lowerBody := strings.ToLower(rawBody)
	if !strings.Contains(rawBody, "hello.txt") || !strings.Contains(rawBody, "Primary Hello") || !strings.Contains(lowerBody, "multipart/related") || !strings.Contains(lowerBody, "content-id: <img-1@test>") {
		t.Fatalf("synthesized MIME missing expected subject/attachment/multipart-related/cid: %s", rawBody)
	}

	// STORE +FLAGS (\Seen \Flagged) on UID 101
	if err := c.Store(uidSet, &imap.StoreFlags{
		Op:     imap.StoreFlagsAdd,
		Silent: true,
		Flags:  []imap.Flag{imap.FlagSeen, imap.FlagFlagged},
	}, nil).Close(); err != nil {
		t.Fatalf("STORE failed: %v", err)
	}
	worker.mu.Lock()
	if worker.states[0].Unread || !worker.states[0].Starred {
		worker.mu.Unlock()
		t.Fatalf("expected worker state for 101 to be read+starred, got %+v", worker.states[0])
	}
	worker.mu.Unlock()

	// APPEND to Sent is accepted (deduplicated) without error
	appendCmd := c.Append("Sent", int64(len("Subject: dup\r\n\r\nbody")), nil)
	_, _ = io.WriteString(appendCmd, "Subject: dup\r\n\r\nbody")
	_ = appendCmd.Close()
	if _, err := appendCmd.Wait(); err != nil {
		t.Fatalf("APPEND Sent dedup failed: %v", err)
	}

	// Unsupported MOVE INBOX -> Sent is rejected
	if _, err := c.Move(uidSet, "Sent").Wait(); err == nil {
		t.Fatalf("expected MOVE INBOX -> Sent to fail")
	}

	// MOVE UID 101 to Trash emits EXPUNGE and updates state
	if _, err := c.Move(uidSet, "Trash").Wait(); err != nil {
		t.Fatalf("MOVE to Trash failed: %v", err)
	}
	worker.mu.Lock()
	if !worker.states[0].IsDel {
		worker.mu.Unlock()
		t.Fatalf("expected worker state for 101 to be trashed")
	}
	worker.mu.Unlock()
	// Verify subsequent sequence FETCH 1 returns remaining message UID 102
	var seq1 imap.SeqSet
	seq1.AddNum(1)
	afterMove, err := c.Fetch(seq1, &imap.FetchOptions{UID: true}).Collect()
	if err != nil || len(afterMove) != 1 || afterMove[0].UID != 102 {
		t.Fatalf("expected seq 1 after MOVE to be UID 102, got %+v (err=%v)", afterMove, err)
	}

	// Single-alias login sees only alias account (102)
	c2, err := imapclient.DialInsecure(imapLn.Addr().String(), nil)
	if err != nil {
		t.Fatalf("imap dial 2: %v", err)
	}
	defer c2.Close()
	if err := c2.Login("work@alias.example.com", worker.validToken).Wait(); err != nil {
		t.Fatalf("alias imap login failed: %v", err)
	}
	selAlias, err := c2.Select("INBOX", nil).Wait()
	if err != nil || selAlias.NumMessages != 1 {
		t.Fatalf("expected 1 message in scoped alias INBOX, got %d (err=%v)", selAlias.NumMessages, err)
	}

	// 3. Start local SMTP server and send a reply via net/smtp
	smtpSrv := smtpserver.NewServer(cfg, api, coord, nil)
	smtpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("smtp listen: %v", err)
	}
	go func() { _ = smtpSrv.Serve(smtpLn) }()
	defer smtpSrv.Close()

	smtpClient, err := smtp.Dial(smtpLn.Addr().String())
	if err != nil {
		t.Fatalf("smtp dial: %v", err)
	}
	defer smtpClient.Close()

	auth := smtp.PlainAuth("", "me@example.com", worker.validToken, "127.0.0.1")
	if err := smtpClient.Auth(auth); err != nil {
		t.Fatalf("smtp auth failed: %v", err)
	}
	if err := smtpClient.Mail("me@example.com"); err != nil {
		t.Fatalf("smtp MAIL failed: %v", err)
	}
	if err := smtpClient.Rcpt("boss@client.test"); err != nil {
		t.Fatalf("smtp RCPT failed: %v", err)
	}
	wc, err := smtpClient.Data()
	if err != nil {
		t.Fatalf("smtp DATA failed: %v", err)
	}
	var msg bytes.Buffer
	msg.WriteString("From: Me <me@example.com>\r\n")
	msg.WriteString("To: Boss <boss@client.test>\r\n")
	msg.WriteString("Subject: Re: Alias Thread\r\n")
	msg.WriteString("In-Reply-To: <msg-102@client.test>\r\n")
	msg.WriteString("Content-Type: text/plain; charset=utf-8\r\n\r\n")
	msg.WriteString("Replying from mail client!")
	_, _ = wc.Write(msg.Bytes())
	if err := wc.Close(); err != nil {
		t.Fatalf("smtp DATA close failed: %v", err)
	}

	worker.mu.Lock()
	defer worker.mu.Unlock()
	if len(worker.sentRequests) != 1 {
		t.Fatalf("expected 1 sent request forwarded to worker, got %d", len(worker.sentRequests))
	}
	sent := worker.sentRequests[0]
	if sent.InReplyTo != "<msg-102@client.test>" || sent.AutoFollowReply == nil || !*sent.AutoFollowReply {
		t.Fatalf("expected InReplyTo and AutoFollowReply=true, got %+v", sent)
	}
	if strings.TrimSpace(sent.Text) != "Replying from mail client!" {
		t.Fatalf("unexpected body text: %q", sent.Text)
	}
}
