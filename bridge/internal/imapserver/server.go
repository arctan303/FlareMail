package imapserver

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/cache"
	"github.com/arctan303/flaremail/bridge/internal/client"
	"github.com/arctan303/flaremail/bridge/internal/config"
	"github.com/arctan303/flaremail/bridge/internal/mimeutil"
	"github.com/arctan303/flaremail/bridge/internal/syncer"
	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-message/textproto"
)

const (
	folderINBOX = "INBOX"
	folderSent  = "Sent"
	folderTrash = "Trash"
)

var supportedFolders = []struct {
	name  string
	attrs []imap.MailboxAttr
}{
	{name: folderINBOX, attrs: []imap.MailboxAttr{imap.MailboxAttrHasNoChildren}},
	{name: folderSent, attrs: []imap.MailboxAttr{imap.MailboxAttrSent, imap.MailboxAttrHasNoChildren}},
	{name: folderTrash, attrs: []imap.MailboxAttr{imap.MailboxAttrTrash, imap.MailboxAttrHasNoChildren}},
}

func NewServer(cfg *config.Config, api *client.Client, store *cache.Store, coord *syncer.Coordinator, tlsCfg *tls.Config) *imapserver.Server {
	return imapserver.New(&imapserver.Options{
		TLSConfig:    tlsCfg,
		InsecureAuth: cfg.AllowInsecureTest,
		Caps: imap.CapSet{
			imap.CapIMAP4rev1: {},
			imap.CapIdle:      {},
			imap.CapMove:      {},
			imap.CapUIDPlus:   {},
		},
		NewSession: func(conn *imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return &session{
				cfg:         cfg,
				api:         api,
				store:       store,
				syncer:      coord,
				knownFlags:  make(map[imap.UID]flagState),
				deletedUIDs: make(map[imap.UID]bool),
				notifyCh:    make(chan struct{}, 1),
			}, nil, nil
		},
	})
}

type flagState struct {
	unread  bool
	starred bool
}

type session struct {
	cfg    *config.Config
	api    *client.Client
	store  *cache.Store
	syncer *syncer.Coordinator

	mu              sync.Mutex
	authed          bool
	token           string
	primaryEmail    string
	loginEmail      string
	scopedAccountID *int64
	userKey         string
	unregister      func()

	selectedFolder string
	knownUIDs      []imap.UID
	knownFlags     map[imap.UID]flagState
	deletedUIDs    map[imap.UID]bool
	notifyCh       chan struct{}
}

var _ imapserver.Session = (*session)(nil)
var _ imapserver.SessionMove = (*session)(nil)

func (s *session) sessionSnapshot() (userKey, token, folder string, scopedID *int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	userKey = s.userKey
	token = s.token
	folder = s.selectedFolder
	if s.scopedAccountID != nil {
		v := *s.scopedAccountID
		scopedID = &v
	}
	return
}

func (s *session) Close() error {
	s.mu.Lock()
	unreg := s.unregister
	s.unregister = nil
	s.token = ""
	s.authed = false
	s.selectedFolder = ""
	s.knownUIDs = nil
	s.knownFlags = make(map[imap.UID]flagState)
	s.deletedUIDs = make(map[imap.UID]bool)
	s.mu.Unlock()
	if unreg != nil {
		unreg()
	}
	return nil
}

