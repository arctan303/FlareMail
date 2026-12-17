import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import { markInstalled } from './installed-instance';
import cryptoUtils from '../src/utils/crypto-utils';

const PASSWORD = 'cli-overview-fixture-password';
const OWNER = 'cli-overview-owner@example.com';
const WORK = 'cli-overview-work@example.com';
const DISABLED = 'cli-overview-disabled@disabled.test';
const OUTSIDER = 'cli-overview-outsider@example.com';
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

async function api(path, { method = 'GET', body, cookie, token } = {}) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request('http://localhost/api' + path, {
		method,
		headers: {
			Origin: 'http://localhost',
			'Accept-Language': 'en',
			...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
			...(cookie ? { Cookie: cookie } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	}), runtime, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function json(path, options) {
	const response = await api(path, options);
	return { status: response.status, body: await response.json() };
}

let ownerId, outsiderId, primaryId, workId, disabledId, ownerCookie, readToken;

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
	isDel = 0,
	status = 0,
	subject = 'fixture',
	text = 'fixture body',
	sendEmail = 'sender@outside.test',
	toEmail = OWNER,
	name = 'Sender',
	attachment = false,
} = {}) {
	const row = await env.db.prepare(`INSERT INTO email(user_id, account_id, type, status, send_email, to_email, subject, text, unread, is_del, name)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING email_id AS emailId`)
		.bind(userId, accountId, type, status, sendEmail, toEmail, subject, text, unread, isDel, name).first();
	if (attachment) {
		await env.db.prepare(`INSERT INTO attachments(user_id, email_id, account_id, key, filename, mime_type, size, status, type)
			VALUES (?, ?, ?, ?, 'fixture.txt', 'text/plain', 4, 0, 0)`)
			.bind(userId, row.emailId, accountId, `attachments/overview-${row.emailId}.txt`).run();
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
	await env.db.prepare('INSERT INTO account(email,user_id,name) VALUES (?,?,?)')
		.bind(OUTSIDER, outsiderId, 'Outsider').run();
	await env.db.prepare("UPDATE managed_domain SET enabled = 0 WHERE domain = 'disabled.test'").run();
	const login = await api('/login', { method: 'POST', body: { email: OWNER, password: PASSWORD } });
	expect(login.status).toBe(200);
	ownerCookie = login.headers.get('set-cookie').split(';')[0];
});

beforeEach(async () => {
	await env.db.prepare('UPDATE admin_confirmation SET enabled = 0').run();
	await env.db.prepare('DELETE FROM cli_token').run();
	await env.db.prepare('DELETE FROM attachments').run();
	await env.db.prepare('DELETE FROM email').run();
	await env.db.prepare(`UPDATE account SET is_default_send = CASE WHEN account_id = ? THEN 1 ELSE 0 END WHERE user_id = ?`)
		.bind(workId, ownerId).run();
	await env.db.prepare('UPDATE account SET is_del = 0 WHERE user_id IN (?, ?)').bind(ownerId, outsiderId).run();
	await env.db.prepare('UPDATE user SET send_count = 7, send_limit = 40, status = 0, is_del = 0 WHERE user_id IN (?, ?)')
		.bind(ownerId, outsiderId).run();
	readToken = await createToken('Overview reader', ['mail:read']);
});

