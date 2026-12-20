package cache

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/client"
	_ "modernc.org/sqlite"
)

type Store struct {
	db       *sql.DB
	maxBytes int64
	mu       sync.RWMutex
}

type CachedMessage struct {
	UserKey   string
	EmailID   int64
	AccountID int64
	Type      int // 0=INBOX, 1=Sent
	IsDel     bool
	Unread    bool
	Starred   bool
	CreateAt  string
	Detail    *client.MessageDetail
	RawMIME   []byte
}

func Open(dbPath string, maxBytes int64) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", dbPath+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)

	schema := `
	CREATE TABLE IF NOT EXISTS mail_state (
		user_key TEXT NOT NULL,
		email_id INTEGER NOT NULL,
		account_id INTEGER NOT NULL,
		type INTEGER NOT NULL,
		is_del INTEGER NOT NULL,
		unread INTEGER NOT NULL,
		starred INTEGER NOT NULL,
		create_time TEXT NOT NULL DEFAULT '',
		PRIMARY KEY (user_key, email_id)
	);
	CREATE INDEX IF NOT EXISTS idx_mail_state_user_folder ON mail_state(user_key, is_del, type, email_id);

	CREATE TABLE IF NOT EXISTS mail_detail (
		user_key TEXT NOT NULL,
		email_id INTEGER NOT NULL,
		detail_json TEXT NOT NULL,
		raw_mime BLOB,
		raw_size INTEGER NOT NULL DEFAULT 0,
		last_access INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (user_key, email_id)
	);
	CREATE INDEX IF NOT EXISTS idx_mail_detail_lru ON mail_detail(last_access);
	`
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db, maxBytes: maxBytes}, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

// ReplaceStates reconciles the local state snapshot for userKey against Worker's states.
// Returns newly seen email IDs that do not yet have detail_json cached.
func (s *Store) ReplaceStates(userKey string, states []client.EmailState) (changed bool, missingIDs []int64, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return false, nil, err
	}
	defer tx.Rollback()

	existing := map[int64]client.EmailState{}
	rows, err := tx.Query(`SELECT email_id, account_id, type, is_del, unread, starred, create_time FROM mail_state WHERE user_key = ?`, userKey)
	if err != nil {
		return false, nil, err
	}
	for rows.Next() {
		var st client.EmailState
		var isDelInt, unreadInt, starredInt int
		if err := rows.Scan(&st.ID, &st.AccountID, &st.Type, &isDelInt, &unreadInt, &starredInt, &st.CreateTime); err != nil {
			rows.Close()
			return false, nil, err
		}
		st.IsDel = isDelInt == 1
		st.Unread = unreadInt == 1
		st.Starred = starredInt == 1
		existing[st.ID] = st
	}
	rows.Close()

	seen := make(map[int64]struct{}, len(states))
	upsertStmt, err := tx.Prepare(`
		INSERT INTO mail_state (user_key, email_id, account_id, type, is_del, unread, starred, create_time)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_key, email_id) DO UPDATE SET
			account_id = excluded.account_id,
			type = excluded.type,
			is_del = excluded.is_del,
			unread = excluded.unread,
			starred = excluded.starred,
			create_time = excluded.create_time
	`)
	if err != nil {
		return false, nil, err
	}
	defer upsertStmt.Close()

	for _, st := range states {
		seen[st.ID] = struct{}{}
		prev, ok := existing[st.ID]
		if !ok || prev.IsDel != st.IsDel || prev.Unread != st.Unread || prev.Starred != st.Starred || prev.Type != st.Type {
			changed = true
			if _, err := upsertStmt.Exec(userKey, st.ID, st.AccountID, st.Type, boolInt(st.IsDel), boolInt(st.Unread), boolInt(st.Starred), st.CreateTime); err != nil {
				return false, nil, err
			}
		}
	}

	for id := range existing {
		if _, ok := seen[id]; !ok {
			changed = true
			if _, err := tx.Exec(`DELETE FROM mail_state WHERE user_key = ? AND email_id = ?`, userKey, id); err != nil {
				return false, nil, err
			}
			if _, err := tx.Exec(`DELETE FROM mail_detail WHERE user_key = ? AND email_id = ?`, userKey, id); err != nil {
				return false, nil, err
			}
		}
	}

	// Find any state rows missing cached detail metadata (newest first so recent mail loads immediately)
	mRows, err := tx.Query(`
		SELECT s.email_id FROM mail_state s
		LEFT JOIN mail_detail d ON d.user_key = s.user_key AND d.email_id = s.email_id
		WHERE s.user_key = ? AND d.email_id IS NULL
		ORDER BY s.email_id DESC
	`, userKey)
	if err != nil {
		return false, nil, err
	}
	for mRows.Next() {
		var id int64
		if err := mRows.Scan(&id); err != nil {
			mRows.Close()
			return false, nil, err
		}
		missingIDs = append(missingIDs, id)
	}
	mRows.Close()

	if err := tx.Commit(); err != nil {
		return false, nil, err
	}
	return changed, missingIDs, nil
}

