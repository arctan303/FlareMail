import app from '../hono/hono';
import result from '../model/result';
import userContext from '../security/user-context';
import securityService from '../service/security-service';
import { savedAttachmentService } from '../service/saved-attachment-service';
import { t } from '../i18n/i18n';
import { readLimitedJson } from '../utils/req-utils';
import { attachmentHeaders } from '../utils/attachment-response';
import { sendLimits } from '../utils/send-validator';

const path = '/my/saved-attachments';
const maxUploadBodyBytes = Math.ceil(sendLimits.maxSingleAttachmentBytes / 3) * 4 + 4096;

app.get(path, async c => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'saved-attachment-list', 60);
	const data = await savedAttachmentService.list(c, userContext.getUserId(c), c.req.query());
	c.header('Cache-Control', 'private, no-store');
	return c.json(result.ok(data));
});

app.post(path, async c => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'saved-attachment-upload', 10);
	const input = await readLimitedJson(c, maxUploadBodyBytes, {
		tooLargeMessage: t('savedAttachmentTooLarge'), invalidMessage: t('savedAttachmentInvalid'),
	});
	const data = await savedAttachmentService.upload(c, userContext.getUserId(c), input);
	c.header('Cache-Control', 'private, no-store');
	return c.json(result.ok(data));
});

app.patch(`${path}/:id`, async c => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'saved-attachment-rename', 30);
	const input = await readLimitedJson(c, 4096, {
		tooLargeMessage: t('savedAttachmentInvalid'), invalidMessage: t('savedAttachmentInvalid'),
	});
	const data = await savedAttachmentService.rename(c, userContext.getUserId(c), c.req.param('id'), input);
	c.header('Cache-Control', 'private, no-store');
	return c.json(result.ok(data));
});

app.get(`${path}/:id/content`, async c => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'saved-attachment-download', 60);
	const attachment = await savedAttachmentService.open(c, userContext.getUserId(c), c.req.param('id'));
	return new Response(attachment.body, {
		headers: attachmentHeaders(attachment.filename, attachment.contentType, { forceDownload: true })
	});
});

app.delete(`${path}/:id`, async c => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'saved-attachment-delete', 30);
	await savedAttachmentService.remove(c, userContext.getUserId(c), c.req.param('id'));
	return c.json(result.ok());
});
