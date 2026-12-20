import BizError from '../error/biz-error';
import constant from '../const/constant';
import userService from '../service/user-service';
import sessionService from '../service/session-service';
import { isDel, userConst } from '../const/entity-const';
import cryptoUtils from '../utils/crypto-utils';
import { isAllowedOrigin } from '../utils/origin-utils';
import { isAdmin, resolvePermKeys } from './admin-identity';
import cliTokenService from '../service/cli-token-service';
import bridgeService from '../service/bridge-service';

import { t } from '../i18n/i18n'
import app from '../hono/hono';

const exclude = [
	'/delivery/resend',
	'/login',
	'/setting/websiteConfig',
	'/site-assets/brand',
	'/manifest.webmanifest',
	'/setup',
	'/oauth/bind/callback'
];

const requirePerms = [
	'/email/send',
	'/email/delete',
	'/account/list',
	'/account/add',
	'/account/delete',
	'/setting/set',
	'/setting/brand-assets',
	'/setting/query',
	'/user/delete',
	'/user/setPwd',
	'/user/setStatus',
	'/user/list',
	'/user/restore',
	'/user/resetSendCount',
	'/user/add',
	'/user/addAccount',
	'/user/deleteAccount',
	'/user/allAccount',
	'/user/updateSendLimit',
	'/user/updateAccountLimit',
	'/unmatched/list',
	'/unmatched/detail',
	'/unmatched/delete',
	'/unmatched/attachment',
	'/unmatched/policy',
	'/setting/unmatched-policy'
];

const premKey = {
	'email:delete': ['/email/delete'],
	'email:send': ['/email/send'],
	'account:query': ['/account/list'],
	'account:add': ['/account/add'],
	'account:delete': ['/account/delete'],
	'user:query': ['/user/list','/user/allAccount'],
	'user:add': ['/user/add', '/user/addAccount'],
	'user:reset-send': ['/user/resetSendCount', '/user/updateSendLimit', '/user/updateAccountLimit'],
	'user:set-pwd': ['/user/setPwd'],
	'user:set-status': ['/user/setStatus', '/user/restore'],
	'user:delete': ['/user/delete','/user/deleteAccount'],
	'setting:query': ['/setting/query', '/setting/unmatched-policy', '/unmatched/list', '/unmatched/detail', '/unmatched/attachment', '/unmatched/policy'],
	'setting:set': ['/setting/set', '/setting/brand-assets', '/setting/unmatched-policy', '/unmatched/policy', '/unmatched/delete'],
};

app.use('*', async (c, next) => {

	const path = c.req.path;
	if (!await isTrustedMutation(c)) {
		throw new BizError(t('unauthorized'), 403);
	}

	const index = exclude.findIndex(item => pathMatches(path, item));

	if (index > -1) {
		return await next();
	}

	if (pathMatches(path, '/cli')) {
		const token = (c.req.header(constant.TOKEN_HEADER) || '').replace('Bearer ', '');
		const record = await cliTokenService.verify(c, token);
		if (!record) {
			throw new BizError('CLI token invalid or not configured', 401);
		}
		const requiredScope = requiredCliScope(c.req.method, path);
		if (!requiredScope) {
			throw new BizError(t('unauthorized'), 403);
		}
		if (!record.token.scopes.includes(requiredScope)) {
			throw new BizError(t('cliTokenScopeDenied', { scope: requiredScope }), 403);
		}
		c.set('user', record.user);
		c.set('cliToken', record.token);
		return await next();
	}

	if (pathMatches(path, '/mcp')) {
		c.header('Cache-Control', 'no-store');
		const token = (c.req.header(constant.TOKEN_HEADER) || '').replace('Bearer ', '');
		const record = await cliTokenService.verify(c, token);
		if (!record) {
			throw new BizError('CLI token invalid or not configured', 401);
		}
		c.set('user', record.user);
		c.set('cliToken', record.token);
		return await next();
	}

	if (pathMatches(path, '/bridge')) {
		c.header('Cache-Control', 'no-store');
		const bridgeSecret = c.req.header('x-bridge-secret') || '';
		const verified = await bridgeService.verifyBridgeSecret(c, bridgeSecret);
		if (!verified.ok) {
			if (verified.reason === 'disabled') {
				throw new BizError('IMAP / SMTP Bridge is disabled.', 403);
			}
			throw new BizError('Invalid bridge secret.', 401);
		}
		const token = (c.req.header(constant.TOKEN_HEADER) || '').replace('Bearer ', '');
		const record = await cliTokenService.verify(c, token);
		if (!record) {
			throw new BizError('CLI token invalid or not configured', 401);
		}
		const requiredScope = requiredBridgeScope(c.req.method, path);
		if (!requiredScope) {
			throw new BizError(t('unauthorized'), 403);
		}
		if (!record.token.scopes.includes(requiredScope)) {
			throw new BizError(t('cliTokenScopeDenied', { scope: requiredScope }), 403);
		}
		c.set('user', record.user);
		c.set('cliToken', record.token);
		return await next();
	}

	const session = await sessionService.resolve(c);
	if (!session) {
		throw new BizError(t('authExpired'), 401);
	}

	const userRow = await userService.selectByIdIncludeDel(c, session.userId);
	if (!userRow || userRow.isDel !== isDel.NORMAL || userRow.status === userConst.status.BAN) {
		await sessionService.revokeAll(c, session.userId);
		sessionService.clearCookie(c);
		throw new BizError(t('authExpired'), 401);
	}
	const credentialFingerprint = await cryptoUtils.hashSecret(userRow.password);
	if (!sessionService.matchesEpoch(session, userRow)
		|| !session.credentialFingerprint || session.credentialFingerprint !== credentialFingerprint) {
		await sessionService.revokeCurrent(c);
		throw new BizError(t('authExpired'), 401);
	}

	const permIndex = requirePerms.findIndex(item => pathMatches(path, item));

	if (permIndex > -1) {

		const admin = isAdmin(userRow);
		const permKeys = resolvePermKeys(userRow);

		const userPaths = permKeyToPaths(permKeys);

		const userPermIndex = userPaths.findIndex(item => pathMatches(path, item));

		if (userPermIndex === -1 && !admin) {
			throw new BizError(t('unauthorized'), 403);
		}

	}

	c.set('user', userRow)
	c.set('session', session)

	return await next();
});

