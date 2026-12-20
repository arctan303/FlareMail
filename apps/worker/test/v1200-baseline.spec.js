import { describe, it, expect, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import worker from '../src/index';
import { dbInit } from '../src/init/init';
import { LATEST_SCHEMA_VERSION, MIN_UPGRADE_SCHEMA_VERSION } from '../src/init/patch-catalog';
import { email as handleInboundEmail } from '../src/email/email';
import cryptoUtils from '../src/utils/crypto-utils';

const ORIGIN = 'http://localhost:8787';
const allow = { limit: async () => ({ success: true }) };
const runtimeEnv = () => ({
	...env,
	AUTH_RATE_LIMITER: allow,
	SEND_RATE_LIMITER: allow,
	API_RATE_LIMITER: allow,
});
const ctx = () => ({ env: runtimeEnv(), set() {}, get() {} });

async function dropAllUserTables() {
	const tables = (await env.db.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
	).all()).results || [];
	for (const { name } of tables) {
		await env.db.prepare(`DROP TABLE IF EXISTS "${name}"`).run();
	}
}

async function api(path, options = {}) {
	const headers = {
		Origin: ORIGIN,
		...(options.body ? { 'Content-Type': 'application/json' } : {}),
		...(options.cookie ? { Cookie: options.cookie } : {}),
		...options.headers,
	};
	return worker.fetch(new Request(`${ORIGIN}${path}`, {
		method: options.method || (options.body ? 'POST' : 'GET'),
		headers,
		body: options.body ? JSON.stringify(options.body) : undefined,
	}), runtimeEnv(), { waitUntil() {}, passThroughOnException() {} });
}

async function createUserAndLogin(email, password, isAdmin = 0) {
	const { hash, salt } = await cryptoUtils.hashPassword(password);
	const userRow = await env.db.prepare(`
		INSERT INTO user (email, password, salt, status, is_admin, is_del, send_limit, account_limit)
		VALUES (?, ?, ?, 0, ?, 0, 50, 10)
		RETURNING user_id AS userId
	`).bind(email, hash, salt, isAdmin).first();
	const accountRow = await env.db.prepare(`
		INSERT INTO account (email, name, user_id, status, is_del, all_receive, sort, forward_status, is_default_send, signature)
		VALUES (?, ?, ?, 0, 0, 0, 0, 0, 1, '')
		RETURNING account_id AS accountId
	`).bind(email, email.split('@')[0], userRow.userId).first();
	const loginRes = await api('/api/login', { body: { email, password } });
	expect(loginRes.status).toBe(200);
	const cookie = loginRes.headers.get('Set-Cookie').split(';')[0];
	return { userId: userRow.userId, accountId: accountRow.accountId, cookie };
}

