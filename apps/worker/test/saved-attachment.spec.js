import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import attService from '../src/service/att-service';
import cliTokenService from '../src/service/cli-token-service';
import cryptoUtils from '../src/utils/crypto-utils';
import { markInstalled } from './installed-instance';
import { sendLimits } from '../src/utils/send-validator';

const rateLimiter = { limit: async () => ({ success: true }) };
const runtime = { ...env, AUTH_RATE_LIMITER: rateLimiter, API_RATE_LIMITER: rateLimiter, SEND_RATE_LIMITER: rateLimiter };
const path = '/my/saved-attachments';
const example = { filename: '简历.pdf', contentType: 'application/pdf', content: 'AP+A' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const password = 'saved-attachment-fixture-password';
const context = { env: runtime, get() {}, set() {} };

async function request(path, { method = 'GET', cookie, token, body, headers } = {}, target = runtime) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(`http://localhost/api${path}`, {
		method,
		headers: {
			Origin: 'http://localhost',
			'Accept-Language': 'en',
			'Content-Type': 'application/json',
			...(cookie ? { Cookie: cookie } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	}), target, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function createMailbox(email, admin = 0) {
	const { hash, salt } = await cryptoUtils.hashPassword(password);
	const { id } = await env.db.prepare('INSERT INTO user(email,password,salt,is_admin) VALUES (?,?,?,?) RETURNING user_id AS id')
		.bind(email, hash, salt, admin).first();
	const { accountId } = await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?) RETURNING account_id AS accountId')
		.bind(email, id).first();
	const login = await request('/login', { method: 'POST', body: { email, password } });
	expect(login.status).toBe(200);
	return { id, accountId, email, cookie: login.headers.get('set-cookie').split(';')[0] };
}

const upload = (owner, fields = {}, target) => request(path, {
	method: 'POST', cookie: owner.cookie, body: { ...example, ownerId: owner.id, ...fields },
}, target);
const remove = (owner, id) => request(`${path}/${id}`, { method: 'DELETE', cookie: owner.cookie });
const send = (owner, body, target) => request('/email/send', { method: 'POST', cookie: owner.cookie, body }, target);
const sentCollection = body => body.data[0];

describe.sequential('saved attachments', () => {
	let owner, recipient;
	let aliasId;
	const message = (extra = {}) => ({ accountId: aliasId, receiveEmail: [recipient.email], subject: 'Saved file',
		text: 'Attached', content: '<p>Attached</p>', requestId: crypto.randomUUID(), ...extra });
	const catalogRow = id => env.db.prepare('SELECT key, att_id AS rowId FROM attachments WHERE type=2 AND key=?').bind(`attachments/${id}`).first();

	beforeAll(async () => {
		await dbInit.migrate(context);
		await markInstalled(env, ['example.com'], []);
		owner = await createMailbox('saved-owner@example.com', 1);
		recipient = await createMailbox('saved-recipient@example.com');
		const alias = await env.db.prepare('INSERT INTO account(email,user_id) VALUES (?,?) RETURNING account_id AS id')
			.bind('saved-alias@example.com', owner.id).first();
		aliasId = alias.id;
	});

	it('lists only the signed-in owner’s files and excludes unsent objects from generic mail downloads', async () => {
		const unauthenticated = await request(path);
		expect(unauthenticated.status).toBe(401);
		const mismatch = await request(`${path}?ownerId=${owner.id}`, { cookie: recipient.cookie });
		expect(mismatch.status).toBe(409);
		expect((await upload(recipient, { ownerId: owner.id })).status).toBe(409);
		const result = await upload(owner);
		expect(result.status).toBe(200);
		const item = (await result.json()).data;
		expect(item).toEqual({ id: expect.stringMatching(uuid), filename: example.filename, size: 3, contentType: 'application/pdf' });
		const list = await request(`${path}?ownerId=${owner.id}`, { cookie: owner.cookie });
		expect(list.headers.get('Cache-Control')).toBe('private, no-store');
		expect((await list.json()).data).toEqual({ available: true, userId: owner.id, items: [item], nextBefore: null });
		expect((await (await request(path, { cookie: recipient.cookie })).json()).data.items).toEqual([]);
		const { key } = await catalogRow(item.id);
		expect((await request(`/attachment/${key}`, { cookie: owner.cookie })).status).toBe(404);
		expect((await request(path, { token: (await cliTokenService.create(context, owner.id, { name: 'test', scopes: ['mail:read'] })).token })).status).toBe(401);
		const wrongSend = await send(recipient, message({ accountId: recipient.accountId, receiveEmail: [owner.email], attachments: [{ attachmentId: item.id }] }));
		expect(wrongSend.status).toBe(404);
		expect((await remove(recipient, item.id)).status).toBe(404);
	});

	it('uploads once, uses trusted metadata, and preserves sent copies and receipts after removal', async () => {
		const put = vi.fn(env.r2.put.bind(env.r2));
		const fileStorage = { r2: { get: env.r2.get.bind(env.r2), put } };
		const target = { ...runtime, ...fileStorage };
		const uploadResponse = await upload(owner, {}, target);
		expect(uploadResponse.status).toBe(200);
		const { id } = (await uploadResponse.json()).data;
		const { key } = await catalogRow(id);
		const attachment = { attachmentId: id, filename: 'ignored.txt', contentType: 'text/plain', content: 'ignored', size: 400 };
		let first;
		for (const subject of ['Saved file one', 'Saved file two']) {
			const payload = message({ subject, attachments: [attachment] });
			const response = await send(owner, payload, target);
			expect(response.status).toBe(200);
			const sent = sentCollection(await response.json());
			expect(sent.attList).toEqual([expect.objectContaining({ key, filename: example.filename, size: 3, mimeType: example.contentType })]);
			first ??= { payload, id: sent.emailId };
		}
		expect(put).toHaveBeenCalledTimes(1);
		const received = (await env.db.prepare('SELECT COUNT(*) AS count FROM attachments WHERE key=? AND user_id=? AND email_id>0').bind(key, recipient.id).first()).count;
		expect(received).toBe(2);
		expect((await remove(owner, id)).status).toBe(200);
		await env.db.prepare("UPDATE object_delete_queue SET create_time=datetime('now','-8 days') WHERE key=?").bind(key).run();
		await attService.cleanupDeleteQueue(context);
		const download = await request(`/attachment/${key}`, { cookie: recipient.cookie });
		expect(download.status).toBe(200);
		expect(new Uint8Array(await download.arrayBuffer())).toEqual(Uint8Array.of(0, 255, 128));
		const retry = await send(owner, first.payload, target);
		expect(retry.status).toBe(200);
		expect(sentCollection(await retry.json()).emailId).toBe(first.id);
		const changed = await send(owner, { ...first.payload, attachments: [{ attachmentId: crypto.randomUUID() }] });
		expect(changed.status).toBe(409);
		// The removed library entry is still reachable through the sent copies that retain its key.
		const reused = await send(owner, message({ subject: 'Reused after library removal', attachments: [{ attachmentId: id }] }));
		expect(reused.status).toBe(200);
		expect(sentCollection(await reused.json()).attList[0].key).toBe(key);
		expect((await send(owner, message({ attachments: [{ attachmentId: crypto.randomUUID() }] }))).status).toBe(404);
	});

	it('accepts mixed attachments and validates the combined budget before reading saved objects', async () => {
		const { id } = (await (await upload(owner)).json()).data;
		const file = { filename: 'note.txt', content: 'dGVzdA==', contentType: 'text/plain' };
		const mixed = await send(owner, message({ attachments: [file, { attachmentId: id }] }));
		expect(mixed.status).toBe(200);
		expect(sentCollection(await mixed.json()).attList.map(item => item.filename).sort()).toEqual(['note.txt', example.filename].sort());
		const oversizedIds = [];
		for (let index = 0; index < 3; index++) {
			const id = crypto.randomUUID();
			await env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type)
				VALUES (?,0,0,?,'large.bin','application/octet-stream',?,2)`)
				.bind(owner.id, `attachments/${id}`, sendLimits.maxSingleAttachmentBytes).run();
			oversizedIds.push(id);
		}
		const get = vi.fn(async () => { throw new Error('unexpected read'); });
		const tooLarge = await send(owner, message({ attachments: oversizedIds.map(attachmentId => ({ attachmentId })) }), { ...runtime, r2: { get } });
		expect(tooLarge.status).toBe(400);
		expect(get).not.toHaveBeenCalled();
	});

	it('does not resolve an old selection to a different object when a catalog row number is reused', async () => {
		const fields = { filename: 'reused-row-test.pdf' };
		const original = (await (await upload(owner, fields)).json()).data;
		const originalRow = await catalogRow(original.id);
		expect((await remove(owner, original.id)).status).toBe(200);
		const replacement = (await (await upload(owner, { ...fields, content: 'QUJD' })).json()).data;
		const replacementRow = await catalogRow(replacement.id);
		await env.db.prepare('UPDATE attachments SET att_id=? WHERE att_id=?').bind(originalRow.rowId, replacementRow.rowId).run();
		expect((await catalogRow(replacement.id)).rowId).toBe(originalRow.rowId);
		expect(replacement.id).not.toBe(original.id);

		const get = vi.fn(env.r2.get.bind(env.r2));
		const target = { ...runtime, r2: { get } };
		const payload = message({ subject: 'Stale saved attachment selection', attachments: [{ attachmentId: original.id }] });
		expect((await send(owner, payload, target)).status).toBe(404);
		expect((await send(owner, { ...payload, attachments: [{ attachmentId: originalRow.rowId }] }, target)).status).toBe(400);
		expect((await remove(owner, original.id)).status).toBe(404);
		expect(get).not.toHaveBeenCalled();
		expect(await env.db.prepare('SELECT email_id FROM email WHERE subject=?').bind(payload.subject).first()).toBeNull();
		expect(await env.db.prepare('SELECT request_id FROM send_request WHERE request_id=?').bind(payload.requestId).first()).toBeNull();
		const sent = await send(owner, { ...payload, attachments: [{ attachmentId: replacement.id }] }, target);
		expect(sent.status).toBe(200);
		expect(sentCollection(await sent.json()).attList[0].key).toBe(replacementRow.key);
	});

	it('passes saved bytes as ordinary attachments and applies the Cloudflare envelope limit', async () => {
		const { id } = (await (await upload(owner)).json()).data;
		const external = vi.fn(async () => ({ messageId: '<saved-attachment@local.test>' }));
		const target = { ...runtime, email: { send: external } };
		await env.db.prepare("UPDATE mail_provider_config SET provider='cloudflare' WHERE id=1").run();
		try {
			const payload = message({ receiveEmail: ['mock@outside.test'], attachments: [{ attachmentId: id }] });
			const sent = await send(owner, payload, target);
			expect(sent.status).toBe(200);
			expect(external.mock.calls[0][0].attachments).toEqual([{
				filename: example.filename, type: example.contentType, content: example.content, disposition: 'attachment',
			}]);
			const large = await upload(owner, { filename: 'large.txt', content: 'YWFh'.repeat(Math.ceil(4 * 1024 * 1024 / 3)) });
			expect(large.status).toBe(200);
			const largeId = (await large.json()).data.id;
			const rejected = await send(owner, { ...payload, requestId: crypto.randomUUID(), attachments: [{ attachmentId: largeId }] }, target);
			expect(rejected.status).toBe(400);
			expect((await rejected.json()).message).toContain('5 MiB');
			expect(external).toHaveBeenCalledTimes(1);
		} finally {
			await env.db.prepare("UPDATE mail_provider_config SET provider='resend' WHERE id=1").run();
		}
	});

	it('rejects an in-flight selection if the catalog entry is deleted before the message retains it', async () => {
		const { id } = (await (await upload(owner)).json()).data;
		const target = { ...runtime, r2: { get: async key => {
			const object = await env.r2.get(key);
			expect((await remove(owner, id)).status).toBe(200);
			return object;
		} } };
		const payload = message({ subject: 'Concurrent deletion test', attachments: [{ attachmentId: id }] });
		const result = await send(owner, payload, target);
		expect(result.status).toBe(404);
		const receipts = await env.db.prepare('SELECT COUNT(*) AS count FROM send_request WHERE request_id=?').bind(payload.requestId).first();
		expect(receipts.count).toBe(0);
		const copies = await env.db.prepare('SELECT COUNT(*) AS count FROM email WHERE subject=? AND user_id=?').bind(payload.subject, recipient.id).first();
		expect(copies.count).toBe(0);
	});

	it('reports missing R2 or schema and queues an interrupted upload without creating a catalog row', async () => {
		const noR2 = { ...runtime, r2: undefined };
		const unavailable = await request(path, { cookie: owner.cookie }, noR2);
		expect((await unavailable.json()).data).toMatchObject({ available: false, unavailableReason: 'r2', items: [] });
		expect((await upload(owner, {}, noR2)).status).toBe(503);
		expect((await send(owner, message(), noR2)).status).toBe(200);
		const marker = await env.db.prepare('DELETE FROM schema_migrations WHERE version >= 329 RETURNING version, applied_time').first();
		try {
			const pending = await request(path, { cookie: owner.cookie });
			expect((await pending.json()).data).toMatchObject({ available: false, unavailableReason: 'upgrade' });
			expect((await upload(owner)).status).toBe(503);
		} finally {
			await env.db.prepare('INSERT INTO schema_migrations(version,applied_time) VALUES (?,?)').bind(marker.version, marker.applied_time).run();
		}
		const tooLarge = await request(path, { method: 'POST', cookie: owner.cookie, headers: { 'Content-Length': '20000000' } });
		expect(tooLarge.status).toBe(413);
		const put = vi.fn(async () => { throw new Error('test upload failure'); });
		const failure = await upload(owner, { filename: 'interrupted.txt' }, { ...runtime, r2: { put } });
		expect(failure.status).toBe(500);
		const [[queuedKey]] = put.mock.calls;
		expect(await env.db.prepare('SELECT key FROM object_delete_queue WHERE key=?').bind(queuedKey).first()).toEqual({ key: queuedKey });
		expect(await env.db.prepare('SELECT key FROM attachments WHERE key=?').bind(queuedKey).first()).toBeNull();
	});

	it('paginates with a row number while returning only opaque file IDs', async () => {
		await env.db.batch(Array.from({ length: 31 }, () => env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type)
			VALUES (?,0,0,?,'page-fixture.txt','text/plain',10,2)`).bind(owner.id, `attachments/${crypto.randomUUID()}`)));
		const firstPage = (await (await request(path, { cookie: owner.cookie })).json()).data;
		expect(firstPage.items).toHaveLength(30);
		expect(firstPage.nextBefore).toBe((await catalogRow(firstPage.items.at(-1).id)).rowId);
		const secondPage = (await (await request(`${path}?before=${firstPage.nextBefore}`, { cookie: owner.cookie })).json()).data;
		expect(secondPage.items.length).toBeGreaterThan(0);
		expect(secondPage.nextBefore).toBeNull();
		const rows = [...firstPage.items, ...secondPage.items];
		expect(new Set(rows.map(item => item.id)).size).toBe(rows.length);
		for (const item of rows) expect(item).toEqual({ id: expect.stringMatching(uuid), filename: expect.any(String), size: expect.any(Number), contentType: expect.any(String) });
	});
});
