import r2Service from '../service/r2-service';
import app from '../hono/hono';
import attService from '../service/att-service';
import { savedAttachmentService } from '../service/saved-attachment-service';
import userContext from '../security/user-context';
import BizError from '../error/biz-error';
import securityService from '../service/security-service';
import { attachmentHeaders } from '../utils/attachment-response';

// Library files are addressed by their opaque file ID and never through the
// generic `/attachment/<key>` route, which only serves message attachments.
app.get('/cli/attachments/:id', serveLibraryAttachment);
app.get('/attachment/*', serveAttachment);
app.get('/cli/attachments/*', serveAttachment);

async function serveLibraryAttachment(c) {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'attachment-download', 60);
	const attachment = await savedAttachmentService.open(c, userContext.getUserId(c), c.req.param('id'));
	return new Response(attachment.body, {
		headers: attachmentHeaders(attachment.filename, attachment.contentType, { forceDownload: true })
	});
}

async function serveAttachment(c, next) {
	// `/cli/attachments/*` also matches the bare collection path; let the CLI
	// library list handler serve `/cli/attachments`.
	if (new URL(c.req.url).pathname === '/cli/attachments') return next();
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'attachment-download', 60);
	// Keep escapes intact until decoding the stored key once.
	const pathname = new URL(c.req.url).pathname;
	const prefix = pathname.startsWith('/cli/') ? '/cli/attachments/' : '/attachment/';
	let key;
	try {
		key = decodeURIComponent(pathname.slice(prefix.length));
	} catch {
		throw new BizError('Attachment not found', 404);
	}
	if (!key.startsWith('attachments/') || key.includes('..') || key.includes('\\')) {
		throw new BizError('Attachment not found', 404);
	}

	const attachment = await attService.selectOwnedByKey(c, key, userContext.getUserId(c));
	if (!attachment) throw new BizError('Attachment not found', 404);

	const obj = await r2Service.getObj(c, key);
	if (!obj) throw new BizError('Attachment not found', 404);

	return new Response(obj.body, {
		headers: attachmentHeaders(attachment.filename || 'attachment', attachment.mimeType)
	});
}
