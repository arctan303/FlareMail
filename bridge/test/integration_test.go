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
	mu              sync.Mutex
	bridgeSecret    string
	validToken      string
	states          []client.EmailState
	details         map[int64]client.MessageDetail
	attachments     map[string][]byte
	rawEMLs         map[int64][]byte
	attDownloads    int
	rawDownloads    int
	deltaCalls      int
	syncSeq         int64
	deltaStates     []client.EmailState
	deltaDeletedIDs []int64
	sentRequests    []client.SendRequest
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
		sinceSeqStr := r.URL.Query().Get("sinceSeq")
		if sinceSeqStr != "" && sinceSeqStr != "0" && m.syncSeq > 0 {
			m.deltaCalls++
			writeOK(client.SyncResponse{
				Mode:       "delta",
				States:     m.deltaStates,
				DeletedIDs: m.deltaDeletedIDs,
				HasMore:    false,
				SyncSeq:    m.syncSeq,
			})
			m.deltaStates = nil
			m.deltaDeletedIDs = nil
			return
		}
		var filtered []client.EmailState
		for _, st := range m.states {
			if accFilter == "2" && st.AccountID != 2 {
				continue
			}
			filtered = append(filtered, st)
		}
		writeOK(client.SyncResponse{Mode: "full", States: filtered, HasMore: false, NextAfterID: 103, SyncSeq: m.syncSeq})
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
		m.attDownloads++
		key := strings.TrimPrefix(r.URL.Path, "/api/bridge/attachments/")
		if data, ok := m.attachments[key]; ok {
			_, _ = w.Write(data)
			return
		}
		http.NotFound(w, r)
	case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/bridge/emails/") && strings.HasSuffix(r.URL.Path, "/raw"):
		m.rawDownloads++
		for id, raw := range m.rawEMLs {
			if strings.Contains(r.URL.Path, "/"+strings.TrimSpace(string(rune('0'+id/100)))) || strings.HasSuffix(r.URL.Path, "/102/raw") {
				if id == 102 && strings.HasSuffix(r.URL.Path, "/102/raw") {
					w.Header().Set("Content-Type", "message/rfc822")
					_, _ = w.Write(raw)
					return
				}
			}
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

func TestBridgeRawEMLDeltaSyncAndZeroAttachmentStructure(t *testing.T) {
	worker := newMockWorker()
	rawOriginal := []byte("From: Boss <boss@client.test>\r\nTo: work@alias.example.com\r\nSubject: Alias Thread\r\nMessage-ID: <msg-102@client.test>\r\nX-Original-Header: preserved-raw\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nExact R2 raw bytes.")
	worker.rawEMLs = map[int64][]byte{102: rawOriginal}
	worker.states[1].HasRaw = true
	worker.states[1].RawSize = int64(len(rawOriginal))
	d102 := worker.details[102]
	d102.HasRaw = true
	d102.RawSize = int64(len(rawOriginal))
	worker.details[102] = d102
	worker.syncSeq = 10

	workerSrv := httptest.NewServer(worker)
	defer workerSrv.Close()

	store, err := cache.Open(filepath.Join(t.TempDir(), "bridge.db"), 16*1024*1024)
	if err != nil {
		t.Fatalf("open cache: %v", err)
	}
	defer store.Close()

	cfg := &config.Config{
		FlareMailURL:      workerSrv.URL,
		BridgeSecret:      worker.bridgeSecret,
		BridgeDomain:      "bridge.example.com",
		AllowInsecureTest: true,
	}
	api := client.New(cfg.FlareMailURL, cfg.BridgeSecret)
	coord := syncer.New(api, store, time.Hour)

	imapSrv := imapserver.NewServer(cfg, api, store, coord, nil)
	imapLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("imap listen: %v", err)
	}
	go func() { _ = imapSrv.Serve(imapLn) }()
	defer imapSrv.Close()

	flagCh := make(chan struct{}, 4)
	c, err := imapclient.DialInsecure(imapLn.Addr().String(), &imapclient.Options{
		UnilateralDataHandler: &imapclient.UnilateralDataHandler{
			Fetch: func(msg *imapclient.FetchMessageData) {
				_, _ = msg.Collect()
				select {
				case flagCh <- struct{}{}:
				default:
				}
			},
		},
	})
	if err != nil {
		t.Fatalf("imap dial: %v", err)
	}
	defer c.Close()

	if err := c.Login("me@example.com", worker.validToken).Wait(); err != nil {
		t.Fatalf("login failed: %v", err)
	}
	if _, err := c.Select("INBOX", nil).Wait(); err != nil {
		t.Fatalf("select failed: %v", err)
	}

	// 1. ENVELOPE + RFC822.SIZE on UID 101 & 102 performs ZERO attachment/raw downloads;
	//    BODYSTRUCTURE on non-raw UID 101 also performs ZERO attachment downloads.
	var allSet imap.UIDSet
	allSet.AddRange(101, 102)
	metaFetched, err := c.Fetch(allSet, &imap.FetchOptions{
		UID:        true,
		Envelope:   true,
		RFC822Size: true,
	}).Collect()
	if err != nil || len(metaFetched) != 2 {
		t.Fatalf("metadata FETCH failed: %v (len=%d)", err, len(metaFetched))
	}
	var set101 imap.UIDSet
	set101.AddNum(101)
	bsFetched, err := c.Fetch(set101, &imap.FetchOptions{
		UID:           true,
		BodyStructure: &imap.FetchItemBodyStructure{Extended: true},
	}).Collect()
	if err != nil || len(bsFetched) != 1 {
		t.Fatalf("BODYSTRUCTURE FETCH 101 failed: %v", err)
	}
	worker.mu.Lock()
	if worker.attDownloads != 0 || worker.rawDownloads != 0 {
		t.Fatalf("expected 0 attachment/raw downloads for ENVELOPE+RFC822.SIZE and non-raw BODYSTRUCTURE, got att=%d raw=%d", worker.attDownloads, worker.rawDownloads)
	}
	worker.mu.Unlock()
	if metaFetched[1].RFC822Size != int64(len(rawOriginal)) {
		t.Fatalf("expected exact R2 raw size %d for UID 102, got %d", len(rawOriginal), metaFetched[1].RFC822Size)
	}

	// 2. Full BODY[] on UID 102 fetches verbatim R2 raw EML (with custom header preserved)
	var set102 imap.UIDSet
	set102.AddNum(102)
	bodySec := &imap.FetchItemBodySection{Peek: true}
	rawFetched, err := c.Fetch(set102, &imap.FetchOptions{
		UID:         true,
		BodySection: []*imap.FetchItemBodySection{bodySec},
	}).Collect()
	if err != nil || len(rawFetched) != 1 {
		t.Fatalf("full FETCH 102 failed: %v", err)
	}
	gotRaw := string(rawFetched[0].FindBodySection(bodySec))
	if gotRaw != string(rawOriginal) {
		t.Fatalf("expected verbatim R2 EML, got %q", gotRaw)
	}
	worker.mu.Lock()
	if worker.rawDownloads != 1 {
		t.Fatalf("expected 1 raw download for UID 102, got %d", worker.rawDownloads)
	}
	worker.mu.Unlock()

	// 3. Server-side flag change delivered via delta sync + NOOP pushes unsolicited FLAGS update
	worker.mu.Lock()
	worker.syncSeq = 11
	updated101 := worker.states[0]
	updated101.Unread = false
	updated101.Starred = true
	worker.deltaStates = []client.EmailState{updated101}
	worker.mu.Unlock()

	if err := coord.SyncNow(t.Context(), "me@example.com", worker.validToken, nil, 0); err != nil {
		t.Fatalf("delta sync failed: %v", err)
	}
	if err := c.Noop().Wait(); err != nil {
		t.Fatalf("NOOP failed: %v", err)
	}

	worker.mu.Lock()
	if worker.deltaCalls < 1 {
		t.Fatalf("expected delta sync API call (sinceSeq > 0), got %d", worker.deltaCalls)
	}
	worker.mu.Unlock()

	select {
	case <-flagCh:
	case <-time.After(2 * time.Second):
		t.Fatalf("expected unsolicited FLAGS push after server-side delta flag change")
	}
}
