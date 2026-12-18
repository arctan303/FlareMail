import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import { markInstalled } from './installed-instance';
import cryptoUtils from '../src/utils/crypto-utils';
import userService from '../src/service/user-service';
import KvConst from '../src/const/kv-const';

const PASSWORD = 'cli-token-fixture-password';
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
	const headers = {
		Origin: 'http://localhost',
		'Accept-Language': 'en',
		...(body === undefined && rawBody === undefined ? {} : { 'Content-Type': 'application/json' }),
		...(cookie ? { Cookie: cookie } : {}),
		...(token ? { Authorization: `Bearer ${token}` } : {}),
	};
	const response = await worker.fetch(new Request('http://localhost/api' + path, {
		method,
		headers,
		...(body !== undefined ? { body: JSON.stringify(body) } : rawBody !== undefined ? { body: rawBody } : {}),
	}), runtime, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function json(path, options) {
	const response = await api(path, options);
	return { status: response.status, body: await response.json() };
}

async function login(email, password = PASSWORD) {
	const response = await api('/login', { method: 'POST', body: { email, password } });
	expect(response.status).toBe(200);
	return response.headers.get('set-cookie').split(';')[0];
}

async function createToken(name, scopes, expiresAt, cookie = ownerCookie) {
	const payload = { name, scopes, ...(expiresAt === undefined ? {} : { expiresAt }) };
	const response = await api('/my/cliTokens', { method: 'POST', cookie, body: payload });
	return { status: response.status, body: await response.json() };
}

let ownerId, ownerAccountId, ownerCookie, secondUserId, emailId;

beforeAll(async () => {
	await dbInit.migrate(context());
	await markInstalled(env, ['example.com'], ['http://localhost']);
	const material = await cryptoUtils.hashPassword(PASSWORD);
	const owner = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,0) RETURNING user_id AS userId')
		.bind('token-owner@example.com', material.hash, material.salt).first();
	ownerId = owner.userId;
	ownerAccountId = (await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?) RETURNING account_id AS accountId')
		.bind('token-owner@example.com', ownerId).first()).accountId;
	const second = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,0) RETURNING user_id AS userId')
		.bind('token-second@example.com', material.hash, material.salt).first();
	secondUserId = second.userId;
	await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?)')
		.bind('token-second@example.com', secondUserId).run();
	ownerCookie = await login('token-owner@example.com');
});

beforeEach(async () => {
	await env.db.prepare('UPDATE admin_confirmation SET enabled = 0').run();
	await env.db.prepare('DELETE FROM cli_token').run();
	await env.db.prepare('DELETE FROM email WHERE user_id = ?').bind(ownerId).run();
	emailId = (await env.db.prepare(`INSERT INTO email(user_id,account_id,type,status,send_email,to_email,subject,text,unread)
		VALUES (?,?,0,0,'outside@outside.test',?,'token fixture','body',0) RETURNING email_id AS id`)
		.bind(ownerId, ownerAccountId, 'token-owner@example.com').first()).id;
	await env.db.prepare('UPDATE user SET status = 0, is_del = 0 WHERE user_id = ?').bind(ownerId).run();
});

