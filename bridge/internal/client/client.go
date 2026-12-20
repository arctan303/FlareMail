package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var (
	ErrUnauthorized = errors.New("unauthorized")
	ErrForbidden    = errors.New("forbidden")
	ErrNotFound     = errors.New("not found")
)

type APIError struct {
	Status  int
	Code    int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("flaremail api error (http %d, code %d): %s", e.Status, e.Code, e.Message)
}

type envelope[T any] struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    T      `json:"data"`
}

type AccountInfo struct {
	ID            int64  `json:"id"`
	Email         string `json:"email"`
	Name          string `json:"name"`
	IsDefaultSend bool   `json:"isDefaultSend"`
	IsPrimary     bool   `json:"isPrimary"`
	DomainEnabled bool   `json:"domainEnabled"`
	UnreadCount   int    `json:"unreadCount"`
}

type Overview struct {
	UserID               int64         `json:"userId"`
	Email                string        `json:"email"`
	SendCount            int           `json:"sendCount"`
	SendLimit            int           `json:"sendLimit"`
	DefaultSendAccountID *int64        `json:"defaultSendAccountId"`
	Accounts             []AccountInfo `json:"accounts"`
}

type EmailState struct {
	ID         int64  `json:"id"`
	AccountID  int64  `json:"accountId"`
	Type       int    `json:"type"` // 0 = RECEIVE (INBOX), 1 = SEND (Sent)
	IsDel      bool   `json:"isDel"`
	Unread     bool   `json:"unread"`
	Starred    bool   `json:"starred"`
	DeletedAt  string `json:"deletedAt"`
	CreateTime string `json:"createTime"`
	HasRaw     bool   `json:"hasRaw"`
	RawSize    int64  `json:"rawSize"`
}

type SyncResponse struct {
	Mode        string       `json:"mode"`
	States      []EmailState `json:"states"`
	DeletedIDs  []int64      `json:"deletedIds"`
	HasMore     bool         `json:"hasMore"`
	NextAfterID int64        `json:"nextAfterId"`
	SyncSeq     int64        `json:"syncSeq"`
}

type SyncResult struct {
	Mode       string // "full" or "delta"
	States     []EmailState
	DeletedIDs []int64
	SyncSeq    int64
}

type AttachmentMeta struct {
	AttID       int64  `json:"attId"`
	Key         string `json:"key"`
	Filename    string `json:"filename"`
	MimeType    string `json:"mimeType"`
	Size        int64  `json:"size"`
	Type        int    `json:"type"` // 0 = ATT, 1 = EMBED
	Disposition string `json:"disposition"`
	ContentID   string `json:"contentId"`
}

type MessageDetail struct {
	ID          int64            `json:"id"`
	AccountID   int64            `json:"accountId"`
	Mailbox     string           `json:"mailbox"`
	SendEmail   string           `json:"sendEmail"`
	FromName    string           `json:"fromName"`
	ToEmail     string           `json:"toEmail"`
	ToName      string           `json:"toName"`
	Recipient   string           `json:"recipient"`
	CC          string           `json:"cc"`
	BCC         string           `json:"bcc"`
	ReplyTo     string           `json:"replyTo"`
	Subject     string           `json:"subject"`
	Text        string           `json:"text"`
	HTML        string           `json:"html"`
	InReplyTo   string           `json:"inReplyTo"`
	References  string           `json:"references"`
	MessageID   string           `json:"messageId"`
	RawHeaders  string           `json:"rawHeaders"`
	Type        int              `json:"type"`
	Status      int              `json:"status"`
	Unread      bool             `json:"unread"`
	Starred     bool             `json:"starred"`
	IsDel       bool             `json:"isDel"`
	DeletedAt   string           `json:"deletedAt"`
	CreateTime  string           `json:"createTime"`
	HasRaw      bool             `json:"hasRaw"`
	RawSize     int64            `json:"rawSize"`
	Attachments []AttachmentMeta `json:"attachments"`
}

type BatchMessagesResponse struct {
	Messages []MessageDetail `json:"messages"`
}

type SendAttachment struct {
	Filename    string `json:"filename"`
	Content     string `json:"content"` // base64
	Type        string `json:"type"`
	ContentID   string `json:"contentId,omitempty"`
	Disposition string `json:"disposition,omitempty"`
}

