import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import { markInstalled } from './installed-instance';
import cryptoUtils from '../src/utils/crypto-utils';

const PASSWORD = 'mcp-fixture-password';
const OWNER = 'cli-mcp-owner@example.com';
const WORK = 'cli-mcp-work@example.com';
const DISABLED = 'cli-mcp-disabled@disabled.test';
const OUTSIDER = 'cli-mcp-outsider@example.com';
const allow = { limit: async () => ({ success: true }) };
const runtime = {
	...env,
	SETUP_SECRET: undefined,
	LOGIN_RATE_LIMITER: allow,
	EMAIL_RATE_LIMITER: allow,
	SEND_RATE_LIMITER: allow,
	SETUP_RATE_LIMITER: allow,
	SETUP_STATUS_RATE_LIMITER: allow,
};
const context = () => { const values = new Map(); return { env: runtime, get: key => values.get(key), set: (key, value) => values.set(key, value) }; };

async function api(path, { method = 'GET', body, rawBody, cookie, token } = {}) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request('http://localhost/api' + path, {
		method,
		headers: {
			Origin: 'http://localhost',
			'Accept-Language': 'en',
			...(body === undefined && rawBody === undefined ? {} : { 'Content-Type': 'application/json' }),
			...(cookie ? { Cookie: cookie } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : rawBody !== undefined ? { body: rawBody } : {}),
	}), runtime, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function mcp(payload, { token, rawBody, method = 'POST', runtimeEnv = runtime, headers = {} } = {}) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request('http://localhost/api/mcp', {
		method,
		headers: {
			Origin: 'http://localhost',
			'Accept-Language': 'en',
			Accept: 'application/json, text/event-stream',
			...(payload === undefined && rawBody === undefined ? {} : { 'Content-Type': 'application/json' }),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		...(payload !== undefined ? { body: JSON.stringify(payload) } : rawBody !== undefined ? { body: rawBody } : {}),
	}), runtimeEnv, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function rpc(method, params, options = {}) {
	const response = await mcp({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }, options);
	return { status: response.status, headers: response.headers, body: await response.json() };
}

async function callTool(name, args, token = allToken, runtimeEnv = runtime) {
	const response = await rpc('tools/call', { name, arguments: args }, { token, runtimeEnv });
	return { status: response.status, body: response.body };
}

function toolData(body) {
	expect(body.error).toBeUndefined();
	expect(body.result?.isError).not.toBe(true);
	return JSON.parse(body.result.content[0].text);
}

function toolError(body) {
	expect(body.error).toBeUndefined();
	expect(body.result?.isError).toBe(true);
	return JSON.parse(body.result.content[0].text);
}

let ownerId, outsiderId, primaryId, workId, disabledId, outsiderAccountId;
let ownerCookie, readToken, sendToken, modifyToken, webhookToken, allToken;
let incomingId, workEmailId, disabledEmailId, outsiderEmailId;

async function createToken(name, scopes) {
	const response = await api('/my/cliTokens', { method: 'POST', cookie: ownerCookie, body: { name, scopes } });
	expect(response.status).toBe(200);
	return (await response.json()).data.token;
}

async function insertEmail({
	userId = ownerId,
	accountId = primaryId,
	type = 0,
	unread = 0,
	subject = 'fixture',
	text = 'fixture body',
	sendEmail = 'sender@outside.test',
	toEmail = OWNER,
	attachment = false,
} = {}) {
	const row = await env.db.prepare(`INSERT INTO email(user_id, account_id, type, status, send_email, to_email, subject, text, unread, is_del, name)
		VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 0, 'Sender') RETURNING email_id AS emailId`)
		.bind(userId, accountId, type, sendEmail, toEmail, subject, text, unread).first();
	if (attachment) {
		await env.db.prepare(`INSERT INTO attachments(user_id, email_id, account_id, key, filename, mime_type, size, status, type)
			VALUES (?, ?, ?, ?, 'mcp-fixture.txt', 'text/plain', 5, 0, 0)`)
			.bind(userId, row.emailId, accountId, `attachments/mcp-${row.emailId}.txt`).run();
	}
	return row.emailId;
}

beforeAll(async () => {
	await dbInit.migrate(context());
	await markInstalled(env, ['example.com', 'disabled.test'], ['http://localhost']);
	const material = await cryptoUtils.hashPassword(PASSWORD);
	const owner = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,0) RETURNING user_id AS userId')
		.bind(OWNER, material.hash, material.salt).first();
	ownerId = owner.userId;
	const outsider = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,0) RETURNING user_id AS userId')
		.bind(OUTSIDER, material.hash, material.salt).first();
	outsiderId = outsider.userId;
	primaryId = (await env.db.prepare('INSERT INTO account(email,user_id,name) VALUES (?,?,?) RETURNING account_id AS accountId')
		.bind(OWNER, ownerId, 'Owner').first()).accountId;
	workId = (await env.db.prepare('INSERT INTO account(email,user_id,name) VALUES (?,?,?) RETURNING account_id AS accountId')
		.bind(WORK, ownerId, 'Work').first()).accountId;
	disabledId = (await env.db.prepare('INSERT INTO account(email,user_id,name) VALUES (?,?,?) RETURNING account_id AS accountId')
		.bind(DISABLED, ownerId, 'Disabled').first()).accountId;
	outsiderAccountId = (await env.db.prepare('INSERT INTO account(email,user_id,name) VALUES (?,?,?) RETURNING account_id AS accountId')
		.bind(OUTSIDER, outsiderId, 'Outsider').first()).accountId;
	await env.db.prepare("UPDATE managed_domain SET enabled = 0 WHERE domain = 'disabled.test'").run();
	const login = await api('/login', { method: 'POST', body: { email: OWNER, password: PASSWORD } });
	expect(login.status).toBe(200);
	ownerCookie = login.headers.get('set-cookie').split(';')[0];
});

