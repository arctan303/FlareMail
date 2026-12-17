# CLI / Agent

使用个人 CLI Token，让脚本或 Agent 通过 CLI 或 MCP 管理自己的邮件。上方填写邮箱站点地址后，本页接口与命令会自动使用该地址；从个人设置打开时会自动带入。

## 获取 Token

在真实邮箱的 **个人设置 → 安全与凭证 → CLI & Agent** 中管理 Token。可以创建多个 Token（最多 10 个），每个 Token 有独立名称、权限范围和可选的过期时间。Token 仅在创建时显示一次，服务端仅保存哈希；可按 Token 单独吊销，吊销后立即失效。

所有请求（包括附件下载）使用以下请求头：

```http
Authorization: Bearer <YOUR_CLI_TOKEN>
```

### 权限范围

创建 Token 时至少选择一项权限（默认仅 `mail:read`），网页提供「只读」「邮件读写」「全部权限」预设，也可逐项勾选：

| scope | 允许的操作 | 覆盖接口 |
| --- | --- | --- |
| `mail:read` | 读取邮箱概况、邮件与附件 | `GET /cli/overview`、`GET /cli/accounts`、`/cli/emails`、`/cli/emails/:id`、`/cli/attachments/:key` |
| `mail:send` | 发送新邮件、回复邮件 | `POST /cli/emails/send`、`/cli/emails/:id/reply` |
| `mail:modify` | 标记已读/未读、移入废纸篓 | `PUT /cli/emails/:id/read`、`DELETE /cli/emails/:id` |
| `webhook:manage` | 管理收件 Webhook | `/cli/webhooks/*` 全部接口 |

缺少接口所需权限时返回 403；Token 无效、已吊销或已过期返回 401。Token 列表会显示最近使用时间（服务端约每小时更新一次）与到期时间，到期后 Token 自动失效。

数据库升级到 v3.30（补丁 330）后启用多 Token。升级前只能使用单个 Token（网页保留生成、轮换与吊销）；升级时现有 Token 会自动迁移为名为「默认」、拥有全部四项权限的 Token，原 Token 值继续有效，无需修改已有脚本。修改密码、解绑 Google 账号、封禁或删除账号、主邮箱迁移、域名改名等身份变更会撤销该用户的全部 CLI Token，需要重新创建。

本站不会读取或保存 Token。请在本地替换命令中的占位符。体验站使用模拟数据，不提供真实 CLI API，Token 设置仅展示。

## 快速开始

以下多行 curl 使用 Bash / POSIX shell 续行语法。Windows 可在 Git Bash 执行；PowerShell 使用 curl.exe，并把命令合为一行或改用 PowerShell 的续行语法。

先查看邮箱概况、默认发件与未读数：

```sh
curl 'https://mail.example.com/api/cli/overview' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

列出自己的邮箱：

```sh
curl 'https://mail.example.com/api/cli/accounts' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

从响应中取得邮箱 `id`，查询该邮箱的收件箱：

```sh
curl 'https://mail.example.com/api/cli/emails?page=1&size=20&type=0&accountId=1' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>'
```

## 接口列表

下列接口仅访问 Token 所属用户的数据。把 `:id` 替换为邮件 ID，`:key` 替换为附件 key。

| 方法 | 完整地址 | 所需权限 | 用途 |
| --- | --- | --- | --- |
| GET | https://mail.example.com/api/cli/accounts | `mail:read` | 列出邮箱，返回 id、email、name（最多 50 个） |
| GET | https://mail.example.com/api/cli/overview | `mail:read` | 用户发信额度、默认发件与邮箱级状态/未读数 |
| GET | https://mail.example.com/api/cli/emails | `mail:read` | 查询邮件列表 |
| GET | https://mail.example.com/api/cli/emails/:id | `mail:read` | 邮件纯文本正文与附件元信息 |
| GET | https://mail.example.com/api/cli/attachments/:key | `mail:read` | 下载附件，继续携带 Bearer Token |
| POST | https://mail.example.com/api/cli/emails/send | `mail:send` | 发送纯文本邮件，可带附件 |
| POST | https://mail.example.com/api/cli/emails/:id/reply | `mail:send` | 回复并引用原邮件，可带附件 |
| PUT | https://mail.example.com/api/cli/emails/:id/read | `mail:modify` | 标记已读；可选 JSON Body `{"unread":true}` 标记为未读 |
| DELETE | https://mail.example.com/api/cli/emails/:id | `mail:modify` | 移入废纸篓（软删除） |