func (s *Store) PutDetails(userKey string, details []client.MessageDetail) error {
	if len(details) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare(`
		INSERT INTO mail_detail (user_key, email_id, detail_json, raw_mime, raw_size, last_access)
		VALUES (?, ?, ?, NULL, 0, ?)
		ON CONFLICT(user_key, email_id) DO UPDATE SET
			detail_json = excluded.detail_json,
			last_access = excluded.last_access
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	now := time.Now().Unix()
	for _, msg := range details {
		raw, err := json.Marshal(msg)
		if err != nil {
			return err
		}
		if _, err := stmt.Exec(userKey, msg.ID, string(raw), now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) ListFolder(userKey, folder string) ([]CachedMessage, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var query string
	switch folder {
	case "INBOX":
		query = `SELECT s.email_id, s.account_id, s.type, s.is_del, s.unread, s.starred, s.create_time, d.detail_json
			FROM mail_state s LEFT JOIN mail_detail d ON d.user_key = s.user_key AND d.email_id = s.email_id
			WHERE s.user_key = ? AND s.is_del = 0 AND s.type = 0 ORDER BY s.email_id ASC`
	case "Sent":
		query = `SELECT s.email_id, s.account_id, s.type, s.is_del, s.unread, s.starred, s.create_time, d.detail_json
			FROM mail_state s LEFT JOIN mail_detail d ON d.user_key = s.user_key AND d.email_id = s.email_id
			WHERE s.user_key = ? AND s.is_del = 0 AND s.type = 1 ORDER BY s.email_id ASC`
	case "Trash":
		query = `SELECT s.email_id, s.account_id, s.type, s.is_del, s.unread, s.starred, s.create_time, d.detail_json
			FROM mail_state s LEFT JOIN mail_detail d ON d.user_key = s.user_key AND d.email_id = s.email_id
			WHERE s.user_key = ? AND s.is_del = 1 ORDER BY s.email_id ASC`
	default:
		return nil, fmt.Errorf("unknown folder: %s", folder)
	}

	rows, err := s.db.Query(query, userKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []CachedMessage
	for rows.Next() {
		var item CachedMessage
		var isDelInt, unreadInt, starredInt int
		var detailJSON sql.NullString
		if err := rows.Scan(&item.EmailID, &item.AccountID, &item.Type, &isDelInt, &unreadInt, &starredInt, &item.CreateAt, &detailJSON); err != nil {
			return nil, err
		}
		item.UserKey = userKey
		item.IsDel = isDelInt == 1
		item.Unread = unreadInt == 1
		item.Starred = starredInt == 1
		if detailJSON.Valid && detailJSON.String != "" {
			var detail client.MessageDetail
			if err := json.Unmarshal([]byte(detailJSON.String), &detail); err == nil {
				item.Detail = &detail
			}
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Store) GetRawMIME(userKey string, emailID int64) ([]byte, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var raw []byte
	err := s.db.QueryRow(`SELECT raw_mime FROM mail_detail WHERE user_key = ? AND email_id = ?`, userKey, emailID).Scan(&raw)
	if err == sql.ErrNoRows || len(raw) == 0 {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	_, _ = s.db.Exec(`UPDATE mail_detail SET last_access = ? WHERE user_key = ? AND email_id = ?`, time.Now().Unix(), userKey, emailID)
	return raw, true, nil
}

func (s *Store) PutRawMIME(userKey string, emailID int64, raw []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now().Unix()
	_, err := s.db.Exec(`
		UPDATE mail_detail SET raw_mime = ?, raw_size = ?, last_access = ?
		WHERE user_key = ? AND email_id = ?
	`, raw, len(raw), now, userKey, emailID)
	if err != nil {
		return err
	}
	s.evictLRU()
	return nil
}

func (s *Store) evictLRU() {
	if s.maxBytes <= 0 {
		return
	}
	var total int64
	if err := s.db.QueryRow(`SELECT COALESCE(SUM(raw_size), 0) FROM mail_detail`).Scan(&total); err != nil || total <= s.maxBytes {
		return
	}
	rows, err := s.db.Query(`SELECT user_key, email_id, raw_size FROM mail_detail WHERE raw_size > 0 ORDER BY last_access ASC`)
	if err != nil {
		return
	}
	defer rows.Close()

	type victim struct {
		userKey string
		emailID int64
		size    int64
	}
	var victims []victim
	for rows.Next() && total > s.maxBytes {
		var v victim
		if err := rows.Scan(&v.userKey, &v.emailID, &v.size); err != nil {
			break
		}
		victims = append(victims, v)
		total -= v.size
	}
	for _, v := range victims {
		_, _ = s.db.Exec(`UPDATE mail_detail SET raw_mime = NULL, raw_size = 0 WHERE user_key = ? AND email_id = ?`, v.userKey, v.emailID)
	}
}

func (s *Store) UpdateLocalFlags(userKey string, emailID int64, unread, starred *bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if unread != nil {
		if _, err := s.db.Exec(`UPDATE mail_state SET unread = ? WHERE user_key = ? AND email_id = ?`, boolInt(*unread), userKey, emailID); err != nil {
			return err
		}
	}
	if starred != nil {
		if _, err := s.db.Exec(`UPDATE mail_state SET starred = ? WHERE user_key = ? AND email_id = ?`, boolInt(*starred), userKey, emailID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) UpdateLocalDeleted(userKey string, emailID int64, isDel bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(`UPDATE mail_state SET is_del = ? WHERE user_key = ? AND email_id = ?`, boolInt(isDel), userKey, emailID)
	return err
}

func (s *Store) DeleteLocal(userKey string, emailID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = s.db.Exec(`DELETE FROM mail_detail WHERE user_key = ? AND email_id = ?`, userKey, emailID)
	_, err := s.db.Exec(`DELETE FROM mail_state WHERE user_key = ? AND email_id = ?`, userKey, emailID)
	return err
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