func (s *session) Login(username, password string) error {
	username = strings.ToLower(strings.TrimSpace(username))
	password = strings.TrimSpace(password)
	if username == "" || password == "" {
		return imapserver.ErrAuthFailed
	}
	if !s.cfg.IsEmailDomainAllowed(username) {
		return imapserver.ErrAuthFailed
	}
	if s.syncer != nil && !s.syncer.AllowAuth(username) {
		return &imap.Error{Type: imap.StatusResponseTypeNo, Text: "Too many failed login attempts; try again later"}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	overview, err := s.api.Overview(ctx, password)
	if err != nil {
		if s.syncer != nil {
			s.syncer.RecordAuthFailure(username)
		}
		return imapserver.ErrAuthFailed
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
		if s.syncer != nil {
			s.syncer.RecordAuthFailure(username)
		}
		return imapserver.ErrAuthFailed
	}
	if s.syncer != nil {
		s.syncer.ClearAuthFailures(username)
	}

	var scopedID *int64
	if username != primary && matchedAcc != nil {
		id := matchedAcc.ID
		scopedID = &id
	}
	userKey := syncer.UserKey(primary, scopedID)

	s.mu.Lock()
	s.authed = true
	s.token = password
	s.primaryEmail = primary
	s.loginEmail = username
	s.scopedAccountID = scopedID
	s.userKey = userKey
	if s.syncer != nil {
		s.unregister = s.syncer.Register(userKey, overview.UserID, password, scopedID, func(_ string) {
			select {
			case s.notifyCh <- struct{}{}:
			default:
			}
		})
	}
	s.mu.Unlock()

	if s.syncer != nil {
		_ = s.syncer.SyncStatesFast(ctx, userKey, password, scopedID)
	}
	return nil
}

func normalizeFolder(name string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "inbox":
		return folderINBOX, true
	case "sent", "sent messages", "sent items":
		return folderSent, true
	case "trash", "deleted messages", "deleted items", "bin":
		return folderTrash, true
	default:
		return "", false
	}
}

func folderUIDValidity(folder string) uint32 {
	switch folder {
	case folderINBOX:
		return 1
	case folderSent:
		return 2
	case folderTrash:
		return 3
	default:
		return 1
	}
}

func (s *session) loadFolder(userKey, folder string) ([]cache.CachedMessage, error) {
	return s.store.ListFolder(userKey, folder)
}

func (s *session) messageFlags(msg cache.CachedMessage) []imap.Flag {
	var flags []imap.Flag
	if !msg.Unread {
		flags = append(flags, imap.FlagSeen)
	}
	if msg.Starred {
		flags = append(flags, imap.FlagFlagged)
	}
	s.mu.Lock()
	deleted := s.deletedUIDs[imap.UID(msg.EmailID)]
	s.mu.Unlock()
	if deleted {
		flags = append(flags, imap.FlagDeleted)
	}
	return flags
}

func (s *session) Select(mailbox string, _ *imap.SelectOptions) (*imap.SelectData, error) {
	folder, ok := normalizeFolder(mailbox)
	if !ok {
		return nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeNonExistent, Text: "Mailbox does not exist"}
	}
	userKey, token, _, scopedID := s.sessionSnapshot()
	if s.syncer != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_ = s.syncer.SyncNow(ctx, userKey, token, scopedID, 5*time.Second)
		cancel()
	}

	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return nil, err
	}
	uids := make([]imap.UID, len(msgs))
	flagsMap := make(map[imap.UID]flagState, len(msgs))
	var uidNext imap.UID = 1
	for i, m := range msgs {
		uid := imap.UID(m.EmailID)
		uids[i] = uid
		flagsMap[uid] = flagState{unread: m.Unread, starred: m.Starred}
	}
	if len(msgs) > 0 {
		uidNext = imap.UID(msgs[len(msgs)-1].EmailID + 1)
	}
	s.mu.Lock()
	s.selectedFolder = folder
	s.knownUIDs = uids
	s.knownFlags = flagsMap
	s.deletedUIDs = make(map[imap.UID]bool)
	s.mu.Unlock()

	return &imap.SelectData{
		Flags:          []imap.Flag{imap.FlagSeen, imap.FlagFlagged, imap.FlagDeleted},
		PermanentFlags: []imap.Flag{imap.FlagSeen, imap.FlagFlagged, imap.FlagDeleted},
		NumMessages:    uint32(len(msgs)),
		UIDValidity:    folderUIDValidity(folder),
		UIDNext:        uidNext,
	}, nil
}

func (s *session) Unselect() error {
	s.mu.Lock()
	s.selectedFolder = ""
	s.knownUIDs = nil
	s.knownFlags = make(map[imap.UID]flagState)
	s.deletedUIDs = make(map[imap.UID]bool)
	s.mu.Unlock()
	return nil
}