`/cli/webhooks/*` 的全部接口需要 `webhook:manage`，详见下文收件 Webhook。

默认配置按用户共享频控：查询、读取、标记与删除等共用 EMAIL_RATE_LIMITER（60 次/分钟），发送与回复共用 SEND_RATE_LIMITER（10 次/分钟），同用户的相关 Web 操作也计入对应额度。实际取决于实例绑定配置；未绑定时使用应用回落频控，不能把这些数字当作每个接口的独立额度。

## 邮箱概览

`GET /cli/overview` 一次返回当前用户的发信额度、有效默认发件与所有未删除邮箱的概况，适合助手先了解有多少个邮箱、每个邮箱有多少未读，再决定查询哪个邮箱。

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

`email` 是登录邮箱，`sendCount`/`sendLimit` 是当日已用与上限，`defaultSendAccountId` 是省略 `accountId` 发信时实际使用的邮箱（没有可用发件邮箱时为 null）。

每个邮箱包含 `id`、`email`、`name`、`isDefaultSend`、`isPrimary`、`domainEnabled` 与 `unreadCount`。`isDefaultSend` 表示是否为上述有效默认发件，而不是数据库中的历史勾选标记；`isPrimary` 表示是否为登录邮箱；`domainEnabled` 表示所属域是否启用可发信；`unreadCount` 为收件箱未读数。`GET /cli/accounts` 保持原有的 `id`、`email`、`name` 精简字段不变。

## 查询邮件

| 参数 | 说明 |
| --- | --- |
| page | 页码，默认 1，整数且 ≥ 1 |
| size | 每页数量，默认 20，范围 1–50 |
| type | 0 为收件箱（默认），1 为已发送 |
| accountId | 可选，正整数，按自己的邮箱 ID 筛选；省略则查询自己的所有邮箱 |
| q | 可选，搜索主题、发件人、收件人、发件人名称、text 正文与 HTML 源文；最多 48 字节 UTF-8。不是附件或语义搜索，HTML 标签/实体可能影响匹配 |
| unread | 可选，true 仅未读，false 仅已读；省略则全部 |
| hasAtt | 可选，true 仅带附件的邮件，false 仅不带附件的邮件；省略则全部。按有效普通附件（type=0、status=0）判断，与网页 `has_att` 筛选一致 |
| afterId | 可选，非负整数，仅返回 ID 大于该值的邮件，按 ID 升序；用于增量补查 |

列表与详情都返回 `accountId` 与 `mailbox`（邮件所属邮箱地址）；即使该邮箱已从账号列表删除，历史邮件仍保留原地址归属。响应使用 `code`、`message`、`data` 包装。示例：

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

邮件详情新增原 MIME 纯文本 `text`、`bodySource`（html 或 text）。`body` 有可读 HTML 时优先转换 HTML，保留段落、列表及链接目标；否则使用 text。不会加载远程内容、执行 HTML 或识别图片文字。附件包含 `filename`、`size`、`mimeType`、`url`；相对 `url` 使用邮箱站点地址拼接，继续携带 Token 下载。

增量补查从 `afterId=0&page=1` 开始，处理完一页再持久化 `nextAfterId`，随后用新游标继续请求 `page=1`。空列表或游标未前进时结束本轮，稍后再查。若较早邮件仍保存附件，`scanPending=true`，游标不会越过它；较晚邮件可能重复返回，按邮件 ID 去重。afterId 模式只允许 page=1。省略 afterId 时仍按 ID 降序。未读状态会变化，补齐所有邮件时不要加 unread 过滤。

## 收件 Webhook

数据库升级到 v3.27 后可用，调用方 Token 需具备 `webhook:manage` 权限。默认无配置、不通知，每个邮箱独立配置。个人设置 → 安全与凭证 → 邮件 Webhook 与 CLI 管理同一份设置，无需先在网页创建。

| 方法 | 地址（在 /api 下） | 用途 |
| --- | --- | --- |
| GET | /cli/webhooks/:accountId | 读取设置与 revision，不返回已有密钥 |
| PUT | /cli/webhooks/:accountId | 完整设置 revision、url、enabled、mode、allowlist、可选 secret |
| DELETE | /cli/webhooks/:accountId?revision=当前值 | 删除设置及密钥，取消排队事件；保留版本号避免旧操作覆盖新设置 |
| POST | /cli/webhooks/:accountId/secret | 传 {"revision":当前值}，轮换密钥 |
| POST | /cli/webhooks/:accountId/test | 测试已保存端点，停用时也可测试 |
| GET | /cli/webhooks/:accountId/deliveries | 最近 50 条；用返回的 nextBefore 作为 before 继续分页 |
| POST | /cli/webhooks/:accountId/deliveries/:eventId/retry | 重试 24 小时内、配置版本仍一致的 failed 事件 |

