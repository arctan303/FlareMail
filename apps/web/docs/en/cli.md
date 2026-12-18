# CLI / Agent

Use a personal CLI token to manage your mail from scripts or an Agent over CLI or MCP. Enter your mailbox URL above to generate full endpoint URLs and commands. Opening this page from personal settings supplies the address automatically.

## Get a token

Manage tokens under **Personal settings → Security & credentials → CLI & Agent** in your real mailbox. You can create multiple tokens (up to 10), each with its own name, scopes and optional expiry. A token is shown only once when created; the server stores only its hash. Each token can be revoked individually and stops working immediately.

Every request, including attachment downloads, requires this header:

```http
Authorization: Bearer <YOUR_CLI_TOKEN>
```

### Scopes

Select at least one scope when creating a token (the default is `mail:read` only). The web UI offers Read only, Mail access and Full access presets, or you can tick scopes individually:

| Scope | Allows | Endpoints |
| --- | --- | --- |
| `mail:read` | Read mailbox overviews, messages and attachments; browse and download the attachment library | `GET /cli/overview`, `GET /cli/accounts`, `/cli/emails`, `/cli/emails/:id`, `GET /cli/attachments`, `GET /cli/attachments/:id`, `/cli/attachments/:key` |
| `mail:send` | Send new messages and reply; upload and delete attachment-library files | `POST /cli/emails/send`, `/cli/emails/:id/reply`, `POST /cli/attachments`, `DELETE /cli/attachments/:id` |
| `mail:modify` | Mark read/unread and move to trash | `PUT /cli/emails/:id/read`, `DELETE /cli/emails/:id` |
| `webhook:manage` | Manage incoming webhooks | All `/cli/webhooks/*` endpoints |

A request that needs a scope the token lacks returns 403. An invalid, revoked or expired token returns 401. The token list shows the last-used time (updated at most about once per hour) and expiry; tokens stop working once expired.

Multiple tokens are enabled after database patch v3.30 (patch 330). Before upgrading, only a single token is available (the web UI keeps generate, rotate and revoke). On upgrade, the existing token is migrated to a token named "Default" with all four scopes; its value keeps working, so existing scripts need no changes.

Identity changes such as changing the password, unbinding Google, banning or deleting the account, migrating the primary mailbox or renaming a domain revoke every CLI token for that user and require creating a new one.

This documentation site does not read or store tokens. Replace the placeholder locally. The experience site uses sample data and provides no real CLI API; token settings are for viewing only.

## Quick start

Multiline curl examples use Bash / POSIX continuation syntax. On Windows, use Git Bash, or use curl.exe in PowerShell and put each command on one line or adapt its continuation syntax.

Start with a mailbox overview, default sender and unread counts:

```sh
curl 'https://mail.example.com/api/cli/overview' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

List your mailboxes:

```sh
curl 'https://mail.example.com/api/cli/accounts' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

Use a returned mailbox `id` to list that mailbox's incoming messages:

```sh
curl 'https://mail.example.com/api/cli/emails?page=1&size=20&type=0&accountId=1' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

## Endpoints

These endpoints only access the token owner's data. Replace `:id` with a message ID and `:key` with an attachment key.

| Method | Full URL | Scope | Purpose |
| --- | --- | --- | --- |
| GET | https://mail.example.com/api/cli/accounts | `mail:read` | List mailboxes: id, email, name (up to 50) |
| GET | https://mail.example.com/api/cli/overview | `mail:read` | Send quota, default sender and per-mailbox status/unread counts |
| GET | https://mail.example.com/api/cli/emails | `mail:read` | List messages |
| GET | https://mail.example.com/api/cli/emails/:id | `mail:read` | Plain-text body and attachment metadata |
| GET | https://mail.example.com/api/cli/attachments | `mail:read` | List attachment-library files with `before` cursor and `q` filename search |
| GET | https://mail.example.com/api/cli/attachments/:id | `mail:read` | Download a library file or a regular attachment on your own messages (`:id` is the internal file ID) |
| POST | https://mail.example.com/api/cli/attachments | `mail:send` | Upload one or more files to the attachment library and return internal IDs (JSON or multipart) |
| DELETE | https://mail.example.com/api/cli/attachments/:id | `mail:send` | Delete a library upload; sent message copies are unaffected |
| GET | https://mail.example.com/api/cli/attachments/:key | `mail:read` | Download a message attachment by key with the same Bearer token |
| POST | https://mail.example.com/api/cli/emails/send | `mail:send` | Send mail with inline or library-referenced attachments |
| POST | https://mail.example.com/api/cli/emails/:id/reply | `mail:send` | Reply with quoted history and optional attachments |
| PUT | https://mail.example.com/api/cli/emails/:id/read | `mail:modify` | Mark as read; optional JSON body `{"unread":true}` marks it unread |
| DELETE | https://mail.example.com/api/cli/emails/:id | `mail:modify` | Move to trash (soft delete) |

All `/cli/webhooks/*` endpoints require `webhook:manage`; see Incoming mail webhooks below.

Default rate limits are shared per user: CLI queries, reads, marking and deletion use CLI_RATE_LIMITER (120/minute); library upload, delete and attachment downloads use EMAIL_RATE_LIMITER (60/minute); sending and replies use SEND_RATE_LIMITER (10/minute). Related Web operations count toward the same limits. Actual limits depend on instance bindings; **when a required native rate-limit binding is missing the endpoint returns 503 instead of falling back to application-level limiting**. These are not independent quotas per endpoint.

## Mailbox overview

`GET /cli/overview` returns the user's send quota, effective default sender and every non-deleted mailbox in one response. Use it to see how many mailboxes exist and how many unread messages each holds before choosing which mailbox to query.

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "email": "owner@example.com",
    "sendCount": 3,
    "sendLimit": 50,
    "defaultSendAccountId": 2,
    "accounts": [
      {"id": 1, "email": "owner@example.com", "name": "Owner", "isDefaultSend": false, "isPrimary": true, "domainEnabled": true, "unreadCount": 4},
      {"id": 2, "email": "work@example.com", "name": "Work", "isDefaultSend": true, "isPrimary": false, "domainEnabled": true, "unreadCount": 1}
    ]
  }
}
```

`email` is the login address; `sendCount`/`sendLimit` are today's usage and limit; `defaultSendAccountId` is the mailbox actually used when `accountId` is omitted (null when no mailbox can send).

Each mailbox has `id`, `email`, `name`, `isDefaultSend`, `isPrimary`, `domainEnabled` and `unreadCount`. `isDefaultSend` marks the effective default sender above rather than the stored flag; `isPrimary` marks the login mailbox; `domainEnabled` says whether the domain can send; `unreadCount` is the inbox unread count. `GET /cli/accounts` keeps its existing minimal `id`, `email`, `name` fields.

## List messages

| Parameter | Description |
| --- | --- |
| page | Integer page number ≥ 1; default 1 |
| size | Page size from 1–50; default 20 |
| type | 0 for incoming mail (default), 1 for sent mail |
| accountId | Optional positive integer; filters one of your mailboxes. Omit to query all your mailboxes |
| q | Search subject, sender, recipient, sender name, text body and HTML source; at most 48 UTF-8 bytes. No attachment or semantic search; tags/entities affect matching |
| unread | Optional: true for unread, false for read; omit for both |
| hasAtt | Optional: true for messages with attachments, false for messages without; omit for both. Uses active regular attachments (type=0, status=0), matching the web `has_att` filter |
| afterId | Optional nonnegative integer; return IDs greater than the cursor in ascending order |

Lists and details include `accountId` and `mailbox` (the owning mailbox address); historical mail keeps its mailbox address even if that mailbox was removed from the account list. JSON responses use a `code`, `message`, `data` envelope. Example:

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "total": 1, "page": 1, "size": 20,
    "list": [{"id": 1001, "accountId": 2, "mailbox": "work@example.com", "from": "Sender <sender@example.com>", "to": "user@example.com", "subject": "Hello", "date": "2026-09-17 12:00:00", "unread": true, "hasAtt": true}]
  }
}
```

A message detail includes original MIME plain text in `text` and `bodySource` (html or text). `body` prefers readable HTML converted with paragraphs, lists and link destinations, falling back to text. It does not load remote content, execute HTML or recognize text in images. Each attachment has `filename`, `size`, `mimeType`, and `url`; regular attachments whose internal ID can be derived also include `id`, usable directly for library references or `GET /cli/attachments/:id`. Resolve relative URLs against your mailbox origin and send the same Bearer token.

For incremental recovery, start with `afterId=0&page=1`. Process a page, persist `nextAfterId`, then request that cursor with `page=1`. End the current pass when the list is empty or the cursor stops advancing, and check again later. If an earlier message is still saving attachments, `scanPending=true` and the cursor cannot cross it; later messages may repeat, so deduplicate by message ID. Incremental scans require page=1. Without afterId, ordering remains descending by ID. Avoid unread filtering when recovering all mail, since read state can change.

## Attachment library and references

The attachment library shares files across the Web UI, CLI and MCP so you do not need to re-upload Base64 for every message:

- `POST /cli/attachments` uploads files and returns `{ "items": [{ "id": "…", "filename": "report.pdf", "size": 1234, "contentType": "application/pdf" }] }`. JSON accepts `{"files":[{ "filename", "content", "contentType" }]}` or a single file object; `multipart/form-data` with repeated `file` fields uploads several files at once. Up to 10 files per call, 10 MiB each and 20 MiB in total, with a 32 MiB request limit. The `id` is the internal file ID used by list, download, delete and send references.
- `GET /cli/attachments` lists library uploads in reverse order, 30 per page. Pass the previous `nextBefore` as `before`; `q` searches filenames by substring (up to 128 bytes; `%` and `_` match literally). The response includes `available`, `unavailableReason`, `items` and `nextBefore`; `available` is false when the instance is not upgraded or R2 is not bound.
- `GET /cli/attachments/:id` downloads a library file or a regular attachment on your own messages (including sent copies). Inline body images (type=1) are neither referenceable nor downloadable. Responses are always sent as attachments with `Cache-Control: private, no-store`. Library files are never served through the generic `/attachment/:key` route.
- `DELETE /cli/attachments/:id` removes only a library upload. Attachment copies on already-sent messages stay intact and old references can still be sent.
- The Web compose page and settings share the same data: upload, search, rename, download, delete and add an existing file to a message.

The `attachments` array on send and reply accepts two entry shapes, which can be mixed:

```json
{"attachments":[
  {"attachmentId":"3f2b0c1e-…"},
  {"filename":"inline.txt","content":"SGVsbG8K","contentType":"text/plain"}
]}
```

A reference entry only needs `attachmentId` (the legacy `savedAttachmentId` field is still accepted). Repeating the same ID in one message returns 400; an unknown file or one owned by another user returns 404. Referenced files are copied from the stored object into the message without uploading to R2 again. Message limits stay at 10 attachments and 20 MiB total (inline and referenced combined). Extra fields such as `filename` on a reference entry are ignored; the library record is authoritative.

## Incoming mail webhooks

Available after database patch v3.27; the calling token needs the `webhook:manage` scope. No configuration means no notifications. Settings are independent per mailbox. Personal settings → Security & credentials → Mail webhooks and the CLI manage the same data; no Web setup is required first.

| Method | Path (under /api) | Purpose |
| --- | --- | --- |
| GET | /cli/webhooks/:accountId | Read settings and revision; never returns an existing secret |
| PUT | /cli/webhooks/:accountId | Set revision, url, enabled, mode, allowlist and optional secret |
| DELETE | /cli/webhooks/:accountId?revision=current | Delete settings/secret and cancel queued events; retain a revision tombstone |
| POST | /cli/webhooks/:accountId/secret | Rotate secret with {"revision":current} |
| POST | /cli/webhooks/:accountId/test | Test the saved endpoint, even when disabled |
| GET | /cli/webhooks/:accountId/deliveries | Latest 50 records; pass nextBefore as before for the next page |
| POST | /cli/webhooks/:accountId/deliveries/:eventId/retry | Retry a failed event younger than 24 hours with an unchanged configuration revision |

GET the revision first (0 when never configured), then PUT. Explicitly choose `mode`: `all` or `allowlist`. An empty allowlist sends no notifications; excluded messages are still received. Up to 100 full addresses are trimmed and matched case-insensitively against MIME From addresses, never display names. **Address filtering does not authenticate senders or guarantee protection from spoofing.** Mail content remains untrusted input.

```sh
curl --fail-with-body -sS -X PUT 'https://mail.example.com/api/cli/webhooks/1' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"revision":0,"url":"https://assistant.example.com/mail","enabled":true,"mode":"allowlist","allowlist":["owner@example.com"]}'
```

Use a public HTTPS hostname on port 443. IP literals, internal hostnames, URL credentials and fragments are rejected; redirects are not followed. Hostnames resolving to IPv6 are accepted; verify actual Worker-to-IPv6 connectivity with a test after deployment. Secrets are separate from CLI Tokens: 32–256 printable ASCII characters without spaces. Omit secret on creation to generate one, returned only once; rotation also returns it once. Omit secret on updates to retain it. Reads and delivery records never return secrets.

External and internal mail generate a POST only after mail and attachments are saved (v1 fields; receivers should ignore unknown fields):

```json
{"event":"email.received","eventId":"stable-event-id","emailId":1001,"mailbox":"xiaoa@example.com"}
```

The `X-FlareMail-Webhook-Secret` header carries the shared secret. The JSON notification contains no email body, attachments or CLI Token. Verify the secret, deduplicate by eventId, enqueue durably and promptly return any 2xx; then fetch emailId with your own CLI Token. `webhook.test` has emailId null and is not new mail. Each message has one event; the receiver decides queueing, batching and waking. An acknowledged delivery does not confirm assistant completion or mark mail as read.

Delivery is attempted immediately. Every-minute Cron recovers failed work, up to 3 events per run. Each request times out after 8 seconds. Each automatic cycle allows 5 attempts with approximate delays of 1 minute, 5 minutes, 30 minutes and 2 hours, affected by scheduling/backlog. Events expire after 24 hours. A lost acknowledgment can cause duplicates with the same eventId; manual retry starts another finite cycle with that ID.

Records show pending/sending/delivered/failed/cancelled, attempts, httpStatus, fixed error reasons and timestamps. Terminal records are cleaned after 7 days; response bodies are not retained. Tests/retries share send rate limits; other operations share query limits. Every configuration update increments revision and cancels older queued events without backfilling historical mail. An HTTP request already in flight cannot be recalled. On 409, refresh before editing. Notification failure does not prevent mail receipt; use afterId for occasional recovery.

## Send and reply

New mail requires `to`, `subject`, a plain-text `body`, and `requestId`. `to` accepts one address or an array. Optional `cc` and `bcc` accept address arrays, with at most 20 unique recipients in total. Set `accountId` to choose a sender explicitly. If omitted, the server uses the default sender from your web settings, then falls back to your active primary mailbox or another active mailbox if needed. An optional `html` field supplies an HTML body (when non-empty it replaces the HTML generated from `body`; `body` remains the plain-text alternative).

New messages and replies accept an optional `attachments` array. Each entry is either an inline file with `filename`, Base64-encoded `content`, and optional MIME `contentType` (default `application/octet-stream`), or a library reference `{"attachmentId":"…"}` (see above). You may attach up to 10 files, up to 10 MiB per inline file and 20 MiB in total after decoding. The full request is limited to 32 MiB, and your sending provider may impose a lower limit. CLI attachments, the attachment library and Cc/Bcc use database patch 329. See [Sending mail](/docs/en/sending).

Pass `"replyAll":true` when replying to include Reply-To and the original To/Cc while excluding your own addresses. Bcc is never added automatically. Only a sender can read their own Bcc list. Deletion moves mail to the 30-day Trash, with recovery available in the web UI. Reusing a requestId with changed recipients, body or attachments returns 409; retries must keep the original payload.

```sh
curl 'https://mail.example.com/api/cli/emails/send' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"to":"recipient@example.com","subject":"Hello","body":"File attached","requestId":"cli-send-20260917-0001","attachments":[{"filename":"hello.txt","content":"SGVsbG8K","contentType":"text/plain"}]}'
```

Replies require `requestId` and can include `body` and new attachments. The server uses the original message's mailbox, falling back to the default sender rules above if that mailbox was deleted. It adds a `Re:` subject and quotes the original; no reply-sender override parameter is accepted.

```sh
curl 'https://mail.example.com/api/cli/emails/1001/reply' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"body":"Thanks!","requestId":"cli-reply-20260917-0001","attachments":[{"filename":"reply.txt","content":"VGhhbmtzIQo=","contentType":"text/plain"}]}'
```

Send and reply responses return `data` with `id`, `status`, `requestId`, and `warning`. Check `status` and `warning` for delivery results rather than relying only on request success.

Generate a new `requestId` for each send or reply, using 16–128 letters, digits, underscores, or hyphens. Reuse the original ID and payload when retrying a timed-out operation to avoid duplicate delivery. If the web default sender changes, an unchanged retry still uses the sender recorded for that request.

status is numeric: 0 received, 1 sent, 2 delivered, 3 bounced, 4 complained, 5 delayed, 6 saving, 7 unknown recipient, 8 failed. Provider acceptance does not guarantee placement in the recipient’s inbox; also inspect warning and actual receipt.

## MCP

The same CLI token also works over MCP at `POST https://mail.example.com/api/mcp` with the same `Authorization: Bearer <YOUR_CLI_TOKEN>` header. The server is a stateless Streamable HTTP JSON-RPC 2.0 thin adapter: it creates no sessions and sends no SSE stream; `GET`/`DELETE` return 405 and notifications (without an `id`) return 202. Tools share CLI scopes and rate limits.

| Tool | Scope | Arguments |
| --- | --- | --- |
| `mailbox_overview` | `mail:read` | None; returns the same data as `GET /cli/overview` |
| `list_emails` | `mail:read` | `accountId`, `type`, `unread`, `q`, `afterId`, `page`, `size`, `hasAtt` with the same semantics as `GET /cli/emails` |
| `read_email` | `mail:read` | `emailId`; returns body, attachment metadata and ownership without changing read state |
| `list_attachments` | `mail:read` | Optional `q` and `before`; lists library files with the same data as `GET /cli/attachments` |
| `download_attachment` | `mail:read` | Required `attachmentId`, optional `includeContent`; returns filename, size, type and download URL, plus Base64 content when `includeContent=true` (files up to 1 MiB only) |
| `mark_email_read` | `mail:modify` | `emailId` and optional `unread` (false marks read by default; true marks unread) |
| `delete_email` | `mail:modify` | `emailId`; moves the message to trash (soft delete) |
| `send_email` | `mail:send` | Required `to`, `subject`, `body`; optional `html`, `cc`, `bcc`, `accountId`, `requestId`, `attachments`. Omitting `accountId` uses the default sender; omitting `requestId` generates one |
| `reply_email` | `mail:send` | Required `emailId`; optional `body`, `replyAll`, `cc`, `bcc`, `requestId`, `attachments`. Uses the original mailbox and accepts no reply-sender override |
| `upload_attachment` | `mail:send` | Required `filename` and Base64 `content`, optional `contentType`; uploads one file to the library and returns its `id` and metadata |
| `delete_attachment` | `mail:send` | `attachmentId`; deletes a library upload (sent copies are unaffected) |

Each `attachments` entry is either `{"attachmentId":"…"}` or an inline `{"filename","content","contentType"}` object, with the same rules as CLI sending (10 files, 10 MiB per inline file, 20 MiB total). MCP arguments are validated strictly against the schema: reference entries accept only `attachmentId` (not the legacy `savedAttachmentId` field or extra properties), and inline entries accept only `filename`, `content` and `contentType`; use the HTTP CLI if you need the legacy field.

`tools/list` returns only tools allowed by the current token scopes; `tools/call` checks scopes again and returns JSON-RPC error `-32003` with the required scope when missing. Unknown tools or invalid argument types return `-32602`.

Tool execution failures (missing message, invalid input, rate limits) return an MCP tool error: `result.isError` is true and the text content is JSON shaped like `{"error":"...","status":400}`. Attachment downloads can use `download_attachment`, `GET /cli/attachments/:id` (library or regular attachment) or `GET /cli/attachments/:key` (by key) with the same token. MCP provides message deletion and attachment-library tools; webhook and mailbox management remain CLI/Web only.

## Agent instructions

Copy the English instructions below, then insert your token in your own secure environment. Addresses follow the mailbox URL above; changing the page language keeps the instructions in English by default.

<!-- CLI_AGENT_PROMPT -->

## Errors and retries

| code | Action |
| --- | --- |
| 200 | Request succeeded; inspect delivery status in data |
| 400 | Fix invalid parameters; do not blindly resend |
| 401 | Token is invalid, revoked or expired; check or create a new token |
| 403 | The token lacks the scope required by this endpoint; check the token's scopes or use one with that scope, and do not retry |
| 404 | Message or attachment is missing or not accessible to this user |
| 409 | The same requestId is processing or its result is uncertain; wait, check sent mail and retry with the original value rather than blindly generating a new one |
| 429 | Rate limit reached; wait with backoff before retrying |
| 503 | Sending is unavailable, a required native rate-limit binding is missing or the service is under maintenance; retry later with the same requestId |

Error messages are localized from the `Accept-Language` header (zh and en are supported; the default is Chinese). Scripts should branch on HTTP status and `code`, not on fixed text.

Keep tokens out of public repositories, documentation links and shared commands.