func (s *session) Create(mailbox string, _ *imap.CreateOptions) error {
	return &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeCannot, Text: "Custom folders are not supported"}
}

func (s *session) Delete(mailbox string) error {
	return &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeCannot, Text: "Built-in folders cannot be deleted"}
}

func (s *session) Rename(mailbox, newName string, _ *imap.RenameOptions) error {
	return &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeCannot, Text: "Built-in folders cannot be renamed"}
}

func (s *session) Subscribe(mailbox string) error   { return nil }
func (s *session) Unsubscribe(mailbox string) error { return nil }

func (s *session) List(w *imapserver.ListWriter, ref string, patterns []string, options *imap.ListOptions) error {
	if len(patterns) == 0 {
		return w.WriteList(&imap.ListData{
			Attrs:   []imap.MailboxAttr{imap.MailboxAttrNoSelect},
			Delim:   '/',
			Mailbox: "",
		})
	}
	for _, f := range supportedFolders {
		matched := false
		for _, p := range patterns {
			if p == "*" || p == "%" || strings.EqualFold(p, f.name) {
				matched = true
				break
			}
		}
		if !matched {
			continue
		}
		data := &imap.ListData{
			Attrs:   f.attrs,
			Delim:   '/',
			Mailbox: f.name,
		}
		if options != nil && options.ReturnStatus != nil {
			if st, err := s.Status(f.name, options.ReturnStatus); err == nil {
				data.Status = st
			}
		}
		if err := w.WriteList(data); err != nil {
			return err
		}
	}
	return nil
}

func (s *session) Status(mailbox string, options *imap.StatusOptions) (*imap.StatusData, error) {
	folder, ok := normalizeFolder(mailbox)
	if !ok {
		return nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeNonExistent, Text: "Mailbox does not exist"}
	}
	userKey, token, _, scopedID := s.sessionSnapshot()
	if s.syncer != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_ = s.syncer.SyncNow(ctx, userKey, token, scopedID, 5*time.Second)
		cancel()
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return nil, err
	}
	numMsgs := uint32(len(msgs))
	var numRecent uint32
	var numUnseen uint32
	var numDeleted uint32
	var totalSize int64
	var deletedStorage int64
	appendLimit := uint32(25 * 1024 * 1024)
	var uidNext imap.UID = 1
	for _, m := range msgs {
		if m.Unread {
			numUnseen++
		}
		if imap.UID(m.EmailID+1) > uidNext {
			uidNext = imap.UID(m.EmailID + 1)
		}
	}
	uidValidity := folderUIDValidity(folder)
	data := &imap.StatusData{Mailbox: folder}
	if options == nil || options.NumMessages {
		data.NumMessages = &numMsgs
	}
	if options != nil && options.NumRecent {
		data.NumRecent = &numRecent
	}
	if options == nil || options.NumUnseen {
		data.NumUnseen = &numUnseen
	}
	if options != nil && options.NumDeleted {
		data.NumDeleted = &numDeleted
	}
	if options != nil && options.Size {
		data.Size = &totalSize
	}
	if options != nil && options.AppendLimit {
		data.AppendLimit = &appendLimit
	}
	if options != nil && options.DeletedStorage {
		data.DeletedStorage = &deletedStorage
	}
	if options == nil || options.UIDNext {
		data.UIDNext = uidNext
	}
	if options == nil || options.UIDValidity {
		data.UIDValidity = uidValidity
	}
	return data, nil
}

// Append intentionally deduplicates client uploads to Sent because FlareMail
// persists sent messages automatically on SMTP submission.
func (s *session) Append(mailbox string, r imap.LiteralReader, _ *imap.AppendOptions) (*imap.AppendData, error) {
	_, _ = io.Copy(io.Discard, r)
	folder, ok := normalizeFolder(mailbox)
	if !ok {
		return nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeTryCreate, Text: "Mailbox does not exist"}
	}
	if folder == folderSent {
		return &imap.AppendData{
			UIDValidity: folderUIDValidity(folderSent),
			UID:         0,
		}, nil
	}
	return nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeCannot, Text: "APPEND is only accepted for Sent deduplication"}
}

