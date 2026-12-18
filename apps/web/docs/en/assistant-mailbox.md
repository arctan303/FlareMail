# A mailbox for your assistant

Give your assistant an email address as an entry point for tasks and reference material. FlareMail provides a personal CLI API and MCP access: an assistant can query, read and reply to mail, or poll for new messages on its own schedule.

[CLI / Agent](/docs/en/cli) · [Try the mailbox interface](/inbox) · [Deploy your mailbox](/docs/en/deployment)

## Give the assistant mail access

Create an address in your instance and create a CLI Token in personal settings. Tokens are scoped (mail:read, mail:send, mail:modify), so you can grant only what the assistant needs. With that token, the assistant can read a mailbox overview, filter unread messages, fetch a message or attachment by ID, and send or reply to mail. The same token can connect to `/api/mcp` for equivalent MCP tools.

A token accesses its owner's data. To give an assistant its own account, create a separate member rather than sharing the administrator's token. Create separate tokens for different scripts or assistants so each can be revoked independently. The assistant can start with the mailbox overview to see each mailbox's unread count, domain status and default sender, then filter by `accountId`. HTML mail provides a readable body, and incremental queries reduce repeated full-list requests. See [CLI / Agent](/docs/en/cli) for endpoints and examples.

## Let the assistant fetch mail on demand

With its CLI Token, the assistant can call `GET /cli/emails` or the MCP tool `list_emails` to query messages, use `accountId` to choose a mailbox, and combine `unread`, `hasAtt`, `q` and the `afterId` incremental cursor to pull new mail. After reading bodies or attachments it can send and reply with the matching tools, while deciding its own polling interval and task queue.

FlareMail does not push or call back mail events. An assistant that needs to keep processing incoming mail can use `afterId` to poll at a low frequency and deduplicate by message ID; see [CLI / Agent](/docs/en/cli) for parameters and incremental rules.

## Check the integration

Your deployed version must include CLI and MCP support. Use the CLI Token or MCP tools to query the mailbox overview and message list, then send a message from an external mailbox and check body retrieval, attachment download and replies together. The assistant's runtime must be able to reach your mailbox site URL.

## Share your integration

Use [Discussions](https://github.com/arctan303/FlareMail/discussions) to describe your assistant, runtime environment and intended trigger behavior. For reproducible problems, include the version, steps and redacted query results in an [Issue](https://github.com/arctan303/FlareMail/issues).

Remove tokens, mailbox addresses and message contents from public feedback. Report security issues [privately](https://github.com/arctan303/FlareMail/security/advisories/new).
