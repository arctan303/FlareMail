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

// Synthesize builds a standards-compliant RFC 5322 MIME message from FlareMail's
// stored MessageDetail and optional downloaded attachments.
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

	hasText := strings.TrimSpace(msg.Text) != ""
	hasHTML := strings.TrimSpace(msg.HTML) != ""
	hasAtts := len(attachments) > 0

	if !hasAtts && hasText && !hasHTML {
		writeHeader("Content-Type", "text/plain; charset=utf-8")
		writeHeader("Content-Transfer-Encoding", "base64")
		buf.WriteString("\r\n")
		writeBase64Lines(&buf, []byte(msg.Text))
		return buf.Bytes(), nil
	}

	if !hasAtts && hasHTML && !hasText {
		writeHeader("Content-Type", "text/html; charset=utf-8")
		writeHeader("Content-Transfer-Encoding", "base64")
		buf.WriteString("\r\n")
		writeBase64Lines(&buf, []byte(msg.HTML))
		return buf.Bytes(), nil
	}

	if !hasAtts {
		// multipart/alternative (text + html, or empty text)
		mw := multipart.NewWriter(&buf)
		writeHeader("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", mw.Boundary()))
		buf.WriteString("\r\n")
		if err := writeTextPart(mw, "text/plain; charset=utf-8", msg.Text); err != nil {
			return nil, err
		}
		if hasHTML {
			if err := writeTextPart(mw, "text/html; charset=utf-8", msg.HTML); err != nil {
				return nil, err
			}
		}
		if err := mw.Close(); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	}

	// multipart/mixed with body + attachments
	mixed := multipart.NewWriter(&buf)
	writeHeader("Content-Type", fmt.Sprintf("multipart/mixed; boundary=%q", mixed.Boundary()))
	buf.WriteString("\r\n")

	if hasText && hasHTML {
		var altBuf bytes.Buffer
		alt := multipart.NewWriter(&altBuf)
		if err := writeTextPart(alt, "text/plain; charset=utf-8", msg.Text); err != nil {
			return nil, err
		}
		if err := writeTextPart(alt, "text/html; charset=utf-8", msg.HTML); err != nil {
			return nil, err
		}
		if err := alt.Close(); err != nil {
			return nil, err
		}
		h := textproto.MIMEHeader{}
		h.Set("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", alt.Boundary()))
		part, err := mixed.CreatePart(h)
		if err != nil {
			return nil, err
		}
		if _, err := part.Write(altBuf.Bytes()); err != nil {
			return nil, err
		}
	} else if hasHTML {
		if err := writeTextPart(mixed, "text/html; charset=utf-8", msg.HTML); err != nil {
			return nil, err
		}
	} else {
		if err := writeTextPart(mixed, "text/plain; charset=utf-8", msg.Text); err != nil {
			return nil, err
		}
	}

	for _, att := range attachments {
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
		disp := att.Meta.Disposition
		if disp == "" {
			if att.Meta.Type == 1 || att.Meta.ContentID != "" {
				disp = "inline"
			} else {
				disp = "attachment"
			}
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
		if att.Meta.ContentID != "" {
			cid := strings.Trim(att.Meta.ContentID, "<>")
			h.Set("Content-ID", "<"+cid+">")
		}
		part, err := mixed.CreatePart(h)
		if err != nil {
			return nil, err
		}
		var b64 bytes.Buffer
		writeBase64Lines(&b64, att.Data)
		if _, err := part.Write(b64.Bytes()); err != nil {
			return nil, err
		}
	}

	if err := mixed.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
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