describe.sequential('v1.2.0 clean baseline (Schema 1200) and new endpoints', () => {
	beforeEach(async () => {
		await dropAllUserTables();
		await env.kv.delete('setting:');
	});

	it('fresh installs directly to Schema 1200 without dead tables or legacy columns', async () => {
		await dbInit.migrate(ctx());

		const tables = new Set(((await env.db.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
		).all()).results || []).map(row => row.name));

		expect(tables.has('oauth')).toBe(false);
		expect(tables.has('admin_confirmation')).toBe(false);
		for (const required of [
			'schema_migrations', 'email', 'star', 'attachments', 'user', 'account',
			'setting', 'contact', 'send_request', 'object_delete_queue',
			'managed_domain', 'installation_state', 'installation_guard',
			'runtime_config', 'mail_provider_config', 'session_revocation',
			'mail_delivery_config', 'mail_delivery_event', 'cli_token',
		]) {
			expect(tables.has(required)).toBe(true);
		}

		const userCols = ((await env.db.prepare("PRAGMA table_info('user')").all()).results || []).map(c => c.name);
		expect(userCols).not.toContain('reg_key_id');
		expect(userCols).not.toContain('cli_token');

		const settingCols = ((await env.db.prepare("PRAGMA table_info('setting')").all()).results || []).map(c => c.name);
		expect(settingCols).not.toContain('r2_domain');

		const accountCols = ((await env.db.prepare("PRAGMA table_info('account')").all()).results || []).map(c => c.name);
		expect(accountCols).toContain('signature');

		const emailCols = ((await env.db.prepare("PRAGMA table_info('email')").all()).results || []).map(c => c.name);
		expect(emailCols).toContain('raw_headers');

		const versions = ((await env.db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all()).results || []).map(r => r.version);
		expect(versions).toEqual([1200, 1201, LATEST_SCHEMA_VERSION]);
		expect(LATEST_SCHEMA_VERSION).toBe(1202);
		expect(MIN_UPGRADE_SCHEMA_VERSION).toBe(332);

		// Verify case-insensitive unique email indexes on user and account tables
		await env.db.prepare("INSERT INTO user(email, password, salt) VALUES ('Dup@Example.com', 'h', 's')").run();
		await expect(env.db.prepare("INSERT INTO user(email, password, salt) VALUES ('dup@example.com', 'h', 's')").run())
			.rejects.toThrow(/UNIQUE constraint failed/i);
		await env.db.prepare("INSERT INTO account(email, user_id) VALUES ('Alias@Example.com', 1)").run();
		await expect(env.db.prepare("INSERT INTO account(email, user_id) VALUES ('alias@example.com', 1)").run())
			.rejects.toThrow(/UNIQUE constraint failed/i);
	});

	it('upgrades a 332 legacy database in a single step to 1200 while preserving business data', async () => {
		// Seed a minimal 332 schema with dead tables and columns
		await env.db.batch([
			env.db.prepare('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_time DATETIME DEFAULT CURRENT_TIMESTAMP)'),
			env.db.prepare('INSERT INTO schema_migrations(version) VALUES (332)'),
			env.db.prepare('CREATE TABLE oauth (oauth_id INTEGER PRIMARY KEY, provider TEXT)'),
			env.db.prepare('INSERT INTO oauth(oauth_id, provider) VALUES (1, "legacy")'),
			env.db.prepare('CREATE TABLE admin_confirmation (id INTEGER PRIMARY KEY, enabled INTEGER DEFAULT 1)'),
			env.db.prepare('INSERT INTO admin_confirmation(id, enabled) VALUES (1, 1)'),
			env.db.prepare(`CREATE TABLE user (
				user_id INTEGER PRIMARY KEY AUTOINCREMENT,
				email TEXT NOT NULL, password TEXT NOT NULL, salt TEXT NOT NULL,
				status INTEGER DEFAULT 0 NOT NULL, is_admin INTEGER DEFAULT 0 NOT NULL,
				is_del INTEGER DEFAULT 0 NOT NULL, reg_key_id INTEGER DEFAULT 7 NOT NULL,
				cli_token TEXT DEFAULT 'sha256$legacy', send_limit INTEGER DEFAULT 50,
				account_limit INTEGER DEFAULT 10, session_epoch INTEGER DEFAULT 0,
				preserved_session_hash TEXT DEFAULT '', unmatched_policy TEXT DEFAULT 'reject',
				google_sub TEXT DEFAULT '', google_email TEXT DEFAULT '',
				forward_status INTEGER DEFAULT 1, forward_email TEXT DEFAULT '',
				main_forward_status INTEGER DEFAULT 0, send_count INTEGER DEFAULT 0
			)`),
			env.db.prepare(`INSERT INTO user(email, password, salt, is_admin) VALUES ('admin@example.com', 'hash', 'salt', 1)`),
			env.db.prepare(`CREATE TABLE account (
				account_id INTEGER PRIMARY KEY AUTOINCREMENT,
				email TEXT NOT NULL, name TEXT DEFAULT '', status INTEGER DEFAULT 0,
				user_id INTEGER NOT NULL, is_del INTEGER DEFAULT 0, all_receive INTEGER DEFAULT 0,
				sort INTEGER DEFAULT 0, forward_status INTEGER DEFAULT 0, is_default_send INTEGER DEFAULT 1
			)`),
			env.db.prepare(`INSERT INTO account(email, name, user_id) VALUES ('admin@example.com', 'Admin', 1)`),
			env.db.prepare(`CREATE TABLE email (
				email_id INTEGER PRIMARY KEY AUTOINCREMENT,
				account_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
				subject TEXT, text TEXT, content TEXT, is_del INTEGER DEFAULT 0, status INTEGER DEFAULT 0
			)`),
			env.db.prepare(`INSERT INTO email(account_id, user_id, subject, text) VALUES (1, 1, 'Preserved Subject', 'Preserved Body')`),
			env.db.prepare(`CREATE TABLE setting (
				register INTEGER DEFAULT 0, receive INTEGER DEFAULT 0, title TEXT DEFAULT 'My Custom Mail',
				many_email INTEGER DEFAULT 0, add_email INTEGER DEFAULT 0, auto_refresh INTEGER DEFAULT 0,
				add_email_verify INTEGER DEFAULT 1, register_verify INTEGER DEFAULT 1,
				add_verify_count INTEGER DEFAULT 1, send INTEGER DEFAULT 1,
				r2_domain TEXT DEFAULT 'https://old.example.com', dead_col TEXT DEFAULT 'bye',
				resend_tokens TEXT DEFAULT '{}', no_recipient INTEGER DEFAULT 1,
				login_domain INTEGER DEFAULT 0, black_subject TEXT DEFAULT '', black_content TEXT DEFAULT '',
				black_from TEXT DEFAULT '', background TEXT, login_opacity REAL DEFAULT 0.9,
				google_oauth_enabled INTEGER DEFAULT 0, google_client_id TEXT DEFAULT '',
				google_client_secret TEXT DEFAULT '', site_description TEXT DEFAULT '',
				site_logo TEXT DEFAULT '', site_favicon TEXT DEFAULT '',
				site_pwa_icons TEXT DEFAULT '{}', login_copy TEXT DEFAULT '{}'
			)`),
			env.db.prepare(`INSERT INTO setting(title, r2_domain, dead_col) VALUES ('My Custom Mail', 'https://old.example.com', 'bye')`),
			env.db.prepare(`CREATE TABLE managed_domain (domain TEXT PRIMARY KEY COLLATE NOCASE, enabled INTEGER DEFAULT 1)`),
			env.db.prepare(`INSERT INTO managed_domain(domain, enabled) VALUES ('example.com', 1)`),
			env.db.prepare(`CREATE TABLE installation_state (id INTEGER PRIMARY KEY, status TEXT, revision INTEGER DEFAULT 1, legacy_domain_imported INTEGER DEFAULT 1)`),
			env.db.prepare(`INSERT INTO installation_state(id, status, revision) VALUES (1, 'installed', 1)`),
			env.db.prepare(`CREATE TABLE runtime_config (id INTEGER PRIMARY KEY, revision INTEGER DEFAULT 0, allowed_origins TEXT DEFAULT '[]', turnstile_site_key TEXT DEFAULT '', turnstile_secret TEXT DEFAULT '', oauth_issuer TEXT DEFAULT '', oauth_secret TEXT DEFAULT '', legacy_imported INTEGER DEFAULT 1)`),
			env.db.prepare(`INSERT INTO runtime_config(id) VALUES (1)`),
			env.db.prepare(`CREATE TABLE mail_provider_config (id INTEGER PRIMARY KEY, provider TEXT DEFAULT 'resend')`),
			env.db.prepare(`INSERT INTO mail_provider_config(id, provider) VALUES (1, 'resend')`),
		]);

		const statusBefore = await dbInit.setupStatus(ctx());
		expect(statusBefore).toMatchObject({ setupRequired: false, upgradeRequired: true, upgradeBlocking: true, upgradeSupported: true });

		await dbInit.migrate(ctx());

		expect(await dbInit.hasTable(ctx(), 'oauth')).toBe(false);
		expect(await dbInit.hasTable(ctx(), 'admin_confirmation')).toBe(false);
		expect(await dbInit.hasMigrationMarker(ctx(), 1200)).toBe(true);

		const settingCols = ((await env.db.prepare("PRAGMA table_info('setting')").all()).results || []).map(c => c.name);
		expect(settingCols).not.toContain('r2_domain');
		expect(settingCols).not.toContain('dead_col');
		expect((await env.db.prepare('SELECT title FROM setting').first()).title).toBe('My Custom Mail');

		const userRow = await env.db.prepare('SELECT reg_key_id, cli_token FROM user WHERE user_id = 1').first();
		expect(userRow).toEqual({ reg_key_id: 0, cli_token: '' });

		const emailRow = await env.db.prepare('SELECT subject, raw_headers FROM email WHERE email_id = 1').first();
		expect(emailRow).toEqual({ subject: 'Preserved Subject', raw_headers: '' });

		const accountRow = await env.db.prepare('SELECT email, signature FROM account WHERE account_id = 1').first();
		expect(accountRow).toEqual({ email: 'admin@example.com', signature: '' });
	});

	it('blocks databases below 332 from upgrading directly to 1200', async () => {
		await env.db.batch([
			env.db.prepare('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY)'),
			env.db.prepare('INSERT INTO schema_migrations(version) VALUES (331)'),
			env.db.prepare('CREATE TABLE user (user_id INTEGER PRIMARY KEY, email TEXT)'),
			env.db.prepare("INSERT INTO user(user_id, email) VALUES (1, 'old@example.com')"),
			env.db.prepare('CREATE TABLE setting (title TEXT)'),
			env.db.prepare("INSERT INTO setting(title) VALUES ('Old')"),
		]);

		const status = await dbInit.setupStatus(ctx());
		expect(status).toMatchObject({ setupRequired: false, upgradeRequired: true, upgradeSupported: false });
		await expect(dbInit.migrate(ctx())).rejects.toThrow(/请先升级到 v1\.1\.4/);
	});

	it('supports personal signature, quarantine promote, and raw headers/.eml export', async () => {
		await dbInit.migrate(ctx());
		await env.db.batch([
			env.db.prepare("INSERT OR IGNORE INTO managed_domain(domain, enabled) VALUES ('example.com', 1)"),
			env.db.prepare("UPDATE installation_state SET status = 'installed', revision = 1 WHERE id = 1"),
		]);

		const admin = await createUserAndLogin('admin@example.com', 'StrongAdminPass123!', 1);
		const member = await createUserAndLogin('member@example.com', 'StrongMemberPass123!', 0);

		// 1. Personal send signature
		const sigRes = await api('/api/account/signature', {
			method: 'PUT',
			cookie: member.cookie,
			body: { accountId: member.accountId, signature: 'Best regards,\nMember' },
		});
		expect(sigRes.status).toBe(200);
		expect((await sigRes.json()).data).toEqual({ accountId: member.accountId, signature: 'Best regards,\nMember' });

		const listRes = await api('/api/account/list', { cookie: member.cookie });
		const accounts = (await listRes.json()).data;
		expect(accounts[0].signature).toBe('Best regards,\nMember');

		// Ownership & length bounds
		const crossRes = await api('/api/account/signature', {
			method: 'PUT',
			cookie: member.cookie,
			body: { accountId: admin.accountId, signature: 'Hijack' },
		});
		expect(crossRes.status).toBe(404);
		const tooLongRes = await api('/api/account/signature', {
			method: 'PUT',
			cookie: member.cookie,
			body: { accountId: member.accountId, signature: 'x'.repeat(2001) },
		});
		expect(tooLongRes.status).toBe(400);

		// 2. Quarantine promote to alias
		await env.db.prepare("UPDATE user SET unmatched_policy = 'quarantine' WHERE user_id = ?").bind(admin.userId).run();
		const quarantineEmail = await env.db.prepare(`
			INSERT INTO email (user_id, account_id, send_email, to_email, subject, text, is_del, status)
			VALUES (0, 0, 'sender@outside.test', 'support@example.com', 'Need help', 'Hello', 0, 0)
			RETURNING email_id AS emailId
		`).first();

		// Non-admin rejected
		const memberPromote = await api('/api/unmatched/promote', {
			cookie: member.cookie,
			body: { unmatchedId: quarantineEmail.emailId },
		});
		expect(memberPromote.status).toBe(403);

		// Admin promotes
		const adminPromote = await api('/api/unmatched/promote', {
			cookie: admin.cookie,
			body: { unmatchedId: quarantineEmail.emailId },
		});
		expect(adminPromote.status).toBe(200);
		const promotedData = (await adminPromote.json()).data;
		expect(promotedData.created).toBe(true);
		expect(promotedData.account.email).toBe('support@example.com');
		expect(promotedData.account.userId).toBe(admin.userId);

		// Duplicate rejected
		const dupPromote = await api('/api/unmatched/promote', {
			cookie: admin.cookie,
			body: { unmatchedId: quarantineEmail.emailId },
		});
		expect(dupPromote.status).toBe(409);

		// 3. Inbound raw headers capture + GET /api/email/raw
		const rawMime = [
			'From: Alice <alice@outside.test>',
			'To: member@example.com',
			'Subject: Header Test',
			'Message-ID: <header-test@outside.test>',
			'Authentication-Results: spf=pass',
			'Date: Sat, 19 Dec 2026 06:00:00 +0000',
			'X-Ignored-Custom: should-not-be-captured',
			'',
			'Plain body content',
		].join('\r\n');
		const rawBytes = new TextEncoder().encode(rawMime);
		let rejected = null;
		await handleInboundEmail({
			to: 'member@example.com',
			from: 'alice@outside.test',
			rawSize: rawBytes.byteLength,
			raw: new Response(rawBytes).body,
			setReject(reason) { rejected = reason; },
		}, runtimeEnv(), { waitUntil() {}, passThroughOnException() {} });
		expect(rejected).toBeNull();

		const received = await env.db.prepare(
			"SELECT email_id AS emailId FROM email WHERE user_id = ? AND to_email = 'member@example.com' ORDER BY email_id DESC LIMIT 1"
		).bind(member.userId).first();
		expect(received).toBeTruthy();

		// Cross-user rejected
		const adminRaw = await api(`/api/email/raw?emailId=${received.emailId}`, { cookie: admin.cookie });
		expect(adminRaw.status).toBe(404);

		// Owner reads raw headers & EML
		const rawRes = await api(`/api/email/raw?emailId=${received.emailId}`, { cookie: member.cookie });
		expect(rawRes.status).toBe(200);
		const rawData = (await rawRes.json()).data;
		expect(rawData.emailId).toBe(received.emailId);
		expect(rawData.headers).toContain('Authentication-Results: spf=pass');
		expect(rawData.headers).toContain('Message-ID: <header-test@outside.test>');
		expect(rawData.headers).not.toContain('X-Ignored-Custom');
		expect(rawData.original).toBe(true);
		expect(rawData.eml).toBe(rawMime);
		expect(rawData.eml).toContain('Plain body content');
	});
});
