import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { env } from 'cloudflare:test';
import worker from '../src/index';
import { dbInit } from '../src/init/init';
import { email as handleInboundEmail } from '../src/email/email';
import cryptoUtils from '../src/utils/crypto-utils';
import { markInstalled } from './installed-instance';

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

async function createCliToken(cookie, name, scopes) {
	const res = await api('/api/my/cliTokens', {
		method: 'POST',
		cookie,
		body: { name, scopes },
	});
	expect(res.status).toBe(200);
	const json = await res.json();
	return json.data.token;
}

describe.sequential('IMAP / SMTP Bridge (Schema 1201, Admin Config, Dual Auth & Sync APIs)', () => {
	beforeEach(async () => {
		await dropAllUserTables();
		await env.kv.delete('setting:');
		await dbInit.migrate(ctx());
		await markInstalled(runtimeEnv(), ['example.com', 'alias.example.com'], [ORIGIN]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('manages admin bridge config, rejects SSRF domains, rotates and reveals secret', async () => {
		const admin = await createUserAndLogin('admin@example.com', 'AdminPass123!', 1);
		const member = await createUserAndLogin('member@example.com', 'MemberPass123!', 0);

		// Member forbidden
		const memberRes = await api('/api/setting/bridge', { cookie: member.cookie });
		expect(memberRes.status).toBe(403);

		// Default disabled
		const initialRes = await api('/api/setting/bridge', { cookie: admin.cookie });
		expect(initialRes.status).toBe(200);
		const initial = (await initialRes.json()).data;
		expect(initial.enabled).toBe(false);
		expect(initial.hasSecret).toBe(false);
		expect(initial.upgradeRequired).toBe(false);

		// Reject SSRF / invalid domains (including shorthand/octal/hex IPv4)
		for (const badDomain of ['localhost', '127.0.0.1', '127.1', '127.0.1', '0177.0.0.1', '0x7f.0.0.1', '192.168.1.10', 'bridge.local', 'https://bridge.example.com', 'bridge.example.com:443', 'bad host']) {
			const badRes = await api('/api/setting/bridge', {
				method: 'PUT',
				cookie: admin.cookie,
				body: { enabled: true, domain: badDomain },
			});
			expect(badRes.status).toBe(400);
		}

		// Enable with valid domain -> generates secret once
		const enableRes = await api('/api/setting/bridge', {
			method: 'PUT',
			cookie: admin.cookie,
			body: { enabled: true, domain: 'Bridge.Example.com', notifyPort: 443 },
		});
		expect(enableRes.status).toBe(200);
		const enabled = (await enableRes.json()).data;
		expect(enabled.enabled).toBe(true);
		expect(enabled.domain).toBe('bridge.example.com');
		expect(enabled.hasSecret).toBe(true);
		expect(enabled.secret).toMatch(/^br_[A-Za-z0-9_-]{32,}$/);

		// Subsequent GET does not leak plaintext secret
		const getAfter = (await (await api('/api/setting/bridge', { cookie: admin.cookie })).json()).data;
		expect(getAfter.secret).toBeUndefined();
		expect(getAfter.secretMasked).toContain('••••');

		// Reveal returns exact secret
		const revealRes = await api('/api/setting/bridge/reveal', { method: 'POST', cookie: admin.cookie });
		expect(revealRes.status).toBe(200);
		expect((await revealRes.json()).data.secret).toBe(enabled.secret);

		// Rotate generates a different secret
		const rotateRes = await api('/api/setting/bridge/rotate', { method: 'POST', cookie: admin.cookie });
		expect(rotateRes.status).toBe(200);
		const rotated = (await rotateRes.json()).data;
		expect(rotated.secret).toMatch(/^br_/);
		expect(rotated.secret).not.toBe(enabled.secret);
	});

	it('tests bridge connectivity via /health with X-Bridge-Secret', async () => {
		const admin = await createUserAndLogin('admin@example.com', 'AdminPass123!', 1);
		const enableJson = await (await api('/api/setting/bridge', {
			method: 'PUT',
			cookie: admin.cookie,
			body: { enabled: true, domain: 'bridge.example.com' },
		})).json();
		const secret = enableJson.data.secret;

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: true, version: '1.2.1' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			})
		);

		const testRes = await api('/api/setting/bridge/test', {
			method: 'POST',
			cookie: admin.cookie,
			body: {},
		});
		expect(testRes.status).toBe(200);
		const testData = (await testRes.json()).data;
		expect(testData.ok).toBe(true);
		expect(testData.version).toBe('1.2.1');
		expect(fetchSpy).toHaveBeenCalledWith(
			'https://bridge.example.com/health',
			expect.objectContaining({
				method: 'GET',
				redirect: 'manual',
				headers: expect.objectContaining({ 'X-Bridge-Secret': secret }),
			})
		);

		// Rejects 3xx redirect without leaking secret to redirect target, and ignores request-supplied domain
		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }));
		const redirectRes = await api('/api/setting/bridge/test', {
			method: 'POST',
			cookie: admin.cookie,
			body: { domain: 'attacker.example' },
		});
		expect(redirectRes.status).toBe(200);
		const redirectData = (await redirectRes.json()).data;
		expect(redirectData.ok).toBe(false);
		expect(redirectData.status).toBe(302);
		expect(fetchSpy).toHaveBeenLastCalledWith(
			'https://bridge.example.com/health',
			expect.objectContaining({ redirect: 'manual' })
		);
	});

	it('enforces dual auth, scopes, user isolation, sync/batch/flags/trash/restore/purge and reply auto-follow', async () => {
		const admin = await createUserAndLogin('admin@example.com', 'AdminPass123!', 1);
		const userB = await createUserAndLogin('other@example.com', 'OtherPass123!', 0);

		// Add a second alias for admin
		const aliasRow = await env.db.prepare(`
			INSERT INTO account (email, name, user_id, status, is_del, all_receive, sort, forward_status, is_default_send, signature)
			VALUES ('work@alias.example.com', 'Work Alias', ?, 0, 0, 0, 0, 0, 0, '')
			RETURNING account_id AS accountId
		`).bind(admin.userId).first();

		const readToken = await createCliToken(admin.cookie, 'ReadOnly', ['mail:read']);
		const fullToken = await createCliToken(admin.cookie, 'FullBridge', ['mail:read', 'mail:modify', 'mail:send']);
		const userBToken = await createCliToken(userB.cookie, 'UserBBridge', ['mail:read', 'mail:modify']);

		// While disabled -> 403
		const disabledRes = await api('/api/bridge/overview', {
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': 'br_anything' },
		});
		expect(disabledRes.status).toBe(403);

		// Enable bridge
		const secret = (await (await api('/api/setting/bridge', {
			method: 'PUT',
			cookie: admin.cookie,
			body: { enabled: true, domain: 'bridge.example.com' },
		})).json()).data.secret;

		// Wrong secret -> 401
		const wrongSecretRes = await api('/api/bridge/overview', {
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': 'br_wrong' },
		});
		expect(wrongSecretRes.status).toBe(401);
		expect(wrongSecretRes.headers.get('cache-control')).toContain('no-store');

		// Insert an email received by the non-primary alias
		const emailRow = await env.db.prepare(`
			INSERT INTO email (
				send_email, name, account_id, user_id, subject, text, content,
				to_email, to_name, recipient, message_id, raw_headers, type, status, unread, is_del
			)
			VALUES (
				'sender@external.test', 'External Sender', ?, ?, 'Hello Work Alias',
				'Plain text body', '<p>HTML body</p>',
				'work@alias.example.com', 'Work Alias',
				'[{"address":"work@alias.example.com","name":"Work Alias"}]',
				'<ext-msg-1@external.test>',
				'From: External Sender <sender@external.test>\r\nTo: work@alias.example.com\r\nSubject: Hello Work Alias',
				0, 0, 0, 0
			)
			RETURNING email_id AS emailId
		`).bind(aliasRow.accountId, admin.userId).first();

		// Sync states
		const syncRes = await api('/api/bridge/sync', {
			headers: { Authorization: `Bearer ${readToken}`, 'X-Bridge-Secret': secret },
		});
		expect(syncRes.status).toBe(200);
		const syncData = (await syncRes.json()).data;
		expect(syncData.states).toHaveLength(1);
		expect(syncData.states[0]).toMatchObject({
			id: emailRow.emailId,
			accountId: aliasRow.accountId,
			type: 0,
			isDel: false,
			unread: true,
			starred: false,
		});

		// Batch fetch
		const batchRes = await api('/api/bridge/messages/batch', {
			method: 'POST',
			headers: { Authorization: `Bearer ${readToken}`, 'X-Bridge-Secret': secret },
			body: { ids: [emailRow.emailId] },
		});
		expect(batchRes.status).toBe(200);
		const batchData = (await batchRes.json()).data;
		expect(batchData.messages).toHaveLength(1);
		expect(batchData.messages[0].mailbox).toBe('work@alias.example.com');
		expect(batchData.messages[0].messageId).toBe('<ext-msg-1@external.test>');

		// Read-only token cannot mutate flags -> 403
		const deniedFlagRes = await api(`/api/bridge/emails/${emailRow.emailId}/flags`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${readToken}`, 'X-Bridge-Secret': secret },
			body: { unread: false, starred: true },
		});
		expect(deniedFlagRes.status).toBe(403);

		// Cross-user isolation: User B cannot fetch or mutate admin's email
		const crossBatch = (await (await api('/api/bridge/messages/batch', {
			method: 'POST',
			headers: { Authorization: `Bearer ${userBToken}`, 'X-Bridge-Secret': secret },
			body: { ids: [emailRow.emailId] },
		})).json()).data;
		expect(crossBatch.messages).toHaveLength(0);

		const crossFlag = await api(`/api/bridge/emails/${emailRow.emailId}/flags`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${userBToken}`, 'X-Bridge-Secret': secret },
			body: { unread: false },
		});
		expect(crossFlag.status).toBe(404);

		// Full token updates flags (read + starred)
		const flagRes = await api(`/api/bridge/emails/${emailRow.emailId}/flags`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
			body: { unread: false, starred: true },
		});
		expect(flagRes.status).toBe(200);

		const syncAfterFlags = (await (await api('/api/bridge/sync', {
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).json()).data;
		expect(syncAfterFlags.states[0]).toMatchObject({ unread: false, starred: true });

		// Lookup by Message-ID
		const lookupRes = await api(`/api/bridge/lookup-message-id?messageId=${encodeURIComponent('<ext-msg-1@external.test>')}`, {
			headers: { Authorization: `Bearer ${readToken}`, 'X-Bridge-Secret': secret },
		});
		expect(lookupRes.status).toBe(200);
		expect((await lookupRes.json()).data).toMatchObject({
			found: true,
			id: emailRow.emailId,
			accountId: aliasRow.accountId,
			mailbox: 'work@alias.example.com',
		});

		// Internal reply via Bridge send with primary From auto-follows work@alias.example.com!
		const replyRes = await api('/api/bridge/emails/send', {
			method: 'POST',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
			body: {
				from: 'admin@example.com',
				to: ['other@example.com'],
				subject: 'Re: Hello Work Alias',
				text: 'Replying from phone client',
				inReplyTo: '<ext-msg-1@external.test>',
			},
		});
		expect(replyRes.status).toBe(200);
		const replyData = (await replyRes.json()).data;
		expect(replyData.from).toBe('work@alias.example.com');
		expect(replyData.accountId).toBe(aliasRow.accountId);

		// Trash -> sync sees isDel: true -> restore -> sync sees isDel: false -> trash -> purge
		expect((await api(`/api/bridge/emails/${emailRow.emailId}/trash`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).status).toBe(200);

		const syncTrash = (await (await api(`/api/bridge/sync?accountId=${aliasRow.accountId}`, {
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).json()).data;
		const trashedItem = syncTrash.states.find(s => s.id === emailRow.emailId);
		expect(trashedItem?.isDel).toBe(true);

		expect((await api(`/api/bridge/emails/${emailRow.emailId}/restore`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).status).toBe(200);

		expect((await api(`/api/bridge/emails/${emailRow.emailId}/trash`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).status).toBe(200);

		expect((await api(`/api/bridge/emails/${emailRow.emailId}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).status).toBe(200);

		const syncAfterPurge = (await (await api(`/api/bridge/sync?accountId=${aliasRow.accountId}`, {
			headers: { Authorization: `Bearer ${fullToken}`, 'X-Bridge-Secret': secret },
		})).json()).data;
		expect(syncAfterPurge.states.some(s => s.id === emailRow.emailId)).toBe(false);
	});

	it('sends async /notify wake-up on inbound mail and swallows failures without blocking receive', async () => {
		const admin = await createUserAndLogin('admin@example.com', 'AdminPass123!', 1);
		const secret = (await (await api('/api/setting/bridge', {
			method: 'PUT',
			cookie: admin.cookie,
			body: { enabled: true, domain: 'bridge.example.com' },
		})).json()).data.secret;

		const waitTasks = [];
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('bridge offline'));

		const raw = [
			'From: Alice <alice@external.test>',
			'To: admin@example.com',
			'Subject: Wakeup Test',
			'Message-ID: <wakeup-1@external.test>',
			'Content-Type: text/plain; charset=UTF-8',
			'',
			'Hello bridge!',
		].join('\r\n');
		const rawBytes = new TextEncoder().encode(raw);
		const message = {
			from: 'alice@external.test',
			to: 'admin@example.com',
			rawSize: rawBytes.byteLength,
			raw: new ReadableStream({
				start(controller) {
					controller.enqueue(rawBytes);
					controller.close();
				},
			}),
			setReject: vi.fn(),
			forward: vi.fn(),
		};

		await handleInboundEmail(message, runtimeEnv(), {
			waitUntil(p) { waitTasks.push(p); },
		});
		await Promise.all(waitTasks);

		expect(message.setReject).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledWith(
			'https://bridge.example.com/notify',
			expect.objectContaining({
				method: 'POST',
				headers: expect.objectContaining({ 'X-Bridge-Secret': secret }),
			})
		);
		const stored = await env.db.prepare('SELECT subject FROM email WHERE user_id = ?').bind(admin.userId).first();
		expect(stored?.subject).toBe('Wakeup Test');
	});

	it('supports non-blocking compatible upgrade from Schema 1200 to 1201', async () => {
		const admin = await createUserAndLogin('admin@example.com', 'AdminPass123!', 1);
		// Simulate an existing v1.2.0 database (missing bridge_config and 1201 marker)
		await env.db.batch([
			env.db.prepare('DROP TABLE IF EXISTS bridge_config'),
			env.db.prepare('DELETE FROM schema_migrations WHERE version = 1201'),
		]);

		const statusBefore = (await (await api('/api/setup/status')).json()).data;
		expect(statusBefore.upgradeRequired).toBe(true);
		expect(statusBefore.upgradeBlocking).toBe(false);
		expect(statusBefore.upgradeSupported).toBe(true);

		const cfgBefore = (await (await api('/api/setting/bridge', { cookie: admin.cookie })).json()).data;
		expect(cfgBefore.upgradeRequired).toBe(true);

		const upgradeRes = await api('/api/admin/upgrade', { method: 'POST', cookie: admin.cookie });
		expect(upgradeRes.status).toBe(200);

		const statusAfter = (await (await api('/api/setup/status')).json()).data;
		expect(statusAfter.upgradeRequired).toBe(false);

		const cfgAfter = (await (await api('/api/setting/bridge', { cookie: admin.cookie })).json()).data;
		expect(cfgAfter.upgradeRequired).toBe(false);
		expect(cfgAfter.enabled).toBe(false);
	});
});
