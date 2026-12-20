package mimeutil

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime"
	"mime/multipart"
	"net/mail"
	"net/textproto"
	"regexp"
	"strings"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/client"
)

type addrEntry struct {
	Address string `json:"address"`
	Name    string `json:"name"`
}

type AttachmentData struct {
	Meta client.AttachmentMeta
	Data []byte
}

func formatAddr(name, addr string) string {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return ""
	}
	a := mail.Address{Name: strings.TrimSpace(name), Address: addr}
	return a.String()
}

func formatAddrList(rawJSON string, fallbackEmail, fallbackName string) string {
	var list []addrEntry
	if strings.TrimSpace(rawJSON) != "" {
		_ = json.Unmarshal([]byte(rawJSON), &list)
	}
	var formatted []string
	for _, entry := range list {
		if s := formatAddr(entry.Name, entry.Address); s != "" {
			formatted = append(formatted, s)
		}
	}
	if len(formatted) == 0 && strings.TrimSpace(fallbackEmail) != "" {
		if s := formatAddr(fallbackName, fallbackEmail); s != "" {
			formatted = append(formatted, s)
		}
	}
	return strings.Join(formatted, ", ")
}

func ParseTime(raw string) time.Time {
	raw = strings.TrimSpace(raw)
	for _, layout := range []string{
		time.RFC3339,
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05Z",
		time.RFC1123Z,
		time.RFC1123,
	} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC()
		}
	}
	return time.Now().UTC()
}

func sanitizeHeaderValue(v string) string {
	v = strings.ReplaceAll(v, "\r", " ")
	v = strings.ReplaceAll(v, "\n", " ")
	return strings.TrimSpace(v)
}

func normalizedCID(meta client.AttachmentMeta) string {
	cid := strings.Trim(strings.TrimSpace(meta.ContentID), "<>")
	if cid == "" {
		cid = fmt.Sprintf("att-%d@flaremail.local", meta.AttID)
	}
	return cid
}

func isInlineAttachment(meta client.AttachmentMeta) bool {
	if meta.Type == 1 || strings.TrimSpace(meta.ContentID) != "" {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(meta.Disposition), "inline")
}

var remoteImgSrcRe = regexp.MustCompile(`(?i)\bdata-remote-src=("https?://[^"]*"|'https?://[^']*')`)

// restoreInlineCIDs converts FlareMail's stored `{{domain}}<key>` (and relative
// `/api/attachment/<key>` or `/attachment/<key>`) image references back into
// standard `cid:<content-id>` URLs, and restores `data-remote-src` back to
// standard `src` so native IMAP clients can render remote images per their own
// privacy settings.
func restoreInlineCIDs(html string, inlineAtts []AttachmentData) string {
	if html == "" {
		return html
	}
	out := remoteImgSrcRe.ReplaceAllString(html, `src=$1`)
	if len(inlineAtts) == 0 {
		return out
	}
	for _, att := range inlineAtts {
		key := strings.TrimSpace(att.Meta.Key)
		if key == "" {
			continue
		}
		cidURL := "cid:" + normalizedCID(att.Meta)
		out = strings.ReplaceAll(out, "{{domain}}"+key, cidURL)
		out = strings.ReplaceAll(out, "/api/attachment/"+key, cidURL)
		out = strings.ReplaceAll(out, "/attachment/"+key, cidURL)
	}
	return out
}

func writeAttachmentPart(mw *multipart.Writer, att AttachmentData, forceInline bool) error {
	mimeType := strings.TrimSpace(att.Meta.MimeType)
	if baseType, _, err := mime.ParseMediaType(mimeType); err == nil && baseType != "" {
		mimeType = baseType
	} else if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	filename := att.Meta.Filename
	if filename == "" {
		filename = "attachment"
	}
	disp := strings.TrimSpace(att.Meta.Disposition)
	if forceInline {
		disp = "inline"
	} else if disp == "" {
		disp = "attachment"
	}
	h := textproto.MIMEHeader{}
	if ct := mime.FormatMediaType(mimeType, map[string]string{"name": filename}); ct != "" {
		h.Set("Content-Type", ct)
	} else {
		h.Set("Content-Type", "application/octet-stream")
	}
	if cd := mime.FormatMediaType(disp, map[string]string{"filename": filename}); cd != "" {
		h.Set("Content-Disposition", cd)
	} else {
		h.Set("Content-Disposition", disp)
	}
	h.Set("Content-Transfer-Encoding", "base64")
	if forceInline || strings.TrimSpace(att.Meta.ContentID) != "" {
		h.Set("Content-ID", "<"+normalizedCID(att.Meta)+">")
	}
	part, err := mw.CreatePart(h)
	if err != nil {
		return err
	}
	var b64 bytes.Buffer
	writeBase64Lines(&b64, att.Data)
	_, err = part.Write(b64.Bytes())
	return err
}

