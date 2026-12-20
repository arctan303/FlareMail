package mimeutil

import (
	"encoding/base64"
	"io"
	"net/mail"
	"strings"

	"github.com/arctan303/flaremail/bridge/internal/client"
	gomail "github.com/emersion/go-message/mail"
)

type ParsedMessage struct {
	From        string
	FromName    string
	To          []string
	CC          []string
	Subject     string
	Text        string
	HTML        string
	InReplyTo   string
	References  string
	Attachments []client.SendAttachment
}

func extractAddresses(addrs []*mail.Address) []string {
	var out []string
	seen := map[string]struct{}{}
	for _, a := range addrs {
		email := strings.ToLower(strings.TrimSpace(a.Address))
		if email == "" {
			continue
		}
		if _, ok := seen[email]; ok {
			continue
		}
		seen[email] = struct{}{}
		out = append(out, email)
	}
	return out
}

func ParseOutgoing(r io.Reader) (*ParsedMessage, error) {
	mr, err := gomail.CreateReader(r)
	if err != nil {
		return nil, err
	}
	defer mr.Close()

	out := &ParsedMessage{}
	h := mr.Header

	if fromList, err := h.AddressList("From"); err == nil && len(fromList) > 0 {
		out.From = strings.ToLower(strings.TrimSpace(fromList[0].Address))
		out.FromName = strings.TrimSpace(fromList[0].Name)
	}
	if toList, err := h.AddressList("To"); err == nil {
		out.To = extractAddresses(toList)
	}
	if ccList, err := h.AddressList("Cc"); err == nil {
		out.CC = extractAddresses(ccList)
	}
	if subj, err := h.Subject(); err == nil {
		out.Subject = subj
	}
	if v := strings.TrimSpace(h.Get("In-Reply-To")); v != "" {
		out.InReplyTo = v
	}
	if v := strings.TrimSpace(h.Get("References")); v != "" {
		out.References = v
	}

	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch ph := p.Header.(type) {
		case *gomail.InlineHeader:
			ct, ctParams, _ := ph.ContentType()
			body, err := io.ReadAll(io.LimitReader(p.Body, 16*1024*1024))
			if err != nil {
				return nil, err
			}
			ct = strings.ToLower(ct)
			switch ct {
			case "text/plain", "":
				if out.Text == "" {
					out.Text = string(body)
				}
			case "text/html":
				if out.HTML == "" {
					out.HTML = string(body)
				}
			default:
				_, dispParams, _ := ph.ContentDisposition()
				filename := dispParams["filename"]
				if filename == "" {
					filename = ctParams["name"]
				}
				cid := strings.Trim(strings.TrimSpace(ph.Get("Content-ID")), "<>")
				if filename == "" && cid != "" {
					filename = cid
				}
				if filename != "" {
					out.Attachments = append(out.Attachments, client.SendAttachment{
						Filename:    filename,
						Type:        ct,
						Content:     base64.StdEncoding.EncodeToString(body),
						ContentID:   cid,
						Disposition: "inline",
					})
				}
			}
		case *gomail.AttachmentHeader:
			filename, _ := ph.Filename()
			if filename == "" {
				filename = "attachment"
			}
			ct, _, _ := ph.ContentType()
			if ct == "" {
				ct = "application/octet-stream"
			}
			body, err := io.ReadAll(io.LimitReader(p.Body, 18*1024*1024))
			if err != nil {
				return nil, err
			}
			out.Attachments = append(out.Attachments, client.SendAttachment{
				Filename: filename,
				Type:     ct,
				Content:  base64.StdEncoding.EncodeToString(body),
			})
		}
	}

	return out, nil
}