先 GET 取得 revision（从未配置为 0），再 PUT。必须明确选择 mode：`all` 通知所有发件人，`allowlist` 通知指定地址；空列表不通知，未匹配邮件仍正常接收。列表最多 100 个完整邮箱，去首尾空格、不区分大小写、匹配 MIME From 邮箱地址，不匹配显示名称。**这只是地址过滤，不是发件身份认证或防冒充保证**；邮件内容不因此成为可信指令。

```sh
curl --fail-with-body -sS -X PUT 'https://mail.example.com/api/cli/webhooks/1' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"revision":0,"url":"https://assistant.example.com/mail","enabled":true,"mode":"allowlist","allowlist":["owner@example.com"]}'
```

URL 仅接受公网 HTTPS 域名与 443 端口，不接受 IP 字面量、内网域名、URL 内凭据或片段，不跟随重定向。域名可解析到 IPv6；真实 Worker 到 IPv6 端点的连通性仍需部署后测试。secret 为独立的 32–256 个无空格可打印 ASCII 字符，不能复用 CLI Token。首次不传时自动生成，只在生成/轮换响应显示一次；之后修改不传即保留，读取和投递记录不返回密钥。

外部来信和站内投递在邮件及附件保存完成后 POST 以下 JSON（v1 字段契约，接收端应忽略未知字段）：

```json
{"event":"email.received","eventId":"稳定事件ID","emailId":1001,"mailbox":"xiaoa@example.com"}
```

请求头 `X-FlareMail-Webhook-Secret` 携带共享密钥；JSON 通知不包含邮件正文、附件或 CLI Token。接收端验证密钥，按 eventId 去重，可靠入队后尽快返回任意 2xx，再用自己的 CLI Token 按 emailId 取正文。`webhook.test` 的 emailId 为 null，不应当成新邮件。每封邮件一个事件，助手自行排队、合并和决定唤醒；已确认仅表示接收端 HTTP 确认，不表示助手已完成，也不自动标记已读。

立即尝试通知，失败由每分钟 Cron 补发（每轮最多 3 个）。单次超时 8 秒，每个自动周期最多 5 次，间隔约 1 分钟、5 分钟、30 分钟、2 小时，受调度/积压影响；创建后最多重试 24 小时。确认丢失可能导致重复投递，eventId 不变；手动重试开启新一轮有限尝试，复用事件 ID。

记录包含 pending/sending/delivered/failed/cancelled、attempts、httpStatus、固定 error 原因及时间，终态 7 天后清理，不保存目标响应正文。测试/重试共用发送频控，其余共用查询频控。任何配置修改都会增加 revision 并取消旧版本待发事件，不补发历史邮件；已在途的 HTTP 请求无法撤回。409 时先刷新再决定修改。通知失败不影响收信，可用 afterId 低频补查。

## 发送与回复

新邮件必须提供 `to`、`subject`、纯文本 `body` 和 `requestId`。`to` 可为单个地址或地址数组，`cc`、`bcc` 为可选地址数组，合计最多 20 个去重地址。`accountId` 可指定发件邮箱，省略时使用网页个人设置中的默认发件地址。未设置或该地址无法使用时，优先选可用的主邮箱，其次选其他可用邮箱。

新邮件和回复均支持可选的 `attachments` 数组。每项提供 `filename`、Base64 编码的文件内容 `content`，以及可选的 MIME 类型 `contentType`（默认为 `application/octet-stream`）。每封最多 10 个附件，解码后单件最多 10 MiB、合计最多 20 MiB。完整请求最多 32 MiB，发信通道还可能有更低的上限。CLI 附件和 Cc/Bcc 使用数据库补丁 329。详见[发信配置](/docs/zh/sending)。

回复默认采用原有单独回复规则；传 `"replyAll":true` 使用Reply-To和原To/Cc，并排除自己的地址；不自动添加Bcc。发件人的详情保留自己的Bcc，收件人的详情不返回Bcc。删除进入30天回收站，可在网页恢复。相同requestId复用不同收件人、正文或附件会返回409，重试必须保持原请求内容。

```sh
curl 'https://mail.example.com/api/cli/emails/send' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"to":"recipient@example.com","subject":"Hello","body":"File attached","requestId":"cli-send-20260917-0001","attachments":[{"filename":"hello.txt","content":"SGVsbG8K","contentType":"text/plain"}]}'
```