func buildAlternativeBytes(textBody, htmlBody string) (string, []byte, error) {
	var altBuf bytes.Buffer
	alt := multipart.NewWriter(&altBuf)
	if err := writeTextPart(alt, "text/plain; charset=utf-8", textBody); err != nil {
		return "", nil, err
	}
	if err := writeTextPart(alt, "text/html; charset=utf-8", htmlBody); err != nil {
		return "", nil, err
	}
	if err := alt.Close(); err != nil {
		return "", nil, err
	}
	return alt.Boundary(), altBuf.Bytes(), nil
}

func buildRelatedBytes(textBody, htmlBody string, hasText bool, inlineAtts []AttachmentData) (string, []byte, error) {
	var relBuf bytes.Buffer
	rel := multipart.NewWriter(&relBuf)
	if hasText {
		altBoundary, altBytes, err := buildAlternativeBytes(textBody, htmlBody)
		if err != nil {
			return "", nil, err
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", altBoundary))
		part, err := rel.CreatePart(h)
		if err != nil {
			return "", nil, err
		}
		if _, err := part.Write(altBytes); err != nil {
			return "", nil, err
		}
	} else {
		if err := writeTextPart(rel, "text/html; charset=utf-8", htmlBody); err != nil {
			return "", nil, err
		}
	}
	for _, att := range inlineAtts {
		if err := writeAttachmentPart(rel, att, true); err != nil {
			return "", nil, err
		}
	}
	if err := rel.Close(); err != nil {
		return "", nil, err
	}
	return rel.Boundary(), relBuf.Bytes(), nil
}

// Synthesize builds a standards-compliant RFC 5322 MIME message from FlareMail's
// stored MessageDetail and optional downloaded attachments, restoring inline
// `cid:` images inside `multipart/related` and file attachments in `multipart/mixed`.
func Synthesize(msg *client.MessageDetail, attachments []AttachmentData) ([]byte, error) {
	var buf bytes.Buffer

	fromStr := formatAddr(msg.FromName, msg.SendEmail)
	toStr := formatAddrList(msg.Recipient, msg.ToEmail, msg.ToName)
	ccStr := formatAddrList(msg.CC, "", "")
	replyToStr := formatAddrList(msg.ReplyTo, "", "")
	dateStr := ParseTime(msg.CreateTime).Format(time.RFC1123Z)

	writeHeader := func(k, v string) {
		v = sanitizeHeaderValue(v)
		if v == "" {
			return
		}
		fmt.Fprintf(&buf, "%s: %s\r\n", k, v)
	}

	writeHeader("From", fromStr)
	writeHeader("To", toStr)
	if ccStr != "" {
		writeHeader("Cc", ccStr)
	}
	if replyToStr != "" {
		writeHeader("Reply-To", replyToStr)
	}
	writeHeader("Date", dateStr)
	if msg.Subject != "" {
		writeHeader("Subject", mime.QEncoding.Encode("utf-8", msg.Subject))
	} else {
		writeHeader("Subject", "")
	}
	if msg.MessageID != "" {
		writeHeader("Message-ID", msg.MessageID)
	} else {
		writeHeader("Message-ID", fmt.Sprintf("<flaremail-%d@flaremail.local>", msg.ID))
	}
	if msg.InReplyTo != "" {
		writeHeader("In-Reply-To", msg.InReplyTo)
	}
	if msg.References != "" {
		writeHeader("References", msg.References)
	}
	writeHeader("MIME-Version", "1.0")

	var inlineAtts []AttachmentData
	var regularAtts []AttachmentData
	for _, att := range attachments {
		if isInlineAttachment(att.Meta) {
			inlineAtts = append(inlineAtts, att)
		} else {
			regularAtts = append(regularAtts, att)
		}
	}

	htmlBody := restoreInlineCIDs(msg.HTML, inlineAtts)
	hasText := strings.TrimSpace(msg.Text) != ""
	hasHTML := strings.TrimSpace(htmlBody) != ""
	hasInline := len(inlineAtts) > 0 && hasHTML
	if len(inlineAtts) > 0 && !hasHTML {
		// No HTML body to reference CIDs; treat inline items as regular attachments.
		regularAtts = append(inlineAtts, regularAtts...)
		inlineAtts = nil
	}
	hasRegular := len(regularAtts) > 0

	// Case 1: Plain body only (no inline, no regular attachments)
	if !hasInline && !hasRegular {
		if hasText && !hasHTML {
			writeHeader("Content-Type", "text/plain; charset=utf-8")
			writeHeader("Content-Transfer-Encoding", "base64")
			buf.WriteString("\r\n")
			writeBase64Lines(&buf, []byte(msg.Text))
			return buf.Bytes(), nil
		}
		if hasHTML && !hasText {
			writeHeader("Content-Type", "text/html; charset=utf-8")
			writeHeader("Content-Transfer-Encoding", "base64")
			buf.WriteString("\r\n")
			writeBase64Lines(&buf, []byte(htmlBody))
			return buf.Bytes(), nil
		}
		altBoundary, altBytes, err := buildAlternativeBytes(msg.Text, htmlBody)
		if err != nil {
			return nil, err
		}
		writeHeader("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", altBoundary))
		buf.WriteString("\r\n")
		buf.Write(altBytes)
		return buf.Bytes(), nil
	}

	// Case 2: Inline CID images without regular file attachments -> multipart/related
	if hasInline && !hasRegular {
		relBoundary, relBytes, err := buildRelatedBytes(msg.Text, htmlBody, hasText, inlineAtts)
		if err != nil {
			return nil, err
		}
		writeHeader("Content-Type", fmt.Sprintf("multipart/related; boundary=%q", relBoundary))
		buf.WriteString("\r\n")
		buf.Write(relBytes)
		return buf.Bytes(), nil
	}

	// Case 3: Regular file attachments (with optional multipart/related inside) -> multipart/mixed
	mixed := multipart.NewWriter(&buf)
	writeHeader("Content-Type", fmt.Sprintf("multipart/mixed; boundary=%q", mixed.Boundary()))
	buf.WriteString("\r\n")

	if hasInline {
		relBoundary, relBytes, err := buildRelatedBytes(msg.Text, htmlBody, hasText, inlineAtts)
		if err != nil {
			return nil, err
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Type", fmt.Sprintf("multipart/related; boundary=%q", relBoundary))
		part, err := mixed.CreatePart(h)
		if err != nil {
			return nil, err
		}
		if _, err := part.Write(relBytes); err != nil {
			return nil, err
		}
	} else if hasText && hasHTML {
		altBoundary, altBytes, err := buildAlternativeBytes(msg.Text, htmlBody)
		if err != nil {
			return nil, err
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", altBoundary))
		part, err := mixed.CreatePart(h)
		if err != nil {
			return nil, err
		}
		if _, err := part.Write(altBytes); err != nil {
			return nil, err
		}
	} else if hasHTML {
		if err := writeTextPart(mixed, "text/html; charset=utf-8", htmlBody); err != nil {
			return nil, err
		}
	} else {
		if err := writeTextPart(mixed, "text/plain; charset=utf-8", msg.Text); err != nil {
			return nil, err
		}
	}

	for _, att := range regularAtts {
		if err := writeAttachmentPart(mixed, att, false); err != nil {
			return nil, err
		}
	}

	if err := mixed.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// SynthesizeSkeleton builds a structurally identical MIME message using 0-byte
// attachment placeholders so IMAP ENVELOPE / HEADER / BODYSTRUCTURE queries
// never have to download attachment blobs from R2.
func SynthesizeSkeleton(msg *client.MessageDetail) ([]byte, error) {
	var placeholders []AttachmentData
	if len(msg.Attachments) > 0 {
		placeholders = make([]AttachmentData, len(msg.Attachments))
		for i, meta := range msg.Attachments {
			placeholders[i] = AttachmentData{Meta: meta, Data: nil}
		}
	}
	return Synthesize(msg, placeholders)
}

// EstimateRFC822Size estimates the full RFC 5322 size from a skeleton message
// plus the base64-encoded sizes of all attachments, without downloading blobs.
func EstimateRFC822Size(msg *client.MessageDetail, skeletonLen int) int64 {
	if msg != nil && msg.RawSize > 0 {
		return msg.RawSize
	}
	total := int64(skeletonLen)
	if msg != nil {
		for _, att := range msg.Attachments {
			if att.Size > 0 {
				// Base64 expands 3 bytes -> 4 bytes plus ~2 bytes CRLF per 76 chars
				b64Len := ((att.Size + 2) / 3) * 4
				lines := (b64Len + 75) / 76
				total += b64Len + lines*2
			}
		}
	}
	return total
}

func writeTextPart(mw *multipart.Writer, contentType, body string) error {
	h := textproto.MIMEHeader{}
	h.Set("Content-Type", contentType)
	h.Set("Content-Transfer-Encoding", "base64")
	part, err := mw.CreatePart(h)
	if err != nil {
		return err
	}
	var b64 bytes.Buffer
	writeBase64Lines(&b64, []byte(body))
	_, err = part.Write(b64.Bytes())
	return err
}

func writeBase64Lines(dst *bytes.Buffer, data []byte) {
	encoded := base64.StdEncoding.EncodeToString(data)
	for len(encoded) > 76 {
		dst.WriteString(encoded[:76])
		dst.WriteString("\r\n")
		encoded = encoded[76:]
	}
	if len(encoded) > 0 {
		dst.WriteString(encoded)
		dst.WriteString("\r\n")
	}
}
