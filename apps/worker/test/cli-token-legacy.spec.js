import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import { markInstalled } from './installed-instance';
import cryptoUtils from '../src/utils/crypto-utils';

const PASSWORD = 'legacy-cli-token-password';
const ADMIN = 'legacy-cli-admin@example.com';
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

let adminId, cookie;

async function pre330(token) {
	await env.db.prepare('DROP TABLE cli_token').run();
	await env.db.prepare('DELETE FROM schema_migrations WHERE version = 330').run();
	await env.db.prepare('UPDATE user SET cli_token = ? WHERE user_id = ?')
		.bind('sha256$' + await cryptoUtils.hashSecret(token), adminId).run();
}

beforeAll(async () => {
	await dbInit.migrate(context());
	await markInstalled(env, ['example.com'], ['http://localhost']);
	const material = await cryptoUtils.hashPassword(PASSWORD);
	const admin = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,1) RETURNING user_id AS userId')
		.bind(ADMIN, material.hash, material.salt).first();
	adminId = admin.userId;
	await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?)').bind(ADMIN, adminId).run();
	const login = await api('/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } });
	expect(login.status).toBe(200);
	cookie = login.headers.get('set-cookie').split(';')[0];
});

describe.sequential('CLI tokens on databases without patch 330', () => {
	it('keeps single-token behavior, reports the upgrade hint, then migrates the token on upgrade', async () => {
		const legacyToken = 'cl_legacy_single_token_fixture_0123456789';
		await pre330(legacyToken);

		expect((await json('/setup/status')).body.data).toMatchObject({
			setupRequired: false,
			upgradeRequired: true,
			upgradeBlocking: false,
			upgradeSupported: true,
		});

		const listed = await json('/my/cliTokens', { cookie });
		expect(listed.status).toBe(200);
		expect(listed.body.data).toMatchObject({ upgradeRequired: true, tokens: [] });

		const created = await json('/my/cliTokens', { method: 'POST', cookie, body: { name: 'Blocked', scopes: ['mail:read'] } });
		expect(created.status).toBe(503);
		expect(created.body.message).toContain('330');

		// Existing single token keeps its full authority through the fallback path.
		expect((await api('/cli/accounts', { token: legacyToken })).status).toBe(200);
		expect((await api('/cli/overview', { token: legacyToken })).status).toBe(200);
		expect((await api('/cli/emails', { token: legacyToken })).status).toBe(200);
		const mcpTools = await api('/mcp', {
			method: 'POST',
			token: legacyToken,
			body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
		});
		expect(mcpTools.status).toBe(200);
		expect((await mcpTools.json()).result.tools.map(tool => tool.name)).toEqual([
			'mailbox_overview', 'list_emails', 'read_email', 'list_attachments', 'download_attachment',
			'mark_email_read', 'delete_email', 'send_email', 'reply_email', 'upload_attachment', 'delete_attachment'
		]);
		expect((await api('/cli/emails/send', { method: 'POST', token: legacyToken, body: {} })).status).toBe(400);

		// Legacy endpoints still rotate/revoke the single column token.
		const rotated = await json('/my/genCliToken', { method: 'POST', cookie });
		expect(rotated.status).toBe(200);
		expect(rotated.body.data.token).toMatch(/^cl_/);
		expect((await api('/cli/accounts', { token: legacyToken })).status).toBe(401);
		expect((await api('/cli/accounts', { token: rotated.body.data.token })).status).toBe(200);

		const revoked = await json('/my/revokeCliToken', { method: 'POST', cookie });
		expect(revoked.status).toBe(200);
		expect((await api('/cli/accounts', { token: rotated.body.data.token })).status).toBe(401);
		expect((await env.db.prepare('SELECT cli_token AS token FROM user WHERE user_id = ?').bind(adminId).first()).token).toBe('');

		await env.db.prepare('UPDATE user SET cli_token = ? WHERE user_id = ?')
			.bind('sha256$' + await cryptoUtils.hashSecret(legacyToken), adminId).run();

		const upgraded = await json('/admin/upgrade', { method: 'POST', cookie });
		expect(upgraded.status).toBe(200);
		expect((await json('/setup/status')).body.data).toMatchObject({ upgradeRequired: false, upgradeSupported: true });

		const stored = await env.db.prepare(`SELECT token_id AS id, user_id AS userId, name, token_hash AS tokenHash,
				scopes, last_used_at AS lastUsedAt, expires_at AS expiresAt
			FROM cli_token WHERE user_id = ?`).bind(adminId).all();
		expect(stored.results).toEqual([{
			id: `legacy-${adminId}`,
			userId: adminId,
			name: '',
			tokenHash: 'sha256$' + await cryptoUtils.hashSecret(legacyToken),
			scopes: '["mail:read","mail:send","mail:modify","webhook:manage"]',
			lastUsedAt: null,
			expiresAt: null,
		}]);
		expect((await env.db.prepare('SELECT cli_token AS token FROM user WHERE user_id = ?').bind(adminId).first()).token).toBe('');

		expect((await api('/cli/accounts', { token: legacyToken })).status).toBe(200);
		expect((await api('/cli/emails/send', { method: 'POST', token: legacyToken, body: {} })).status).toBe(400);

		const after = await json('/my/cliTokens', { cookie });
		expect(after.status).toBe(200);
		expect(after.body.data).toMatchObject({ upgradeRequired: false, limit: 10 });
		expect(after.body.data.tokens).toHaveLength(1);
		expect(after.body.data.tokens[0]).toMatchObject({
			id: `legacy-${adminId}`,
			name: 'Default',
			scopes: ['mail:read', 'mail:send', 'mail:modify', 'webhook:manage'],
			expiresAt: null,
		});

		const scoped = await json('/my/cliTokens', { method: 'POST', cookie, body: { name: 'Read only', scopes: ['mail:read'] } });
		expect(scoped.status).toBe(200);
		expect((await api('/cli/accounts', { token: scoped.body.data.token })).status).toBe(200);
		const denied = await json('/cli/emails/send', { method: 'POST', token: scoped.body.data.token, body: {} });
		expect(denied.status).toBe(403);
		expect(denied.body.message).toContain('mail:send');
	});
});