async function isTrustedMutation(c) {
	if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return true;

	const origin = c.req.header('Origin');
	if (!origin) return !c.req.header('Sec-Fetch-Site');

	const requestOrigin = new URL(c.req.url).origin;
	if (origin === requestOrigin) return true;
	return await isAllowedOrigin(c, origin);
}

function pathMatches(path, route) {
	return path === route || path.startsWith(`${route}/`);
}

const CLI_SCOPE_RULES = [
	['GET', /^\/cli\/accounts$/, 'mail:read'],
	['GET', /^\/cli\/overview$/, 'mail:read'],
	['GET', /^\/cli\/emails$/, 'mail:read'],
	['GET', /^\/cli\/emails\/[^/]+$/, 'mail:read'],
	['GET', /^\/cli\/attachments$/, 'mail:read'],
	['GET', /^\/cli\/attachments\/.+$/, 'mail:read'],
	['POST', /^\/cli\/attachments$/, 'mail:send'],
	['DELETE', /^\/cli\/attachments\/[^/]+$/, 'mail:send'],
	['POST', /^\/cli\/emails\/send$/, 'mail:send'],
	['POST', /^\/cli\/emails\/[^/]+\/reply$/, 'mail:send'],
	['PUT', /^\/cli\/emails\/[^/]+\/read$/, 'mail:modify'],
	['DELETE', /^\/cli\/emails\/[^/]+$/, 'mail:modify'],
];

function requiredCliScope(method, path) {
	const rule = CLI_SCOPE_RULES.find(([ruleMethod, pattern]) => (!ruleMethod || ruleMethod === method) && pattern.test(path));
	return rule ? rule[2] : null;
}

const BRIDGE_SCOPE_RULES = [
	['GET', /^\/bridge\/overview$/, 'mail:read'],
	['GET', /^\/bridge\/sync$/, 'mail:read'],
	['POST', /^\/bridge\/messages\/batch$/, 'mail:read'],
	['GET', /^\/bridge\/lookup-message-id$/, 'mail:read'],
	['GET', /^\/bridge\/attachments\/.+$/, 'mail:read'],
	['GET', /^\/bridge\/emails\/[^/]+\/raw$/, 'mail:read'],
	['PUT', /^\/bridge\/emails\/[^/]+\/flags$/, 'mail:modify'],
	['POST', /^\/bridge\/emails\/[^/]+\/trash$/, 'mail:modify'],
	['POST', /^\/bridge\/emails\/[^/]+\/restore$/, 'mail:modify'],
	['DELETE', /^\/bridge\/emails\/[^/]+$/, 'mail:modify'],
	['POST', /^\/bridge\/emails\/send$/, 'mail:send'],
];

function requiredBridgeScope(method, path) {
	const rule = BRIDGE_SCOPE_RULES.find(([ruleMethod, pattern]) => (!ruleMethod || ruleMethod === method) && pattern.test(path));
	return rule ? rule[2] : null;
}

function permKeyToPaths(permKeys) {

	const paths = [];

	for (const key of permKeys) {
		const routeList = premKey[key];
		if (routeList && Array.isArray(routeList)) {
			paths.push(...routeList);
		}
	}
	return paths;
}