// reconcileUpdates computes RFC 3501 compliant EXPUNGE (high-to-low) and EXISTS
// (monotonic increases only) updates against s.knownUIDs.
func (s *session) reconcileUpdates(w *imapserver.UpdateWriter, allowExpunge bool) error {
	userKey, _, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return nil
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return err
	}

	present := make(map[imap.UID]cache.CachedMessage, len(msgs))
	for _, m := range msgs {
		present[imap.UID(m.EmailID)] = m
	}

	s.mu.Lock()
	if s.selectedFolder != folder {
		s.mu.Unlock()
		return nil
	}
	var expungedSeqs []uint32
	if allowExpunge {
		kept := make([]imap.UID, 0, len(s.knownUIDs))
		for i := len(s.knownUIDs) - 1; i >= 0; i-- {
			if _, ok := present[s.knownUIDs[i]]; !ok {
				expungedSeqs = append(expungedSeqs, uint32(i+1))
			}
		}
		for _, uid := range s.knownUIDs {
			if _, ok := present[uid]; ok {
				kept = append(kept, uid)
			} else {
				delete(s.deletedUIDs, uid)
				delete(s.knownFlags, uid)
			}
		}
		s.knownUIDs = kept
	}

	knownSet := make(map[imap.UID]struct{}, len(s.knownUIDs))
	for _, uid := range s.knownUIDs {
		knownSet[uid] = struct{}{}
	}
	prevLen := len(s.knownUIDs)
	for _, m := range msgs {
		uid := imap.UID(m.EmailID)
		if _, ok := knownSet[uid]; !ok {
			s.knownUIDs = append(s.knownUIDs, uid)
			knownSet[uid] = struct{}{}
			s.knownFlags[uid] = flagState{unread: m.Unread, starred: m.Starred}
		}
	}
	newLen := len(s.knownUIDs)

	type flagUpdate struct {
		seqNum uint32
		uid    imap.UID
		flags  []imap.Flag
	}
	var flagUpdates []flagUpdate
	for idx, uid := range s.knownUIDs {
		m, ok := present[uid]
		if !ok {
			continue
		}
		cur := flagState{unread: m.Unread, starred: m.Starred}
		prev, hasPrev := s.knownFlags[uid]
		if hasPrev && prev != cur {
			s.knownFlags[uid] = cur
			var f []imap.Flag
			if !m.Unread {
				f = append(f, imap.FlagSeen)
			}
			if m.Starred {
				f = append(f, imap.FlagFlagged)
			}
			if s.deletedUIDs[uid] {
				f = append(f, imap.FlagDeleted)
			}
			flagUpdates = append(flagUpdates, flagUpdate{
				seqNum: uint32(idx + 1),
				uid:    uid,
				flags:  f,
			})
		}
	}
	s.mu.Unlock()

	for _, seq := range expungedSeqs {
		if err := w.WriteExpunge(seq); err != nil {
			return err
		}
	}
	if newLen > prevLen {
		if err := w.WriteNumMessages(uint32(newLen)); err != nil {
			return err
		}
	}
	for _, fu := range flagUpdates {
		if err := w.WriteMessageFlags(fu.seqNum, fu.uid, fu.flags); err != nil {
			return err
		}
	}
	return nil
}

func (s *session) Poll(w *imapserver.UpdateWriter, allowExpunge bool) error {
	userKey, token, folder, scopedID := s.sessionSnapshot()
	if folder == "" {
		return nil
	}
	if s.syncer != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_ = s.syncer.SyncNow(ctx, userKey, token, scopedID, 5*time.Second)
		cancel()
	}
	return s.reconcileUpdates(w, allowExpunge)
}

func (s *session) Idle(w *imapserver.UpdateWriter, stop <-chan struct{}) error {
	for {
		select {
		case <-stop:
			return nil
		case <-s.notifyCh:
			if err := s.reconcileUpdates(w, true); err != nil {
				return err
			}
		}
	}
}

