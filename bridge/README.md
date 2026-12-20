# FlareMail Bridge (Optional IMAP / SMTP)

`flaremail-bridge` is an optional, lightweight Go daemon that exposes standard **IMAPS (993)** and **SMTPS / Submission (465 / 587)** protocols for your self-hosted FlareMail instance.

## Quick Start

1. In FlareMail **System Settings → Mail → IMAP / SMTP Bridge**, enter your bridge hostname (e.g. `bridge.example.com`) and enable Bridge.
2. Add a **DNS-only (grey cloud)** `A`/`AAAA` record for `bridge.example.com` pointing to your VPS IP.
3. Open ports `80, 443, 993, 465` (and optional `587`) on your VPS.
4. Copy and run the generated `docker run` or `docker-compose.yml` command on your VPS, then click **Test connection** in FlareMail Admin.
5. Create a personal **CLI Token** (`mail:read`, `mail:modify`, `mail:send`) and sign in on iOS/macOS Mail, Thunderbird, or Android mail clients using your email + CLI Token.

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
