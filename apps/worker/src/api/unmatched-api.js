import app from '../hono/hono';
import unmatchedService from '../service/unmatched-service';
import result from '../model/result';
import userContext from '../security/user-context';
import { attachmentHeaders } from '../utils/attachment-response';
import securityService from '../service/security-service';
import BizError from '../error/biz-error';
import { isAdmin } from '../security/admin-identity';
import { requireSameOrigin } from '../utils/request-guard';

app.get('/unmatched/list', async (c) => {
	const res = await unmatchedService.list(c, c.req.query());
	return c.json(result.ok(res));
});

app.get('/unmatched/detail', async (c) => {
	const emailId = c.req.query('emailId');
	const detail = await unmatchedService.getDetail(c, emailId);
	return c.json(result.ok(detail));
});

app.get('/unmatched/attachment', async (c) => {
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'unmatched-attachment', 60);
	const attachment = await unmatchedService.getAttachment(c, c.req.query('emailId'), c.req.query('attachmentId'));
	// Quarantined mail is untrusted: always download as opaque bytes.
	return new Response(attachment.body, {
		headers: attachmentHeaders(attachment.filename || 'attachment', 'application/octet-stream')
	});
});

app.delete('/unmatched/delete', async (c) => {
	const emailId = c.req.query('emailId');
	await unmatchedService.delete(c, emailId);
	return c.json(result.ok());
});

app.post('/unmatched/promote', async (c) => {
	if (!isAdmin(c.get('user'))) throw new BizError('Administrator access required', 403);
	requireSameOrigin(c);
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'unmatched-promote', 30);
	const body = await c.req.json();
	const res = await unmatchedService.promote(c, body?.unmatchedId, userContext.getUserId(c));
	return c.json(result.ok(res));
});

app.get('/unmatched/policy', async (c) => {
	const policy = await unmatchedService.getPolicy(c, userContext.getUserId(c));
	return c.json(result.ok({ policy }));
});

app.put('/unmatched/policy', async (c) => {
	const body = await c.req.json();
	const res = await unmatchedService.setPolicy(c, body?.policy, userContext.getUserId(c));
	return c.json(result.ok(res));
});

app.get('/setting/unmatched-policy', async (c) => {
	const policy = await unmatchedService.getPolicy(c, userContext.getUserId(c));
	return c.json(result.ok({ policy }));
});

app.put('/setting/unmatched-policy', async (c) => {
	const body = await c.req.json();
	const res = await unmatchedService.setPolicy(c, body?.policy, userContext.getUserId(c));
	return c.json(result.ok(res));
});