describe.sequential('CLI mailbox overview and filters', () => {
	it('returns the user summary and per-mailbox unread counts without leaking other users', async () => {
		await insertEmail({ accountId: primaryId });
		await insertEmail({ accountId: primaryId });
		await insertEmail({ accountId: primaryId, unread: 1 });
		await insertEmail({ accountId: primaryId, type: 1 });
		await insertEmail({ accountId: primaryId, isDel: 1 });
		await insertEmail({ accountId: workId });
		await insertEmail({ accountId: disabledId });
		const outsiderAccount = await env.db.prepare('SELECT account_id AS accountId FROM account WHERE user_id = ?').bind(outsiderId).first();
		await insertEmail({ userId: outsiderId, accountId: outsiderAccount.accountId, toEmail: OUTSIDER });

		const response = await json('/cli/overview', { token: readToken });
		expect(response.status).toBe(200);
		expect(Object.keys(response.body.data).sort()).toEqual(['accounts', 'defaultSendAccountId', 'email', 'sendCount', 'sendLimit']);
		expect(response.body.data).toMatchObject({
			email: OWNER,
			sendCount: 7,
			sendLimit: 40,
			defaultSendAccountId: workId,
		});
		expect(response.body.data.accounts).toEqual([
			{ id: primaryId, email: OWNER, name: 'Owner', isDefaultSend: false, isPrimary: true, domainEnabled: true, unreadCount: 2 },
			{ id: workId, email: WORK, name: 'Work', isDefaultSend: true, isPrimary: false, domainEnabled: true, unreadCount: 1 },
			{ id: disabledId, email: DISABLED, name: 'Disabled', isDefaultSend: false, isPrimary: false, domainEnabled: false, unreadCount: 1 },
		]);
		for (const account of response.body.data.accounts) {
			expect(Object.keys(account).sort()).toEqual(['domainEnabled', 'email', 'id', 'isDefaultSend', 'isPrimary', 'name', 'unreadCount']);
		}

		const accounts = await json('/cli/accounts', { token: readToken });
		expect(accounts.status).toBe(200);
		for (const account of accounts.body.data) {
			expect(Object.keys(account).sort()).toEqual(['email', 'id', 'name']);
		}

		const denied = await json('/cli/overview', { token: await createToken('Sender only', ['mail:send']) });
		expect(denied.status).toBe(403);
		expect(denied.body.message).toContain('mail:read');
		expect((await api('/cli/overview')).status).toBe(401);
	});

	it('reports the effective default sender when the saved default belongs to a disabled domain', async () => {
		await env.db.prepare('UPDATE account SET is_default_send = CASE WHEN account_id = ? THEN 1 ELSE 0 END WHERE user_id = ?')
			.bind(disabledId, ownerId).run();
		const response = await json('/cli/overview', { token: readToken });
		expect(response.status).toBe(200);
		expect(response.body.data.defaultSendAccountId).toBe(primaryId);
		const byId = new Map(response.body.data.accounts.map(account => [account.id, account]));
		expect(byId.get(primaryId).isDefaultSend).toBe(true);
		expect(byId.get(workId).isDefaultSend).toBe(false);
		expect(byId.get(disabledId)).toMatchObject({ isDefaultSend: false, domainEnabled: false });
	});

	it('filters by mailbox, unread, hasAtt and afterId and returns accountId/mailbox ownership', async () => {
		const p1 = await insertEmail({ accountId: primaryId, subject: 'primary unread attached', attachment: true });
		const p2 = await insertEmail({ accountId: primaryId, subject: 'primary unread plain' });
		const p3 = await insertEmail({ accountId: primaryId, unread: 1, subject: 'primary read plain' });
		await insertEmail({ accountId: primaryId, type: 1, subject: 'primary sent attached', attachment: true });
		await insertEmail({ accountId: primaryId, isDel: 1, subject: 'primary deleted' });
		const w1 = await insertEmail({ accountId: workId, subject: 'work-search-target', attachment: true });
		const w2 = await insertEmail({ accountId: workId, unread: 1, subject: 'work read attached', attachment: true });
		const d1 = await insertEmail({ accountId: disabledId, subject: 'disabled unread' });
		const outsiderAccount = await env.db.prepare('SELECT account_id AS accountId FROM account WHERE user_id = ?').bind(outsiderId).first();
		const o1 = await insertEmail({ userId: outsiderId, accountId: outsiderAccount.accountId, toEmail: OUTSIDER, subject: 'outsider private', attachment: true });

		const workList = await json(`/cli/emails?type=0&accountId=${workId}`, { token: readToken });
		expect(workList.status).toBe(200);
		expect(workList.body.data.total).toBe(2);
		expect(workList.body.data.list.map(item => item.id)).toEqual([w2, w1]);
		for (const item of workList.body.data.list) {
			expect(item).toMatchObject({ accountId: workId, mailbox: WORK });
			expect(Object.keys(item).sort()).toEqual(['accountId', 'cc', 'date', 'from', 'hasAtt', 'id', 'mailbox', 'replyTo', 'subject', 'to', 'unread']);
		}

		const primaryUnread = await json(`/cli/emails?type=0&accountId=${primaryId}&unread=true`, { token: readToken });
		expect(primaryUnread.body.data.list.map(item => item.id)).toEqual([p2, p1]);
		const primaryRead = await json(`/cli/emails?type=0&accountId=${primaryId}&unread=false`, { token: readToken });
		expect(primaryRead.body.data.list.map(item => item.id)).toEqual([p3]);

		const withAtt = await json(`/cli/emails?type=0&accountId=${primaryId}&hasAtt=true`, { token: readToken });
		expect(withAtt.body.data.list.map(item => item.id)).toEqual([p1]);
		expect(withAtt.body.data.list[0].hasAtt).toBe(true);
		const withoutAtt = await json(`/cli/emails?type=0&accountId=${primaryId}&hasAtt=false`, { token: readToken });
		expect(withoutAtt.body.data.list.map(item => item.id)).toEqual([p3, p2]);
		expect((await json('/cli/emails?hasAtt=yes', { token: readToken })).status).toBe(400);

		const incremental = await json(`/cli/emails?type=0&accountId=${primaryId}&afterId=${p1}&page=1`, { token: readToken });
		expect(incremental.status).toBe(200);
		expect(incremental.body.data.list.map(item => item.id)).toEqual([p2, p3]);
		expect(incremental.body.data.nextAfterId).toBe(p3);
		const combined = await json(`/cli/emails?type=0&accountId=${primaryId}&unread=true&afterId=${p1}&page=1`, { token: readToken });
		expect(combined.body.data.list.map(item => item.id)).toEqual([p2]);
		expect((await json(`/cli/emails?afterId=${p1}&page=2`, { token: readToken })).status).toBe(400);
		expect((await json('/cli/emails?afterId=-1', { token: readToken })).status).toBe(400);

		const searched = await json('/cli/emails?q=work-search-target', { token: readToken });
		expect(searched.body.data.list.map(item => item.id)).toEqual([w1]);
		const allMail = await json('/cli/emails?page=1&size=50', { token: readToken });
		expect(allMail.body.data.list.map(item => item.id)).not.toContain(o1);
		expect(allMail.body.data.list).toHaveLength(6);

		const detail = await json(`/cli/emails/${w1}`, { token: readToken });
		expect(detail.status).toBe(200);
		expect(detail.body.data).toMatchObject({ id: w1, accountId: workId, mailbox: WORK, subject: 'work-search-target' });
		expect((await json(`/cli/emails/${o1}`, { token: readToken })).status).toBe(404);

		await env.db.prepare('UPDATE account SET is_del = 1 WHERE account_id = ?').bind(disabledId).run();
		const deletedAliasDetail = await json(`/cli/emails/${d1}`, { token: readToken });
		expect(deletedAliasDetail.status).toBe(200);
		expect(deletedAliasDetail.body.data).toMatchObject({ accountId: disabledId, mailbox: DISABLED });
		const overview = await json('/cli/overview', { token: readToken });
		expect(overview.body.data.accounts.map(account => account.id)).toEqual([primaryId, workId]);
	});

	it('counts only active regular attachments and bounds the read endpoint body', async () => {
		const regular = await insertEmail({ accountId: primaryId, subject: 'regular attachment' });
		const embedded = await insertEmail({ accountId: primaryId, subject: 'embedded only' });
		const unused = await insertEmail({ accountId: primaryId, subject: 'unused attachment' });
		const foreignAttachment = await insertEmail({ accountId: primaryId, subject: 'foreign attachment row' });
		const insertAttachment = (userId, emailId, type, status, key) => env.db.prepare(`INSERT INTO attachments(user_id, email_id, account_id, key, filename, mime_type, size, status, type)
			VALUES (?, ?, ?, ?, 'file.txt', 'text/plain', 4, ?, ?)`).bind(userId, emailId, primaryId, key, status, type).run();
		await insertAttachment(ownerId, regular, 0, 0, 'attachments/overview-regular.txt');
		await insertAttachment(ownerId, embedded, 1, 0, 'attachments/overview-embedded.txt');
		await insertAttachment(ownerId, unused, 0, 1, 'attachments/overview-unused.txt');
		await insertAttachment(outsiderId, foreignAttachment, 0, 0, 'attachments/overview-foreign.txt');

		const withAtt = await json('/cli/emails?type=0&hasAtt=true', { token: readToken });
		expect(withAtt.body.data.list.map(item => item.id)).toEqual([regular]);
		expect(withAtt.body.data.list[0].hasAtt).toBe(true);
		const withoutAtt = await json('/cli/emails?type=0&hasAtt=false', { token: readToken });
		expect(withoutAtt.body.data.list.map(item => item.id).sort((a, b) => a - b))
			.toEqual([embedded, unused, foreignAttachment].sort((a, b) => a - b));
		const all = await json('/cli/emails?type=0', { token: readToken });
		const flags = new Map(all.body.data.list.map(item => [item.id, item.hasAtt]));
		expect(flags.get(regular)).toBe(true);
		expect(flags.get(embedded)).toBe(false);
		expect(flags.get(unused)).toBe(false);
		expect(flags.get(foreignAttachment)).toBe(false);

		const regularDetail = await json(`/cli/emails/${regular}`, { token: readToken });
		expect(regularDetail.body.data.attachments).toEqual([expect.objectContaining({ filename: 'file.txt', size: 4 })]);
		for (const emailId of [embedded, unused, foreignAttachment]) {
			const detail = await json(`/cli/emails/${emailId}`, { token: readToken });
			expect(detail.status).toBe(200);
			expect(detail.body.data.attachments).toEqual([]);
		}

		const modifyToken = await createToken('Modifier', ['mail:modify']);
		const huge = await api(`/cli/emails/${regular}/read`, { method: 'PUT', body: 'x'.repeat(5000), token: modifyToken });
		expect(huge.status).toBe(413);
		const ok = await api(`/cli/emails/${regular}/read`, { method: 'PUT', token: modifyToken });
		expect(ok.status).toBe(200);
	});
});
