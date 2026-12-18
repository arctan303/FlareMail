import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import cryptoUtils from '../src/utils/crypto-utils';
import { markInstalled } from './installed-instance';

const allow = { limit: async () => ({ success: true }) };
const runtime = {
	...env,
	LOGIN_RATE_LIMITER: allow,
	EMAIL_RATE_LIMITER: allow,
	SEND_RATE_LIMITER: allow,
	CLI_RATE_LIMITER: allow,
	BRAND_ASSET_RATE_LIMITER: allow,
};
const password = 'attachment-library-fixture-password';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const context = { env: runtime, get() {}, set() {} };

async function request(path, { method = 'GET', cookie, token, body, form, headers } = {}, target = runtime) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(`http://localhost/api${path}`, {
		method,
		headers: {
			Origin: 'http://localhost',
			'Accept-Language': 'en',
			...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }),
			...(cookie ? { Cookie: cookie } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		body: form || (body === undefined ? undefined : JSON.stringify(body)),
	}), target, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function json(path, options, target) {
	const response = await request(path, options, target);
	return { status: response.status, body: await response.json(), headers: response.headers };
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

async function createToken(owner, name, scopes) {
	const response = await json('/my/cliTokens', { method: 'POST', cookie: owner.cookie, body: { name, scopes } });
	expect(response.status).toBe(200);
	return response.body.data.token;
}

const jsonFile = (filename, content, contentType = 'text/plain') => ({ filename, content, contentType });

describe.sequential('attachment library (CLI, Web and MCP shared IDs)', () => {
	let owner, recipient, outsider;
	let readToken, sendToken, allToken;
	let primaryAccountId;

	beforeAll(async () => {
		await dbInit.migrate(context);
		await markInstalled(env, ['example.com'], []);
		owner = await createMailbox('library-owner@example.com', 1);
		recipient = await createMailbox('library-recipient@example.com');
		outsider = await createMailbox('library-outsider@example.com');
		primaryAccountId = owner.accountId;
		readToken = await createToken(owner, 'Read', ['mail:read']);
		sendToken = await createToken(owner, 'Send', ['mail:send']);
		allToken = await createToken(owner, 'All', ['mail:read', 'mail:send', 'mail:modify']);
	});

	it('uploads several files over JSON or multipart and enforces count, size and scopes', async () => {
		const body = { files: [jsonFile('first.txt', 'aGVsbG8='), jsonFile('second.pdf', 'JVBERi0=', 'application/pdf')] };
		const uploaded = await json('/cli/attachments', { method: 'POST', token: allToken, body });
		expect(uploaded.status).toBe(200);
		expect(uploaded.body.data.items).toEqual([
			{ id: expect.stringMatching(uuid), filename: 'first.txt', size: 5, contentType: 'text/plain' },
			{ id: expect.stringMatching(uuid), filename: 'second.pdf', size: 5, contentType: 'application/pdf' },
		]);

		const form = new FormData();
		form.append('file', new File([Uint8Array.of(1, 2, 3)], 'one.bin', { type: 'application/octet-stream' }));
		form.append('file', new File([Uint8Array.of(4, 5)], 'two.bin', { type: 'application/octet-stream' }));
		const multipart = await json('/cli/attachments', { method: 'POST', token: allToken, form });
		expect(multipart.status).toBe(200);
		expect(multipart.body.data.items.map(item => [item.filename, item.size, item.contentType])).toEqual([
			['one.bin', 3, 'application/octet-stream'],
			['two.bin', 2, 'application/octet-stream'],
		]);

		const single = await json('/cli/attachments', { method: 'POST', token: allToken, body: jsonFile('single.txt', 'eA==') });
		expect(single.status).toBe(200);
		expect(single.body.data.items).toHaveLength(1);

		expect((await json('/cli/attachments', { method: 'POST', token: readToken, body })).status).toBe(403);
		expect((await json('/cli/attachments', { token: sendToken })).status).toBe(403);
		expect((await json('/cli/attachments', { method: 'POST', token: allToken, body: { files: [] } })).status).toBe(400);
		expect((await json('/cli/attachments', {
			method: 'POST', token: allToken,
			body: { files: Array.from({ length: 11 }, (_, index) => jsonFile(`f${index}.txt`, 'eA==')) },
		})).status).toBe(400);
	});

	it('lists, searches (escaping LIKE wildcards), downloads and deletes library files', async () => {
		const upload = async filename => (await json('/cli/attachments', {
			method: 'POST', token: allToken, body: jsonFile(filename, 'aGVsbG8='),
		})).body.data.items[0];
		const report = await upload('Quarterly Report.PDF');
		const percent = await upload('100% done.txt');
		const plain = await upload('100x done.txt');

		const list = await json('/cli/attachments?q=report', { token: readToken });
		expect(list.status).toBe(200);
		expect(list.headers.get('Cache-Control')).toBe('private, no-store');
		expect(list.body.data.items.map(item => item.id)).toEqual([report.id]);

		const wildcard = await json('/cli/attachments?q=' + encodeURIComponent('100%'), { token: readToken });
		expect(wildcard.body.data.items.map(item => item.id)).toEqual([percent.id]);
		expect((await json('/cli/attachments?q=' + encodeURIComponent('_'), { token: readToken })).body.data.items.some(item => item.id === plain.id)).toBe(false);

		const download = await request(`/cli/attachments/${report.id}`, { token: readToken });
		expect(download.status).toBe(200);
		expect(new TextDecoder().decode(await download.arrayBuffer())).toBe('hello');
		expect(download.headers.get('Content-Type')).toBe('application/octet-stream');
		const disposition = download.headers.get('Content-Disposition');
		expect(disposition).toContain('attachment; filename="Quarterly Report.PDF"');
		expect(disposition).toContain(encodeURIComponent('Quarterly Report.PDF'));
		expect((await request(`/cli/attachments/${report.id}`, { token: await createToken(outsider, 'Out', ['mail:read']) })).status).toBe(404);

		expect((await json(`/cli/attachments/${report.id}`, { method: 'DELETE', token: readToken })).status).toBe(403);
		expect((await json(`/cli/attachments/${report.id}`, { method: 'DELETE', token: sendToken })).status).toBe(200);
		expect((await json('/cli/attachments?q=report', { token: readToken })).body.data.items).toEqual([]);
		expect((await request(`/cli/attachments/${report.id}`, { token: readToken })).status).toBe(404);
	});

	it('renames and downloads through the Web endpoints with owner checks', async () => {
		const uploaded = await json('/my/saved-attachments', {
			method: 'POST', cookie: owner.cookie, body: { ownerId: owner.id, ...jsonFile('rename-me.txt', 'aGVsbG8=') },
		});
		const item = uploaded.body.data;
		const renamed = await json(`/my/saved-attachments/${item.id}`, {
			method: 'PATCH', cookie: owner.cookie, body: { ownerId: owner.id, filename: 'renamed.txt' },
		});
		expect(renamed.status).toBe(200);
		expect(renamed.body.data).toEqual({ ...item, filename: 'renamed.txt' });
		expect((await json(`/my/saved-attachments/${item.id}`, {
			method: 'PATCH', cookie: recipient.cookie, body: { filename: 'stolen.txt' },
		})).status).toBe(404);
		expect((await json(`/my/saved-attachments/${item.id}`, {
			method: 'PATCH', cookie: owner.cookie, body: { filename: '   ' },
		})).status).toBe(400);

		const listed = await json('/my/saved-attachments?q=renamed', { cookie: owner.cookie });
		expect(listed.body.data.items.map(entry => entry.id)).toContain(item.id);
		const download = await request(`/my/saved-attachments/${item.id}/content`, { cookie: owner.cookie });
		expect(download.status).toBe(200);
		expect(new TextDecoder().decode(await download.arrayBuffer())).toBe('hello');
		expect(download.headers.get('Content-Disposition')).toContain('filename="renamed.txt"');
		expect((await request(`/my/saved-attachments/${item.id}/content`, { cookie: recipient.cookie })).status).toBe(404);

		// Renamed library rows win over previously created message copies.
		const sent = await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { accountId: primaryAccountId, to: recipient.email, subject: 'Renamed library send', body: 'see renamed',
				requestId: 'cli-renamed-send-0001', attachments: [{ attachmentId: item.id }] },
		});
		expect(sent.status).toBe(200);
		const detail = await json(`/cli/emails/${sent.body.data.id}`, { token: readToken });
		expect(detail.body.data.attachments).toEqual([
			expect.objectContaining({ id: item.id, filename: 'renamed.txt', size: 5, mimeType: 'text/plain' }),
		]);
		const afterSend = await request(`/cli/attachments/${item.id}`, { token: readToken });
		expect(afterSend.status).toBe(200);
		expect(afterSend.headers.get('Content-Disposition')).toContain('filename="renamed.txt"');
	});

	it('sends library references from CLI without re-uploading and reuses message attachment IDs', async () => {
		const put = vi.fn(env.r2.put.bind(env.r2));
		const target = { ...runtime, r2: { get: env.r2.get.bind(env.r2), put } };
		const uploaded = await json('/cli/attachments', {
			method: 'POST', token: allToken, body: jsonFile('reference.txt', 'cmVmZXJlbmNl'),
		}, target);
		const item = uploaded.body.data.items[0];
		const key = `attachments/${item.id}`;

		const payload = {
			accountId: primaryAccountId,
			to: recipient.email,
			subject: 'CLI reference send',
			body: 'see attached',
			requestId: 'cli-reference-send-0001',
			attachments: [{ attachmentId: item.id, filename: 'ignored.txt' }, jsonFile('inline.txt', 'aW5saW5l')],
		};
		const sent = await json('/cli/emails/send', { method: 'POST', token: sendToken, body: payload }, target);
		expect(sent.status).toBe(200);
		expect(put).toHaveBeenCalledTimes(2); // library upload + inline upload, never the reference again
		const rows = (await env.db.prepare('SELECT key, filename, email_id, user_id FROM attachments WHERE key = ? ORDER BY att_id')
			.bind(key).all()).results;
		expect(rows.map(row => [row.filename, row.email_id > 0, row.user_id])).toEqual([
			['reference.txt', false, owner.id],
			['reference.txt', true, owner.id],
			['reference.txt', true, recipient.id],
		]);
		const received = await request(`/attachment/${key}`, { cookie: recipient.cookie });
		expect(new TextDecoder().decode(await received.arrayBuffer())).toBe('reference');

		const duplicate = await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { ...payload, requestId: 'cli-reference-dup-0001', attachments: [{ attachmentId: item.id }, { savedAttachmentId: item.id }] },
		});
		expect(duplicate.status).toBe(400);

		const detail = await json(`/cli/emails/${sent.body.data.id}`, { token: readToken });
		expect(detail.status).toBe(200);
		const referenced = detail.body.data.attachments.find(attachment => attachment.filename === 'reference.txt');
		expect(referenced).toMatchObject({ id: item.id, filename: 'reference.txt', size: 9, mimeType: 'text/plain' });
		const reused = await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { ...payload, requestId: 'cli-reference-send-0002', attachments: [{ attachmentId: referenced.id }] },
		}, target);
		expect(reused.status).toBe(200);
		expect(put).toHaveBeenCalledTimes(2);

		// Removing the library entry does not revoke the retained sent copy.
		expect((await json(`/cli/attachments/${item.id}`, { method: 'DELETE', token: sendToken })).status).toBe(200);
		const afterRemoval = await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { ...payload, requestId: 'cli-reference-send-0003', attachments: [{ attachmentId: item.id }] },
		}, target);
		expect(afterRemoval.status).toBe(200);
		expect(put).toHaveBeenCalledTimes(2);
		expect((await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { ...payload, requestId: 'cli-reference-send-0004', attachments: [{ attachmentId: crypto.randomUUID() }] },
		})).status).toBe(404);
	});

	it('downloads library images as attachments and accepts long legacy attachment keys', async () => {
		const image = await json('/cli/attachments', {
			method: 'POST', token: allToken, body: jsonFile('photo.png', 'iVBORw0KGgo=', 'image/png'),
		});
		const imageId = image.body.data.items[0].id;
		const cliDownload = await request(`/cli/attachments/${imageId}`, { token: readToken });
		expect(cliDownload.status).toBe(200);
		expect(cliDownload.headers.get('Content-Type')).toBe('application/octet-stream');
		expect(cliDownload.headers.get('Content-Disposition')).toMatch(/^attachment;/);
		const webDownload = await request(`/my/saved-attachments/${imageId}/content`, { cookie: owner.cookie });
		expect(webDownload.status).toBe(200);
		expect(webDownload.headers.get('Content-Disposition')).toMatch(/^attachment;/);

		// Legacy keys may carry extensions longer than the old 16-character limit.
		const extension = '.' + 'x'.repeat(40);
		const legacyId = `${'a'.repeat(32)}-${'b'.repeat(32)}${extension}`;
		expect(legacyId.length).toBeGreaterThan(96);
		const bytes = new TextEncoder().encode('legacy');
		await env.r2.put(`attachments/${legacyId}`, bytes, { httpMetadata: { contentType: 'application/octet-stream' } });
		await env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type,status)
			VALUES (?,?,?,?,?,?,?,0,0)`)
			.bind(owner.id, 1, primaryAccountId, `attachments/${legacyId}`, `long${extension}`, 'application/octet-stream', bytes.byteLength).run();
		const legacy = await request(`/cli/attachments/${legacyId}`, { token: readToken });
		expect(legacy.status).toBe(200);
		expect(await legacy.text()).toBe('legacy');
	});

	it('never exposes embedded body images as referenceable library files', async () => {
		const embedId = crypto.randomUUID();
		await env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type,status)
			VALUES (?,?,?,?,'inline.png','image/png',4,1,0)`)
			.bind(owner.id, 1, primaryAccountId, `attachments/${embedId}`).run();
		const response = await json('/cli/emails/send', {
			method: 'POST', token: sendToken,
			body: { accountId: primaryAccountId, to: recipient.email, subject: 'embed ref', body: 'x', requestId: 'cli-embed-ref-0001',
				attachments: [{ attachmentId: embedId }] },
		});
		expect(response.status).toBe(404);
		expect((await request(`/cli/attachments/${embedId}`, { token: readToken })).status).toBe(404);
	});

	it('returns arrays for Cc/Bcc and keeps the address in CLI reply quotes', async () => {
		const row = await env.db.prepare(`INSERT INTO email(user_id,account_id,type,status,send_email,to_email,subject,text,unread,is_del,name,cc,bcc)
			VALUES (?,?,0,0,?,?,'Quote fixture','hello',0,0,'Sender',?,?) RETURNING email_id AS id`)
			.bind(owner.id, primaryAccountId, recipient.email, owner.email, JSON.stringify([{ address: 'cc@outside.test' }]), '[]').first();
		const detail = await json(`/cli/emails/${row.id}`, { token: readToken });
		expect(detail.body.data.cc).toEqual(['cc@outside.test']);
		expect(detail.body.data.bcc).toEqual([]);

		const reply = await json(`/cli/emails/${row.id}/reply`, {
			method: 'POST', token: sendToken,
			body: { body: 'Thanks', requestId: 'cli-quote-reply-0001' },
		});
		expect(reply.status).toBe(200);
		const sent = await env.db.prepare('SELECT text FROM email WHERE email_id = ?').bind(reply.body.data.id).first();
		expect(sent.text).toContain(`From: Sender <${recipient.email}>`);
	});

	it('fails closed when a required native rate-limit binding is missing', async () => {
		const missingCli = await json('/cli/overview', { token: readToken }, { ...runtime, CLI_RATE_LIMITER: undefined });
		expect(missingCli.status).toBe(503);
		expect(missingCli.body.message).toContain('Rate limiting is unavailable');
		const missingEmail = await json('/my/saved-attachments', { cookie: owner.cookie }, { ...runtime, EMAIL_RATE_LIMITER: undefined });
		expect(missingEmail.status).toBe(503);
	});
});