回复须提供 `requestId`，可附带 `body` 和新附件。服务器使用原邮件所属邮箱，原邮箱已删除时采用上述默认发件规则，并生成 `Re:` 主题、引用原文；不接受手动指定回复发件邮箱的参数。

```sh
curl 'https://mail.example.com/api/cli/emails/1001/reply' \
  -H 'Authorization: Bearer <YOUR_CLI_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data '{"body":"Thanks!","requestId":"cli-reply-20260917-0001","attachments":[{"filename":"reply.txt","content":"VGhhbmtzIQo=","contentType":"text/plain"}]}'
```

发送和回复的 `data` 返回 `id`、`status`、`requestId`、`warning`。检查 `status` 与 `warning` 判断投递结果，不只看请求成功。

每次新发送或回复生成新的 `requestId`，由 16–128 个字母、数字、下划线或连字符组成。超时重试时复用原值和原请求内容，以避免重复投递。网页默认发件地址变更后，原样重试仍使用发送记录中的发件地址。

status 是数字：0 收件、1 已发送、2 已送达、3 退信、4 投诉、5 延迟、6 保存中、7 未知收件人、8 失败。服务商接受请求不等于收件方已进主收件箱，继续检查 warning 与实际收件。

## MCP 接入

同一个 CLI Token 也可通过 MCP 使用：`POST https://mail.example.com/api/mcp`，继续携带 `Authorization: Bearer <YOUR_CLI_TOKEN>`。服务端是无状态 Streamable HTTP 的 JSON-RPC 2.0 薄适配层，不创建会话、不发送 SSE 事件流；`GET`/`DELETE` 返回 405，通知（无 `id`）返回 202。工具复用 CLI 的权限范围与频控。

| 工具 | 所需权限 | 参数与说明 |
| --- | --- | --- |
| `mailbox_overview` | `mail:read` | 无参数；返回与 `GET /cli/overview` 相同的数据 |
| `list_emails` | `mail:read` | `accountId`、`type`、`unread`、`q`、`afterId`、`page`、`size`、`hasAtt`，语义与 `GET /cli/emails` 一致 |
| `read_email` | `mail:read` | `emailId`；返回正文、附件元信息与归属，不改变已读状态 |
| `mark_email_read` | `mail:modify` | `emailId`，可选 `unread`（默认 false 标已读，true 标未读） |
| `send_email` | `mail:send` | `to`、`subject`、`body` 必填；可选 `cc`、`bcc`、`accountId`、`requestId`、`attachments`；省略 `accountId` 使用默认发件，省略 `requestId` 自动生成 |
| `reply_email` | `mail:send` | `emailId` 必填；可选 `body`、`replyAll`、`cc`、`bcc`、`requestId`、`attachments`；沿用原邮件所属邮箱，不接受切换回复身份的参数 |

`tools/list` 只返回当前 Token 权限范围内的工具；`tools/call` 会再次校验权限，缺少权限返回 JSON-RPC 错误码 `-32003` 与所需 scope。未知工具或参数类型错误返回 `-32602`。

工具执行失败（如邮件不存在、参数校验失败、频控）以 MCP 工具错误返回：`result.isError` 为 true，文本内容是 `{"error":"...","status":400}` 形式的 JSON。附件下载仍使用 `GET /cli/attachments/:key` 并携带同一 Token。MCP v1 不提供删除、Webhook 管理或邮箱管理工具。

## Agent 指令

复制下面的英文指令给 Agent，再在你自己的安全环境中填入 Token。指令中的地址与上方站点一致；页面语言切换不改变指令的默认英文。

<!-- CLI_AGENT_PROMPT -->

## 错误与重试

| code | 处理方式 |
| --- | --- |
| 200 | 请求成功，继续检查 data 中的投递状态 |
| 400 | 参数不合法，修正后重试；不要盲目重发 |
| 401 | Token 无效、已吊销或已过期，重新检查或重新创建 Token |
| 403 | 当前 Token 缺少该接口所需的权限范围（scope）；检查 Token 权限或换用具备该权限的 Token，不要重试 |
| 404 | 邮件或附件不存在或当前用户无权访问 |
| 409 | 同一 requestId 正在处理或结果暂不确定；等待并核对已发送，复用原值重试，不换新值盲目重发 |
| 429 | 触发频控，退避等待后重试 |
| 503 | 发信通道暂不可用或服务维护，稍后重试并复用 requestId |

请勿将 Token 写入公开仓库、文档链接或分享的命令。
