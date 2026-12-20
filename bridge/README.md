# FlareMail Bridge (Beta · Optional IMAP / SMTP)

> **Beta Notice**: IMAP / SMTP Bridge is currently in **Beta**. Due to limited test devices and mail clients, edge cases across different mobile/desktop clients may still exist. If you run into any compatibility issues or unexpected behavior, please report them with client name and steps in [GitHub Issues](https://github.com/arctan303/FlareMail/issues) or [Discussions](https://github.com/arctan303/FlareMail/discussions).

`flaremail-bridge` is an optional, lightweight Go daemon that exposes standard **IMAPS (993)** and **SMTPS / Submission (465 / 587)** protocols for your self-hosted FlareMail instance without changing FlareMail's default serverless architecture.

## Quick Start

1. In FlareMail **System Settings → Mail → IMAP / SMTP Bridge (Beta)**, enter your bridge hostname (e.g. `bridge.example.com`), enable Bridge, and save.
2. Add a **DNS-only (grey cloud)** `A`/`AAAA` record for `bridge.example.com` pointing to your VPS IP.
3. Open TCP ports `80, 443, 993, 465` (and optional `587`) on your VPS firewall.
4. Copy and run the generated `docker run` or `docker-compose.yml` command on your VPS, then click **Test connection** in FlareMail Admin.
5. Create a personal **CLI Token** (`mail:read`, `mail:modify`, `mail:send`) and sign in on your mobile or desktop mail client using your email address + CLI Token (not your web password).

## Highlights

- **Full history sync**: Loads your existing inbox, sent, and 30-day trash messages (with attachments and original timestamps) using FlareMail `email_id` as stable IMAP UIDs.
- **Multi-alias friendly**: Sign in with your primary email to view all aliases together (replies automatically follow the original received alias), or sign in with a specific alias to isolate that alias.
- **Zero MTA / Port 25 headaches**: Outbound mail is submitted over SMTPS (465) / Submission (587) and delivered through your existing FlareMail sending channel (Resend / Cloudflare Email Sending).

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `FLAREMAIL_URL` | Yes | - | Your FlareMail Worker origin (e.g. `https://mail.example.com`) |
| `BRIDGE_DOMAIN` | Yes* | - | Public hostname for TLS & SMTP banner (`*` optional if mounting cert files) |
| `BRIDGE_SECRET` | Yes | - | Instance secret generated in FlareMail Admin |
| `BRIDGE_DATA_DIR` | No | `/data` | Directory for SQLite cache (`bridge.db`) and ACME certs |
| `BRIDGE_CACHE_MAX_MB` | No | `512` | LRU cap for cached synthesized MIME bodies |
| `NOTIFY_ENABLED` | No | `true` | Enable HTTPS `/notify` + `/health` listener; set `false` for 30s polling only |
| `BRIDGE_POLL_SECONDS` | No | `300` (or `30`) | Fallback poll interval in seconds |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | No | - | Mount existing TLS certificate instead of built-in ACME HTTP-01 |
| `ALLOWED_EMAIL_DOMAINS` | No | *(all)* | Optional comma-separated domain allowlist |