describe.sequential('named CLI tokens with scopes', () => {
	it('creates named tokens, shows plaintext once, stores only hashes and revokes independently', async () => {
		const first = await createToken('Read only', ['mail:read']);
		expect(first.status).toBe(200);
		expect(first.body.data.token).toMatch(/^cl_[A-Za-z0-9_-]{43}$/);
		expect(first.body.data.item).toMatchObject({ name: 'Read only', scopes: ['mail:read'], lastUsedAt: null, expiresAt: null });
		expect(first.body.data.item.id).toMatch(/^ct_/);

		const second = await createToken('Sender', ['mail:send', 'mail:modify', 'mail:read']);
		expect(second.status).toBe(200);
		expect(second.body.data.item.scopes).toEqual(['mail:read', 'mail:send', 'mail:modify']);

		const list = await json('/my/cliTokens', { cookie: ownerCookie });
		expect(list.status).toBe(200);
		expect(list.body.data).toMatchObject({ upgradeRequired: false, limit: 10 });
		expect(list.body.data.tokens).toHaveLength(2);
		for (const item of list.body.data.tokens) {
			expect(Object.keys(item).sort()).toEqual(['createdAt', 'expiresAt', 'id', 'lastUsedAt', 'name', 'scopes']);
			expect(JSON.stringify(item)).not.toContain('cl_');
			expect(JSON.stringify(item)).not.toContain('sha256$');
		}

		const rows = (await env.db.prepare('SELECT token_hash AS tokenHash, scopes FROM cli_token ORDER BY created_at, token_id').all()).results;
		expect(rows).toHaveLength(2);
		for (const row of rows) {
			expect(row.tokenHash).toMatch(/^sha256\$/);
			expect(row.tokenHash).not.toContain(first.body.data.token);
			expect(row.tokenHash).not.toContain(second.body.data.token);
		}
		const storedUser = await env.db.prepare('SELECT cli_token AS legacy FROM user WHERE user_id = ?').bind(ownerId).first();
		expect(storedUser.legacy).toBe('');

		const revoked = await api(`/my/cliTokens/${first.body.data.item.id}`, { method: 'DELETE', cookie: ownerCookie });
		expect(revoked.status).toBe(200);
		expect((await api('/cli/emails', { token: first.body.data.token })).status).toBe(401);
		expect((await api('/cli/emails', { token: second.body.data.token })).status).toBe(200);

		expect((await api(`/my/cliTokens/${first.body.data.item.id}`, { method: 'DELETE', cookie: ownerCookie })).status).toBe(404);
		expect((await api('/my/cliTokens/ct_missing', { method: 'DELETE', cookie: ownerCookie })).status).toBe(404);

		const otherCookie = await login('token-second@example.com');
		const foreign = await createToken('Foreign', ['mail:read'], undefined, otherCookie);
		expect(foreign.status).toBe(200);
		expect((await api(`/my/cliTokens/${foreign.body.data.item.id}`, { method: 'DELETE', cookie: ownerCookie })).status).toBe(404);
		expect((await api('/cli/emails', { token: foreign.body.data.token })).status).toBe(200);
		expect((await env.db.prepare('SELECT COUNT(*) AS n FROM cli_token WHERE user_id = ?').bind(secondUserId).first()).n).toBe(1);
	});

	it('enforces mail:read, mail:send and mail:modify per route', async () => {
		const readToken = (await createToken('Read', ['mail:read'])).body.data.token;
		const sendToken = (await createToken('Send', ['mail:send'])).body.data.token;
		const modifyToken = (await createToken('Modify', ['mail:modify'])).body.data.token;

		// mail:read
		expect((await api('/cli/accounts', { token: readToken })).status).toBe(200);
		expect((await api('/cli/emails', { token: readToken })).status).toBe(200);
		expect((await api(`/cli/emails/${emailId}`, { token: readToken })).status).toBe(200);
		expect((await api('/cli/attachments/attachments/missing.txt', { token: readToken })).status).toBe(404);
		const readDenied = await json('/cli/emails/send', { method: 'POST', token: readToken, body: { to: 'x@outside.test', subject: 's' } });
		expect(readDenied.status).toBe(403);
		expect(readDenied.body.message).toContain('mail:send');
		expect((await api(`/cli/emails/${emailId}/reply`, { method: 'POST', token: readToken, body: {} })).status).toBe(403);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: readToken })).status).toBe(403);
		expect((await api(`/cli/emails/${emailId}`, { method: 'DELETE', token: readToken })).status).toBe(403);

		// mail:send (reaches body validation instead of the scope guard)
		expect((await api('/cli/emails/send', { method: 'POST', token: sendToken, body: { to: 'x@outside.test', subject: 's' } })).status).toBe(400);
		expect((await api(`/cli/emails/${emailId}/reply`, { method: 'POST', token: sendToken, body: {} })).status).toBe(400);
		expect((await api('/cli/accounts', { token: sendToken })).status).toBe(403);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: sendToken })).status).toBe(403);

		// mail:modify (read/unread toggle and trash)
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: modifyToken })).status).toBe(200);
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(emailId).first()).unread).toBe(1);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: modifyToken, body: { unread: true } })).status).toBe(200);
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(emailId).first()).unread).toBe(0);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: modifyToken, body: { unread: 'yes' } })).status).toBe(400);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: modifyToken, rawBody: '{bad' })).status).toBe(400);
		expect((await api(`/cli/emails/${emailId}/read`, { method: 'PUT', token: modifyToken, rawBody: 'null' })).status).toBe(400);
		expect((await env.db.prepare('SELECT unread FROM email WHERE email_id = ?').bind(emailId).first()).unread).toBe(0);
		expect((await api(`/cli/emails/${emailId}`, { method: 'DELETE', token: modifyToken })).status).toBe(200);
		expect((await env.db.prepare('SELECT is_del FROM email WHERE email_id = ?').bind(emailId).first()).is_del).toBe(1);
		expect((await api('/cli/emails', { token: modifyToken })).status).toBe(403);

		// Unknown CLI routes fail closed for every token.
		expect((await api('/cli/not-a-route', { token: readToken })).status).toBe(403);
		expect((await api('/cli/not-a-route', { token: modifyToken })).status).toBe(403);
	});

	it('validates token input and enforces the per-user limit atomically', async () => {
		expect((await createToken('', ['mail:read'])).status).toBe(400);
		expect((await createToken('x'.repeat(65), ['mail:read'])).status).toBe(400);
		expect((await createToken('Bad scopes', [])).status).toBe(400);
		expect((await createToken('Bad scopes', ['admin:*'])).status).toBe(400);
		expect((await createToken('Retired scope', ['webhook:manage'])).status).toBe(400);
		expect((await createToken('Mixed retired scope', ['mail:read', 'webhook:manage'])).status).toBe(400);
		expect((await createToken('Past', ['mail:read'], new Date(Date.now() - 1000).toISOString())).status).toBe(400);
		expect((await createToken('Bad expiry', ['mail:read'], 'not-a-date')).status).toBe(400);
		expect((await createToken('Default scopes', undefined)).body.data.item.scopes).toEqual(['mail:read']);

		for (let index = 1; index < 10; index++) {
			expect((await createToken(`Token ${index}`, ['mail:read'])).status).toBe(200);
		}
		const limited = await createToken('Token 11', ['mail:read']);
		expect(limited.status).toBe(409);
		expect(limited.body.message).toContain('10');
		expect((await env.db.prepare('SELECT COUNT(*) AS n FROM cli_token WHERE user_id = ?').bind(ownerId).first()).n).toBe(10);

		const list = await json('/my/cliTokens', { cookie: ownerCookie });
		expect((await api(`/my/cliTokens/${list.body.data.tokens[0].id}`, { method: 'DELETE', cookie: ownerCookie })).status).toBe(200);
		expect((await createToken('Replacement', ['mail:read'])).status).toBe(200);

		await env.db.prepare('DELETE FROM cli_token WHERE user_id = ?').bind(ownerId).run();
		const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
			createToken(`Concurrent ${index}`, ['mail:read'])));
		expect(results.filter(item => item.status === 200)).toHaveLength(10);
		expect(results.filter(item => item.status === 409)).toHaveLength(2);
		expect((await env.db.prepare('SELECT COUNT(*) AS n FROM cli_token WHERE user_id = ?').bind(ownerId).first()).n).toBe(10);
	});

	it('rejects expired tokens and throttles last_used_at writes', async () => {
		const created = await createToken('Tracked', ['mail:read']);
		const token = created.body.data.token;
		const id = created.body.data.item.id;
		expect((await json('/my/cliTokens', { cookie: ownerCookie })).body.data.tokens.find(item => item.id === id).lastUsedAt).toBeNull();

		expect((await api('/cli/accounts', { token })).status).toBe(200);
		const firstUsed = (await env.db.prepare('SELECT last_used_at AS lastUsedAt FROM cli_token WHERE token_id = ?').bind(id).first()).lastUsedAt;
		expect(firstUsed).toBeGreaterThan(Date.now() - 60000);

		expect((await api('/cli/accounts', { token })).status).toBe(200);
		expect((await env.db.prepare('SELECT last_used_at AS lastUsedAt FROM cli_token WHERE token_id = ?').bind(id).first()).lastUsedAt).toBe(firstUsed);

		const stale = Date.now() - 2 * 60 * 60 * 1000;
		await env.db.prepare('UPDATE cli_token SET last_used_at = ? WHERE token_id = ?').bind(stale, id).run();
		expect((await api('/cli/accounts', { token })).status).toBe(200);
		const refreshed = (await env.db.prepare('SELECT last_used_at AS lastUsedAt FROM cli_token WHERE token_id = ?').bind(id).first()).lastUsedAt;
		expect(refreshed).toBeGreaterThan(stale);

		await env.db.prepare('UPDATE cli_token SET expires_at = ? WHERE token_id = ?').bind(Date.now() - 1000, id).run();
		expect((await api('/cli/accounts', { token })).status).toBe(401);
		await env.db.prepare('UPDATE cli_token SET expires_at = ? WHERE token_id = ?').bind(Date.now() + 60000, id).run();
		expect((await api('/cli/accounts', { token })).status).toBe(200);
		const listed = (await json('/my/cliTokens', { cookie: ownerCookie })).body.data.tokens.find(item => item.id === id);
		expect(listed.expiresAt).toBeGreaterThan(Date.now());
	});

	it('keeps legacy tokens carrying the retired webhook:manage scope usable for remaining scopes', async () => {
		const legacy = 'cl_legacy_webhook_scope_fixture_0123456789';
		await env.db.prepare(`INSERT INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at, last_used_at, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`)
			.bind('ct_legacy_webhook', ownerId, 'Legacy webhook', 'sha256$' + await cryptoUtils.hashSecret(legacy),
				JSON.stringify(['mail:read', 'mail:send', 'mail:modify', 'webhook:manage']), Date.now()).run();
		expect((await api('/cli/emails', { token: legacy })).status).toBe(200);
		expect((await api('/cli/emails/send', { method: 'POST', token: legacy, body: {} })).status).toBe(400);
		expect((await api(`/cli/emails/${emailId}`, { method: 'DELETE', token: legacy })).status).toBe(200);
		expect((await api('/cli/not-a-route', { token: legacy })).status).toBe(403);
		const listed = (await json('/my/cliTokens', { cookie: ownerCookie })).body.data.tokens;
		expect(listed.find(item => item.id === 'ct_legacy_webhook').scopes).toEqual(['mail:read', 'mail:send', 'mail:modify']);
	});

	it('revokes all tokens on password reset, ban, soft delete and physical delete', async () => {
		const material = await cryptoUtils.hashPassword(PASSWORD);
		const target = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,0) RETURNING user_id AS userId')
			.bind('token-revoke@example.com', material.hash, material.salt).first();
		const userId = target.userId;
		await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?)').bind('token-revoke@example.com', userId).run();
		let activePassword = PASSWORD;
		let activeCookie = await login('token-revoke@example.com');
		const tokenCount = async () => (await env.db.prepare('SELECT COUNT(*) AS n FROM cli_token WHERE user_id = ?').bind(userId).first()).n;
		const newToken = async name => {
			const created = await createToken(name, ['mail:read'], undefined, activeCookie);
			expect(created.status).toBe(200);
			return created.body.data.token;
		};
		const relogin = async () => {
			activeCookie = await login('token-revoke@example.com', activePassword);
		};

		const passwordToken = await newToken('Password');
		expect((await api('/cli/accounts', { token: passwordToken })).status).toBe(200);
		activePassword = 'replacement-password-123';
		await userService.resetPassword(context(), { password: activePassword }, userId);
		expect((await api('/cli/accounts', { token: passwordToken })).status).toBe(401);
		expect(await tokenCount()).toBe(0);
		await relogin();

		const banToken = await newToken('Ban');
		await userService.setStatus(context(), { userId, status: 1 });
		expect((await api('/cli/accounts', { token: banToken })).status).toBe(401);
		expect(await tokenCount()).toBe(0);
		await userService.setStatus(context(), { userId, status: 0 });
		await relogin();

		const deleteToken = await newToken('Delete');
		await userService.delete(context(), userId);
		expect((await api('/cli/accounts', { token: deleteToken })).status).toBe(401);
		expect(await tokenCount()).toBe(0);
		await userService.restore(context(), { userId });
		await relogin();

		const physicalToken = await newToken('Physical');
		await userService.physicsDelete(context(), { userIds: String(userId) });
		expect((await api('/cli/accounts', { token: physicalToken })).status).toBe(401);
		expect(await tokenCount()).toBe(0);
		expect(await env.db.prepare('SELECT 1 AS found FROM user WHERE user_id = ?').bind(userId).first()).toBeNull();
	});

	it('requires recent authentication before creating a token when the policy is enabled', async () => {
		await env.db.prepare('UPDATE admin_confirmation SET enabled = 1, window_minutes = 1440, revision = 0').run();
		await env.kv.delete(KvConst.RECENT_AUTH + await cryptoUtils.hashSecret(ownerCookie.slice(ownerCookie.indexOf('=') + 1)));
		const blocked = await createToken('Guarded', ['mail:read']);
		expect(blocked.status).toBe(428);
		expect((await env.db.prepare('SELECT COUNT(*) AS n FROM cli_token WHERE user_id = ?').bind(ownerId).first()).n).toBe(0);

		const reauth = await api('/my/reauth/password', { method: 'POST', cookie: ownerCookie, body: { password: PASSWORD } });
		expect(reauth.status).toBe(200);
		const allowed = await createToken('Guarded', ['mail:read']);
		expect(allowed.status).toBe(200);
		await env.db.prepare('UPDATE admin_confirmation SET enabled = 0').run();
	});
});