type SendRequest struct {
	From            string           `json:"from,omitempty"`
	FromName        string           `json:"fromName,omitempty"`
	AccountID       *int64           `json:"accountId,omitempty"`
	To              []string         `json:"to"`
	CC              []string         `json:"cc,omitempty"`
	BCC             []string         `json:"bcc,omitempty"`
	Subject         string           `json:"subject"`
	Text            string           `json:"text,omitempty"`
	HTML            string           `json:"html,omitempty"`
	InReplyTo       string           `json:"inReplyTo,omitempty"`
	References      string           `json:"references,omitempty"`
	AutoFollowReply *bool            `json:"autoFollowReply,omitempty"`
	Attachments     []SendAttachment `json:"attachments,omitempty"`
	RequestID       string           `json:"requestId,omitempty"`
}

type SendResponse struct {
	ID        int64  `json:"id"`
	Status    int    `json:"status"`
	From      string `json:"from"`
	AccountID int64  `json:"accountId"`
	MessageID string `json:"messageId"`
	RequestID string `json:"requestId"`
	Warning   string `json:"warning"`
}

type Client struct {
	baseURL      string
	bridgeSecret string
	httpClient   *http.Client
}

func New(baseURL, bridgeSecret string) *Client {
	return &Client{
		baseURL:      strings.TrimRight(baseURL, "/"),
		bridgeSecret: bridgeSecret,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

func (c *Client) doJSON(ctx context.Context, method, path, token string, reqBody any, out any) error {
	var bodyBytes []byte
	if reqBody != nil {
		var err error
		bodyBytes, err = json.Marshal(reqBody)
		if err != nil {
			return err
		}
	}

	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		var reader io.Reader
		if bodyBytes != nil {
			reader = bytes.NewReader(bodyBytes)
		}
		req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Bridge-Secret", c.bridgeSecret)
		req.Header.Set("Accept", "application/json")
		if bodyBytes != nil {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := c.httpClient.Do(req)
		if err != nil {
			lastErr = err
			if attempt < 2 {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(time.Duration(attempt+1) * 400 * time.Millisecond):
				}
				continue
			}
			return err
		}

		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
		resp.Body.Close()
		if readErr != nil {
			return readErr
		}

		if resp.StatusCode == http.StatusTooManyRequests && attempt < 2 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(attempt+1) * time.Second):
			}
			continue
		}

		if resp.StatusCode == http.StatusUnauthorized {
			return ErrUnauthorized
		}
		if resp.StatusCode == http.StatusForbidden {
			return ErrForbidden
		}
		if resp.StatusCode == http.StatusNotFound {
			return ErrNotFound
		}

		var env envelope[json.RawMessage]
		if err := json.Unmarshal(raw, &env); err != nil {
			if resp.StatusCode >= 400 {
				return &APIError{Status: resp.StatusCode, Message: strings.TrimSpace(string(raw))}
			}
			return err
		}
		if resp.StatusCode >= 400 || (env.Code != 0 && env.Code != 200) {
			return &APIError{Status: resp.StatusCode, Code: env.Code, Message: env.Message}
		}
		if out != nil && len(env.Data) > 0 && string(env.Data) != "null" {
			if err := json.Unmarshal(env.Data, out); err != nil {
				return err
			}
		}
		return nil
	}
	return lastErr
}