func matchNumSet(numSet imap.NumSet, seqNum uint32, uid imap.UID) bool {
	switch set := numSet.(type) {
	case imap.SeqSet:
		return set.Contains(seqNum)
	case imap.UIDSet:
		return set.Contains(uid)
	default:
		return false
	}
}

func fetchNeedsFullMIME(options *imap.FetchOptions, hasRaw bool) bool {
	// For R2-archived raw EMLs, BODYSTRUCTURE must be extracted from the real raw
	// MIME tree so subsequent BODY[part] requests match exact part numbers.
	// For non-raw messages, SynthesizeSkeleton matches Synthesize identically.
	if hasRaw && options.BodyStructure != nil {
		return true
	}
	for _, sec := range options.BodySection {
		if sec.Specifier != imap.PartSpecifierHeader || len(sec.Part) > 0 {
			return true
		}
	}
	return false
}

func (s *session) ensureRawMIME(ctx context.Context, userKey, token string, msg cache.CachedMessage, needFull bool) ([]byte, int64, error) {
	if raw, ok, err := s.store.GetRawMIME(userKey, msg.EmailID); err == nil && ok {
		return raw, int64(len(raw)), nil
	}
	detail := msg.Detail
	if detail == nil {
		details, err := s.api.GetMessagesBatch(ctx, token, []int64{msg.EmailID})
		if err != nil || len(details) == 0 {
			return nil, 0, fmt.Errorf("failed to load message %d detail: %w", msg.EmailID, err)
		}
		_ = s.store.PutDetails(userKey, details)
		detail = &details[0]
	}

	if !needFull {
		// Fast path for ENVELOPE / HEADER / BODYSTRUCTURE / RFC822.SIZE:
		// zero R2 attachment or raw EML downloads.
		skel, err := mimeutil.SynthesizeSkeleton(detail)
		if err != nil {
			return nil, 0, err
		}
		estSize := msg.RawSize
		if estSize <= 0 {
			estSize = mimeutil.EstimateRFC822Size(detail, len(skel))
		}
		return skel, estSize, nil
	}

	// Prefer lossless original .eml from R2 when archived on the server.
	if msg.HasRaw || detail.HasRaw {
		raw, err := s.api.DownloadRawEmail(ctx, token, msg.EmailID)
		if err == nil && len(raw) > 0 {
			log.Printf("[imap] raw EML hit email=%d bytes=%d", msg.EmailID, len(raw))
			_ = s.store.PutRawMIME(userKey, msg.EmailID, raw)
			return raw, int64(len(raw)), nil
		}
		if err != nil && !errors.Is(err, client.ErrNotFound) {
			log.Printf("[imap] raw EML download failed (email=%d), falling back to synthesize: %v", msg.EmailID, err)
		}
	}

	var atts []mimeutil.AttachmentData
	allAttachmentsOK := true
	for _, meta := range detail.Attachments {
		if meta.Key == "" {
			continue
		}
		data, err := s.api.DownloadAttachment(ctx, token, meta.Key)
		if err != nil {
			log.Printf("[imap] attachment download failed (email=%d key=%s): %v", msg.EmailID, meta.Key, err)
			allAttachmentsOK = false
			continue
		}
		atts = append(atts, mimeutil.AttachmentData{Meta: meta, Data: data})
	}
	raw, err := mimeutil.Synthesize(detail, atts)
	if err != nil {
		return nil, 0, err
	}
	// Only cache synthesized MIME when every attachment was retrieved intact.
	if allAttachmentsOK {
		_ = s.store.PutRawMIME(userKey, msg.EmailID, raw)
	}
	return raw, int64(len(raw)), nil
}

