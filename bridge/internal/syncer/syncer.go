package syncer

import (
	"context"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/cache"
	"github.com/arctan303/flaremail/bridge/internal/client"
)

type Listener func(userKey string)

type activeUser struct {
	userKey     string
	userID      int64
	accountID   *int64
	lastSyncAt  time.Time
	refCount    int
	tokens      map[int]string
	listeners   map[int]Listener
	nextRegID   int
	syncRunning bool
	syncPending bool
}

func (u *activeUser) anyToken() string {
	for _, tok := range u.tokens {
		if tok != "" {
			return tok
		}
	}
	return ""
}

type authFailureState struct {
	count      int
	windowEnd  time.Time
	blockedTil time.Time
}

type Coordinator struct {
	api          *client.Client
	store        *cache.Store
	pollInterval time.Duration

	mu           sync.Mutex
	users        map[string]*activeUser // userKey -> activeUser
	authFailures map[string]*authFailureState
	stop         chan struct{}
}

func New(api *client.Client, store *cache.Store, pollInterval time.Duration) *Coordinator {
	if pollInterval <= 0 {
		pollInterval = 5 * time.Minute
	}
	return &Coordinator{
		api:          api,
		store:        store,
		pollInterval: pollInterval,
		users:        make(map[string]*activeUser),
		authFailures: make(map[string]*authFailureState),
		stop:         make(chan struct{}),
	}
}

func UserKey(primaryEmail string, accountID *int64) string {
	if accountID != nil && *accountID > 0 {
		return fmt.Sprintf("%s#acc:%d", primaryEmail, *accountID)
	}
	return primaryEmail
}

// AllowAuth returns false if the username is temporarily throttled after repeated failures.
func (c *Coordinator) AllowAuth(username string) bool {
	key := strings.ToLower(strings.TrimSpace(username))
	if key == "" {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	st, ok := c.authFailures[key]
	if !ok {
		return true
	}
	if time.Now().Before(st.blockedTil) {
		return false
	}
	if time.Now().After(st.windowEnd) {
		delete(c.authFailures, key)
	}
	return true
}

func (c *Coordinator) RecordAuthFailure(username string) {
	key := strings.ToLower(strings.TrimSpace(username))
	if key == "" {
		return
	}
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	st, ok := c.authFailures[key]
	if !ok || now.After(st.windowEnd) {
		st = &authFailureState{count: 0, windowEnd: now.Add(time.Minute)}
		c.authFailures[key] = st
	}
	st.count++
	if st.count >= 5 {
		st.blockedTil = now.Add(time.Minute)
	}
}

func (c *Coordinator) ClearAuthFailures(username string) {
	key := strings.ToLower(strings.TrimSpace(username))
	c.mu.Lock()
	delete(c.authFailures, key)
	c.mu.Unlock()
}

func (c *Coordinator) Start() {
	go func() {
		ticker := time.NewTicker(c.pollInterval)
		defer ticker.Stop()
		for {
			select {
			case <-c.stop:
				return
			case <-ticker.C:
				c.SyncAllActive(context.Background())
			}
		}
	}()
}

func (c *Coordinator) Stop() {
	close(c.stop)
}

func (c *Coordinator) Register(userKey string, userID int64, token string, accountID *int64, fn Listener) func() {
	c.mu.Lock()
	u, ok := c.users[userKey]
	if !ok {
		u = &activeUser{
			userKey:   userKey,
			userID:    userID,
			accountID: accountID,
			tokens:    make(map[int]string),
			listeners: make(map[int]Listener),
		}
		c.users[userKey] = u
	} else if userID > 0 {
		u.userID = userID
	}
	u.refCount++
	u.nextRegID++
	regID := u.nextRegID
	u.tokens[regID] = token
	if fn != nil {
		u.listeners[regID] = fn
	}
	c.mu.Unlock()

	return func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if cur, exists := c.users[userKey]; exists {
			delete(cur.tokens, regID)
			delete(cur.listeners, regID)
			cur.refCount--
			if cur.refCount <= 0 {
				// Drop all in-memory tokens immediately when no active client remains.
				delete(c.users, userKey)
			}
		}
	}
}

// SyncNow forces an immediate sync for userKey (with optional minGap throttle).
// If a sync is already running for userKey, minGap == 0 coalesces one follow-up
// pass so notifications arriving mid-sync are never dropped.
func (c *Coordinator) SyncNow(ctx context.Context, userKey, token string, accountID *int64, minGap time.Duration) error {
	c.mu.Lock()
	u, ok := c.users[userKey]
	if ok {
		if u.syncRunning {
			if minGap == 0 {
				u.syncPending = true
			}
			c.mu.Unlock()
			return nil
		}
		if minGap > 0 && time.Since(u.lastSyncAt) < minGap {
			c.mu.Unlock()
			return nil
		}
		u.syncRunning = true
		u.syncPending = false
		if token == "" {
			token = u.anyToken()
		}
		if accountID == nil {
			accountID = u.accountID
		}
	}
	c.mu.Unlock()

	if token == "" {
		c.mu.Lock()
		if cur, exists := c.users[userKey]; exists {
			cur.syncRunning = false
			cur.syncPending = false
		}
		c.mu.Unlock()
		return nil
	}

	var runErr error
	for {
		runErr = c.syncOnce(ctx, userKey, token, accountID)

		c.mu.Lock()
		cur, exists := c.users[userKey]
		if !exists {
			c.mu.Unlock()
			return runErr
		}
		cur.lastSyncAt = time.Now()
		if cur.syncPending && runErr == nil && ctx.Err() == nil {
			cur.syncPending = false
			if t := cur.anyToken(); t != "" {
				token = t
			}
			c.mu.Unlock()
			continue
		}
		cur.syncRunning = false
		cur.syncPending = false
		c.mu.Unlock()
		return runErr
	}
}

