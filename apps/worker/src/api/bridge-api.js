import app from '../hono/hono';
import result from '../model/result';
import BizError from '../error/biz-error';
import { isAdmin } from '../security/admin-identity';
import userContext from '../security/user-context';
import recentAuthService from '../service/recent-auth-service';
import bridgeService from '../service/bridge-service';
import cliService from '../service/cli-service';
import securityService from '../service/security-service';
import attService from '../service/att-service';
import r2Service from '../service/r2-service';
import { attachmentHeaders } from '../utils/attachment-response';
import { readLimitedJson } from '../utils/req-utils';
import {
	readLimitedJsonObject,
	requireSameOrigin,
	requireSameOriginRead,
} from '../utils/request-guard';

const MAX_BRIDGE_SEND_BYTES = 32 * 1024 * 1024;

function requireAdministrator(c) {
	if (!isAdmin(c.get('user'))) throw new BizError('Administrator access required', 403);
}

// ---------------------------------------------------------------------------
// Admin settings endpoints: /setting/bridge*
// ---------------------------------------------------------------------------

app.get('/setting/bridge', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOriginRead(c);
	return c.json(result.ok(await bridgeService.getConfig(c)));
});

app.put('/setting/bridge', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOrigin(c);
	await recentAuthService.requireSettings(c);
	const body = await readLimitedJsonObject(c);
	return c.json(result.ok(await bridgeService.updateConfig(c, body)));
});

app.post('/setting/bridge/rotate', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOrigin(c);
	await recentAuthService.requireSettings(c);
	return c.json(result.ok(await bridgeService.rotateSecret(c)));
});

app.post('/setting/bridge/reveal', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOrigin(c);
	await recentAuthService.requireSettings(c);
	return c.json(result.ok(await bridgeService.revealSecret(c)));
});

app.post('/setting/bridge/test', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOrigin(c);
	return c.json(result.ok(await bridgeService.testConnection(c)));
});

// ---------------------------------------------------------------------------
// Bridge data endpoints: /bridge/* (authenticated via X-Bridge-Secret + Bearer cl_*)
// ---------------------------------------------------------------------------

app.get('/bridge/overview', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-overview', 120);
	const userId = userContext.getUserId(c);
	const overview = await cliService.overview(c, userId);
	return c.json(result.ok({ userId, ...overview }));
});

app.get('/bridge/sync', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-sync', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await bridgeService.syncStates(c, userId, c.req.query())));
});

app.post('/bridge/messages/batch', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-batch', 120);
	const userId = userContext.getUserId(c);
	const body = await readLimitedJsonObject(c);
	return c.json(result.ok(await bridgeService.getMessagesBatch(c, userId, body)));
});

app.get('/bridge/lookup-message-id', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-lookup', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await bridgeService.lookupByMessageId(c, userId, c.req.query('messageId'))));
});

app.get('/bridge/attachments/*', async c => {
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-attachment', 120);
	const pathname = new URL(c.req.url).pathname;
	const prefix = '/bridge/attachments/';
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
		headers: attachmentHeaders(attachment.filename || 'attachment', attachment.mimeType),
	});
});

app.get('/bridge/emails/:id/raw', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-raw', 120);
	const userId = userContext.getUserId(c);
	const raw = await bridgeService.getRawEmail(c, userId, c.req.param('id'));
	const headers = {
		'Content-Type': 'message/rfc822',
		'Cache-Control': 'no-store',
	};
	if (raw.size > 0) {
		headers['Content-Length'] = String(raw.size);
	}
	return new Response(raw.body, { headers });
});

app.put('/bridge/emails/:id/flags', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-flags', 120);
	const userId = userContext.getUserId(c);
	const body = await readLimitedJsonObject(c);
	return c.json(result.ok(await bridgeService.updateFlags(c, userId, c.req.param('id'), body)));
});

app.post('/bridge/emails/:id/trash', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-trash', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await bridgeService.trashEmail(c, userId, c.req.param('id'))));
});

app.post('/bridge/emails/:id/restore', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-restore', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await bridgeService.restoreEmail(c, userId, c.req.param('id'))));
});

app.delete('/bridge/emails/:id', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'bridge-purge', 120);
	const userId = userContext.getUserId(c);
	return c.json(result.ok(await bridgeService.purgeEmail(c, userId, c.req.param('id'))));
});

app.post('/bridge/emails/send', async c => {
	c.header('Cache-Control', 'no-store');
	await securityService.rateLimit(c, 'SEND_RATE_LIMITER', 'bridge-send', 10);
	const userId = userContext.getUserId(c);
	const body = await readLimitedJson(c, MAX_BRIDGE_SEND_BYTES, {
		tooLargeMessage: 'Message payload exceeds maximum size.',
		invalidMessage: 'Invalid JSON send payload.',
	});
	return c.json(result.ok(await bridgeService.sendEmail(c, userId, body)));
});
