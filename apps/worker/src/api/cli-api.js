import app from '../hono/hono';
import result from '../model/result';
import accountService from '../service/account-service';
import cliService from '../service/cli-service';
import userContext from '../security/user-context';
import BizError from '../error/biz-error';
import securityService from '../service/security-service';
import { readSendBody } from './send-body';
import { readLimitedBytes } from '../utils/req-utils';

// GET /cli/accounts
app.get('/cli/accounts', async (c) => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-accounts', 60);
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
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-overview', 60);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await cliService.overview(c, userId)));
});

// GET /cli/emails?page=1&size=20&accountId=1&q=keyword&type=0&unread=true&hasAtt=true&afterId=0
app.get('/cli/emails', async (c) => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-emails', 60);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await cliService.listEmails(c, userId, c.req.query())));
});

// GET /cli/emails/:id
app.get('/cli/emails/:id', async (c) => {
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-email-detail', 60);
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
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-email-read', 30);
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
	await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-email-delete', 30);
	const userId = userContext.getUserId(c);
	await cliService.deleteEmail(c, userId, c.req.param('id'));
	return c.json(result.ok());
});
