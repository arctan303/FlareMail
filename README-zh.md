<p align="center">
  <a href="https://flaremail.arcinks.com/">
    <img src="./assets/flaremail-logo.svg" width="84" height="84" alt="FlareMail" />
  </a>
</p>

<h1 align="center">FlareMail</h1>

<p align="center">
  <strong>你的域名，你的邮箱。</strong><br />
  运行在 Cloudflare Workers 上的自托管个人域名邮箱，内置 CLI 与 MCP。
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.2.1-blue" alt="Version: 1.2.1" /></a>
  <a href="THIRD-PARTY-NOTICES.md"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/platform-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README-zh.md">简体中文</a> ·
  <a href="https://flaremail.arcinks.com/">官网</a> ·
  <a href="https://flaremail.arcinks.com/inbox">在线体验</a> ·
  <a href="https://flaremail.arcinks.com/docs/introduction">文档</a> ·
  <a href="https://github.com/arctan303/FlareMail/releases">Releases</a>
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail">
    <img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" />
  </a>
</p>

<p align="center">
  <a href="https://flaremail.arcinks.com/inbox">
    <img src="./assets/screenshots/inbox-zh.png" width="900" alt="FlareMail 收件箱" />
  </a>
</p>

## 为什么选择 FlareMail？

市面上大多数 Cloudflare 邮箱项目偏向临时接码。**FlareMail 是按日常主力邮箱来打磨的**——网页端、API、MCP 服务和入站收信全部运行在你自己的 Cloudflare 账号中。

- **适合每天使用的主力邮箱** — Gmail 式会话归组、引用折叠、多域名别名、发件签名、发送撤销与 `.eml` 导出，桌面与手机打开即用。
- **原生面向 AI 助手** — 内置无状态 MCP 接口（11 项工具）与 HTTP CLI，配合细粒度多 Token 权限（`mail:read`、`mail:send`、`mail:modify`），安全地给助手分配独立域名邮箱。
- **默认零 VPS，按需接入 IMAP** — 默认单 Worker 无服务器运行。想用 Apple Mail 或 Thunderbird？可在自己的服务器上启用可选的 Go IMAP/SMTP 桥接（Beta）。

## 核心功能

- **多域名与别名**：在一个收件箱里管理多个域名和别名，顶部一键切换或新建别名，隔离区一键转正，按需邀请家人使用。
- **顺手的日常读信与写信**：会话归组与引用折叠、收发附件、每地址独立签名、常用附件库、原始信头与 `.eml` 导出、30 天回收站与发送撤销。
- **现代 Web 客户端**：桌面与手机自适应布局、中英双语、深浅色主题、完整键盘快捷键与可安装的 PWA。
- **CLI 与 MCP 接入**：多 Token 细粒度权限控制，提供完整 HTTP CLI 与无状态 MCP 端点，直接接入脚本或 AI 助手。
- **可选 IMAP / SMTP 桥接（Beta）**：配合一台额外 VPS，在自带邮箱客户端中收信、整理并按原别名回复；默认关闭，不影响无 VPS 的单 Worker 方案。
- **网页管理与便捷升级**：在浏览器中管理域名、成员、品牌、Google 登录与 Turnstile；后续版本可通过 GitHub Actions 同步升级。

## 快速部署

准备一个 **Cloudflare 账号**、**GitHub 账号**和托管在 **Cloudflare DNS 的域名**即可部署：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail)

1. **部署应用**：点击按钮创建 Worker、D1 与 KV，并设置并保存独立的 `SETUP_SECRET` 安装凭据。
2. **完成初始化向导**：打开部署后的地址，创建管理员邮箱并配置域名。
3. **接通收发信**：配置 Cloudflare Email Routing 收信路由与 Resend（或 Cloudflare Email Sending）发信服务，再用外部邮箱互发一封测试邮件即可开始使用。

Cloudflare 免费计划与 Resend 免费额度即可覆盖个人日常使用，R2 对象存储按需开启。详情见[部署指南](https://flaremail.arcinks.com/docs/deployment)与[费用与准备](https://flaremail.arcinks.com/docs/costs)。

## 使用文档

- [认识 FlareMail](https://flaremail.arcinks.com/docs/introduction) — 项目概览与架构
- [部署邮箱](https://flaremail.arcinks.com/docs/deployment) — 完整部署、收信与发信配置步骤
- [个人域名邮箱](https://flaremail.arcinks.com/docs/personal-mailbox) — 日常多域名与别名使用场景
- [CLI / MCP 接入助手](https://flaremail.arcinks.com/docs/cli) — 多 Token 权限、HTTP CLI 与 11 项 MCP 工具（[助手邮箱场景](https://flaremail.arcinks.com/docs/assistant-mailbox)）
- [IMAP / SMTP 桥接（Beta）](https://flaremail.arcinks.com/docs/bridge) — 可选的原生客户端桥接方案

## 本地开发与贡献

<details>
<summary>展开本地开发命令与贡献说明</summary>

需要 **Node.js ≥ 22.12** 与 **pnpm 10.34.5**：

```sh
npx --yes pnpm@10.34.5 install --frozen-lockfile
npx --yes pnpm@10.34.5 dev
```

- `apps/web`：Vue 3、Vite 与 Element Plus 前端。
- `apps/worker`：Cloudflare Workers、Hono 后端与数据库迁移。
- `bridge`：可选 IMAP / SMTP 桥接（Go，Beta；运行 `cd bridge && go test ./...`）。

`main` 保持最新稳定版本，`dev` 用于日常开发；提交 PR 请基于 `dev` 分支，提交前请运行测试与构建：

```sh
npx --yes pnpm@10.34.5 test:web
npx --yes pnpm@10.34.5 test:worker
npx --yes pnpm@10.34.5 build
```

本地模拟收信见[本地开发文档](https://flaremail.arcinks.com/docs/getting-started)，发版流程见 [RELEASING.md](RELEASING.md)。

</details>

## 反馈与许可证

- 交流与建议：[GitHub Discussions](https://github.com/arctan303/FlareMail/discussions)
- 问题反馈：[GitHub Issues](https://github.com/arctan303/FlareMail/issues)
- 安全漏洞：[SECURITY.md](SECURITY.md)

FlareMail 自有源码采用 [MIT](LICENSE)，完整分发物整体按 **AGPL-3.0-or-later** 提供，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

FlareMail 是一方产品之一，维护者将其作为日常主力邮箱使用。
