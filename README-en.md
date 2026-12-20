<h1 align="center">
  <img src="./assets/flaremail-wordmark.svg" width="205" height="48" alt="FlareMail" />
</h1>

<p align="center">
  <strong>Your domain, your mailbox.</strong><br />
  Self-hosted personal email in your own Cloudflare account, with everyday mail, aliases, CLI and MCP access.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.2.1-blue" alt="Version: 1.2.1" /></a>
  <a href="THIRD-PARTY-NOTICES.md"><img src="https://img.shields.io/badge/License-AGPL%203.0-blue.svg" alt="License: AGPL 3.0" /></a>
  <img src="https://img.shields.io/badge/Platform-Cloudflare%20Workers-F38020.svg?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README-en.md">English</a> ·
  <a href="https://flaremail.arcinks.com/en">Website</a> ·
  <a href="https://flaremail.arcinks.com/inbox">Live Demo</a> ·
  <a href="https://flaremail.arcinks.com/en/docs/introduction">Documentation</a> ·
  <a href="https://github.com/arctan303/FlareMail/releases">Releases</a>
</p>

FlareMail is an open-source personal domain mailbox. The web UI, API, MCP server, and inbound mail handler all run in a single Cloudflare Worker—keeping your mail inside your own Cloudflare account with no VPS to maintain.

## Website & live demo

**[Visit the FlareMail Website](https://flaremail.arcinks.com/en)** · **[Open Live Demo →](https://flaremail.arcinks.com/inbox)**

Try conversation reading, search, alias switching, composing, and drafts right in your browser on desktop or mobile (runs on in-memory sample data and resets on refresh).

## Features

- **Multi-domain & aliases**: Manage multiple domains and aliases in one inbox, create or copy aliases from the top bar, promote quarantined addresses in one click, and invite family whenever needed.
- **Everyday mail**: Gmail-style conversation threads with folded quotes, attachments, per-address signatures, reusable attachment library, raw headers & `.eml` export, 30-day trash, and undo send.
- **Modern web client**: Responsive desktop/mobile UI, Chinese & English, light & dark themes, full keyboard shortcuts, and installable PWA.
- **Native CLI & MCP**: Granular scoped multi-token auth powering a full HTTP CLI and a stateless MCP endpoint with 11 tools for scripts and AI assistants.
- **Web admin & upgrades**: Manage domains, members, branding, Google sign-in, and Turnstile in the browser; sync future releases via GitHub Actions.

## Quick deployment

Bring your **Cloudflare account, GitHub account, and a domain on Cloudflare DNS** to deploy in three steps from your browser:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail)

1. **Deploy the app**: Provision the Worker, D1, and KV, and save a separate `SETUP_SECRET`.
2. **Finish web setup**: Open your deployed URL to create your admin mailbox and domain.
3. **Connect delivery**: Enable Cloudflare Email Routing for inbound mail and Resend (or Cloudflare Email Sending) for outbound mail, then test with an external mailbox.

Cloudflare’s free plan and Resend’s free tier cover daily personal use, with R2 storage completely optional. See the [deployment guide](https://flaremail.arcinks.com/en/docs/deployment) and [costs & preparation](https://flaremail.arcinks.com/en/docs/costs).

## Documentation

Browse the full **[FlareMail Online Documentation](https://flaremail.arcinks.com/en/docs/introduction)**:

| Topic | Guides |
| --- | --- |
| Start here | [Meet FlareMail](https://flaremail.arcinks.com/en/docs/introduction) · [Online experience](https://flaremail.arcinks.com/en/docs/experience) · [Costs & preparation](https://flaremail.arcinks.com/en/docs/costs) · [Deploy your mailbox](https://flaremail.arcinks.com/en/docs/deployment) |
| Use cases | [Your personal domain mailbox](https://flaremail.arcinks.com/en/docs/personal-mailbox) · [A mailbox for your assistant](https://flaremail.arcinks.com/en/docs/assistant-mailbox) |
| Configuration | [Receiving setup](https://flaremail.arcinks.com/en/docs/receiving) · [Sending setup](https://flaremail.arcinks.com/en/docs/sending) · [Configuration & storage](https://flaremail.arcinks.com/en/docs/configuration) · [Administrator setup](https://flaremail.arcinks.com/en/docs/administration) |
| Usage & integrations | [Everyday use](https://flaremail.arcinks.com/en/docs/usage) · [CLI / Agent](https://flaremail.arcinks.com/en/docs/cli) |
| Maintenance & help | [Updates & recovery](https://flaremail.arcinks.com/en/docs/updates) · [FAQ](https://flaremail.arcinks.com/en/docs/faq) · [Open source & licenses](https://flaremail.arcinks.com/en/docs/licenses) |
| Development | [Local development](https://flaremail.arcinks.com/en/docs/getting-started) |

## Local development

Requires Node.js ≥ 22.12 and pnpm 10.34.5:

```sh
npx --yes pnpm@10.34.5 install --frozen-lockfile
npx --yes pnpm@10.34.5 dev
```

- `apps/web`: Vue 3, Vite, and Element Plus frontend.
- `apps/worker`: Cloudflare Workers, Hono backend, and database migrations.

See [local development](https://flaremail.arcinks.com/en/docs/getting-started) for local inbound simulation and setup details. Run tests and build before submitting changes:

```sh
npx --yes pnpm@10.34.5 test:web
npx --yes pnpm@10.34.5 test:worker
npx --yes pnpm@10.34.5 build
```

## Feedback & contributing

- Questions & ideas: [GitHub Discussions](https://github.com/arctan303/FlareMail/discussions)
- Bug reports: [GitHub Issues](https://github.com/arctan303/FlareMail/issues)
- Security reports: [SECURITY.md](SECURITY.md)

`main` tracks the latest stable release and `dev` is for active development. Open pull requests against `dev`; see [RELEASING.md](RELEASING.md) for the release workflow.

## License

FlareMail’s original source is under [MIT](LICENSE). The complete distribution is provided under **AGPL-3.0-or-later**; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

FlareMail is an Arcinks first-party project, used daily as the maintainer’s primary mailbox.