func (c *Coordinator) syncOnce(ctx context.Context, userKey, token string, accountID *int64) error {
	sinceSeq := c.store.GetSyncSeq(userKey)
	res, err := c.api.SyncStates(ctx, token, accountID, sinceSeq)
	if err != nil {
		return err
	}
	var changed bool
	var missingIDs []int64
	if res.Mode == "delta" {
		changed, missingIDs, err = c.store.ApplyDelta(userKey, res.States, res.DeletedIDs, res.SyncSeq)
	} else {
		changed, missingIDs, err = c.store.ReplaceStates(userKey, res.States)
		if err == nil && res.SyncSeq > 0 {
			_ = c.store.SetSyncSeq(userKey, res.SyncSeq)
		}
	}
	if err != nil {
		return err
	}
	// Persist missing details progressively in newest-first batches of 25 so partial
	// progress is never lost on large initial syncs.
	for i := 0; i < len(missingIDs); i += 25 {
		end := i + 25
		if end > len(missingIDs) {
			end = len(missingIDs)
		}
		details, err := c.api.GetMessagesBatch(ctx, token, missingIDs[i:end])
		if err != nil {
			if changed {
				c.notifyListeners(userKey)
			}
			return err
		}
		if err := c.store.PutDetails(userKey, details); err != nil {
			return err
		}
		changed = true
	}

	if changed || res.Mode == "full" {
		log.Printf("[sync] mode=%s states=%d deleted=%d missing=%d seq=%d", res.Mode, len(res.States), len(res.DeletedIDs), len(missingIDs), res.SyncSeq)
	}
	if changed {
		c.notifyListeners(userKey)
	}
	return nil
}

// SyncStatesFast fetches only the lightweight state snapshot so Login/Select
// completes immediately, then kicks off background newest-first detail backfill.
func (c *Coordinator) SyncStatesFast(ctx context.Context, userKey, token string, accountID *int64) error {
	sinceSeq := c.store.GetSyncSeq(userKey)
	res, err := c.api.SyncStates(ctx, token, accountID, sinceSeq)
	if err != nil {
		return err
	}
	var missingIDs []int64
	if res.Mode == "delta" {
		_, missingIDs, err = c.store.ApplyDelta(userKey, res.States, res.DeletedIDs, res.SyncSeq)
	} else {
		_, missingIDs, err = c.store.ReplaceStates(userKey, res.States)
		if err == nil && res.SyncSeq > 0 {
			_ = c.store.SetSyncSeq(userKey, res.SyncSeq)
		}
	}
	if err != nil {
		return err
	}
	if len(missingIDs) > 0 {
		var accCopy *int64
		if accountID != nil {
			v := *accountID
			accCopy = &v
		}
		go func() {
			bgCtx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer cancel()
			_ = c.SyncNow(bgCtx, userKey, token, accCopy, 0)
		}()
	}
	return nil
}

func (c *Coordinator) NotifyUser(userID int64) {
	if userID <= 0 {
		go c.SyncAllActive(context.Background())
		return
	}
	go func() {
		c.mu.Lock()
		type target struct {
			key       string
			token     string
			accountID *int64
		}
		var targets []target
		for _, u := range c.users {
			if u.userID == userID {
				targets = append(targets, target{key: u.userKey, token: u.anyToken(), accountID: u.accountID})
			}
		}
		c.mu.Unlock()

		ctx := context.Background()
		for _, t := range targets {
			if err := c.SyncNow(ctx, t.key, t.token, t.accountID, 0); err != nil {
				log.Printf("[syncer] notify sync failed for %s: %v", t.key, err)
			}
		}
	}()
}

func (c *Coordinator) SyncAllActive(ctx context.Context) {
	c.mu.Lock()
	snapshot := make([]struct {
		key       string
		token     string
		accountID *int64
	}, 0, len(c.users))
	for _, u := range c.users {
		snapshot = append(snapshot, struct {
			key       string
			token     string
			accountID *int64
		}{key: u.userKey, token: u.anyToken(), accountID: u.accountID})
	}
	c.mu.Unlock()

	for _, item := range snapshot {
		if err := c.SyncNow(ctx, item.key, item.token, item.accountID, 0); err != nil {
			log.Printf("[syncer] sync failed for %s: %v", item.key, err)
		}
	}
}

func (c *Coordinator) notifyListeners(userKey string) {
	c.mu.Lock()
	u, ok := c.users[userKey]
	if !ok {
		c.mu.Unlock()
		return
	}
	fns := make([]Listener, 0, len(u.listeners))
	for _, fn := range u.listeners {
		fns = append(fns, fn)
	}
	c.mu.Unlock()

	for _, fn := range fns {
		fn(userKey)
	}
}
