<p align="center">
  <a href="https://flaremail.arcinks.com/en">
    <img src="./assets/flaremail-logo.svg" width="84" height="84" alt="FlareMail" />
  </a>
</p>

<h1 align="center">FlareMail</h1>

<p align="center">
  <strong>Your domain, your mailbox.</strong><br />
  Self-hosted personal email on Cloudflare Workers with CLI &amp; MCP.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.2.1-blue" alt="Version: 1.2.1" /></a>
  <a href="THIRD-PARTY-NOTICES.md"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/platform-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README-zh.md">简体中文</a> ·
  <a href="https://flaremail.arcinks.com/en">Website</a> ·
  <a href="https://flaremail.arcinks.com/inbox">Live Demo</a> ·
  <a href="https://flaremail.arcinks.com/en/docs/introduction">Docs</a> ·
  <a href="https://github.com/arctan303/FlareMail/releases">Releases</a>
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail">
    <img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" />
  </a>
</p>

<p align="center">
  <a href="https://flaremail.arcinks.com/inbox">
    <img src="./assets/screenshots/inbox-en.png" width="900" alt="FlareMail Inbox" />
  </a>
</p>

## Why FlareMail?

Most Cloudflare email projects are built for disposable verification codes. **FlareMail is built to be your daily-driver mailbox** — keeping the web UI, API, MCP server, and inbound mail handler inside your own Cloudflare account.

- **Built for everyday email** — Gmail-style conversation threads, folded quotes, aliases, signatures, undo send, and `.eml` export in a fast, responsive web app.
- **Ready for AI agents** — Native stateless MCP endpoint (11 tools) and HTTP CLI protected by scoped multi-tokens (`mail:read`, `mail:send`, `mail:modify`), so you can safely give an assistant its own domain mailbox.
- **Serverless by default, IMAP when you want it** — Runs with zero VPS on Cloudflare Workers. Need Apple Mail or Thunderbird? Enable the optional Go IMAP/SMTP bridge (Beta) on your own server.

## Features

- **Multi-domain & aliases**: Manage multiple domains and aliases in one inbox, switch or create aliases from the top bar, promote quarantined addresses in one click, and invite family members when needed.
- **Comfortable daily reading & writing**: Conversation threads with folded quotes, attachments, per-address signatures, reusable attachment library, raw headers & `.eml` export, 30-day trash, and undo send.
- **Modern web client**: Responsive desktop & mobile layout, English & Chinese UI, light & dark themes, full keyboard shortcuts, and installable PWA.
- **CLI & MCP integration**: Granular scoped multi-token auth powering a full HTTP CLI and stateless MCP endpoint for scripts and AI assistants.
- **Optional IMAP / SMTP Bridge (Beta)**: Pair with an extra VPS to read, organize, and reply with original aliases from built-in mail apps; disabled by default with no impact on the single-Worker setup.
- **Web admin & easy upgrades**: Manage domains, members, branding, Google sign-in, and Turnstile from the browser; sync future releases via GitHub Actions.

## Quick Deploy

You need a **Cloudflare account**, a **GitHub account**, and a **domain on Cloudflare DNS**:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail)

1. **Deploy the app**: Create the Worker, D1 database, and KV namespace, and save your own `SETUP_SECRET`.
2. **Finish web setup**: Open the deployed URL to create your admin mailbox and configure your domain.
3. **Connect email delivery**: Enable Cloudflare Email Routing for inbound mail and Resend (or Cloudflare Email Sending) for outbound mail, then send a test email from an external mailbox.

Cloudflare's free plan and Resend's free tier cover typical personal daily use; R2 object storage is optional. See the [deployment guide](https://flaremail.arcinks.com/en/docs/deployment) and [costs & preparation](https://flaremail.arcinks.com/en/docs/costs) for details.

## Documentation

- [Meet FlareMail](https://flaremail.arcinks.com/en/docs/introduction) — Overview and architecture
- [Deploy your mailbox](https://flaremail.arcinks.com/en/docs/deployment) — Step-by-step setup, receiving & sending
- [Personal domain mailbox](https://flaremail.arcinks.com/en/docs/personal-mailbox) — Daily workflow with aliases and domains
- [CLI & MCP for AI assistants](https://flaremail.arcinks.com/en/docs/cli) — Scoped tokens, HTTP CLI, and 11 MCP tools ([use case guide](https://flaremail.arcinks.com/en/docs/assistant-mailbox))
- [IMAP / SMTP Bridge (Beta)](https://flaremail.arcinks.com/en/docs/bridge) — Optional VPS bridge for native mail clients

## Local Development & Contributing

<details>
<summary>Show local development commands and contribution notes</summary>

Requires **Node.js ≥ 22.12** and **pnpm 10.34.5**:

```sh
npx --yes pnpm@10.34.5 install --frozen-lockfile
npx --yes pnpm@10.34.5 dev
```

- `apps/web`: Vue 3, Vite, and Element Plus frontend.
- `apps/worker`: Cloudflare Workers, Hono backend, and database migrations.
- `bridge`: Optional IMAP / SMTP Bridge (Go, Beta; run `cd bridge && go test ./...`).

Run tests and build before opening a pull request (target the `dev` branch; `main` tracks the latest stable release):

```sh
npx --yes pnpm@10.34.5 test:web
npx --yes pnpm@10.34.5 test:worker
npx --yes pnpm@10.34.5 build
```

See [local development](https://flaremail.arcinks.com/en/docs/getting-started) for inbound mail simulation and [RELEASING.md](RELEASING.md) for the release workflow.

</details>

## Feedback & License

- Questions & ideas: [GitHub Discussions](https://github.com/arctan303/FlareMail/discussions)
- Bug reports: [GitHub Issues](https://github.com/arctan303/FlareMail/issues)
- Security reports: [SECURITY.md](SECURITY.md)

FlareMail's original source is under [MIT](LICENSE). The complete distribution is provided under **AGPL-3.0-or-later**; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

FlareMail is an Arcinks first-party project, used daily as the maintainer's primary mailbox.