func (s *session) Fetch(w *imapserver.FetchWriter, numSet imap.NumSet, options *imap.FetchOptions) error {
	userKey, token, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return nil
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	needMIME := options.Envelope || options.BodyStructure != nil || options.RFC822Size || len(options.BodySection) > 0

	// Pre-batch all missing details for matched messages (newest first) in chunks
	// of 25 instead of N+1 single-message fetches.
	if needMIME {
		var missingIDs []int64
		for idx := len(msgs) - 1; idx >= 0; idx-- {
			seqNum := uint32(idx + 1)
			uid := imap.UID(msgs[idx].EmailID)
			if matchNumSet(numSet, seqNum, uid) && msgs[idx].Detail == nil {
				missingIDs = append(missingIDs, msgs[idx].EmailID)
			}
		}
		if len(missingIDs) > 0 {
			fetchedByID := make(map[int64]*client.MessageDetail, len(missingIDs))
			for i := 0; i < len(missingIDs); i += 25 {
				end := i + 25
				if end > len(missingIDs) {
					end = len(missingIDs)
				}
				batch, bErr := s.api.GetMessagesBatch(ctx, token, missingIDs[i:end])
				if bErr != nil {
					return bErr
				}
				_ = s.store.PutDetails(userKey, batch)
				for j := range batch {
					d := batch[j]
					fetchedByID[d.ID] = &d
				}
			}
			for i := range msgs {
				if msgs[i].Detail == nil {
					if d, ok := fetchedByID[msgs[i].EmailID]; ok {
						msgs[i].Detail = d
					}
				}
			}
		}
	}

	for idx, msg := range msgs {
		seqNum := uint32(idx + 1)
		uid := imap.UID(msg.EmailID)
		if !matchNumSet(numSet, seqNum, uid) {
			continue
		}

		var raw []byte
		var rfc822Size int64
		if needMIME {
			needFull := fetchNeedsFullMIME(options, msg.HasRaw || (msg.Detail != nil && msg.Detail.HasRaw))
			raw, rfc822Size, err = s.ensureRawMIME(ctx, userKey, token, msg, needFull)
			if err != nil {
				return err
			}
		}

		fw := w.CreateMessage(seqNum)
		if options.UID {
			fw.WriteUID(uid)
		}
		if options.Flags {
			fw.WriteFlags(s.messageFlags(msg))
		}
		if options.InternalDate {
			fw.WriteInternalDate(mimeutil.ParseTime(msg.CreateAt))
		}
		if options.RFC822Size {
			fw.WriteRFC822Size(rfc822Size)
		}
		if options.Envelope {
			if h, err := textproto.ReadHeader(bufio.NewReader(bytes.NewReader(raw))); err == nil {
				fw.WriteEnvelope(imapserver.ExtractEnvelope(h))
			}
		}
		if options.BodyStructure != nil {
			fw.WriteBodyStructure(imapserver.ExtractBodyStructure(bytes.NewReader(raw)))
		}
		markSeen := false
		for _, section := range options.BodySection {
			buf := imapserver.ExtractBodySection(bytes.NewReader(raw), section)
			wc := fw.WriteBodySection(section, int64(len(buf)))
			_, _ = wc.Write(buf)
			_ = wc.Close()
			if !section.Peek && msg.Unread {
				markSeen = true
			}
		}
		if err := fw.Close(); err != nil {
			return err
		}
		if markSeen {
			unread := false
			if err := s.api.UpdateFlags(ctx, token, msg.EmailID, &unread, nil); err == nil {
				_ = s.store.UpdateLocalFlags(userKey, msg.EmailID, &unread, nil)
				s.mu.Lock()
				s.knownFlags[uid] = flagState{unread: false, starred: msg.Starred}
				s.mu.Unlock()
			}
		}
	}
	return nil
}