func (c *Client) Overview(ctx context.Context, token string) (*Overview, error) {
	var out Overview
	if err := c.doJSON(ctx, http.MethodGet, "/api/bridge/overview", token, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) SyncStates(ctx context.Context, token string, accountID *int64, sinceSeq int64) (*SyncResult, error) {
	if sinceSeq > 0 {
		var allStates []EmailState
		deletedSet := map[int64]struct{}{}
		curSeq := sinceSeq
		for {
			q := url.Values{}
			q.Set("sinceSeq", strconv.FormatInt(curSeq, 10))
			q.Set("limit", "500")
			if accountID != nil && *accountID > 0 {
				q.Set("accountId", strconv.FormatInt(*accountID, 10))
			}
			var page SyncResponse
			if err := c.doJSON(ctx, http.MethodGet, "/api/bridge/sync?"+q.Encode(), token, nil, &page); err != nil {
				return nil, err
			}
			if page.Mode != "delta" {
				// Server fell back to full mode (e.g., pre-1202 DB); run full sync from 0.
				return c.syncFull(ctx, token, accountID)
			}
			allStates = append(allStates, page.States...)
			for _, id := range page.DeletedIDs {
				deletedSet[id] = struct{}{}
			}
			if page.SyncSeq <= curSeq {
				break
			}
			curSeq = page.SyncSeq
			if !page.HasMore {
				break
			}
		}
		deletedIDs := make([]int64, 0, len(deletedSet))
		for id := range deletedSet {
			deletedIDs = append(deletedIDs, id)
		}
		return &SyncResult{
			Mode:       "delta",
			States:     allStates,
			DeletedIDs: deletedIDs,
			SyncSeq:    curSeq,
		}, nil
	}
	return c.syncFull(ctx, token, accountID)
}

func (c *Client) syncFull(ctx context.Context, token string, accountID *int64) (*SyncResult, error) {
	var all []EmailState
	var afterID int64
	var firstSyncSeq int64
	firstPage := true
	for {
		q := url.Values{}
		q.Set("afterId", strconv.FormatInt(afterID, 10))
		q.Set("limit", "500")
		if accountID != nil && *accountID > 0 {
			q.Set("accountId", strconv.FormatInt(*accountID, 10))
		}
		var page SyncResponse
		if err := c.doJSON(ctx, http.MethodGet, "/api/bridge/sync?"+q.Encode(), token, nil, &page); err != nil {
			return nil, err
		}
		if firstPage {
			firstSyncSeq = page.SyncSeq
			firstPage = false
		}
		all = append(all, page.States...)
		if !page.HasMore || len(page.States) == 0 {
			break
		}
		afterID = page.NextAfterID
	}
	return &SyncResult{
		Mode:    "full",
		States:  all,
		SyncSeq: firstSyncSeq,
	}, nil
}

func (c *Client) SyncAllStates(ctx context.Context, token string, accountID *int64) ([]EmailState, error) {
	res, err := c.syncFull(ctx, token, accountID)
	if err != nil {
		return nil, err
	}
	return res.States, nil
}

func (c *Client) DownloadRawEmail(ctx context.Context, token string, emailID int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/api/bridge/emails/%d/raw", c.baseURL, emailID), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Bridge-Secret", c.bridgeSecret)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, ErrUnauthorized
	}
	if resp.StatusCode == http.StatusForbidden {
		return nil, ErrForbidden
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("raw email download failed: http %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
}

func (c *Client) GetMessagesBatch(ctx context.Context, token string, ids []int64) ([]MessageDetail, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var all []MessageDetail
	for i := 0; i < len(ids); i += 25 {
		end := i + 25
		if end > len(ids) {
			end = len(ids)
		}
		var resp BatchMessagesResponse
		if err := c.doJSON(ctx, http.MethodPost, "/api/bridge/messages/batch", token, map[string]any{"ids": ids[i:end]}, &resp); err != nil {
			return nil, err
		}
		all = append(all, resp.Messages...)
	}
	return all, nil
}

func (c *Client) DownloadAttachment(ctx context.Context, token, key string) ([]byte, error) {
	escaped := url.PathEscape(key)
	// Preserve slashes in key path segments ("attachments/...")
	escaped = strings.ReplaceAll(escaped, "%2F", "/")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/api/bridge/attachments/"+escaped, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Bridge-Secret", c.bridgeSecret)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, ErrUnauthorized
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("attachment download failed: http %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 25*1024*1024))
}

func (c *Client) UpdateFlags(ctx context.Context, token string, emailID int64, unread, starred *bool) error {
	body := map[string]any{}
	if unread != nil {
		body["unread"] = *unread
	}
	if starred != nil {
		body["starred"] = *starred
	}
	if len(body) == 0 {
		return nil
	}
	return c.doJSON(ctx, http.MethodPut, fmt.Sprintf("/api/bridge/emails/%d/flags", emailID), token, body, nil)
}

func (c *Client) TrashEmail(ctx context.Context, token string, emailID int64) error {
	return c.doJSON(ctx, http.MethodPost, fmt.Sprintf("/api/bridge/emails/%d/trash", emailID), token, nil, nil)
}

func (c *Client) RestoreEmail(ctx context.Context, token string, emailID int64) error {
	return c.doJSON(ctx, http.MethodPost, fmt.Sprintf("/api/bridge/emails/%d/restore", emailID), token, nil, nil)
}

func (c *Client) PurgeEmail(ctx context.Context, token string, emailID int64) error {
	return c.doJSON(ctx, http.MethodDelete, fmt.Sprintf("/api/bridge/emails/%d", emailID), token, nil, nil)
}

func (c *Client) SendEmail(ctx context.Context, token string, req *SendRequest) (*SendResponse, error) {
	var out SendResponse
	if err := c.doJSON(ctx, http.MethodPost, "/api/bridge/emails/send", token, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