beforeEach(async () => {
	await env.db.prepare('UPDATE admin_confirmation SET enabled = 0').run();
	await env.db.prepare('DELETE FROM cli_token').run();
	await env.db.prepare('DELETE FROM send_request').run();
	await env.db.prepare('DELETE FROM attachments').run();
	await env.db.prepare('DELETE FROM email').run();
	await env.db.prepare('UPDATE account SET is_del = 0, is_default_send = CASE WHEN account_id = ? THEN 1 ELSE 0 END WHERE user_id IN (?, ?)')
		.bind(workId, ownerId, outsiderId).run();
	await env.db.prepare('UPDATE user SET send_count = 0, send_limit = 50, status = 0, is_del = 0 WHERE user_id IN (?, ?)')
		.bind(ownerId, outsiderId).run();
	readToken = await createToken('Read', ['mail:read']);
	sendToken = await createToken('Send', ['mail:send']);
	modifyToken = await createToken('Modify', ['mail:modify']);
	webhookToken = await createToken('Webhook', ['webhook:manage']);
	allToken = await createToken('All', ['mail:read', 'mail:send', 'mail:modify', 'webhook:manage']);
	incomingId = await insertEmail({ accountId: primaryId, unread: 0, subject: 'MCP fixture', text: 'hello from fixture', attachment: true });
	workEmailId = await insertEmail({ accountId: workId, unread: 1, subject: 'Work message', text: 'work body', toEmail: WORK, sendEmail: OUTSIDER });
	disabledEmailId = await insertEmail({ accountId: disabledId, unread: 0, subject: 'Disabled message', text: 'disabled body', toEmail: DISABLED });
	outsiderEmailId = await insertEmail({ userId: outsiderId, accountId: outsiderAccountId, unread: 0, subject: 'Outsider secret', text: 'secret', toEmail: OUTSIDER });
});

