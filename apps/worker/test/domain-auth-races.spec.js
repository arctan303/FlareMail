import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import { DOMAIN_TRIGGERS } from '../src/init/domain-schema';
import cryptoUtils from '../src/utils/crypto-utils';
import userService from '../src/service/user-service';
import sessionService from '../src/service/session-service';
import oauthService from '../src/service/oauth-service';
import { markInstalled } from './installed-instance';

const PASSWORD = 'domain authentication race password';
const runtime = { ...env,
	LOGIN_RATE_LIMITER: { limit: async () => ({ success: true }) },
};
function context() {
	const values = new Map();
	return { env: runtime, get: key => values.get(key), set: (key, value) => values.set(key, value) };
}
async function request(path, options = {}, requestEnv = runtime) {
	const execution = createExecutionContext();
	const response = await worker.fetch(new Request('https://mail.example.com' + path, options), requestEnv, execution);
	await waitOnExecutionContext(execution);
	return response;
}
async function login(email) {
	const response = await request('/api/login', { method: 'POST',
		headers: { Origin: 'https://mail.example.com', 'Content-Type': 'application/json' },
		body: JSON.stringify({ email, password: PASSWORD }),
	});
	expect(response.status).toBe(200);
	const token = response.headers.get('set-cookie').match(/__Host-mail_session=([^;,]+)/)[1];
	return { cookie: `__Host-mail_session=${token}`, hash: await cryptoUtils.hashSecret(token) };
}
async function fixture({ googleSub = '' } = {}) {
	const email = `domain-auth-${crypto.randomUUID()}@example.com`;
	const material = await cryptoUtils.hashPassword(PASSWORD);
	const user = await env.db.prepare('INSERT INTO user(email,password,salt,google_sub) VALUES (?,?,?,?) RETURNING user_id AS userId')
		.bind(email, material.hash, material.salt, googleSub).first();
	await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?)').bind(email, user.userId).run();
	const token = await userService.genCliToken(context(), user.userId);
	return { ...user, email, token, session: await login(email), migratedEmail: email.replace('@example.com', '@migrated.test') };
}
// Model the identity part of the administrator's atomic domain migration.
// Its independent lifecycle tests cover preview/CAS and mailbox mapping; these
// tests inject that committed change at precise authentication await points.
async function migrate(f, target = f.migratedEmail) {
	await env.db.batch([
		env.db.prepare(`UPDATE user SET email=?,session_epoch=session_epoch+1,preserved_session_hash='',cli_token=''
			WHERE user_id=?`).bind(target, f.userId),
		env.db.prepare('UPDATE account SET email=? WHERE user_id=? AND email IN (?,?)')
			.bind(target, f.userId, f.email, f.migratedEmail),
		env.db.prepare('DELETE FROM cli_token WHERE user_id=?').bind(f.userId),
	]);
}
async function genToken(session) {
	return request('/api/my/genCliToken', { method: 'POST',
		headers: { Cookie: session.cookie, Origin: 'https://mail.example.com' } });
}
async function expectOldCredentialsRevoked(f) {
	expect((await request('/api/my/loginUserInfo', { headers: { Cookie: f.session.cookie } })).status).toBe(401);
	expect(await userService.verifyCliToken(context(), f.token)).toBeFalsy();
}
beforeAll(async () => {
	await dbInit.migrate(context());
	await markInstalled(env, ['example.com', 'migrated.test']);
	const material = await cryptoUtils.hashPassword(PASSWORD);
	const admin = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,1) RETURNING user_id AS userId')
		.bind('domain-auth-admin@example.com', material.hash, material.salt).first();
	await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?)').bind('domain-auth-admin@example.com', admin.userId).run();
	await env.db.prepare('UPDATE admin_confirmation SET enabled=0').run();
});
afterEach(() => vi.restoreAllMocks());

