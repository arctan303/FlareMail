# Changelog

## v1.2.1 — 2026-12-20

v1.2.1 新增可选的 **IMAP / SMTP 桥接（Beta）** 能力，配合一台额外 VPS 即可直接在手机或电脑自带邮箱客户端中收信、整理并按原别名回信；默认关闭，完全不影响无 VPS 单 Worker 轻量运行方式。

v1.2.1 introduces an optional **IMAP / SMTP Bridge (Beta)** companion service so you can pair FlareMail with an extra VPS to read, organize, and reply with original aliases directly from built-in mobile or desktop mail clients. Disabled by default with zero impact on serverless single-Worker usage.

### 新增与改进 / Added and improved

- **可选 IMAP / SMTP 桥接服务（`bridge/`，Beta）**：新增独立 Go 桥接守护进程（`emersion/go-imap/v2` + `emersion/go-smtp` + 纯 Go SQLite LRU 缓存），支持 IMAPS `993`（`IDLE` / `MOVE` / `UIDPLUS`，直接复用 `email_id` 作为稳定 IMAP UID，自动加载历史收件/已发送/30 天回收站邮件与附件，并去重客户端 `Sent APPEND`）、SMTPS `465` 与 Submission `587`（STARTTLS，走现有 FlareMail 发信通道，无需开放 25 端口）、内置 Let's Encrypt ACME HTTP-01 自动证书（兼容不发 TLS SNI 的移动端客户端）与外部证书挂载。
- **Optional IMAP / SMTP Bridge (`bridge/`, Beta)**: Added a standalone Go bridge daemon (`emersion/go-imap/v2`, `emersion/go-smtp`, pure-Go SQLite LRU cache) providing IMAPS `993` (`IDLE`, `MOVE`, `UIDPLUS`, reusing `email_id` as stable IMAP UIDs, syncing full inbox/sent/30-day trash history & attachments, deduplicating client `Sent APPEND`), SMTPS `465` and Submission `587` (STARTTLS via FlareMail's existing sending channel without port 25), built-in ACME HTTP-01 TLS with no-SNI mobile client fallback, and external certificate mount support.
- **多别名友好与双段鉴权**：客户端复用个人 CLI Token（应用专用密码，不暴露主密码，支持单设备吊销与权限范围限制）登录；主邮箱聚合登录时回复非主别名来信会自动按 `In-Reply-To` / `References` 切回原收件别名，也支持用具体别名独立登录；Worker 与 Bridge 之间使用实例级 `BRIDGE_SECRET` 做双段鉴权、防 SSRF 域名校验、禁止 3xx 重定向与异步新信秒级唤醒（`ctx.waitUntil` + 5 分钟兜底轮询）。
- **Multi-alias friendly & dual authentication**: Mail clients authenticate with personal CLI Tokens (app passwords with per-device revocation and scopes). Unified primary-email login automatically replies with the original received alias via `In-Reply-To` / `References`, and single-alias login is also supported. Worker ↔ Bridge communication enforces instance-level `BRIDGE_SECRET` dual auth, strict SSRF hostname validation, no-redirect outbound fetches, and async instant wake-ups (`ctx.waitUntil` + 5-minute fallback poll).
- **管理后台一键配置与连通性测试**：系统设置「邮件收发」新增「IMAP / SMTP 桥接（Beta · 可选）」双语卡片，支持开关、查看/重置敲门令牌、自动生成 `docker run` / `docker-compose.yml` 命令与「测试连接」验证。
- **Admin UI one-click setup & connectivity test**: Added the bilingual **IMAP / SMTP Bridge (Beta · Optional)** card under System Settings → Mail with toggle, secret reveal/rotate, generated `docker run` / `docker-compose.yml` commands, and **Test connection**.
- **CI 与多架构镜像工作流**：在 `ci.yml` 中增加 Go Bridge 测试与编译检查，新增 `.github/workflows/bridge-image.yml` 自动构建发布 `linux/amd64` + `linux/arm64` 多架构镜像至 `ghcr.io/arctan303/flaremail-bridge`。
- **CI & multi-arch GHCR image workflow**: Added a `bridge` test/build job to `ci.yml` and `.github/workflows/bridge-image.yml` to publish `linux/amd64` + `linux/arm64` images to `ghcr.io/arctan303/flaremail-bridge`.

### 数据库升级与 Beta 说明 / Database upgrade & Beta notice

- **Schema 1201（非阻断兼容升级）**：新增单例表 `bridge_config`。从 v1.2.0（Schema 1200）升级后现有收发与登录不受影响，管理员备份 D1 后在「系统设置 → 系统维护」一键升级至 1201 即可开启桥接；回退至 v1.2.0 无损兼容。
- **Schema 1201 (non-blocking compatible upgrade)**: Adds the singleton `bridge_config` table. Existing v1.2.0 (Schema 1200) instances continue working without interruption; back up D1 and apply patch 1201 in System Settings → Maintenance to enable Bridge. Rolling back to v1.2.0 remains lossless.
- **Beta 说明**：受限于测试设备与邮件客户端覆盖面，IMAP / SMTP 桥接目前标注为 Beta；如在特定客户端遇到兼容问题，欢迎在 GitHub Issues / Discussions 反馈。
- **Beta notice**: IMAP / SMTP Bridge is marked Beta due to limited test devices and mail clients; please report client compatibility issues in GitHub Issues / Discussions.

## v1.2.0 — 2026-12-19

v1.2.0 是面向“个人自建域名邮箱”定位的全新干净起点：全面收口历史数据库基线与兼容性包袱、精简 Worker 配置与限流绑定、新增一键同步升级工作流，并围绕个人日常使用精细打磨前端交互与双语文案。

v1.2.0 establishes a clean baseline for personal self-hosted domain email: squashing legacy schema migrations and compatibility shims, consolidating Worker configuration and rate-limit bindings, adding a GitHub Actions upstream sync workflow, and refining frontend interactions and bilingual copy for everyday personal use.

### 新增与改进 / Added and improved

- **干净的 Schema 1200 基线与单步升级**：全新安装直接一次性创建 20 张有效表、全部唯一/查询索引与 `1200` 基线标记，移除 46 步历史迁移瀑布流，大幅缩短首次初始化耗时；旧版以 v1.1.4（Schema **332**）为桥梁提供单步无损清理迁移（`332 → 1200`），原子重建 `setting` 表并刷新 KV 缓存。
- **Clean Schema 1200 baseline and single-step upgrade**: Fresh installations create the 20 active tables, all required unique/query indexes and the `1200` baseline in one pass instead of running 46 legacy migrations, cutting initial setup time dramatically. Existing instances upgrade via v1.1.4 (Schema **332**) using a single lossless cleanup migration (`332 → 1200`) that atomically rebuilds `setting` and refreshes KV cache.
- **Worker 配置收口与一键同步升级**：Wrangler 追踪配置精简为 3 份（根 `wrangler.jsonc`、`apps/worker/wrangler-dev.toml`、`apps/worker/wrangler-vitest.toml`），移除重复 `build.command` 消除 Cloudflare Workers Builds 二次构建，并移除 `* * * * *` 分钟级 Cron（每日清理改为安全小批量循环）。新增 `.github/workflows/sync-upstream.yml` 手动触发工作流，一键部署用户可在 GitHub 网页拉取新 Release Tag、自动保留自己的 `wrangler.jsonc` 资源 ID 并提 PR 合并。
- **Consolidated Worker configs and web-based sync workflow**: Tracked Wrangler configs are reduced to three files (root `wrangler.jsonc`, `apps/worker/wrangler-dev.toml`, `apps/worker/wrangler-vitest.toml`), duplicate `build.command` is removed to stop double builds in Workers Builds, and the per-minute `* * * * *` Cron is removed (daily cleanup now runs in safe batches). Added `.github/workflows/sync-upstream.yml` (`workflow_dispatch`) so Deploy-Button users can pull a target release tag in GitHub's web UI while preserving their `wrangler.jsonc` resource IDs via a PR.
- **限流绑定 10 合 3**：原生限流绑定合并为 `AUTH_RATE_LIMITER`（15/60s）、`SEND_RATE_LIMITER`（15/60s）与 `API_RATE_LIMITER`（300/60s，覆盖 Web 读写及 CLI/MCP），按路由前缀隔离限流 key 并保持 fail-closed，新部署自动带齐。
- **Consolidated rate-limit bindings (10 → 3)**: Native rate-limit bindings are unified into `AUTH_RATE_LIMITER` (15/60s), `SEND_RATE_LIMITER` (15/60s) and `API_RATE_LIMITER` (300/60s for Web reads/writes, CLI and MCP), isolated per route key and fail-closed.
- **个人邮箱 3 项刚需功能**：
  - 个人发件签名：支持按发件邮箱别名配置签名（`PUT /api/account/signature`，上限 2000 字符），写信自动附带且转义防 XSS。
  - 隔离区一键转正为别名：在未匹配来信列表/详情中一键将收件地址创建为新别名（`POST /api/unmatched/promote`）。
  - 查看原始信头与导出 `.eml`：入站捕获关键路由与认证头（`Received`、`Received-SPF`、`Authentication-Results`、`DKIM-Signature` 等，上限 16 KiB），邮件详情支持弹窗查看原始信头与下载 `.eml`（`GET /api/email/raw`）。
- **Three focused personal-mailbox capabilities**:
  - Per-address sending signatures (`PUT /api/account/signature`, up to 2,000 chars), auto-inserted in compose with HTML escaping.
  - One-click promote to alias from Quarantine (`POST /api/unmatched/promote`).
  - Raw headers viewer and `.eml` export (`GET /api/email/raw`), capturing key inbound routing/auth headers (`Received`, `Received-SPF`, `Authentication-Results`, `DKIM-Signature`, etc., up to 16 KiB).
- **前端交互全面精修与个人定位优化**：
  - 补齐 10 项真实键盘快捷键（列表 `J/K/Enter/S/D`、阅读页 `Esc/R/F/S/D`）与帮助弹窗 100% 一致；阅读页升级为 `/message/:id` 支持刷新保留与安全返回；
  - 移入回收站改为即时移除 + 5 秒撤销提示，补齐批量/悬停「标为未读」与右键动态星标文案；
  - 顶部邮箱筛选器支持就地新建别名、一键复制与显示昵称；打通个人设置与系统设置侧栏分组；桌面折叠侧栏升级为 56px 图标 Rail 并显示草稿角标；
  - 修复移动端边缘右滑手势冲突与写信 `100dvh` 安全区，增加移动端悬浮写信按钮；写信支持 4 秒防抖静默自动存本地草稿；统一草稿箱、回收站与隔离区操作体验；
  - 收敛多用户后台感与单封邮件双层工具栏，精简品牌设置细碎文案并保留 `/brand-preview` 预览页；补回设置页 5 处关键约束提示、清理冗余文案并修复 Google 未绑定指引路径。
- **Frontend UX and copy refinements**:
  - All 10 documented keyboard shortcuts now work (`J/K/Enter/S/D` in lists, `Esc/R/F/S/D` in message view); message view URLs persist as `/message/:id` with safe fallback navigation.
  - Moving messages to trash is instant with a 5-second Undo toast; added batch/hover mark-unread and dynamic star context menu labels.
  - Top mailbox filter supports inline alias creation, one-click copy and display names; unified Personal & System settings sidebar navigation; collapsed desktop sidebar is now a 56px icon rail with draft badge.
  - Fixed mobile edge-swipe gesture conflict and compose `100dvh` viewport overflow, added mobile compose FAB, added 4-second debounced local draft auto-save, and unified Drafts/Trash/Quarantine layouts.
  - Softened multi-tenant admin badges/bars, removed redundant single-message toolbars, simplified brand copy fields while keeping `/brand-preview`, restored 5 essential operational hints, trimmed filler copy and fixed the outdated Google binding path hint.

### 破坏性变更与清理 / Breaking changes and removals

- **移除的端点、功能与兼容回落**：
  - 移除旧 CLI 单 Token 接口 `POST /api/my/genCliToken` 与 `POST /api/my/revokeCliToken`（统一使用 `/api/my/cliTokens`）；
  - 移除附件旧字段别名 `savedAttachmentId`（统一使用 `attachmentId`）；
  - 移除敏感操作二次确认策略表 `admin_confirmation` 与设置卡片（高危操作改为固定 10 分钟 `recentAuth` 校验）；
  - 移除旧附件公开域名 `r2_domain`（`r2Domain`）配置项与历史外链自动改写；
  - 移除浏览器旧版无归属 IndexedDB 草稿认领入口、pre-330 单 Token UI 与未升级数据库时的非阻塞降级运行模式；
  - 移除旧 SHA-256 无迭代密码哈希登录回落与 13+ 处运行时 `PRAGMA`/`sqlite_master` 旧库探测；
  - 移除 8 个已废弃环境变量导入逻辑（`FLAREMAIL_ADMIN_EMAIL`、`FLAREMAIL_DOMAINS`、`FLAREMAIL_ALLOWED_ORIGINS`、`FLAREMAIL_TURNSTILE_SECRET`、`FLAREMAIL_GOOGLE_CLIENT_ID`、`FLAREMAIL_GOOGLE_CLIENT_SECRET`、`FLAREMAIL_OAUTH_ISSUER`、`FLAREMAIL_CLIENT_SECRET`）、残留死 OAuth Cookie 与零引用死代码/旧 Wrangler 模板（`wrangler-test.toml`、`wrangler.example.toml`）。
- **Removed endpoints, features and legacy shims**:
  - Removed legacy single CLI token endpoints `POST /api/my/genCliToken` and `POST /api/my/revokeCliToken` (use `/api/my/cliTokens`), and legacy attachment alias `savedAttachmentId` (use `attachmentId`).
  - Removed the `admin_confirmation` policy table/card (sensitive actions now use a fixed 10-minute `recentAuth` window), legacy public attachment domain `r2_domain` (`r2Domain`), legacy unowned IndexedDB draft claiming UI, pre-330 single-token UI, and non-blocking degraded mode for un-upgraded databases.
  - Removed legacy un-iterated SHA-256 password verification fallback, 13+ runtime `PRAGMA`/`sqlite_master` schema probes, 8 deprecated `FLAREMAIL_*` env var importers, unused OAuth Lax cookie code, and dead files/templates (`wrangler-test.toml`, `wrangler.example.toml`).

### 升级与限制 / Upgrade and limitations

- **前置要求**：旧版实例必须先在 **v1.1.4** 完成数据库升级至 **332**，并导出数据库备份后再升级至 v1.2.0。低于 332 的数据库会被启动门禁拦截并提示先升级至 v1.1.4。
- **限流绑定与配置更新**：老用户需将私有 Wrangler 配置或 Cloudflare Worker 中的旧 10~13 个限流绑定替换为 3 个新绑定（`AUTH_RATE_LIMITER`、`SEND_RATE_LIMITER`、`API_RATE_LIMITER`），移除 `* * * * *` Cron，并可安全清除 8 个旧 `FLAREMAIL_*` 环境变量。
- **休眠账号自检**：凡 v1.0 后登录过的账号均已自动升级 PBKDF2；升级前可运行 `SELECT email FROM user WHERE salt NOT LIKE 'pbkdf2-sha256$%' AND is_del = 0;` 检查是否存在从未登录过的休眠账号，若有则在升级后由管理员重置密码。
- **原地无损升级**：部署 v1.2.0 后打开站点将进入阻塞升级门禁，输入 `SETUP_SECRET`（如遗忘可通过 Cloudflare 控制台或 `wrangler secret put SETUP_SECRET` 安全重置）即可一键完成 `332 → 1200` 清理迁移；现有用户、邮箱、邮件、R2 附件、域名、发信通道、Google 登录、Turnstile 与多 CLI Token 全部保留。
- **Prerequisites**: Existing instances must upgrade their database to **332** on **v1.1.4** and export a full backup before upgrading to v1.2.0. Databases below 332 are blocked at startup until upgraded via v1.1.4.
- **Bindings & config update**: Replace the old 10–13 rate-limit bindings in private Wrangler configs or Cloudflare Worker settings with the three new bindings (`AUTH_RATE_LIMITER`, `SEND_RATE_LIMITER`, `API_RATE_LIMITER`), remove the `* * * * *` Cron, and optionally remove the 8 deprecated `FLAREMAIL_*` env vars.
- **Dormant password check**: Accounts signed in since v1.0 are already on PBKDF2. Before upgrading, run `SELECT email FROM user WHERE salt NOT LIKE 'pbkdf2-sha256$%' AND is_del = 0;` and reset any matched dormant accounts via admin after upgrading.
- **In-place lossless upgrade**: After deploying v1.2.0, open the site to complete the blocking `332 → 1200` upgrade using `SETUP_SECRET` (which can be safely reset anytime via Cloudflare Dashboard or `wrangler secret put SETUP_SECRET`). All users, mailboxes, messages, R2 attachments, domains, mail providers, Google sign-in, Turnstile settings and CLI tokens are preserved.

## v1.1.4 — 2026-12-18

本节覆盖 v1.1.3 之后的附件库、CLI/MCP 与隔离区改进，以及移除网站登录授权（OAuth Provider）、个人收件 Webhook 与休眠数据库结构，新增人机验证开关和设置页体验优化。

Changes since v1.1.3 cover the shared attachment library, CLI/MCP and quarantine refinements, the removal of website login authorization (OAuth Provider), personal inbox webhooks and dormant schema, new Turnstile controls, and settings UI improvements.

### 新增与改进 / Added and improved

- 统一站点图标来源为 `favicon.svg`：默认黑底圆角白信封，自动派生 192×192 与 512×512 PNG 供浏览器、PWA 与 iOS 主屏图标使用；上传自定义图标同样替换并派生 PNG，清理旧的 ico/png 残留文件。
- Unified site icons on favicon.svg (black rounded square with white envelope by default) and derive 192×192 and 512×512 PNGs for browser, PWA and iOS home-screen use; uploaded custom icons follow the same path and legacy ico/png files were removed.
- 附件库升级为 Web、CLI、MCP 共用的文件库：上传后获得内部文件 ID，可搜索、重命名、下载、删除，并在发信/回复中通过 `attachmentId` 引用；每封最多 10 个附件、单个内联 10 MiB、合计 20 MiB，引用发送不会重复上传 R2，删除库文件不影响已发送副本。CLI 新增 `GET/POST /cli/attachments`、`GET/DELETE /cli/attachments/:id`，Web 写信页支持批量上传、搜索、重命名、下载与从邮件移除。
- The attachment library is now shared by Web, CLI and MCP: uploads return an internal file ID that can be searched, renamed, downloaded, deleted and referenced as `attachmentId` when sending or replying. Limits remain 10 attachments, 10 MiB per inline file and 20 MiB total; referenced sends do not re-upload to R2, and deleting a library file keeps sent copies. CLI adds GET/POST /cli/attachments and GET/DELETE /cli/attachments/:id; Web compose supports multi-upload, search, rename, download and removal from a message.
- MCP 工具扩展至 11 个：新增 `list_attachments`、`download_attachment`、`upload_attachment`、`delete_attachment`、`delete_email`；`send_email`/`reply_email` 支持 `attachmentId` 引用与 `html` 正文，CLI/MCP 读工具与附件库操作使用独立限流额度。
- MCP expands to 11 tools with list_attachments, download_attachment, upload_attachment, delete_attachment and delete_email; send_email/reply_email accept attachmentId references and an optional html body, with dedicated rate limits for CLI/MCP reads and library operations.
- CLI 邮件详情返回 `cc`/`bcc` 数组与可推导的附件 `id`，回复引用显示发件人名称，支持 `html` 正文；附件库文件名搜索转义 LIKE 通配符，错误消息按 `Accept-Language` 本地化。
- CLI message details return cc/bcc arrays and derivable attachment IDs, reply quotes include the sender name, and sends accept an html body; library filename search escapes LIKE wildcards, and errors are localized from Accept-Language.
- 写信页回复/转发同样可将当前发件地址设为默认；未匹配隔离区详情只展示普通附件并支持管理员下载（始终按附件下载，不内联渲染）。
- Reply and forward on the compose page can also set the current sender as the default address; unmatched quarantine details show only regular attachments and allow administrators to download them (always downloaded as attachments, never rendered inline).
- 新增数据库补丁 332：人机验证（Turnstile）增加独立启用开关与失败次数阈值（1–20，默认 3；同一来源在 10 分钟内连续登录失败达到阈值后要求人机验证）；升级时已保存 Site Key 与 Secret 的实例自动保持启用。设置页「人机验证」改为“标题 + 开关”，启用时显示阈值输入，关闭开关不清除已保存密钥；关闭时登录接口不再下发 Site Key，旧版数据库继续按“配置密钥即启用、阈值 3”兼容运行。
- 移除网站登录授权（OAuth Provider）与个人收件 Webhook：删除对应管理卡片、接口、服务、公开文档及 3 个未使用的 OAuth 限流绑定；保留 Google 登录/绑定、CLI/MCP、附件库与 Resend 投递回传。已含 `webhook:manage` 的旧 CLI Token 继续可用，但新建 Token 不再提供该权限（仅 `mail:read`、`mail:send`、`mail:modify` 三项）。
- 新增数据库补丁 331：删除休眠的 `oauth_authorization_code`、`webhook_config`、`webhook_delivery` 表及索引，清理 `setting.oauth_provider_*` 与 `runtime_config.oauth_issuer`/`oauth_secret`/`legacy_imported` 列，并从现有 `cli_token.scopes` 中移除 `webhook:manage`。
- 未归属隔离区入口从侧栏移入「未匹配收件人」策略卡片的“查看隔离邮件”按钮；`/unmatched` 页面、`setting:query` 权限与后端接口保留。未匹配策略卡片简介与三个选项说明继续保留。
- 设置页体验优化：个人与系统设置页挂载自动填充防护（密码框使用 `new-password`，其余输入设为 `off`），避免浏览器误填与离开时误报未保存；卡片标题与图标统一居中对齐，修复人机验证卡片与设置列表图标空白；移除 Token 空态重复“创建 Token”按钮、数据库维护按钮的双加载圈及无意义辅助文案，保留必要的约束与帮助说明。
- Added database patch 332 with an independent Turnstile enable switch and failure threshold (1–20, default 3; a source that fails login 10 times within a window must pass Turnstile once the threshold is reached). Existing instances with a saved Site Key and Secret stay enabled on upgrade. The settings card now uses a title and switch, shows the threshold when enabled, keeps saved secrets when switched off, and stops exposing the site key while disabled; pre-332 databases keep the legacy behavior (active when keys exist, threshold 3).
- Removed website login authorization (OAuth Provider) and personal inbox webhooks: provider cards, APIs, services, public docs and three unused OAuth rate-limit bindings are gone; Google sign-in/binding, CLI/MCP, the attachment library and Resend delivery callbacks remain. Existing CLI tokens that include `webhook:manage` keep working, while new tokens can no longer grant it (only mail:read, mail:send and mail:modify remain).
- Added database patch 331: drops the dormant oauth_authorization_code, webhook_config and webhook_delivery tables and indexes, removes setting.oauth_provider_* and runtime_config.oauth_issuer/oauth_secret/legacy_imported, and removes webhook:manage from existing cli_token.scopes.
- The quarantine entry moved from the sidebar to a "View quarantined mail" button on the UnmatchedPolicyCard; the /unmatched page, setting:query permission and backend APIs stay. The policy card description and option descriptions remain visible.
- Settings UI improvements: the personal and system settings pages guard inputs against browser password autofill (new-password for passwords, off for others) to avoid wrong fills and false unsaved-leave warnings; card titles and icons align consistently, missing icons on the Turnstile card and settings lists are fixed; a duplicate create-Token button in the empty state, double loading spinners on database maintenance buttons and meaningless helper text were removed while constraint and help texts stay.

### 修复 / Fixes

- 缺少必需的原生限流绑定时接口直接返回 503（fail closed），不再回退应用内频控；部署模板、开发与测试 Wrangler 配置（`wrangler.jsonc`、`wrangler.example.toml`、`wrangler-dev.toml`、`wrangler-test.toml`、`wrangler-vitest.toml`）补齐 `CLI_RATE_LIMITER` 与 `BRAND_ASSET_RATE_LIMITER`。
- Endpoints fail closed with 503 when a required native rate-limit binding is missing instead of falling back to in-app limiting; deployment, dev and test Wrangler configs (wrangler.jsonc, wrangler.example.toml, wrangler-dev.toml, wrangler-test.toml, wrangler-vitest.toml) add CLI_RATE_LIMITER and BRAND_ASSET_RATE_LIMITER.
- 修复未匹配收件人策略在旧开关关闭时未按 `reject`/`drop`/`quarantine` 生效的问题；站内投递副本显式标记未读，drop 不再产生错误 503 或残留记录。
- Fixed unmatched-recipient policies not honoring reject/drop/quarantine when the legacy flag is off; internal delivery copies are explicitly unread, and drop no longer produces a 503 or stray rows.
- 修复手机端主屏/PWA 图标仍显示旧蓝白图标的问题，并移除登录页对已删除 favicon 文件的引用。
- Fixed the old blue-and-white icon still appearing on mobile home-screen/PWA tiles, and removed references to the deleted favicon file from the login page.

### 升级与限制 / Upgrade and limitations

- 已有实例先备份数据库并保留现有 Worker、D1/KV/R2、私有配置与 Secret；不要再次点击部署按钮创建替代实例。部署后由管理员在「系统设置 → 系统维护」应用数据库补丁至 **332**；从更早版本升级会按顺序应用缺失的补丁。部署代码不会自动迁移数据库。
- 补丁 331 不可逆：会删除休眠的 OAuth 授权码、个人 Webhook 配置/投递表及相关列，并从现有 CLI Token 权限范围移除 `webhook:manage`（其余权限与原 Token 值不变）；应用前必须先导出数据库备份。应用 331 后回退到 v1.1.3，已移除的网站登录授权、个人 Webhook 与旧运行时 OAuth 配置接口会不可用；核心邮件收发、Google 登录与 Resend 投递回传不受影响，修复请使用新版本。
- 补丁 332 为增量：新增 `turnstile_enabled` 与 `turnstile_failure_threshold`，已有 Site Key + Secret 的实例自动回填为启用；未应用 332 的旧库继续使用旧行为，设置页会提示升级。
- 实例的 Wrangler 配置需包含 `CLI_RATE_LIMITER`（建议 120/分钟）与 `BRAND_ASSET_RATE_LIMITER`（建议 10/分钟）原生限流绑定（缺失时相关接口返回 503）；附件库使用补丁 329 与 R2 绑定。真实 IPv6 投递回调与助手唤醒仍需真实环境联调。
- Back up the database and preserve the existing Worker, D1/KV/R2 resources, private configuration and secrets; do not use the deploy button again to create a replacement instance. After deployment, an administrator must apply database patches through **332** under System settings → Maintenance; upgrades from older versions apply missing patches in order. Deploying code does not migrate the database.
- Patch 331 is irreversible: it drops the dormant OAuth authorization-code and personal webhook config/delivery tables with their columns and removes webhook:manage from existing CLI token scopes (other scopes and token values stay). Export a database backup first. Rolling back to v1.1.3 after applying 331 makes the removed web login authorization, personal webhooks and legacy runtime OAuth configuration endpoints fail; core mail, Google sign-in and Resend delivery callbacks are unaffected. Fix forward with a new release.
- Patch 332 is additive: it adds turnstile_enabled and turnstile_failure_threshold, and backfills enabled=1 for instances that already have a Site Key and Secret. Databases without 332 keep the legacy behavior and the settings page prompts for an upgrade.
- Instance Wrangler configuration needs the CLI_RATE_LIMITER (suggested 120/min) and BRAND_ASSET_RATE_LIMITER (suggested 10/min) native rate-limit bindings; related endpoints return 503 when missing. The attachment library relies on patch 329 and the R2 binding. Real IPv6 delivery callbacks and assistant wake-up still require live-environment integration testing.

## v1.1.3 — 2026-12-17

本节覆盖 v1.1.2 之后的公开文档声明、邮件发送与常用附件改进、CLI 多 Token/权限范围与 MCP 接入。

Changes since v1.1.2 cover public documentation content signals, mail sending and saved attachments, CLI token scopes and MCP access.

### 新增与改进 / Added and improved

- CLI Token 支持创建多个独立 Token（最多 10 个），每个可设置名称、权限范围（`mail:read`、`mail:send`、`mail:modify`、`webhook:manage`）和可选过期时间；网页可按 Token 单独吊销并查看最近使用时间。修改密码、解绑 Google、封禁或删除账号、主邮箱迁移、域名改名等身份变更会撤销该用户全部 CLI Token。
- CLI supports up to 10 independent named tokens with scopes (mail:read, mail:send, mail:modify, webhook:manage) and optional expiry. Revoke each token separately in the Web UI and see its last use. Identity changes (password change, Google unlink, account ban or deletion, primary-address migration, domain rename) revoke all CLI tokens for that user.
- 新增 `GET /api/cli/overview`，一次返回发信额度、有效默认发件与各邮箱的启用状态和未读数；邮件列表与详情补充 `accountId`、`mailbox` 归属，列表支持 `hasAtt` 筛选，标记已读接口可传 `unread:true` 标记未读。
- Added GET /api/cli/overview with send quota, effective default sender and per-mailbox status and unread counts. Email list and detail include accountId and mailbox ownership, the list supports hasAtt filtering, and the read endpoint accepts unread:true to mark a message unread.
- 新增无状态 MCP 接入 `POST /api/mcp`（Streamable HTTP 的 JSON-RPC 2.0 薄适配层），提供 `mailbox_overview`、`list_emails`、`read_email`、`mark_email_read`、`send_email`、`reply_email` 六个工具，复用 CLI Token 权限范围与频控。
- Added a stateless MCP endpoint at POST /api/mcp (a thin Streamable HTTP JSON-RPC 2.0 adapter) with six tools — mailbox_overview, list_emails, read_email, mark_email_read, send_email, reply_email — reusing CLI token scopes and rate limits.
- CLI 发信与回复支持附件（Base64；每封最多 10 个、单件最多 10 MiB、合计最多 20 MiB）；省略 `accountId` 时使用网页个人设置中的默认发件地址，未设置或不可用时回退到可用的主邮箱或其他邮箱。
- CLI send and reply accept attachments (Base64; up to 10 per message, 10 MiB each, 20 MiB total). When accountId is omitted, the Web default sender is used, falling back to the primary or another available mailbox when unset or unusable.
- 写信支持「常用附件」：可将文件保存为账号下的私有复用附件，写信时按引用添加到邮件，同一账号下的各个发件地址共用列表；移除常用条目不影响已发出邮件中的附件。需要 R2 绑定与数据库补丁 329。写信顶栏可将当前发件地址设为默认。
- Compose adds saved attachments: store reusable private files under your account and add them to a message by reference; all sender addresses in the account share the list, and removing a library entry does not affect attachments in sent mail. Requires an R2 binding and database patch 329. The compose header can set the current sender as default.
- 公开文档的 robots.txt 声明 Content-Signal（search=yes、ai-input=yes、ai-train=no）。
- Public docs robots.txt declares Content-Signal (search=yes, ai-input=yes, ai-train=no).

### 修复 / Fixes

- 修复附件下载路径中转义字符的解码、Base64 内容的校验边界，以及非安全扩展名写入附件 key 的问题。
- Fixed decoding of escaped characters in attachment download paths, Base64 validation edge cases, and attachment keys generated from unsafe file extensions.

### 升级与限制 / Upgrade and limitations

- 已有实例先备份，更新原仓库并保留现有 Worker、D1/KV/R2、私有配置和 Secret；不要再次点部署按钮创建替代实例。部署后由管理员在「系统设置 → 系统维护」应用数据库补丁至 **330**；从更早版本升级会依次应用 328、329、330。多 Token 与权限范围需要 330；升级前仍可使用原有单个 Token，邮箱概览与 MCP 也可用该 Token 访问。升级时原有单个 CLI Token 自动迁移为名为「默认」、拥有全部四项权限的 Token，原 Token 值继续有效，无需修改已有脚本。
- Back up existing instances, update their original repository, and preserve the Worker, D1/KV/R2, private configuration and secrets. Do not use the deploy button again to create a replacement. After deployment, an administrator must apply database patches through **330** under System settings → Maintenance; upgrading from older versions applies 328, 329 and 330 in order. Multiple scoped tokens require 330; before upgrading, the existing single token still works with existing endpoints as well as mailbox overview and MCP. On upgrade, the existing single CLI token migrates to a "Default" token with all four scopes and keeps its value, so existing scripts keep working.
- 330 会清空旧的 `user.cli_token` 字段。应用 330 后回退到 v1.1.2，旧代码无法读取新表，原 CLI Token 会失效，需恢复新版后继续使用或重新创建；未应用 330 时旧版单 Token 仍可使用原有接口以及邮箱概览与 MCP，多 Token 相关设置会提示升级。本次不新增 Wrangler 配置项，保留 v1.1.2 起的每日与每分钟 Cron；数据库补丁不会随代码部署自动执行。
- Patch 330 clears the legacy user.cli_token column. Rolling back to v1.1.2 after applying 330 makes old code unable to read the new table, so existing CLI tokens stop working until the new version is restored or tokens are recreated. Before 330 is applied, the legacy single token keeps working with existing endpoints, mailbox overview and MCP, while multi-token settings prompt for an upgrade. This release adds no Wrangler configuration requirements; retain the daily and minute Cron schedules introduced in v1.1.2. Deploying code does not automatically apply database patches.
- 应用 330 前先导出数据库备份。完整实例备份与恢复工具不包含浏览器草稿，Worker Secret 与 SETUP_SECRET 也不包含在备份内，另行保管。
- Export a database backup before applying 330. The complete instance backup and recovery tools do not include browser drafts, Worker secrets or SETUP_SECRET; protect those separately.

## v1.1.2 — 2026-10-20

本节覆盖 v1.1.1 之后的域名管理、邮件生命周期、备份工具及文档界面改进。

Changes since v1.1.1 cover domain management, mail lifecycle, backup tools and documentation improvements.

### 新增与改进 / Added and improved

- 邮箱域名支持修改、停用/重新启用、无关联时删除及整域邮箱迁移。操作前预览影响和冲突；迁移保留前缀、用户与邮箱身份、历史邮件和附件，目标地址占用时整次阻止，不自动合并。停用后停止新增地址与收发，仍可登录阅读历史。
- Manage mail domains through renaming, disable/enable, deletion of unreferenced domains and whole-domain migration. Preview impacts and conflicts first. Migration preserves prefixes, user/mailbox identity, history and attachments; occupied target addresses block the entire operation without merging. Disabled domains stop new addresses and mail flow while retaining sign-in and history.
- 新增30天回收站、恢复与彻底删除；已删除别名可单独恢复，保留邮箱身份和历史，并检查域名、归属和配额。可选择新邮件的默认发件地址。
- Added 30-day Trash with restore and permanent deletion. Deleted aliases can be restored individually while preserving identity and history, subject to domain, ownership and quota checks. Choose a default sender for new messages.
- Web与CLI支持To/Cc/Bcc和回复全部，保留草稿收件角色并校验总收件人。纯站内邮件直接投递；含任一站外收件人时整封由发信服务处理，保留公开To/Cc，避免重复投递，接收方看不到密送名单。
- Web and CLI support To/Cc/Bcc and Reply all, retain recipient roles in drafts and validate combined recipients. Purely internal mail uses direct delivery. Messages with any external recipient use the sending provider for the entire envelope, preserving public To/Cc without duplicate delivery or exposing Bcc to recipients.
- 管理员可执行DNS检查和显式收发测试，分别判断配置、服务商接受及真实收发结果。Resend签名投递回传记录逐收件人事件，处理重复与乱序；发件详情可查看，Cloudflare没有同类回传时明确显示未验证。网页补齐清除Resend Key入口。
- Administrators can inspect DNS and run explicit send/receive tests, distinguishing configuration, provider acceptance and actual delivery. Signed Resend callbacks record per-recipient events with duplicate and ordering safeguards, visible in sent-mail details. Cloudflare channels without equivalent callbacks remain unverified. The Web UI also supports clearing a Resend key.
- 新增本地完整实例备份、校验、空实例恢复及KV/R2对象迁移工具。备份覆盖D1、持久KV和必要对象，校验摘要及引用；迁移保留源对象，验证目标后再安排切换。联系人往来支持继续加载更早历史。
- Added local full-instance backup, verification, empty-instance restore and KV/R2 object migration tools. Backups cover D1, persistent KV and required objects with checksum/reference verification. Migration retains source objects and verifies targets before a planned cutover. Contact history can load earlier correspondence.
- 文档新增搜索、章节目录定位和提示框，改进中英、深浅色与手机阅读；补齐收信排查及已有部署仓库的具体更新步骤。
- Documentation adds search, section navigation and callouts, with improved bilingual, light/dark and mobile reading. Receiving troubleshooting and concrete update steps for existing deployment repositories are expanded.

### 修复 / Fixes

- 修复纯站内收件未触发已配置的自动转发。转发使用收件方发信通道及额度，以收件邮箱发信并将Reply-To设为原发件人，保留正文和附件、不带出Bcc；失败保留站内原信并显示提示，不要求原发件人重发。
- Fixed configured automatic forwarding for purely internal mail. Forwarding uses the recipient's sending channel and quota, sends from their mailbox with Reply-To set to the original sender, preserves body and attachments, and omits Bcc. Failures retain the internal message with a visible notice, without asking the sender to resend.
- 邮件Webhook恢复本地图标并分开配置、维护与投递记录；管理员DNS、真实收发与投递回传分卡，加载失败归属各自设置，改善窄屏操作。
- Restored local icons and separated mailbox webhook configuration, maintenance and delivery records. Administrator DNS, live mail tests and delivery callbacks use separate cards with correctly scoped errors and improved narrow-screen controls.

### 升级与限制 / Upgrade and limitations

- 已有实例先备份，更新原仓库并保留现有Worker、D1/KV/R2、私有配置和Secret；不要再次点部署按钮创建替代实例。部署后由管理员在「系统设置 → 系统维护」应用数据库补丁至 **329**。域名新动作需328，回收站和新增发送/投递保护需329；旧已删邮件从升级时起给予30天保留期。
- Back up existing instances, update their original repository, and preserve the Worker, D1/KV/R2, private configuration and secrets. Do not use the deploy button again to create a replacement. After deployment, an administrator must apply database patches through **329** under System settings → Maintenance. Domain actions require 328; Trash and new send/delivery safeguards require 329. Previously deleted messages receive a fresh 30-day grace period at upgrade.
- 在实例实际使用的Wrangler配置中保留每日Cron并加入`* * * * *`，以便及时重试通知和分批清理过期邮件；仅更新仓库里的公共模板不会更新私有构建配置。数据库补丁不会随代码部署自动执行。
- Retain the daily Cron and add `* * * * *` in the instance's effective Wrangler configuration for timely notification retries and bounded expired-mail cleanup. Updating only the public template does not update private build configuration. Deploying code does not automatically apply database patches.
- 主邮箱迁移后使用新地址和原密码重新登录，并重新生成CLI Token。代码回退不会还原已迁移地址，旧代码不执行域名停用保护；不要依赖回退恢复已永久删除的邮件。
- After primary-address migration, sign in with the new address and original password and regenerate CLI tokens. Code rollback does not reverse address migration, and older code does not enforce disabled domains. Rollback cannot recover permanently deleted messages.
- 完整备份和对象迁移需要实例停写；恢复仅支持新的空资源，并撤销旧会话/CLI与未兑换授权、取消待重试通知及清除Resend回传密钥。秘密和浏览器草稿另行保管。真实IPv6回调与助手唤醒仍待接收端联调。
- Full backup and object migration require offline writers. Restore accepts only new empty resources, revokes old sessions/CLI and unredeemed grants, cancels pending notifications, and clears the Resend callback secret. Protect Worker secrets and browser drafts separately. Real IPv6 callbacks and assistant wake-up still require receiver-side integration testing.

## v1.1.1 — 2026-10-13

本节包含 v1.1.0 之后的安全加固、邮件 Webhook、CLI 改进与双语文档优化。

Changes since v1.1.0 include security hardening, mail webhooks, CLI improvements and bilingual documentation.

### 新增与改进 / Added and improved

- 收件 Webhook：按自己的收件邮箱配置，在外部来信和站内投递保存完成后通知接收端。网页与 CLI 共同管理启停、删除、密钥轮换、测试、投递记录和失败重试；可选择通知全部发件人或地址白名单。
- Incoming webhooks: Configure each of your mailboxes to notify a receiver after external or internal mail is saved. The Web and CLI share enable/disable, deletion, secret rotation, tests, delivery records and retries, with a choice of all senders or an address allowlist.
- 回调仅发送事件 ID、邮件 ID 和收件邮箱，通过独立共享密钥验证。通知有限重试，失败不影响收信；接收端按事件 ID 去重、自行排队处理，正文仍使用个人 CLI Token 获取。
- Callbacks carry only the event ID, mail ID and mailbox, authenticated with a separate shared secret. Bounded retries do not affect mail receipt. Receivers deduplicate by event ID and queue their own work; message bodies remain accessible through the personal CLI token.
- CLI 列表新增未读过滤与 afterId 增量查询，搜索覆盖主题、地址、文本及 HTML 源文；详情新增可读 body 和正文来源 bodySource，保留原纯文本 text，改善纯 HTML 邮件读取。
- CLI lists add unread filters and afterId incremental queries. Search covers subjects, addresses, text and HTML source. Details add a readable body and bodySource while preserving the original text, improving access to HTML-only messages.
- README 与中英 Docs 按个人域名邮箱重新组织，突出无需 VPS、在线体验、网页部署和助手接入；移除 README 邮箱大截图，新增费用与准备，说明 Cloudflare 免费计划与 Resend 免费额度的组合及使用条件。
- Reorganized the README and bilingual Docs around a personal domain mailbox: no VPS, direct online experience, Web deployment and assistant access. Removed the large README mailbox screenshot and added costs and preparation, including the Cloudflare free-plan and Resend free-allowance combination and its conditions.
- 中文 README 增加英文简介，公开入口统一为 flaremail.arcinks.com；新增个人邮箱与助手收信的中英场景指南。Pages 为全部公开文档生成可直接阅读的 HTML、规范链接、语言对应链接、分享摘要和站点地图；体验邮箱与正式邮箱继续禁止索引。
- Added an English introduction to the Chinese README and unified public links at flaremail.arcinks.com, with bilingual guides for personal and assistant mailboxes. Pages generates readable initial HTML, canonical and language links, sharing metadata and a sitemap for all public documents; the experience mailbox and real mailbox remain excluded from indexing.
- 开发与发版规则统一为 dev 累积开发、完整候选审查验证、通过 PR 合入 main，再创建不可变版本标签与正式 Release；明确准备请求、发版执行和平台部署各自的授权边界。
- Aligned development and release rules around accumulated dev changes, full-candidate review and validation, a pull request into main, and immutable tags with a formal Release. Clarified authorization for preparation, release execution and platform deployment.

### 安全与修复 / Security and fixes

- 凭据撤销：更换 Google 绑定保留发起会话并撤销其他网页会话；解绑撤销个人 CLI Token；改密原子作废尚未兑换的 OAuth 授权码并保护并发发行/兑换。Google 更换绑定保护需要数据库 326 更新。
- Credential revocation: Replacing a Google link preserves the initiating session and revokes other browser sessions; unlinking revokes the personal CLI token; password changes atomically invalidate unused OAuth codes and guard concurrent issuance/redemption. Google-link replacement protection requires database update 326.
- 本地草稿按稳定用户 ID 隔离，有归属的旧草稿可恢复迁移，无归属旧草稿隐藏并提供主动认领；会话过期保留草稿，主动退出仅清理当前用户的草稿与附件。
- Local drafts are isolated by stable user ID. Attributed legacy drafts migrate recoverably; unattributed drafts stay hidden until explicitly claimed. Session expiry preserves drafts, while explicit logout clears only the current user's drafts and attachments.
- 加固邮件 HTML、摘要、预览和编辑器解析，保持远程图片需明确同意；验证码提取采用线性处理，私有内嵌附件先检查额度并复用重复对象读取。
- Hardened mail HTML, snippets, previews and editor parsing while retaining explicit consent for remote images. Verification-code extraction uses linear processing; private inline attachments are checked against quotas before reads, and repeated references share object retrieval.
- 新内容边界：链接最长 8192 字符，超限保留文字并取消点击；单表最多 10000 展开格、单格行/列跨度最多 100，超限保留文本行列分隔；Web/CLI 发送与回复整包最多 32 MiB，流式拒绝超限，现有附件规则不变。
- New content boundaries: Links allow up to 8192 characters, retaining text without a clickable destination above the limit. Tables allow 10000 expanded cells and cell row/column spans up to 100, retaining text separators above the limit. Web/CLI send and reply bodies allow 32 MiB with streamed rejection; existing attachment rules remain unchanged.

### 升级与兼容性 / Upgrade and compatibility

- 数据库目标版本由 325 升至 **327**：326 补充凭据撤销保护，327 增加 Webhook 数据结构。更新前备份数据库、附件和配置；部署后由管理员在“系统设置 → 系统维护”应用补丁，保留原邮件、成员和存储资源。
- The target schema advances from 325 to **327**: 326 adds credential-revocation protection, and 327 adds webhook storage. Back up the database, attachments and configuration before updating, then apply patches under System settings → Maintenance while keeping existing mail, members and storage resources.
- 未配置 Webhook 时不会发送通知，也不补发历史邮件。地址白名单仅匹配 From 邮箱，不代表发件人身份认证；通知次数不等于助手启动次数。配置变更取消旧版本排队事件，已在途请求无法撤回。
- No webhook notifications are sent without configuration, and historical mail is not replayed. Address allowlists match the From mailbox and do not authenticate sender identity; notification counts do not equal assistant invocations. Configuration changes cancel queued events from older revisions, but cannot recall requests already in flight.
- CLI 保留原响应封装与 text 字段，新增字段与查询参数可按需采用。现有实例需要升级至 327 才能使用 Webhook；仅回滚代码不会撤销数据库补丁。
- The CLI retains its response envelope and text field; new fields and query parameters are optional. Existing instances need schema 327 for webhooks. Rolling back code does not undo database patches.
- 已有定制 Wrangler 配置需保留每日任务并加入每分钟 `* * * * *` Cron，以及时补发失败通知；公开模板已包含该配置。完整升级步骤见中英更新文档。
- Existing custom Wrangler configurations should retain the daily task and add an every-minute `* * * * *` Cron for timely webhook recovery. Public templates already include it. See the bilingual update guide for the complete upgrade steps.

### 验证与已知限制 / Validation and known limitations

- 安全加固此前通过 Worker 451/451、Web 147/147、正式/Pages 构建及真实编辑器 92/92；16 项修复已完成独立审查。本次完整 1.1.1 候选独立审查通过，覆盖新增链接、表格和发送整包 3 项边界，并独立通过 Worker 59 项、Web 8 项专项验证。
- Earlier security validation passed Worker 451/451, Web 147/147, production/Pages builds and 92/92 real-editor checks; sixteen fixes completed independent review. Independent review of the complete 1.1.1 candidate passed, including the three new link, table and request-body boundaries, with 59 Worker and 8 Web focused checks independently passing.
- Webhook 变更通过 Worker 469/469、Web 148/148、部署配置检查、双构建和浏览器验收，独立审查的修复项已关闭。真实 IPv6 回调与助手唤醒仍需接收端联调；发版不自动升级实例数据库，补丁须由管理员应用。
- Webhook changes passed Worker 469/469, Web 148/148, deployment configuration checks, both builds and browser checks; independent review fixes are closed. Real IPv6 callbacks and assistant wakeups still need receiver integration. A release does not automatically upgrade instance databases; administrators must apply the patches.
- 双语公开文档与搜索分享变更通过 Web 153/153、正式/Pages 构建、36 篇文档产物检查及浏览器验证；dev Worker 和 Pages 预览部署已回验成功，匿名邮件与 Webhook 配置接口仍要求认证。
- Bilingual documentation and search/share changes passed 153/153 Web tests, production/Pages builds, checks for 36 document artifacts and browser verification. Dev Worker and Pages preview deployments were verified successfully; anonymous access to mail and webhook configuration still requires authentication.

## v1.1.0 — 2026-09-23

本版本覆盖上一稳定版之后 `main` 到 `dev` 的完整变更；此前仅准备、未发布的 v1.0.4 内容一并纳入 v1.1.0。

This release includes the complete `main`-to-`dev` change range since the previous stable release, including work prepared for v1.0.4 that was never published.

### 新增 / Added

- **会话列表与阅读**：收件箱、已发送和星标列表将同一回复链收纳为一个入口，按会话分页，在发件人后显示邮件数量。存在未读来信时整个入口呈现未读；打开会话会标记其中的来信已读，最新邮件展开，历史往返可按时间查看。
- **Conversation lists and reading**: Inbox, Sent and Starred group a reply chain into one entry, paginate conversations and show message counts beside senders. An unread incoming message makes the conversation unread; opening it marks incoming messages read, expands the latest message and provides chronological history.
- **主题与引用**：归组同时检查消息回复关联和主题，兼容重复 `Re:`、中文回复前缀；仅主题相同不会合并，中途改题会另起会话。阅读页统一主题随正文滚动，各封原始主题保留在详情；历史引用默认折叠并限制多级缩进，保留原文。
- **Subjects and quotes**: Grouping requires reply links and matching subjects, recognizes repeated `Re:` and Chinese reply prefixes, and starts a separate conversation when the subject changes. Matching subjects alone do not merge mail. A shared heading scrolls with the conversation; original subjects remain in message details. Historical quotes collapse with bounded indentation while retaining their content.
- **草稿与自动刷新**：写信增加“保存草稿”，收件人未填也可保存，正文和附件一起持久化。收件箱默认每 30 秒检查新邮件，隐藏或离线时暂停，返回页面或恢复网络时立即检查；保留当前分页、滚动位置和正在进行的勾选操作。
- **Drafts and automatic updates**: Compose adds Save draft, including incomplete recipient fields, with body and attachments persisted together. Inbox checks every 30 seconds by default, pauses when hidden or offline, and checks on return or reconnection while preserving paging, scrolling and active selections.
- **未读与撤销**：列表和阅读页可重新标未读；标已读提供 5 秒撤销，列表批量操作作用于当前文件夹及邮箱筛选内的会话邮件。发送提供 5 秒撤销窗口，倒计时开始前保存恢复草稿，并防止重复开启发送及刷新丢失待处理内容。
- **Unread and undo**: Lists and message details can mark mail unread. Mark-as-read offers a five-second undo window; list actions affect conversation messages within the current folder and mailbox filter. Sending offers a five-second undo window, saves a recovery draft before the countdown, and guards against concurrent sends and loss of pending content on reload.
- **Reply-To**：升级数据库后，新收件保存并展示 Reply-To；Web 和 CLI 回复优先使用来信指定的回复地址，回复已发送邮件使用原收件人。
- **Reply-To**: After the schema upgrade, incoming mail stores and displays Reply-To. Web and CLI replies prefer the sender's designated reply addresses; replying to sent mail targets its original recipients.

### 修复与优化 / Fixed and improved

- 修复草稿/回复切换及编辑器重建时的旧内容覆盖、回复身份和收件人选择、正文同步与附件保存；CLI 纯文本发信和回复正确转义 HTML。
- Fixed stale content when switching drafts/replies or rebuilding the editor, sender/recipient selection, body synchronization and attachment persistence. CLI plaintext sends and replies now escape HTML correctly.
- 修复草稿单封删除误用服务器邮件接口、批量删除遗留附件；保存或删除失败保留内容并提示。修复后台刷新期间翻页/手动刷新被忽略，以及结果返回后滚动位置倒退。
- Fixed draft-row deletion calling the server mail API and batch deletion leaving attachments behind, with visible failure feedback. Fixed foreground paging/refresh being ignored during background updates and scroll position jumping backward afterward.
- 修复筛选、分页和升序下的新邮件检测游标；后台请求串行调度并丢弃过期范围响应。
- Corrected new-mail cursors across filters, pages and ascending order; background checks run serially and discard responses for obsolete scopes.
- 区分投递服务内部 ID 与 RFC Message-ID，保留回复的 In-Reply-To/References 链。Resend 排队期间 Message-ID 暂未生成时最多查询三次、整体最多五秒，不重复发送；已受理但关联元数据缺失时提示已发送及会话关联限制，真实投递不确定仍保留警告。
- Distinguished provider IDs from RFC Message-ID values and preserved In-Reply-To/References chains. Resend metadata lookups retry at most three times within five seconds while queued, without resending. Accepted mail with missing threading metadata shows sent feedback and a threading limitation; genuine delivery uncertainty still warns.
- 优化窄屏工具栏、分页、批量选择、星标和复制反馈；邮件详情可复制地址，附件下载显示进度并防重复点击。数据库维护页更清晰地展示当前/目标版本、待升级补丁和升级状态。静态体验页同步会话和草稿行为，中英使用/发信文档同步更新。
- Improved narrow-screen toolbars, paging, bulk selection, starring and copy feedback. Message details support address copying and attachment download progress with duplicate-click protection. Database maintenance presents current/target versions, pending patches and upgrade status more clearly. The static experience and bilingual usage/sending guides reflect the new workflows.

### 安全与维护 / Security and maintenance

- 入站原始邮件限制为 25 MiB、附件最多 50 件、解码后附件总量最多 18 MiB；超限邮件在业务持久化和转发前拒绝。
- Incoming raw mail is limited to 25 MiB, 50 attachments and 18 MiB of decoded attachments; oversized messages are rejected before business persistence or forwarding.
- 登录、安装验证/升级与 OAuth Token 请求体使用 16 KiB 流式上限，完整安装使用 64 KiB；覆盖缺失或虚假的 Content-Length 及分块请求。
- Login, setup verification/upgrade and OAuth token bodies use streamed 16 KiB limits; full setup uses 64 KiB, including missing/misleading Content-Length and chunked bodies.
- 回复/转发引用重新净化 HTML、转义元数据并默认阻断远程图片；当前用户的本地草稿和附件仅在显式退出登录时清理，刷新、401 或自然过期继续保留。
- Reply/forward quotes are sanitized, metadata is escaped and remote images are blocked by default. Browser-local drafts and attachments are cleared only on explicit logout, surviving refreshes, 401 responses and natural session expiry.
- 成员权限统一由服务端一处定义；已兑换 OAuth 授权码在保持不可重放的前提下保留 30 天审计窗口。完善权限回归测试、遗留表说明及 `dev` → 验证批准 → `main`/标签/Release 发布流程。
- Member permissions use one server-side definition. Redeemed OAuth codes remain non-replayable while retained for a 30-day audit window. Permission regression tests, legacy-table documentation and the `dev` → validated approval → `main`/tag/Release process were strengthened.

### 升级、兼容性与限制 / Upgrade, compatibility and limitations

- 数据库目标版本从 **324 升至 325**，新增 `email.reply_to`。部署前备份 D1 与附件对象；部署后管理员在“系统设置 → 系统维护”执行数据库更新。旧 schema 继续兼容基本收发，但历史未保存的 Reply-To 无法自动恢复。
- The target schema advances from **324 to 325**, adding `email.reply_to`. Back up D1 and attachment objects before deployment; afterward, apply the database update under System settings → Maintenance. Basic mail operations remain compatible with the old schema, but historical Reply-To values that were never stored cannot be recovered automatically.
- 回复头缺失或供应商未返回 RFC Message-ID 时，会话关联可能不完整；超大会话/扫描达到保护上限时界面会提示。草稿仍只保存在当前浏览器；自动更新采用轮询。累计邮箱容量配额尚未实现。
- Threading may be incomplete when reply headers or provider RFC Message-ID values are unavailable; the UI reports conversation/scan limits. Drafts remain browser-local, updates use polling, and cumulative mailbox storage quotas are not implemented.
- 验证基线：Worker **324**、Web **121**、部署脚本 **5** 项通过；正式版与 Pages 构建、产物页面/资源冒烟及草稿删除浏览器验证通过。未重新执行线上真实收发；附件浏览器上传验收受工具限制，保存事务有自动测试覆盖。构建仍有既有的大分块提示。
- Validation baseline: **324 Worker**, **121 Web** and **5 deployment-script** tests passed, along with production/Pages builds, artifact route/asset smoke checks and browser draft-deletion verification. Live delivery was not rerun; browser attachment-upload verification was limited by tooling, with persistence covered by automated tests. Existing large-chunk build warnings remain.
- 本 Release 发布源码，不代表已经部署 Cloudflare Worker/Pages 或执行生产数据库迁移。
- This Release publishes source code; it does not imply Cloudflare Worker/Pages deployment or production database migration.

## v1.0.3 — 2026-09-20

### 新增 / Added

- **主题与个性化定制 / Theme & Accent Customization**:
  - 新增外观主题卡片（`ThemeCard`），支持浅色（Light）、深色（Dark）及跟随系统（System）模式切换。
  - 支持自定义品牌强调色（Accent Color），提供多套精选预设色板与自定义拾色，并引入首屏快速注入防闪烁脚本（`theme-init.js`）。
  - Added `ThemeCard` component supporting Light, Dark, and System theme modes.
  - Added custom brand accent color picker with presets, persistent local storage, and an anti-flicker pre-bundle boot script (`theme-init.js`).
- **设置页分区导航 / Section-based Settings Navigation**:
  - 个人设置页面重构为独立分区卡片布局（个人资料 Profile、外观 Theme、邮箱别名 Mailboxes、安全验证 Security 等），提升配置效率与移动端可读性。
  - Refactored settings page into dedicated section-based cards (Profile, Theme, Mailboxes, Security) with improved responsive navigation and drawer support.

### 优化 / Improved

- **交互微动效与过渡体系 / Micro-interactions & Transition System**:
  - 引入完整的物理动效令牌体系（`--motion-instant`、`--motion-fast`、`--motion-base`、`--ease-spring`）。
  - 全局交互元素（按钮、图标、卡片等）接入 `:active` 物理按压弹性反馈（`translateY(1px) scale(0.985)`）。
  - 主工作区路由视图引入平滑的 `page-fade-slide` 页面淡入位移过渡。
  - 写信弹窗接入 `modal-scale` 弹性缩放过渡，消除窗口突兀弹出的生硬感。
  - 设置与系统设置 Tab 切换接入 `tab-fade` 柔和渐变过渡。
  - 骨架屏注入顺滑的扫光动画（Shimmer），首屏加载 Loading 增加淡出过渡。
  - 星标按钮增加点击脉冲放大动画，验证码与口令复制增加瞬时绿色脉冲反馈。
  - Introduced design tokens for motion durations and easing curves across the web application.
  - Added physical active press feedback (`translateY(1px) scale(0.985)`) for interactive buttons, icons, and cards.
  - Implemented `page-fade-slide` transitions for main workspace view navigation.
  - Implemented `modal-scale` elastic scale animations for the compose email modal dialog.
  - Added `tab-fade` soft fading transitions for settings and system settings tabs.
  - Added shimmering sweep animations to skeleton rows and smooth fade-out to initial app loading.
  - Enhanced star toggle with pulse animations and verification code copy with instant feedback.
- **邮件列表已读与未读视觉区分度 / Email List Read & Unread Visual Hierarchy**:
  - 遵循纸墨风格设计理念（不使用小圆点），完全通过温润色阶与文字层级实现清晰区分。
  - 未读邮件使用高亮纯白背景（`var(--surface)`），发件人与主题加粗浓黑（`font-weight: 700; color: var(--text-strong)`），时间以品牌色醒目呈现。
  - 已读邮件采用信纸柔和灰背景（`var(--paper-soft)`），发件人与主题呈雅致淡灰（`var(--faint)`），悬停（hover）时平滑提亮并恢复浓墨清晰度。
  - Strengthened visual contrast between read and unread emails without introducing unread dots.
  - Unread emails feature pure white highlighted surface background, bold dark ink typography (`font-weight: 700; color: var(--text-strong)`), and accent-highlighted timestamps.
  - Read emails feature soft paper gray background (`var(--paper-soft)`) and muted ink typography (`var(--faint)`), smoothly brightening and restoring text contrast on hover.

## v1.0.2 — 2026-09-18

### Added

- Deploy to Cloudflare entry in the bilingual README and Docs, with a public root Worker configuration and installation-secret guidance.
- Deployment-launcher regression tests covering existing instance configuration, explicit configuration and local development protection.

### Improved

- New-installation guides prioritize the browser deployment flow and Web setup; command-line deployment remains available as an advanced route.
- Update guides explain how to preserve the existing database, storage bindings and customized configuration when updating a deploy-button instance.

### Validation scope

- Local builds and Worker packaging were verified. Cloudflare deployment-form secret collection, remote resource provisioning and repository ID writeback still require an end-to-end platform check.

## v1.0.1 — 2026-09-18

### Optimized

- Docs page experience: refreshed documentation page design with clean white aesthetics, enlarged brand identity, streamlined navigation, and smoother page/theme/language transition animations.
- Docs directory structure: renamed the primary documentation group to "Quick start" (快速开始) to provide a clearer initial onboarding path.
- Code syntax highlighting: added lightweight zero-dependency token coloring for shell commands, JSON, HTTP requests, and JavaScript in documentation code blocks.

## v1.0.0 — 2026-09-17

First formal release of FlareMail, an invitation-based private mailbox on your own domain.

### Included

- A single Cloudflare Worker serves the Web interface, API and incoming mail handler; D1/KV are required and R2 object storage is optional.
- Multiple domains and mailbox addresses, mail reading and organization, composing, replies, forwarding, attachments, contacts and browser-local drafts.
- Administrator-created invited members, per-user mail access, Web setup, centralized settings and custom branding.
- Chinese/English interfaces, light/dark appearance, responsive layout, keyboard shortcuts and PWA installation.
- Personal CLI / Agent tokens and optional first-party OAuth authorization; optional linked Google sign-in and Turnstile verification.
- Resend sending by default, with optional Cloudflare Email Sending (Beta).
- A separate static Pages experience with sample data and bilingual Docs.

### Before deployment

- Configure receiving DNS/routing and verify the selected sending provider; test delivery with an external mailbox.
- Browser drafts do not synchronize across devices. IMAP, POP3 and SMTP client access are not provided.
- Back up D1 and attachment/brand objects separately before upgrades or storage changes. Current database schema: 324.

[中文部署文档](https://flaremail-demo.pages.dev/docs/zh/deployment) · [English deployment guide](https://flaremail-demo.pages.dev/docs/en/deployment)
