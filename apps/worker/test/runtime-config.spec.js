import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import cryptoUtils from '../src/utils/crypto-utils';
import KvConst from '../src/const/kv-const';
import { markInstalled } from './installed-instance';

const ADMIN_EMAIL = 'runtime-admin@example.com';
const ADMIN_PASSWORD = 'runtime-admin-password';
const MEMBER_EMAIL = 'runtime-member@example.com';
const MEMBER_PASSWORD = 'runtime-member-password';
const TURNSTILE_SECRET = '1x0000000000000000000000000000000AA';
const allow = { limit: async () => ({ success: true }) };

function context(runtimeEnv = env) {
	const values = new Map();
	return { env: runtimeEnv, get: key => values.get(key), set: (key, value) => values.set(key, value) };
}

async function request(path, { method = 'GET', body, cookie, origin, runtimeEnv = env } = {}) {
	const execution = createExecutionContext();
	const response = await worker.fetch(new Request(`http://localhost${path}`, {
		method,
		headers: {
			...(origin ? { Origin: origin } : {}),
			...(cookie ? { Cookie: cookie } : {}),
			...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	}), runtimeEnv, execution);
	await waitOnExecutionContext(execution);
	return response;
}

async function createUser(email, password, isAdmin = false) {
	const material = await cryptoUtils.hashPassword(password);
	const row = await env.db.prepare(`
		INSERT INTO user(email, password, salt, is_admin)
		VALUES (?, ?, ?, ?) RETURNING user_id AS userId
	`).bind(email, material.hash, material.salt, isAdmin ? 1 : 0).first();
	await env.db.prepare('INSERT INTO account(email, user_id) VALUES (?, ?)').bind(email, row.userId).run();
}

async function login(email, password) {
	const response = await request('/api/login', {
		method: 'POST',
		origin: 'http://localhost',
		body: { email, password },
		runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
	});
	expect(response.status).toBe(200);
	return response.headers.get('set-cookie').split(';')[0];
}

async function sessionHash(cookie) {
	return cryptoUtils.hashSecret(cookie.slice(cookie.indexOf('=') + 1));
}

async function putRuntime(cookie, body, options = {}) {
	return request('/api/setting/runtime', {
		method: 'PUT',
		cookie,
		origin: 'http://localhost',
		body,
		...options,
	});
}

async function resetConfiguration() {
	// These cases explicitly exercise enabled administrator confirmation.
	await env.db.prepare('UPDATE admin_confirmation SET enabled = 1, window_minutes = 10, revision = 0 WHERE id = 1').run();
	await env.db.batch([
		env.db.prepare(`
			UPDATE runtime_config
			SET revision = 0, allowed_origins = '[]',
				turnstile_site_key = '', turnstile_secret = '',
				turnstile_enabled = 0, turnstile_failure_threshold = 3
			WHERE id = 1
		`),
		env.db.prepare(`
			UPDATE setting
			SET site_key = NULL, secret_key = NULL, google_oauth_enabled = 0,
				google_client_id = '', google_client_secret = '', resend_tokens = '{}'
		`),
	]);
}

function coordinatedDatabase(database) {
	let arrived = 0;
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const coordinated = sql => /UPDATE\s+(runtime_config|setting)\s+SET[\s\S]*google_oauth_enabled/i.test(sql);
	const wrap = (statement, shouldCoordinate) => new Proxy(statement, {
		get(target, property) {
			if (property === 'bind') return (...args) => wrap(target.bind(...args), shouldCoordinate);
			if (property === 'run' && shouldCoordinate) {
				return async () => {
					arrived += 1;
					if (arrived === 2) release();
					await gate;
					return target.run();
				};
			}
			const value = target[property];
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	return new Proxy(database, {
		get(target, property) {
			if (property === 'prepare') {
				return sql => wrap(target.prepare(sql), coordinated(sql));
			}
			const value = target[property];
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

beforeAll(async () => {
	await dbInit.migrate(context());
	await markInstalled(env, ['example.com'], []);
	await createUser(ADMIN_EMAIL, ADMIN_PASSWORD, true);
	await createUser(MEMBER_EMAIL, MEMBER_PASSWORD);
});

beforeEach(resetConfiguration);

describe.sequential('private runtime configuration', () => {
	it('creates marker 322 with closed defaults and exposes no secret in ordinary reads', async () => {
		expect(await dbInit.v3_22Applied(context())).toBe(true);
		expect((await env.db.prepare("PRAGMA table_info('runtime_config')").all()).results.map(column => column.name)).not.toContain('project_link');
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const response = await request('/api/setting/runtime', { cookie: admin });
		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toContain('no-store');
		const text = await response.text();
		expect(JSON.parse(text).data).toEqual({
			revision: 0,
			allowedOrigins: [],
			turnstile: { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 3 },
		});
		expect(text).not.toContain('turnstile_secret');
		expect(text).not.toContain('oauth');
		expect(text).not.toContain('oauth_secret');

		const member = await login(MEMBER_EMAIL, MEMBER_PASSWORD);
		expect((await request('/api/setting/runtime', { cookie: member })).status).toBe(403);
		expect((await request('/api/setting/runtime', {
			cookie: admin,
			origin: 'https://evil.example',
		})).status).toBe(403);
	});

	it('updates only submitted sections with explicit secret actions and revision CAS', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		await env.kv.delete(KvConst.RECENT_AUTH + await sessionHash(admin));
		expect((await putRuntime(admin, { revision: 0, allowedOrigins: ['https://initial.example'] })).status).toBe(428);

		const reauth = await request('/api/my/reauth/password', {
			method: 'POST',
			cookie: admin,
			origin: 'http://localhost',
			body: { password: ADMIN_PASSWORD },
			runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect(reauth.status).toBe(200);
		const initialOrigins = await putRuntime(admin, { revision: 0, allowedOrigins: ['https://initial.example'] });
		expect((await initialOrigins.json()).data).toMatchObject({ revision: 1, allowedOrigins: ['https://initial.example'] });
		expect((await putRuntime(admin, { revision: 0, allowedOrigins: [] })).status).toBe(409);

		const turnstile = await putRuntime(admin, {
			revision: 1,
			turnstile: {
				enabled: true,
				siteKey: '3x00000000000000000000FF',
				secretAction: 'replace',
				secret: TURNSTILE_SECRET,
				failureThreshold: 5,
			},
		});
		expect((await turnstile.json()).data).toMatchObject({
			revision: 2,
			turnstile: {
				enabled: true,
				siteKey: '3x00000000000000000000FF',
				secretConfigured: true,
				failureThreshold: 5,
			},
		});
		const beforeInvalid = await env.db.prepare('SELECT * FROM runtime_config WHERE id = 1').first();
		expect((await putRuntime(admin, {
			revision: 2,
			turnstile: { siteKey: '', secretAction: 'keep' },
		})).status).toBe(400);
		expect(await env.db.prepare('SELECT * FROM runtime_config WHERE id = 1').first()).toEqual(beforeInvalid);

		const rejectedOauth = await putRuntime(admin, {
			revision: 2,
			oauth: { issuer: 'https://mail.example.com/', secretAction: 'replace', secret: 'runtime-oauth-secret' },
		});
		expect(rejectedOauth.status).toBe(400);
		expect(await env.db.prepare('SELECT * FROM runtime_config WHERE id = 1').first()).toEqual(beforeInvalid);

		const origins = await putRuntime(admin, {
			revision: 2,
			allowedOrigins: ['https://extra.example'],
		});
		expect((await origins.json()).data).toEqual({
			revision: 3,
			allowedOrigins: ['https://extra.example'],
			turnstile: {
				enabled: true,
				siteKey: '3x00000000000000000000FF',
				secretConfigured: true,
				failureThreshold: 5,
			},
		});

		const oldRoute = await request('/api/setting/set', {
			method: 'PUT',
			cookie: admin,
			origin: 'http://localhost',
			body: { siteKey: 'obsolete-bypass' },
		});
		expect(oldRoute.status).toBe(400);
		expect((await env.db.prepare('SELECT revision FROM runtime_config WHERE id = 1').first()).revision).toBe(3);
	});

	it('supports a Turnstile switch and failure threshold without clearing saved keys', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		await env.kv.delete(KvConst.RECENT_AUTH + await sessionHash(admin));
		expect((await putRuntime(admin, {
			revision: 0,
			turnstile: {
				enabled: false,
				siteKey: '3x00000000000000000000FF',
				secretAction: 'replace',
				secret: TURNSTILE_SECRET,
				failureThreshold: 4,
			},
		})).status).toBe(428);
		const reauth = await request('/api/my/reauth/password', {
			method: 'POST', cookie: admin, origin: 'http://localhost',
			body: { password: ADMIN_PASSWORD }, runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect(reauth.status).toBe(200);

		const saved = await putRuntime(admin, {
			revision: 0,
			turnstile: {
				enabled: false,
				siteKey: '3x00000000000000000000FF',
				secretAction: 'replace',
				secret: TURNSTILE_SECRET,
				failureThreshold: 4,
			},
		});
		expect(saved.status).toBe(200);
		expect((await saved.json()).data).toEqual({
			revision: 1,
			allowedOrigins: [],
			turnstile: {
				enabled: false,
				siteKey: '3x00000000000000000000FF',
				secretConfigured: true,
				failureThreshold: 4,
			},
		});

		const enabled = await putRuntime(admin, {
			revision: 1,
			turnstile: {
				enabled: true,
				siteKey: '3x00000000000000000000FF',
				secretAction: 'keep',
				failureThreshold: 2,
			},
		});
		expect(enabled.status).toBe(200);
		expect((await enabled.json()).data.turnstile).toEqual({
			enabled: true,
			siteKey: '3x00000000000000000000FF',
			secretConfigured: true,
			failureThreshold: 2,
		});

		const beforeInvalid = await env.db.prepare('SELECT * FROM runtime_config WHERE id = 1').first();
		expect((await putRuntime(admin, {
			revision: 2,
			turnstile: { enabled: true, siteKey: '', secretAction: 'clear', failureThreshold: 2 },
		})).status).toBe(400);
		for (const failureThreshold of [0, 21, 1.5, '3']) {
			expect((await putRuntime(admin, {
				revision: 2,
				turnstile: { enabled: true, siteKey: '3x00000000000000000000FF', secretAction: 'keep', failureThreshold },
			})).status).toBe(400);
		}
		expect(await env.db.prepare('SELECT * FROM runtime_config WHERE id = 1').first()).toEqual(beforeInvalid);

		const off = await putRuntime(admin, {
			revision: 2,
			turnstile: { enabled: false, siteKey: '3x00000000000000000000FF', secretAction: 'keep' },
		});
		expect(off.status).toBe(200);
		expect((await off.json()).data).toMatchObject({
			revision: 3,
			turnstile: {
				enabled: false,
				siteKey: '3x00000000000000000000FF',
				secretConfigured: true,
				failureThreshold: 2,
			},
		});
	});

	it('enforces the configured failure threshold only while Turnstile is enabled', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		await env.kv.delete(KvConst.RECENT_AUTH + await sessionHash(admin));
		await request('/api/my/reauth/password', {
			method: 'POST', cookie: admin, origin: 'http://localhost',
			body: { password: ADMIN_PASSWORD }, runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		const configured = await putRuntime(admin, {
			revision: 0,
			turnstile: {
				enabled: true,
				siteKey: '3x00000000000000000000FF',
				secretAction: 'replace',
				secret: TURNSTILE_SECRET,
				failureThreshold: 2,
			},
		});
		expect(configured.status).toBe(200);
		const failureKey = KvConst.LOGIN_FAILURE + 'unknown';
		await env.kv.delete(failureKey);
		const attempt = () => request('/api/login', {
			method: 'POST',
			origin: 'http://localhost',
			body: { email: 'missing-user@example.com', password: 'wrong-password' },
			runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect((await attempt()).status).toBe(401);
		expect((await attempt()).status).toBe(428);
		expect((await attempt()).status).toBe(428);

		const disabled = await putRuntime(admin, {
			revision: 1,
			turnstile: { enabled: false, siteKey: '3x00000000000000000000FF', secretAction: 'keep', failureThreshold: 2 },
		});
		expect(disabled.status).toBe(200);
		await env.kv.delete(failureKey);
		expect((await attempt()).status).toBe(401);
		expect((await attempt()).status).toBe(401);
		expect((await attempt()).status).toBe(401);
		await env.kv.delete(failureKey);
	});

	it('backfills Turnstile enabled state from configured keys when migrating to patch 332', async () => {
		for (const column of ['turnstile_enabled', 'turnstile_failure_threshold']) {
			const columns = (await env.db.prepare("PRAGMA table_info('runtime_config')").all()).results.map(item => item.name);
			if (columns.includes(column)) await env.db.prepare(`ALTER TABLE runtime_config DROP COLUMN ${column}`).run();
		}
		await env.db.prepare('DELETE FROM schema_migrations WHERE version = 332').run();
		await env.db.prepare('UPDATE runtime_config SET turnstile_site_key = ?, turnstile_secret = ? WHERE id = 1')
			.bind('3x00000000000000000000FF', TURNSTILE_SECRET).run();
		expect(await dbInit.v3_32Applied(context())).toBe(false);
		await dbInit.migrate(context());
		expect(await dbInit.v3_32Applied(context())).toBe(true);
		expect(await env.db.prepare(`SELECT turnstile_enabled AS enabled,
			turnstile_failure_threshold AS failureThreshold FROM runtime_config WHERE id = 1`).first())
			.toEqual({ enabled: 1, failureThreshold: 3 });
	});

	it('serves runtime settings and login from a pre-332 schema using legacy behavior', async () => {
		for (const column of ['turnstile_enabled', 'turnstile_failure_threshold']) {
			const columns = (await env.db.prepare("PRAGMA table_info('runtime_config')").all()).results.map(item => item.name);
			if (columns.includes(column)) await env.db.prepare(`ALTER TABLE runtime_config DROP COLUMN ${column}`).run();
		}
		await env.db.prepare('DELETE FROM schema_migrations WHERE version = 332').run();
		try {
			const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
			const res = await request('/api/setting/runtime', { cookie: admin });
			expect(res.status).toBe(200);
			expect((await res.json()).data.turnstile).toEqual({
				enabled: false,
				siteKey: '',
				secretConfigured: false,
				failureThreshold: 3,
			});
		} finally {
			await dbInit.migrate(context());
		}
		expect(await dbInit.v3_32Applied(context())).toBe(true);
	});

	it('rejects removed link fields without partially updating runtime settings', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const before = await env.db.prepare('SELECT * FROM runtime_config').first();
		for (const obsolete of [{ projectLink: false }, { siteLinks: [] }, { links: [] }]) {
			const response = await putRuntime(admin, { revision: 0, allowedOrigins: ['https://must-not-save.example'], ...obsolete });
			expect(response.status).toBe(400);
		}
		expect(await env.db.prepare('SELECT * FROM runtime_config').first()).toEqual(before);
	});

	it('ignores an obsolete column on an already installed 322 database', async () => {
		await env.db.prepare('ALTER TABLE runtime_config ADD COLUMN project_link INTEGER NOT NULL DEFAULT 1 CHECK (project_link IN (0, 1))').run();
		await env.db.prepare('UPDATE runtime_config SET project_link = 0 WHERE id = 1').run();
		const before = await env.db.prepare('SELECT * FROM runtime_config').first();
		await dbInit.migrate(context({ ...env, FLAREMAIL_PROJECT_LINK: 'unused-invalid-value' }));
		expect(await env.db.prepare('SELECT * FROM runtime_config').first()).toEqual(before);
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const response = await putRuntime(admin, { revision: 0, allowedOrigins: ['https://extra.example'] });
		expect(response.status).toBe(200);
		expect((await response.json()).data).not.toHaveProperty('projectLink');
		expect((await env.db.prepare('SELECT project_link FROM runtime_config').first()).project_link).toBe(0);
	});

	it('no longer exposes OAuth provider endpoints or settings fields', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const retiredTables = (await env.db.prepare(`
			SELECT name FROM sqlite_master WHERE type='table'
				AND name IN ('oauth_authorization_code','webhook_config','webhook_delivery')
		`).all()).results;
		expect(retiredTables).toEqual([]);
		const settingColumns = (await env.db.prepare("PRAGMA table_info('setting')").all()).results.map(column => column.name);
		expect(settingColumns).not.toContain('oauth_provider_enabled');
		expect(settingColumns).not.toContain('oauth_provider_revision');
		expect(settingColumns).not.toContain('oauth_provider_clients');
		const runtimeColumns = (await env.db.prepare("PRAGMA table_info('runtime_config')").all()).results.map(column => column.name);
		expect(runtimeColumns).not.toContain('oauth_issuer');
		expect(runtimeColumns).not.toContain('oauth_secret');
		expect(runtimeColumns).not.toContain('legacy_imported');
		await env.kv.delete(KvConst.SETTING);

		for (const [path, options] of [
			['/api/setting/runtime/oauth-secret', {
				method: 'POST', cookie: admin, origin: 'http://localhost', body: { password: ADMIN_PASSWORD },
			}],
			['/api/setting/oauth-provider', { cookie: admin }],
			['/api/setting/oauth-provider/enabled', {
				method: 'PUT', cookie: admin, origin: 'http://localhost', body: { enabled: true, revision: 4 },
			}],
			['/api/setting/oauth-provider/clients', {
				method: 'PUT', cookie: admin, origin: 'http://localhost', body: { revision: 4, clients: [] },
			}],
		]) {
			const response = await request(path, {
				...options,
				runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
			});
			const text = await response.text();
			expect(response.status).toBe(404);
			expect(text).not.toContain('oauth_secret');
		}

		const query = await request('/api/setting/query', { cookie: admin });
		const data = (await query.json()).data;
		expect(data).not.toHaveProperty('oauthProviderEnabled');
		expect(data).not.toHaveProperty('oauthProviderRevision');
		expect(data).not.toHaveProperty('oauthProviderClients');

		const staleCache = await env.kv.get(KvConst.SETTING, { type: 'json' });
		expect(staleCache).not.toHaveProperty('oauthProviderEnabled');
		expect(staleCache).not.toHaveProperty('oauthProviderRevision');
		expect(staleCache).not.toHaveProperty('oauthProviderClients');

		for (const obsolete of [
			{ oauthProviderEnabled: 1 },
			{ oauthProviderRevision: 1 },
			{ oauthProviderClients: [] },
		]) {
			const response = await request('/api/setting/set', {
				method: 'PUT', cookie: admin, origin: 'http://localhost', body: obsolete,
			});
			expect(response.status).toBe(400);
			expect((await response.json()).message).toContain('OAuth provider settings are no longer supported.');
		}
	});

	it('strips legacy OAuth provider fields from old KV setting cache entries', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const cached = await env.kv.get(KvConst.SETTING, { type: 'json' });
		await env.kv.put(KvConst.SETTING, JSON.stringify({
			...cached,
			oauthProviderEnabled: 1,
			oauthProviderRevision: 9,
			oauthProviderClients: '[{"clientId":"cached"}]',
		}));
		const query = await request('/api/setting/query', { cookie: admin });
		const data = (await query.json()).data;
		expect(data).not.toHaveProperty('oauthProviderEnabled');
		expect(data).not.toHaveProperty('oauthProviderRevision');
		expect(data).not.toHaveProperty('oauthProviderClients');
		const second = await request('/api/setting/query', { cookie: admin });
		const secondData = (await second.json()).data;
		expect(secondData).not.toHaveProperty('oauthProviderEnabled');
		expect(secondData).not.toHaveProperty('oauthProviderRevision');
		expect(secondData).not.toHaveProperty('oauthProviderClients');
	});

	it('uses persisted extra origins for business CORS without relaxing runtime administration', async () => {
		await env.db.prepare(`UPDATE runtime_config SET allowed_origins = ? WHERE id = 1`)
			.bind('["https://extra.example"]')
			.run();
		const publicRead = await request('/api/setting/websiteConfig', { origin: 'https://extra.example' });
		expect(publicRead.status).toBe(200);
		expect(publicRead.headers.get('Access-Control-Allow-Origin')).toBe('https://extra.example');

		const businessMutation = await request('/api/login', {
			method: 'POST',
			origin: 'https://extra.example',
			body: { email: 'missing@example.com', password: 'irrelevant-password' },
			runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect(businessMutation.status).toBe(401);
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const protectedRead = await request('/api/setting/runtime', {
			cookie: admin,
			origin: 'https://extra.example',
		});
		expect(protectedRead.status).toBe(403);
	});

	it('keeps stored Google and Resend credentials when their returned masks are saved unchanged', async () => {
		const googleSecret = 'stored-google-secret';
		const resendSecret = 'stored-resend-secret';
		await env.db.prepare(`
			UPDATE setting SET google_client_id = ?, google_client_secret = ?, resend_tokens = ?
		`).bind('stored-google-id', googleSecret, JSON.stringify({ 'example.com': resendSecret })).run();
		await env.kv.delete(KvConst.SETTING);
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const query = await request('/api/setting/query', { cookie: admin });
		const data = (await query.json()).data;
		expect(data.googleClientSecret).not.toBe(googleSecret);
		expect(data.resendTokens['example.com']).not.toBe(resendSecret);

		const saved = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'http://localhost',
			body: {
				googleClientId: data.googleClientId,
				googleClientSecret: data.googleClientSecret,
				resendTokens: data.resendTokens,
			},
		});
		expect(saved.status).toBe(200);
		const stored = await env.db.prepare(`
			SELECT google_client_id AS googleClientId, google_client_secret AS googleClientSecret,
				resend_tokens AS resendTokens FROM setting
		`).first();
		expect(stored).toEqual({
			googleClientId: 'stored-google-id',
			googleClientSecret: googleSecret,
			resendTokens: JSON.stringify({ 'example.com': resendSecret }),
		});

		const partialClear = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'http://localhost', body: { googleClientSecret: '' },
		});
		expect(partialClear.status).toBe(400);
		expect((await env.db.prepare('SELECT google_client_secret AS secret FROM setting').first()).secret).toBe(googleSecret);
	});

	it('requires strict same-origin and recent authentication for Google and Resend updates only', async () => {
		await env.db.prepare(`UPDATE runtime_config SET allowed_origins = ? WHERE id = 1`)
			.bind('["https://extra.example"]')
			.run();
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const before = await env.db.prepare(`
			SELECT google_client_id AS googleClientId, google_client_secret AS googleClientSecret,
				resend_tokens AS resendTokens FROM setting
		`).first();

		const crossOrigin = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'https://extra.example',
			body: {
				googleClientId: 'cross-origin-id',
				googleClientSecret: 'cross-origin-secret',
				resendTokens: { 'example.com': 'cross-origin-resend' },
			},
		});
		expect(crossOrigin.status).toBe(403);
		expect(await env.db.prepare(`
			SELECT google_client_id AS googleClientId, google_client_secret AS googleClientSecret,
				resend_tokens AS resendTokens FROM setting
		`).first()).toEqual(before);

		await env.kv.delete(KvConst.RECENT_AUTH + await sessionHash(admin));
		const ordinary = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'https://extra.example', body: { background: 'https://cdn.example/bg.jpg' },
		});
		expect(ordinary.status).toBe(200);
		const expired = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'http://localhost',
			body: { googleClientId: 'fresh-id', googleClientSecret: 'fresh-secret' },
		});
		expect(expired.status).toBe(428);

		const reauth = await request('/api/my/reauth/password', {
			method: 'POST', cookie: admin, origin: 'http://localhost', body: { password: ADMIN_PASSWORD },
			runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect(reauth.status).toBe(200);
		const saved = await request('/api/setting/set', {
			method: 'PUT', cookie: admin, origin: 'http://localhost',
			body: {
				googleClientId: 'fresh-id',
				googleClientSecret: 'fresh-secret',
				resendTokens: { 'example.com': 'fresh-resend-token' },
			},
		});
		expect(saved.status).toBe(200);
		expect(await env.db.prepare(`
			SELECT google_client_id AS googleClientId, google_client_secret AS googleClientSecret,
				resend_tokens AS resendTokens FROM setting
		`).first()).toEqual({
			googleClientId: 'fresh-id',
			googleClientSecret: 'fresh-secret',
			resendTokens: JSON.stringify({ 'example.com': 'fresh-resend-token' }),
		});
	});

	it('fails login closed when installed runtime security configuration is invalid', async () => {
		await env.db.prepare(`UPDATE runtime_config SET allowed_origins = 'not-json' WHERE id = 1`).run();
		const security = await request('/api/login/security');
		expect(security.status).toBe(503);
		const loginResponse = await request('/api/login', {
			method: 'POST', origin: 'http://localhost', body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
			runtimeEnv: { ...env, LOGIN_RATE_LIMITER: allow },
		});
		expect(loginResponse.status).toBe(503);
		expect(loginResponse.headers.get('set-cookie')).toBeNull();
	});

	it('atomically prevents Google enable from racing with credential clearing', async () => {
		await env.db.prepare(`
			UPDATE setting SET google_oauth_enabled = 0,
				google_client_id = 'race-google-id', google_client_secret = 'race-google-secret'
		`).run();
		await env.kv.delete(KvConst.SETTING);
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const runtimeEnv = { ...env, db: coordinatedDatabase(env.db) };
		const [enabled, cleared] = await Promise.all([
			request('/api/setting/set', {
				method: 'PUT', cookie: admin, origin: 'http://localhost',
				body: { googleOauthEnabled: 1 }, runtimeEnv,
			}),
			request('/api/setting/set', {
				method: 'PUT', cookie: admin, origin: 'http://localhost',
				body: { googleClientId: '', googleClientSecret: '' }, runtimeEnv,
			}),
		]);
		expect([enabled.status, cleared.status].sort()).toEqual([200, 409]);
		const stored = await env.db.prepare(`
			SELECT google_oauth_enabled AS enabled, google_client_id AS clientId,
				google_client_secret AS clientSecret FROM setting
		`).first();
		expect(Number(stored.enabled) === 1).toBe(!!stored.clientId && !!stored.clientSecret);
	});

	it('logs ORM query structure without parameter secrets only when explicitly enabled', async () => {
		const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
		const secret = 'orm-log-must-not-print-this-secret';
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		try {
			const saved = await request('/api/setting/set', {
				method: 'PUT', cookie: admin, origin: 'http://localhost',
				body: { resendTokens: { 'example.com': secret } },
				runtimeEnv: { ...env, ORM_LOG: 'true' },
			});
			expect(saved.status).toBe(200);
			const output = log.mock.calls.flat().join(' ');
			expect(output).toContain('update');
			expect(output).not.toContain(secret);
		} finally {
			log.mockRestore();
		}

		const disabled = vi.spyOn(console, 'log').mockImplementation(() => {});
		try {
			const saved = await request('/api/setting/set', {
				method: 'PUT', cookie: admin, origin: 'http://localhost',
				body: { resendTokens: { 'example.com': 'disabled-log-secret' } },
				runtimeEnv: { ...env, ORM_LOG: 'false' },
			});
			expect(saved.status).toBe(200);
			expect(disabled).not.toHaveBeenCalled();
		} finally {
			disabled.mockRestore();
		}
	});

});