describe.sequential('domain migration authentication snapshots', () => {
	it('does not mint a CLI token when migration commits after its hash but before its conditional update', async () => {
		const f = await fixture();
		const hash = cryptoUtils.hashSecret;
		let generated;
		vi.spyOn(cryptoUtils, 'hashSecret').mockImplementation(async value => {
			const result = await hash(value);
			if (!generated && String(value).startsWith('cl_')) { generated = value; await migrate(f); }
			return result;
		});
		expect((await genToken(f.session)).status).toBe(401);
		expect(generated).toBeTruthy();
		expect((await userService.selectByIdIncludeDel(context(), f.userId)).cliToken).toBe('');
		expect(await userService.verifyCliToken(context(), generated)).toBeFalsy();
		await expectOldCredentialsRevoked(f);
		const fresh = await login(f.migratedEmail);
		const response = await genToken(fresh);
		expect(response.status).toBe(200);
		expect(await userService.verifyCliToken(context(), (await response.json()).data.token)).toMatchObject({ userId: f.userId, email: f.migratedEmail });
	});

	it('rejects a resolved Web session if migration precedes the middleware user snapshot', async () => {
		const f = await fixture();
		const resolve = sessionService.resolve;
		vi.spyOn(sessionService, 'resolve').mockImplementationOnce(async c => {
			const session = await resolve.call(sessionService, c);
			await migrate(f);
			return session;
		});
		expect((await genToken(f.session)).status).toBe(401);
		expect((await userService.selectByIdIncludeDel(context(), f.userId)).cliToken).toBe('');
		await expectOldCredentialsRevoked(f);
	});

	it('keeps the Google replacement initiator authorized to use Web and mint CLI tokens', async () => {
		const f = await fixture({ googleSub: 'domain-auth-google-original' });
		const session = await sessionService.resolveByHash(context(), f.session.hash);
		await oauthService.bind(context(), f.userId, 'domain-auth-google-replacement', 'replacement@gmail.com', session);
		const user = await userService.selectByIdIncludeDel(context(), f.userId);
		expect(user.sessionEpoch).toBeGreaterThan(session.sessionEpoch);
		expect(sessionService.matchesEpoch(session, user)).toBe(true);
		expect((await request('/api/my/loginUserInfo', { headers: { Cookie: f.session.cookie } })).status).toBe(200);
		const minted = await genToken(f.session);
		expect(minted.status).toBe(200);
		const token = (await minted.json()).data.token;
		expect((await request('/api/cli/accounts', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
	});

	it('does not revoke the login identity when only an alias address migrates', async () => {
		const f = await fixture();
		const alias = f.email.replace('domain-auth-', 'domain-alias-');
		await env.db.prepare('INSERT INTO account(user_id,email) VALUES (?,?)').bind(f.userId, alias).run();
		await env.db.prepare('UPDATE account SET email=? WHERE email=?').bind(alias.replace('@example.com', '@migrated.test'), alias).run();
		expect((await request('/api/my/loginUserInfo', { headers: { Cookie: f.session.cookie } })).status).toBe(200);
		expect(await userService.verifyCliToken(context(), f.token)).toMatchObject({ userId: f.userId });
	});

	it('keeps CLI issuance compatible with an intact pre-326 identity schema', async () => {
		const f = await fixture();
		await env.db.batch([
			...Object.keys(DOMAIN_TRIGGERS).map(name => env.db.prepare(`DROP TRIGGER IF EXISTS ${name}`)),
			env.db.prepare('ALTER TABLE managed_domain DROP COLUMN enabled'),
			env.db.prepare('DELETE FROM schema_migrations WHERE version IN (326,327,328)'),
			env.db.prepare('ALTER TABLE user DROP COLUMN session_epoch'),
			env.db.prepare('ALTER TABLE user DROP COLUMN preserved_session_hash'),
			env.db.prepare('DROP TABLE session_revocation'),
		]);
		try {
			const fresh = await login(f.email);
			expect((await genToken(fresh)).status).toBe(200);
			expect((await request('/api/my/loginUserInfo', { headers: { Cookie: fresh.cookie } })).status).toBe(200);
		} finally {
			await dbInit.migrate(context());
		}
	});
});