describe.sequential('MCP thin adapter', () => {
	it('speaks stateless JSON-RPC Streamable HTTP with initialize, ping, notifications and errors', async () => {
		const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, { token: readToken });
		expect(init.status).toBe(200);
		expect(init.headers.get('Cache-Control')).toBe('no-store');
		expect(init.body.result).toMatchObject({
			protocolVersion: '2025-03-26',
			capabilities: { tools: { listChanged: false } },
			serverInfo: { name: 'FlareMail' }
		});
		expect(init.body.result.instructions).toContain('send_email can select a mailbox with accountId');
		expect(init.body.result.instructions).not.toContain('reply_email can select');

		const fallback = await rpc('initialize', { protocolVersion: '2099-01-01' }, { token: readToken });
		expect(fallback.body.result.protocolVersion).toBe('2025-06-18');

		const ping = await rpc('ping', undefined, { token: readToken });
		expect(ping.status).toBe(200);
		expect(ping.body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });

		const notification = await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, { token: readToken });
		expect(notification.status).toBe(202);
		expect(await notification.text()).toBe('');

		const unknownMethod = await rpc('resources/list', {}, { token: readToken });
		expect(unknownMethod.body.error.code).toBe(-32601);

		const invalidJson = await mcp(undefined, { token: readToken, rawBody: '{bad' });
		expect(invalidJson.status).toBe(400);
		expect((await invalidJson.json()).error.code).toBe(-32700);

		const batch = await mcp([{ jsonrpc: '2.0', id: 1, method: 'ping' }], { token: readToken });
		expect(batch.status).toBe(400);
		expect((await batch.json()).error.code).toBe(-32600);

		const invalidRequest = await mcp({ id: 1, method: 'ping' }, { token: readToken });
		expect(invalidRequest.status).toBe(400);
		expect((await invalidRequest.json()).error.code).toBe(-32600);

		const get = await mcp(undefined, { token: readToken, method: 'GET' });
		expect(get.status).toBe(405);
		expect(get.headers.get('Allow')).toBe('POST');
		const del = await mcp(undefined, { token: readToken, method: 'DELETE' });
		expect(del.status).toBe(405);

		expect((await rpc('ping', undefined, { token: null })).status).toBe(401);
		expect((await rpc('ping', undefined, { token: 'cl_invalid_token' })).status).toBe(401);
		const unauthorized = await mcp({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null });
		expect(unauthorized.status).toBe(401);
		expect(unauthorized.headers.get('Cache-Control')).toBe('no-store');
	});

	it('filters tools/list by token scope and strips internal scope metadata', async () => {
		const list = async token => {
			const response = await rpc('tools/list', {}, { token });
			expect(response.status).toBe(200);
			return response.body.result.tools;
		};
		const names = tools => tools.map(tool => tool.name);
		expect(names(await list(readToken))).toEqual(['mailbox_overview', 'list_emails', 'read_email', 'list_attachments', 'download_attachment']);
		expect(names(await list(sendToken))).toEqual(['send_email', 'reply_email', 'upload_attachment', 'delete_attachment']);
		expect(names(await list(modifyToken))).toEqual(['mark_email_read', 'delete_email']);
		expect(names(await list(webhookToken))).toEqual([]);
		const all = await list(allToken);
		expect(names(all)).toEqual(['mailbox_overview', 'list_emails', 'read_email', 'list_attachments', 'download_attachment', 'mark_email_read', 'delete_email', 'send_email', 'reply_email', 'upload_attachment', 'delete_attachment']);
		for (const tool of all) {
			expect(Object.keys(tool).sort()).toEqual(['description', 'inputSchema', 'name']);
			expect(tool.inputSchema.type).toBe('object');
		}
		const listEmails = all.find(tool => tool.name === 'list_emails');
		expect(Object.keys(listEmails.inputSchema.properties).sort()).toEqual(['accountId', 'afterId', 'hasAtt', 'page', 'q', 'size', 'type', 'unread']);
		const sendEmail = all.find(tool => tool.name === 'send_email');
		expect(sendEmail.inputSchema.required).toEqual(['to', 'subject', 'body']);
	});

	it('rechecks scope on tools/call, rejects unknown tools and validates arguments', async () => {
		const deniedSend = await callTool('send_email', { to: OUTSIDER, subject: 'no', body: 'no' }, readToken);
		expect(deniedSend.body.error.code).toBe(-32003);
		expect(deniedSend.body.error.message).toContain('mail:send');
		expect((await env.db.prepare('SELECT COUNT(*) AS n FROM email WHERE type = 1').first()).n).toBe(0);

		const deniedList = await callTool('list_emails', {}, sendToken);
		expect(deniedList.body.error.code).toBe(-32003);
		expect(deniedList.body.error.message).toContain('mail:read');

		const deniedMark = await callTool('mark_email_read', { emailId: incomingId }, readToken);
		expect(deniedMark.body.error.code).toBe(-32003);
		expect(deniedMark.body.error.message).toContain('mail:modify');

		const unknown = await callTool('nonexistent_tool', { emailId: incomingId }, allToken);
		expect(unknown.body.error.code).toBe(-32602);
		expect(unknown.body.error.message).toContain('Unknown tool');

		const missingName = await rpc('tools/call', { arguments: {} }, { token: allToken });
		expect(missingName.body.error.code).toBe(-32602);

		const extraArg = await callTool('list_emails', { foo: 1 }, allToken);
		expect(extraArg.body.error.code).toBe(-32602);
		expect(extraArg.body.error.message).toContain('Unknown argument');

		const badType = await callTool('list_emails', { hasAtt: 'yes' }, allToken);
		expect(badType.body.error.code).toBe(-32602);

		const missingEmailId = await callTool('read_email', {}, allToken);
		expect(missingEmailId.body.error.code).toBe(-32602);
		expect(missingEmailId.body.error.message).toContain('emailId');

		const protoArgs = JSON.parse('{"__proto__":{"polluted":true},"constructor":1}');
		const protoResponse = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mailbox_overview', arguments: protoArgs } }, { token: allToken });
		const proto = await protoResponse.json();
		expect(proto.error.code).toBe(-32602);
		expect(proto.error.message).toContain('Unknown argument');

		const nullArgs = await rpc('tools/call', { name: 'mailbox_overview', arguments: null }, { token: allToken });
		expect(nullArgs.body.error.code).toBe(-32602);

		const badTo = await callTool('send_email', { to: 123, subject: 'x', body: 'x' }, allToken);
		expect(badTo.body.error.code).toBe(-32602);
		const badRequestId = await callTool('send_email', { to: OUTSIDER, subject: 'x', body: 'x', requestId: 'too-short' }, allToken);
		expect(badRequestId.body.error.code).toBe(-32602);
		const badAttachment = await callTool('send_email', { to: OUTSIDER, subject: 'x', body: 'x', attachments: [{ filename: 'a.txt' }] }, allToken);
		expect(badAttachment.body.error.code).toBe(-32602);
		const extraAttachmentKey = await callTool('send_email', { to: OUTSIDER, subject: 'x', body: 'x', attachments: [{ filename: 'a.txt', content: 'YQ==', extra: 1 }] }, allToken);
		expect(extraAttachmentKey.body.error.code).toBe(-32602);
	});

	it('exposes mailbox_overview and list_emails with the same ownership and filters as REST', async () => {
		const overview = toolData((await callTool('mailbox_overview', {}, readToken)).body);
		expect(overview).toMatchObject({ email: OWNER, sendCount: 0, sendLimit: 50, defaultSendAccountId: workId });
		expect(overview.accounts).toEqual([
			{ id: primaryId, email: OWNER, name: 'Owner', isDefaultSend: false, isPrimary: true, domainEnabled: true, unreadCount: 1 },
			{ id: workId, email: WORK, name: 'Work', isDefaultSend: true, isPrimary: false, domainEnabled: true, unreadCount: 0 },
			{ id: disabledId, email: DISABLED, name: 'Disabled', isDefaultSend: false, isPrimary: false, domainEnabled: false, unreadCount: 1 }
		]);

		const byWork = toolData((await callTool('list_emails', { accountId: workId }, readToken)).body);
		expect(byWork.total).toBe(1);
		expect(byWork.list).toEqual([expect.objectContaining({
			id: workEmailId, accountId: workId, mailbox: WORK, unread: false, hasAtt: false
		})]);

		const withAtt = toolData((await callTool('list_emails', { accountId: primaryId, hasAtt: true }, readToken)).body);
		expect(withAtt.list.map(item => item.id)).toEqual([incomingId]);
		const unread = toolData((await callTool('list_emails', { unread: true }, readToken)).body);
		expect(unread.list.map(item => item.id)).toEqual([disabledEmailId, incomingId]);

		const incremental = toolData((await callTool('list_emails', { accountId: primaryId, afterId: incomingId - 1, page: 1 }, readToken)).body);
		expect(incremental.list.map(item => item.id)).toEqual([incomingId]);
		const invalidIncremental = toolError((await callTool('list_emails', { accountId: primaryId, afterId: incomingId, page: 2 }, readToken)).body);
		expect(invalidIncremental.status).toBe(400);

		const limited = toolError((await callTool('mailbox_overview', {}, readToken, { ...runtime, CLI_RATE_LIMITER: { limit: async () => ({ success: false }) } })).body);
		expect(limited.status).toBe(429);
	});

	it('reads one message without changing unread state and isolates other users', async () => {
		const detail = toolData((await callTool('read_email', { emailId: incomingId }, readToken)).body);
		expect(detail).toMatchObject({
			id: incomingId,
			accountId: primaryId,
			mailbox: OWNER,
			subject: 'MCP fixture',
			text: 'hello from fixture',
			body: 'hello from fixture',
			bodySource: 'text'
		});
		expect(detail.attachments).toEqual([expect.objectContaining({ filename: 'mcp-fixture.txt', mimeType: 'text/plain', size: 5 })]);
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(incomingId).first()).unread).toBe(0);

		const foreign = toolError((await callTool('read_email', { emailId: outsiderEmailId }, readToken)).body);
		expect(foreign).toEqual({ error: 'Email not found.', status: 404 });
	});

	it('marks a message read or unread through mark_email_read', async () => {
		const marked = toolData((await callTool('mark_email_read', { emailId: incomingId }, modifyToken)).body);
		expect(marked).toEqual({ id: incomingId, unread: false });
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(incomingId).first()).unread).toBe(1);

		const unread = toolData((await callTool('mark_email_read', { emailId: incomingId, unread: true }, modifyToken)).body);
		expect(unread).toEqual({ id: incomingId, unread: true });
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(incomingId).first()).unread).toBe(0);

		const foreign = toolError((await callTool('mark_email_read', { emailId: outsiderEmailId }, modifyToken)).body);
		expect(foreign.status).toBe(404);
	});

	it('sends new mail with default or explicit sender and replays a requestId', async () => {
		const sent = toolData((await callTool('send_email', { to: OUTSIDER, subject: 'MCP send default', body: 'sent via mcp' }, allToken)).body);
		expect(Number.isInteger(sent.id)).toBe(true);
		expect(sent.requestId).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
		const defaultRow = await env.db.prepare('SELECT account_id AS accountId, type, send_email AS sendEmail FROM email WHERE email_id = ?')
			.bind(sent.id).first();
		expect(defaultRow).toEqual({ accountId: workId, type: 1, sendEmail: WORK });

		const payload = { to: OUTSIDER, subject: 'MCP send explicit', body: 'explicit sender', accountId: primaryId, requestId: 'mcp_explicit_request_0001' };
		const explicit = toolData((await callTool('send_email', payload, allToken)).body);
		expect(explicit.requestId).toBe(payload.requestId);
		const explicitRow = await env.db.prepare('SELECT account_id AS accountId FROM email WHERE email_id = ?').bind(explicit.id).first();
		expect(explicitRow.accountId).toBe(primaryId);

		const replay = toolData((await callTool('send_email', payload, allToken)).body);
		expect(replay.id).toBe(explicit.id);
		const conflict = toolError((await callTool('send_email', { ...payload, subject: 'changed payload' }, allToken)).body);
		expect(conflict.status).toBe(409);

		const invalidRecipient = toolError((await callTool('send_email', { to: 'not-an-address', subject: 'bad', body: 'bad' }, allToken)).body);
		expect(invalidRecipient.status).toBe(400);
	});

	it('uploads, lists, downloads and deletes library files and deletes messages through MCP', async () => {
		const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
		const deniedUpload = await callTool('upload_attachment', { filename: 'x.txt', content: 'eA==' }, readToken);
		expect(deniedUpload.body.error.code).toBe(-32003);
		expect(deniedUpload.body.error.message).toContain('mail:send');
		const deniedDeleteAttachment = await callTool('delete_attachment', { attachmentId: crypto.randomUUID() }, readToken);
		expect(deniedDeleteAttachment.body.error.code).toBe(-32003);
		const deniedDeleteEmail = await callTool('delete_email', { emailId: incomingId }, readToken);
		expect(deniedDeleteEmail.body.error.code).toBe(-32003);

		const uploaded = toolData((await callTool('upload_attachment', { filename: 'mcp-lib.txt', content: 'aGVsbG8=', contentType: 'text/plain' }, sendToken)).body);
		expect(uploaded).toMatchObject({ filename: 'mcp-lib.txt', size: 5, contentType: 'text/plain' });
		expect(uploaded.id).toMatch(uuid);

		const listed = toolData((await callTool('list_attachments', { q: 'mcp-lib' }, readToken)).body);
		expect(listed).toMatchObject({ available: true, unavailableReason: null });
		expect(listed.items.map(item => item.id)).toEqual([uploaded.id]);

		const metadata = toolData((await callTool('download_attachment', { attachmentId: uploaded.id }, readToken)).body);
		expect(metadata).toEqual({
			id: uploaded.id,
			filename: 'mcp-lib.txt',
			size: 5,
			contentType: 'text/plain',
			url: `/api/cli/attachments/${uploaded.id}`
		});
		const withContent = toolData((await callTool('download_attachment', { attachmentId: uploaded.id, includeContent: true }, readToken)).body);
		expect(withContent.content).toBe('aGVsbG8=');

		const largeId = crypto.randomUUID();
		const largeSize = 1024 * 1024 + 1;
		await env.r2.put(`attachments/${largeId}`, new Uint8Array(largeSize));
		await env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type)
			VALUES (?,0,0,?,?,?,?,2)`)
			.bind(ownerId, `attachments/${largeId}`, 'large.bin', 'application/octet-stream', largeSize).run();
		const tooLarge = toolError((await callTool('download_attachment', { attachmentId: largeId, includeContent: true }, readToken)).body);
		expect(tooLarge.status).toBe(400);
		expect(tooLarge.error).toContain('1 MiB');

		const sent = toolData((await callTool('send_email', {
			to: OUTSIDER,
			subject: 'MCP library reference',
			body: 'plain body',
			html: '<p>rich body</p>',
			requestId: 'mcp_library_send_0001',
			attachments: [{ attachmentId: uploaded.id }]
		}, allToken)).body);
		const sentRow = await env.db.prepare('SELECT text, content FROM email WHERE email_id = ?').bind(sent.id).first();
		expect(sentRow.text).toContain('plain body');
		expect(sentRow.content).toContain('<p>rich body</p>');
		const sentAttachments = (await env.db.prepare('SELECT filename, mime_type AS mimeType FROM attachments WHERE email_id = ?')
			.bind(sent.id).all()).results;
		expect(sentAttachments).toEqual([{ filename: 'mcp-lib.txt', mimeType: 'text/plain' }]);

		const deleted = toolData((await callTool('delete_attachment', { attachmentId: uploaded.id }, sendToken)).body);
		expect(deleted).toEqual({ id: uploaded.id, deleted: true });
		expect(toolData((await callTool('list_attachments', { q: 'mcp-lib' }, readToken)).body).items).toEqual([]);
		const deleteAgain = toolError((await callTool('delete_attachment', { attachmentId: uploaded.id }, sendToken)).body);
		expect(deleteAgain.status).toBe(404);

		const removed = toolData((await callTool('delete_email', { emailId: incomingId }, modifyToken)).body);
		expect(removed).toEqual({ id: incomingId, deleted: true });
		expect((await env.db.prepare('SELECT is_del FROM email WHERE email_id = ?').bind(incomingId).first()).is_del).toBe(1);
		const deleteMissing = toolError((await callTool('delete_email', { emailId: incomingId }, modifyToken)).body);
		expect(deleteMissing.status).toBe(404);
	});

	it('replies with the original mailbox and rejects switching reply identity', async () => {
		const replied = toolData((await callTool('reply_email', { emailId: workEmailId, body: 'Thanks from MCP' }, allToken)).body);
		const row = await env.db.prepare('SELECT account_id AS accountId, type, subject, text FROM email WHERE email_id = ?')
			.bind(replied.id).first();
		expect(row.accountId).toBe(workId);
		expect(row.type).toBe(1);
		expect(row.subject).toBe('Re: Work message');
		expect(row.text).toContain('Thanks from MCP');
		expect(row.text).toContain('> work body');

		const forbiddenSwitch = await callTool('reply_email', { emailId: workEmailId, body: 'x', accountId: primaryId }, allToken);
		expect(forbiddenSwitch.body.error.code).toBe(-32602);
		expect(forbiddenSwitch.body.error.message).toContain('accountId');

		const foreign = toolError((await callTool('reply_email', { emailId: outsiderEmailId, body: 'x' }, allToken)).body);
		expect(foreign.status).toBe(404);

		await env.db.prepare('UPDATE account SET is_del = 1 WHERE account_id = ?').bind(workId).run();
		const fallback = toolData((await callTool('reply_email', { emailId: workEmailId, body: 'After mailbox deletion' }, allToken)).body);
		const fallbackRow = await env.db.prepare('SELECT account_id AS accountId FROM email WHERE email_id = ?').bind(fallback.id).first();
		expect(fallbackRow.accountId).toBe(primaryId);
		await env.db.prepare('UPDATE account SET is_del = 0 WHERE account_id = ?').bind(workId).run();
	});
});