func (s *session) Store(w *imapserver.FetchWriter, numSet imap.NumSet, flags *imap.StoreFlags, _ *imap.StoreOptions) error {
	userKey, token, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return nil
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	hasFlag := func(list []imap.Flag, target imap.Flag) bool {
		for _, f := range list {
			if f == target {
				return true
			}
		}
		return false
	}

	for idx, msg := range msgs {
		seqNum := uint32(idx + 1)
		uid := imap.UID(msg.EmailID)
		if !matchNumSet(numSet, seqNum, uid) {
			continue
		}

		s.mu.Lock()
		newDeleted := s.deletedUIDs[uid]
		s.mu.Unlock()

		newUnread := msg.Unread
		newStarred := msg.Starred

		switch flags.Op {
		case imap.StoreFlagsSet:
			newUnread = !hasFlag(flags.Flags, imap.FlagSeen)
			newStarred = hasFlag(flags.Flags, imap.FlagFlagged)
			newDeleted = hasFlag(flags.Flags, imap.FlagDeleted)
		case imap.StoreFlagsAdd:
			if hasFlag(flags.Flags, imap.FlagSeen) {
				newUnread = false
			}
			if hasFlag(flags.Flags, imap.FlagFlagged) {
				newStarred = true
			}
			if hasFlag(flags.Flags, imap.FlagDeleted) {
				newDeleted = true
			}
		case imap.StoreFlagsDel:
			if hasFlag(flags.Flags, imap.FlagSeen) {
				newUnread = true
			}
			if hasFlag(flags.Flags, imap.FlagFlagged) {
				newStarred = false
			}
			if hasFlag(flags.Flags, imap.FlagDeleted) {
				newDeleted = false
			}
		}

		var unreadArg, starredArg *bool
		if newUnread != msg.Unread {
			v := newUnread
			unreadArg = &v
		}
		if newStarred != msg.Starred {
			v := newStarred
			starredArg = &v
		}
		if unreadArg != nil || starredArg != nil {
			if err := s.api.UpdateFlags(ctx, token, msg.EmailID, unreadArg, starredArg); err != nil {
				return err
			}
			_ = s.store.UpdateLocalFlags(userKey, msg.EmailID, unreadArg, starredArg)
			msg.Unread = newUnread
			msg.Starred = newStarred
		}
		s.mu.Lock()
		s.deletedUIDs[uid] = newDeleted
		s.knownFlags[uid] = flagState{unread: msg.Unread, starred: msg.Starred}
		s.mu.Unlock()

		if !flags.Silent {
			fw := w.CreateMessage(seqNum)
			fw.WriteUID(uid)
			fw.WriteFlags(s.messageFlags(msg))
			if err := fw.Close(); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *session) removeKnownUID(uid imap.UID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.deletedUIDs, uid)
	delete(s.knownFlags, uid)
	for i, existing := range s.knownUIDs {
		if existing == uid {
			s.knownUIDs = append(s.knownUIDs[:i], s.knownUIDs[i+1:]...)
			return
		}
	}
}

func (s *session) Expunge(w *imapserver.ExpungeWriter, uids *imap.UIDSet) error {
	userKey, token, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return nil
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// Expunge from highest seqNum downward so sequence numbers remain stable.
	for i := len(msgs) - 1; i >= 0; i-- {
		msg := msgs[i]
		uid := imap.UID(msg.EmailID)
		s.mu.Lock()
		marked := s.deletedUIDs[uid]
		s.mu.Unlock()
		if !marked {
			continue
		}
		if uids != nil && !uids.Contains(uid) {
			continue
		}
		if folder == folderTrash {
			if err := s.api.PurgeEmail(ctx, token, msg.EmailID); err != nil {
				return err
			}
			_ = s.store.DeleteLocal(userKey, msg.EmailID)
		} else {
			if err := s.api.TrashEmail(ctx, token, msg.EmailID); err != nil {
				return err
			}
			_ = s.store.UpdateLocalDeleted(userKey, msg.EmailID, true)
		}
		s.removeKnownUID(uid)
		if err := w.WriteExpunge(uint32(i + 1)); err != nil {
			return err
		}
	}
	return nil
}

func (s *session) transferFolder(numSet imap.NumSet, dest string) (*imap.CopyData, []uint32, error) {
	userKey, token, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return nil, nil, nil
	}
	destFolder, ok := normalizeFolder(dest)
	if !ok {
		return nil, nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeTryCreate, Text: "Destination mailbox does not exist"}
	}
	if destFolder == folder || (folder != folderTrash && destFolder != folderTrash) {
		return nil, nil, &imap.Error{Type: imap.StatusResponseTypeNo, Code: imap.ResponseCodeCannot, Text: "Only moving to or restoring from Trash is supported"}
	}

	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return nil, nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	var srcUIDs, dstUIDs imap.UIDSet
	var matchedSeqs []uint32
	for idx, msg := range msgs {
		seqNum := uint32(idx + 1)
		uid := imap.UID(msg.EmailID)
		if !matchNumSet(numSet, seqNum, uid) {
			continue
		}
		if destFolder == folderTrash {
			if err := s.api.TrashEmail(ctx, token, msg.EmailID); err != nil {
				return nil, nil, err
			}
			_ = s.store.UpdateLocalDeleted(userKey, msg.EmailID, true)
		} else {
			if err := s.api.RestoreEmail(ctx, token, msg.EmailID); err != nil {
				return nil, nil, err
			}
			_ = s.store.UpdateLocalDeleted(userKey, msg.EmailID, false)
		}
		s.removeKnownUID(uid)
		srcUIDs.AddNum(uid)
		dstUIDs.AddNum(uid)
		matchedSeqs = append(matchedSeqs, seqNum)
	}
	if len(matchedSeqs) == 0 {
		return nil, nil, nil
	}
	return &imap.CopyData{
		UIDValidity: folderUIDValidity(destFolder),
		SourceUIDs:  srcUIDs,
		DestUIDs:    dstUIDs,
	}, matchedSeqs, nil
}

