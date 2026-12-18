# 给助手一个独立邮箱

为自己的助手分配一个邮箱地址，让邮件成为任务和资料的入口。FlareMail 提供个人 CLI API 与 MCP 接入：助手可以查询、读取和回复邮件，也可以按需拉取新邮件并安排后续处理。

[了解 CLI / Agent](/docs/zh/cli) · [体验邮箱界面](/inbox) · [部署自己的邮箱](/docs/zh/deployment)

## 先让助手能读写邮件

在自己的实例中创建助手使用的邮箱地址，并在个人设置创建 CLI Token。Token 按权限范围授权（mail:read、mail:send、mail:modify），可只授予助手需要的权限；助手通过该 Token 查询邮箱概况、筛选未读邮件、按 ID 获取正文或附件，以及发送和回复邮件。同一 Token 也可连接 `/api/mcp` 使用相同能力的 MCP 工具。

Token 访问所属用户的数据。若要让助手只使用自己的账号，应为它创建独立成员，而不是共用管理员的 Token。可以为不同脚本或助手分别创建 Token，各自独立吊销。助手可先调用邮箱概览查看每个子邮箱的未读数、是否启用与默认发件，再按 `accountId` 筛选；HTML 邮件提供可读正文，增量查询可以减少反复拉取完整列表。接口与示例见 [CLI / Agent](/docs/zh/cli)。

## 由助手按需拉取邮件

助手使用自己的 CLI Token 调用 `GET /cli/emails` 或 MCP 的 `list_emails` 查询邮件列表，按 `accountId` 区分邮箱，结合 `unread`、`hasAtt`、`q` 与 `afterId` 增量游标拉取新邮件；读取正文或附件后再通过发送、回复工具处理，并由助手自行安排轮询频率与任务队列。

平台不会主动推送或回调邮件事件。助手若需要持续处理来信，可按自己的节奏用 `afterId` 低频补查，并按邮件 ID 去重；具体参数与增量规则见 [CLI / Agent](/docs/zh/cli)。

## 联调时确认什么

部署版本需要包含 CLI 与 MCP 能力。先用 CLI Token 或 MCP 工具查询邮箱概览和邮件列表，再从外部邮箱发送一封邮件，检查正文读取、附件下载和回复是否连贯。助手运行环境需要能访问你的邮箱站点地址。

## 分享接入结果

欢迎在 [Discussions](https://github.com/arctan303/FlareMail/discussions)介绍所接入的助手、运行环境以及希望怎样触发处理。发现可复现的问题时，在 [Issues](https://github.com/arctan303/FlareMail/issues)附版本、步骤和已脱敏的查询结果。

公开反馈请隐去 Token、邮箱地址和邮件正文；安全问题使用[私密报告](https://github.com/arctan303/FlareMail/security/advisories/new)。
