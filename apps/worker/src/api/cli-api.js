import app from '../hono/hono';
import result from '../model/result';
import accountService from '../service/account-service';
import cliService from '../service/cli-service';
import userContext from '../security/user-context';
import BizError from '../error/biz-error';
import securityService from '../service/security-service';
import { readSendBody } from './send-body';
import { readLimitedBytes, readLimitedJson } from '../utils/req-utils';
import fileUtils from '../utils/file-utils';
import { t } from '../i18n/i18n';

const MAX_ATTACHMENT_UPLOAD_BYTES = 32 * 1024 * 1024;

function uploadedFile(file) {
	return {
		filename: file.filename,
		contentType: file.contentType ?? file.type,
		content: file.content,
	};
}

async function readUploadFiles(c) {
	const contentType = c.req.header('content-type') || '';
	if (contentType.toLowerCase().startsWith('multipart/form-data')) {
		const bytes = await readLimitedBytes(c, MAX_ATTACHMENT_UPLOAD_BYTES, t('savedAttachmentTooLarge'));
		let form;
		try {
			form = await new Request('http://localhost/upload', {
				method: 'POST',
				headers: { 'Content-Type': contentType },
				body: bytes,
			}).formData();
		} catch {
			throw new BizError(t('savedAttachmentInvalid'), 400);
		}
		const files = [];
		for (const [key, value] of form.entries()) {
			if (key !== 'file' || typeof value === 'string' || !value.name) continue;
			const buffer = new Uint8Array(await value.arrayBuffer());
			files.push({
				filename: value.name,
				contentType: value.type || 'application/octet-stream',
				content: fileUtils.uint8ArrayToBase64(buffer),
			});
		}
		return files;
	}
	const body = await readLimitedJson(c, MAX_ATTACHMENT_UPLOAD_BYTES, {
		tooLargeMessage: t('savedAttachmentTooLarge'),
		invalidMessage: t('savedAttachmentInvalid'),
	});
	const files = Array.isArray(body?.files)
		? body.files
		: (body && typeof body === 'object' && typeof body.filename === 'string' ? [body] : null);
	if (!files) throw new BizError(t('savedAttachmentInvalid'), 400);
	return files.map(file => uploadedFile(file && typeof file === 'object' ? file : {}));
}

// GET /cli/accounts
app.get('/cli/accounts', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-accounts', 120);
	const userId = userContext.getUserId(c);
	const list = await accountService.list(c, { size: 50 }, userId);
	return c.json(result.ok(list.map(a => ({
		id: a.accountId,
		email: a.email,
		name: a.name
	}))));
});

// GET /cli/overview
app.get('/cli/overview', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-overview', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await cliService.overview(c, userId)));
});

// GET /cli/emails?page=1&size=20&accountId=1&q=keyword&type=0&unread=true&hasAtt=true&afterId=0
app.get('/cli/emails', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-emails', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await cliService.listEmails(c, userId, c.req.query())));
});

// GET /cli/emails/:id
app.get('/cli/emails/:id', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-email-detail', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await cliService.getEmail(c, userId, c.req.param('id'))));
});

// POST /cli/emails/send
app.post('/cli/emails/send', async (c) => {
	await securityService.rateLimit(c, 'SEND_RATE_LIMITER', 'cli-email-send', 10);
	const userId = userContext.getUserId(c);
	const params = await readSendBody(c);
	return c.json(result.ok(await cliService.sendEmail(c, userId, params)));
});

// POST /cli/emails/:id/reply
app.post('/cli/emails/:id/reply', async (c) => {
	await securityService.rateLimit(c, 'SEND_RATE_LIMITER', 'cli-email-reply', 10);
	const userId = userContext.getUserId(c);
	const params = await readSendBody(c);
	return c.json(result.ok(await cliService.replyEmail(c, userId, c.req.param('id'), params)));
});

// PUT /cli/emails/:id/read (optional { unread: true } marks it unread again)
app.put('/cli/emails/:id/read', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-email-read', 120);
	const userId = userContext.getUserId(c);
	const rawBody = new TextDecoder().decode(await readLimitedBytes(c, 4096));
	let params = null;
	if (rawBody.trim() !== '') {
		try {
			params = JSON.parse(rawBody);
		} catch {
			throw new BizError('Invalid read state.', 400);
		}
		if (params === null || typeof params !== 'object' || Array.isArray(params)
			|| (params.unread !== undefined && typeof params.unread !== 'boolean')) {
			throw new BizError('Invalid read state.', 400);
		}
	}
	await cliService.markEmailRead(c, userId, c.req.param('id'), params);
	return c.json(result.ok());
});

// DELETE /cli/emails/:id
app.delete('/cli/emails/:id', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-email-delete', 120);
	const userId = userContext.getUserId(c);
	await cliService.deleteEmail(c, userId, c.req.param('id'));
	return c.json(result.ok());
});

// GET /cli/attachments?before=&q= - attachment library uploads
app.get('/cli/attachments', async (c) => {
	await securityService.rateLimit(c, 'CLI_RATE_LIMITER', 'cli-attachment-list', 120);
	const userId = userContext.getUserId(c);
	c.header('Cache-Control', 'private, no-store');
	return c.json(result.ok(await cliService.listAttachments(c, userId, c.req.query())));
});

// POST /cli/attachments - multipart (repeated `file` fields) or JSON ({ files: [...] } or single file)
app.post('/cli/attachments', async (c) => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-attachment-upload', 60);
	const userId = userContext.getUserId(c);
	const files = await readUploadFiles(c);
	const items = await cliService.uploadAttachments(c, userId, files);
	c.header('Cache-Control', 'private, no-store');
	return c.json(result.ok({ items }));
});

// DELETE /cli/attachments/:id - removes a library upload (mail attachments are immutable)
app.delete('/cli/attachments/:id', async (c) => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-attachment-delete', 60);
	const userId = userContext.getUserId(c);
	await cliService.deleteAttachment(c, userId, c.req.param('id'));
	return c.json(result.ok());
});
