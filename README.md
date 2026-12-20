<h1 align="center">
  <img src="./assets/flaremail-wordmark.svg" width="205" height="48" alt="FlareMail" />
</h1>

<p align="center">
  <strong>你的域名，你的邮箱。</strong><br />
  部署在自己的 Cloudflare 账号，支持日常收发、多域名别名与 CLI / MCP 助手接入。<br />
  <em>Your domain, your mailbox. Self-hosted personal email on your own Cloudflare account.</em>
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.2.0-blue" alt="Version: 1.2.0" /></a>
  <a href="THIRD-PARTY-NOTICES.md"><img src="https://img.shields.io/badge/License-AGPL%203.0-blue.svg" alt="License: AGPL 3.0" /></a>
  <img src="https://img.shields.io/badge/Platform-Cloudflare%20Workers-F38020.svg?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README-en.md">English</a> ·
  <a href="https://flaremail.arcinks.com/">官网</a> ·
  <a href="https://flaremail.arcinks.com/inbox">在线体验</a> ·
  <a href="https://flaremail.arcinks.com/docs/zh/introduction">使用文档</a> ·
  <a href="https://github.com/arctan303/FlareMail/releases">Releases</a>
</p>

FlareMail 是面向个人的开源域名邮箱，网页、API、MCP 与邮件处理运行在单个 Cloudflare Worker 中，全部数据保存在你自己的 Cloudflare 账号，无需购买或维护 VPS。

## 官网与在线体验

**[访问 FlareMail 官网](https://flaremail.arcinks.com/)** · **[打开在线体验 →](https://flaremail.arcinks.com/inbox)**

打开体验邮箱即可直接试用会话阅读、搜索、切换别名、撰写回复与草稿管理，支持桌面与手机访问（使用内存示例数据，刷新即重置）。

## 核心功能

- **多域名与别名**：在一个实例里管理多个域名和别名，支持顶部一键切换/新建、隔离区一键转正，按需邀请家人使用。
- **顺手的日常读信**：Gmail 式会话归组与引用折叠、收发回复与附件、发件签名、常用附件库、原始信头与 `.eml` 导出、30 天回收站与发送撤销。
- **现代 Web 客户端**：桌面与手机自适应布局、中英双语、深浅色主题、完整键盘快捷键与可安装的 PWA。
- **原生 CLI 与 MCP**：多 Token 细粒度权限（只读 / 发送 / 整理），提供标准 HTTP CLI 与无状态 MCP 11 项工具，直接接入你的脚本或 AI 助手。
- **管理与升级**：网页管理域名、成员、站点品牌、Google 登录与 Turnstile；后续版本可通过 GitHub Actions 网页一键同步升级。

## 快速部署

准备自己的 **Cloudflare 账号、GitHub 账号和托管在 Cloudflare DNS 的域名**，在浏览器即可三步上线：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareMail)

1. **部署应用**：点击按钮创建 Worker、D1 与 KV，设置并保存独立的 `SETUP_SECRET` 安装凭据。
2. **向导初始化**：打开部署后的地址，创建管理员邮箱与域名。
3. **接通收发**：配置 Cloudflare Email Routing 收信路由与 Resend（或 Cloudflare Email Sending）发信服务，再用外部邮箱互发一封测试信即可开始使用。

Cloudflare 免费计划与 Resend 免费额度即可覆盖个人日常使用，R2 对象存储按需开启。详细步骤见[部署指南](https://flaremail.arcinks.com/docs/zh/deployment)与[费用与准备](https://flaremail.arcinks.com/docs/zh/costs)。

## 使用文档

完整文档请访问 **[FlareMail 在线文档](https://flaremail.arcinks.com/docs/zh/introduction)**：

| 主题 | 文档 |
| --- | --- |
| 开始使用 | [认识 FlareMail](https://flaremail.arcinks.com/docs/zh/introduction) · [在线体验](https://flaremail.arcinks.com/docs/zh/experience) · [费用与准备](https://flaremail.arcinks.com/docs/zh/costs) · [部署邮箱](https://flaremail.arcinks.com/docs/zh/deployment) |
| 使用场景 | [个人域名邮箱](https://flaremail.arcinks.com/docs/zh/personal-mailbox) · [给助手一个邮箱](https://flaremail.arcinks.com/docs/zh/assistant-mailbox) |
| 配置 | [收信配置](https://flaremail.arcinks.com/docs/zh/receiving) · [发信配置](https://flaremail.arcinks.com/docs/zh/sending) · [配置与存储](https://flaremail.arcinks.com/docs/zh/configuration) · [管理员配置](https://flaremail.arcinks.com/docs/zh/administration) |
| 使用与集成 | [日常使用](https://flaremail.arcinks.com/docs/zh/usage) · [CLI / Agent](https://flaremail.arcinks.com/docs/zh/cli) |
| 维护与帮助 | [更新与恢复](https://flaremail.arcinks.com/docs/zh/updates) · [常见问题](https://flaremail.arcinks.com/docs/zh/faq) · [开源与许可](https://flaremail.arcinks.com/docs/zh/licenses) |
| 开发 | [本地开发](https://flaremail.arcinks.com/docs/zh/getting-started) |

## 本地开发

需要 Node.js ≥ 22.12 与 pnpm 10.34.5：

```sh
npx --yes pnpm@10.34.5 install --frozen-lockfile
npx --yes pnpm@10.34.5 dev
```

- `apps/web`：Vue 3、Vite 与 Element Plus 前端。
- `apps/worker`：Cloudflare Workers、Hono 后端与数据库迁移。

详细本地运行与模拟收信见[本地开发文档](https://flaremail.arcinks.com/docs/zh/getting-started)。提交代码前请运行测试与构建：

```sh
npx --yes pnpm@10.34.5 test:web
npx --yes pnpm@10.34.5 test:worker
npx --yes pnpm@10.34.5 build
```

## 反馈与贡献

- 交流与建议：[GitHub Discussions](https://github.com/arctan303/FlareMail/discussions)
- 问题反馈：[GitHub Issues](https://github.com/arctan303/FlareMail/issues)
- 安全漏洞：[SECURITY.md](SECURITY.md)

`main` 保持最新稳定版本，`dev` 用于日常开发；参与贡献请从 `dev` 切出分支，发版流程见 [RELEASING.md](RELEASING.md)。

## 许可证

FlareMail 自有源码采用 [MIT](LICENSE)，完整分发物整体按 **AGPL-3.0-or-later** 提供，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

FlareMail 是一方产品之一，维护者将其作为日常主力邮箱使用。