func (s *session) Copy(numSet imap.NumSet, dest string) (*imap.CopyData, error) {
	copyData, _, err := s.transferFolder(numSet, dest)
	return copyData, err
}

func (s *session) Move(w *imapserver.MoveWriter, numSet imap.NumSet, dest string) error {
	copyData, matchedSeqs, err := s.transferFolder(numSet, dest)
	if err != nil {
		return err
	}
	if copyData != nil {
		if err := w.WriteCopyData(copyData); err != nil {
			return err
		}
	}
	// Emit EXPUNGE high-to-low from pre-move sequence numbers per RFC 6851.
	for i := len(matchedSeqs) - 1; i >= 0; i-- {
		if err := w.WriteExpunge(matchedSeqs[i]); err != nil {
			return err
		}
	}
	return nil
}

func (s *session) Search(kind imapserver.NumKind, criteria *imap.SearchCriteria, _ *imap.SearchOptions) (*imap.SearchData, error) {
	userKey, _, folder, _ := s.sessionSnapshot()
	if folder == "" {
		return &imap.SearchData{}, nil
	}
	msgs, err := s.loadFolder(userKey, folder)
	if err != nil {
		return nil, err
	}
	var seqSet imap.SeqSet
	var uidSet imap.UIDSet
	for idx, msg := range msgs {
		seqNum := uint32(idx + 1)
		uid := imap.UID(msg.EmailID)
		if !matchesCriteria(msg, seqNum, uid, criteria) {
			continue
		}
		seqSet.AddNum(seqNum)
		uidSet.AddNum(uid)
	}
	data := &imap.SearchData{}
	if kind == imapserver.NumKindUID {
		data.All = uidSet
	} else {
		data.All = seqSet
	}
	return data, nil
}

func matchesCriteria(msg cache.CachedMessage, seqNum uint32, uid imap.UID, c *imap.SearchCriteria) bool {
	if c == nil {
		return true
	}
	for _, s := range c.SeqNum {
		if !s.Contains(seqNum) {
			return false
		}
	}
	for _, u := range c.UID {
		if !u.Contains(uid) {
			return false
		}
	}
	for _, f := range c.Flag {
		if f == imap.FlagSeen && msg.Unread {
			return false
		}
		if f == imap.FlagFlagged && !msg.Starred {
			return false
		}
	}
	for _, f := range c.NotFlag {
		if f == imap.FlagSeen && !msg.Unread {
			return false
		}
		if f == imap.FlagFlagged && msg.Starred {
			return false
		}
	}
	for _, kw := range c.Text {
		kw = strings.ToLower(kw)
		if msg.Detail == nil {
			return false
		}
		haystack := strings.ToLower(msg.Detail.Subject + " " + msg.Detail.SendEmail + " " + msg.Detail.ToEmail + " " + msg.Detail.Text)
		if !strings.Contains(haystack, kw) {
			return false
		}
	}
	return true
}
