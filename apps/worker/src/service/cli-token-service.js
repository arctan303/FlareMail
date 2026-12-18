import BizError from '../error/biz-error';
import cryptoUtils from '../utils/crypto-utils';
import { t } from '../i18n/i18n';
import orm from '../entity/orm';
import user from '../entity/user';
import { and, eq } from 'drizzle-orm';
import { isDel, userConst } from '../const/entity-const';
import { selectSecurityUser, sessionEpoch, sessionEpochColumns } from '../security/session-epoch';
import sessionService from './session-service';

export const CLI_TOKEN_SCOPES = ['mail:read', 'mail:send', 'mail:modify'];
export const CLI_TOKEN_DEFAULT_SCOPES = ['mail:read'];
export const MAX_CLI_TOKENS = 10;
export const CLI_TOKEN_LAST_USED_THROTTLE_MS = 60 * 60 * 1000;
const MAX_TOKEN_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 64;

// Historical tokens may still carry removed scopes (for example
// webhook:manage). Parsing tolerates them without invalidating the token or
// dropping the scopes that are still supported.
function parseScopes(value) {
	if (Array.isArray(value)) return CLI_TOKEN_SCOPES.filter(scope => value.includes(scope));
	try {
		const parsed = JSON.parse(value);
		if (!Array.isArray(parsed)) return [];
		return CLI_TOKEN_SCOPES.filter(scope => parsed.includes(scope));
	} catch {
		return [];
	}
}

function normalizeScopes(input) {
	if (input === undefined || input === null) return [...CLI_TOKEN_DEFAULT_SCOPES];
	if (!Array.isArray(input) || input.length === 0
		|| input.some(scope => typeof scope !== 'string' || !CLI_TOKEN_SCOPES.includes(scope))) {
		throw new BizError(t('cliTokenScopesInvalid'), 400);
	}
	return CLI_TOKEN_SCOPES.filter(scope => input.includes(scope));
}

function normalizeName(input) {
	if (typeof input !== 'string') throw new BizError(t('cliTokenNameInvalid'), 400);
	const name = input.trim();
	if (!name || name.length > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) {
		throw new BizError(t('cliTokenNameInvalid'), 400);
	}
	return name;
}

function normalizeExpiresAt(input) {
	if (input === undefined || input === null || input === '') return null;
	const ms = typeof input === 'number' ? input : typeof input === 'string' ? Date.parse(input) : NaN;
	const now = Date.now();
	if (!Number.isFinite(ms) || ms <= now || ms > now + MAX_TOKEN_TTL_MS) {
		throw new BizError(t('cliTokenExpiryInvalid'), 400);
	}
	return Math.trunc(ms);
}

function serializeToken(row) {
	return {
		id: row.id,
		name: row.name || t('cliTokenDefaultName'),
		scopes: parseScopes(row.scopes),
		createdAt: Number(row.createdAt),
		lastUsedAt: row.lastUsedAt === null || row.lastUsedAt === undefined ? null : Number(row.lastUsedAt),
		expiresAt: row.expiresAt === null || row.expiresAt === undefined ? null : Number(row.expiresAt),
	};
}

async function tableReady(c) {
	const row = await c.env.db.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cli_token'"
	).first();
	return !!row;
}

async function generateToken() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	const token = 'cl_' + cryptoUtils.toBase64Url(bytes);
	return {
		token,
		hash: 'sha256$' + await cryptoUtils.hashSecret(token),
		id: `ct_${crypto.randomUUID()}`,
	};
}

// Reuse the authenticated snapshot (or a fresh row for direct service calls) and
// keep the same conditional guards as the legacy rotation path so a concurrent
// password/email/session-epoch change cannot mint a token for a stale identity.
async function buildIdentityGuard(c, userId) {
	const authenticated = c.get?.('user');
	const session = c.get?.('session');
	const snapshot = authenticated || await selectSecurityUser(c, 'user_id = ?', [userId]);
	if (!snapshot || snapshot.userId !== Number(userId) || snapshot.isDel !== isDel.NORMAL
		|| snapshot.status !== userConst.status.NORMAL
		|| ((authenticated || session) && (!session || !sessionService.matchesEpoch(session, snapshot)))) {
		throw new BizError(t('authExpired'), 401);
	}
	const columns = await sessionEpochColumns(c);
	const epochCondition = columns.epoch ? ' AND session_epoch = ?' : '';
	const preservedCondition = columns.preserved ? ' AND preserved_session_hash = ?' : '';
	const revocationCondition = session && columns.revocations ? ` AND NOT EXISTS (
		SELECT 1 FROM session_revocation WHERE session_hash = ? AND expires_at > ?
	)` : '';
	const guard = `user_id = ? AND password = ? AND email = ? COLLATE NOCASE AND is_del = 0 AND status = 0${epochCondition}${preservedCondition}${revocationCondition}`;
	const values = [Number(userId), snapshot.password, snapshot.email,
		...(columns.epoch ? [sessionEpoch(snapshot.sessionEpoch)] : []),
		...(columns.preserved ? [snapshot.preservedSessionHash || ''] : []),
		...(session && columns.revocations ? [session.hash, Date.now()] : [])];
	return { guard, values };
}

const cliTokenService = {
	CLI_TOKEN_SCOPES,
	CLI_TOKEN_DEFAULT_SCOPES,
	MAX_CLI_TOKENS,
	isReady: tableReady,

	parseScopes,

	async list(c, userId) {
		if (!await tableReady(c)) {
			return { upgradeRequired: true, limit: MAX_CLI_TOKENS, tokens: [] };
		}
		const rows = await c.env.db.prepare(`SELECT token_id AS id, name, scopes,
				created_at AS createdAt, last_used_at AS lastUsedAt, expires_at AS expiresAt
			FROM cli_token WHERE user_id = ? ORDER BY created_at DESC, token_id ASC`)
			.bind(Number(userId)).all();
		return {
			upgradeRequired: false,
			limit: MAX_CLI_TOKENS,
			tokens: (rows.results || []).map(serializeToken),
		};
	},

	async create(c, userId, input) {
		const params = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
		const name = normalizeName(params.name);
		const scopes = normalizeScopes(params.scopes);
		const expiresAt = normalizeExpiresAt(params.expiresAt);
		if (!await tableReady(c)) throw new BizError(t('cliTokenUpgradeRequired'), 503);
		const { guard, values } = await buildIdentityGuard(c, userId);
		const material = await generateToken();
		const createdAt = Date.now();
		const result = await c.env.db.prepare(`INSERT INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at, last_used_at, expires_at)
			SELECT ?, ?, ?, ?, ?, ?, NULL, ?
			WHERE (SELECT COUNT(*) FROM cli_token WHERE user_id = ?) < ?
			  AND EXISTS (SELECT 1 FROM user WHERE ${guard})`)
			.bind(material.id, Number(userId), name, material.hash, JSON.stringify(scopes), createdAt, expiresAt,
				Number(userId), MAX_CLI_TOKENS, ...values).run();
		if (Number(result.meta?.changes || 0) !== 1) {
			const countRow = await c.env.db.prepare('SELECT COUNT(*) AS total FROM cli_token WHERE user_id = ?')
				.bind(Number(userId)).first();
			if (Number(countRow?.total || 0) >= MAX_CLI_TOKENS) {
				throw new BizError(t('cliTokenLimitReached', { limit: MAX_CLI_TOKENS }), 409);
			}
			throw new BizError(t('authExpired'), 401);
		}
		return {
			token: material.token,
			item: serializeToken({
				id: material.id,
				name,
				scopes: JSON.stringify(scopes),
				createdAt,
				lastUsedAt: null,
				expiresAt,
			}),
		};
	},

	async rotate(c, userId) {
		const { guard, values } = await buildIdentityGuard(c, userId);
		const ready = await tableReady(c);
		const material = await generateToken();
		if (!ready) {
			const updated = await c.env.db.prepare(`UPDATE user SET cli_token = ? WHERE ${guard}`)
				.bind(material.hash, ...values).run();
			if (Number(updated.meta?.changes || 0) !== 1) throw new BizError(t('authExpired'), 401);
			return material.token;
		}
		const createdAt = Date.now();
		const results = await c.env.db.batch([
			c.env.db.prepare(`DELETE FROM cli_token WHERE user_id = ? AND EXISTS (SELECT 1 FROM user WHERE ${guard})`)
				.bind(Number(userId), ...values),
			c.env.db.prepare(`INSERT INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at, last_used_at, expires_at)
				SELECT ?, ?, '', ?, ?, ?, NULL, NULL WHERE EXISTS (SELECT 1 FROM user WHERE ${guard})`)
				.bind(material.id, Number(userId), material.hash, JSON.stringify(CLI_TOKEN_SCOPES), createdAt, ...values),
			c.env.db.prepare(`UPDATE user SET cli_token = '' WHERE ${guard}`).bind(...values),
		]);
		if (Number(results[1]?.meta?.changes || 0) !== 1) throw new BizError(t('authExpired'), 401);
		return material.token;
	},

	async revoke(c, userId, tokenId) {
		if (!await tableReady(c)) throw new BizError(t('cliTokenUpgradeRequired'), 503);
		const id = typeof tokenId === 'string' ? tokenId.trim() : '';
		if (!id) throw new BizError('Invalid CLI token.', 400);
		const result = await c.env.db.prepare('DELETE FROM cli_token WHERE user_id = ? AND token_id = ?')
			.bind(Number(userId), id).run();
		if (Number(result.meta?.changes || 0) !== 1) throw new BizError('CLI token not found', 404);
	},

	async revokeAllStatements(c, userIds) {
		const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).map(Number).filter(Number.isSafeInteger))];
		if (ids.length === 0 || !await tableReady(c)) return [];
		const placeholders = ids.map(() => '?').join(',');
		return [c.env.db.prepare(`DELETE FROM cli_token WHERE user_id IN (${placeholders})`).bind(...ids)];
	},

	async revokeAll(c, userId) {
		const statements = await this.revokeAllStatements(c, [userId]);
		await c.env.db.batch([
			...statements,
			c.env.db.prepare("UPDATE user SET cli_token = '' WHERE user_id = ? AND cli_token <> ''").bind(Number(userId)),
		]);
	},

	async hasAnyToken(c, userId) {
		if (await tableReady(c)) {
			const row = await c.env.db.prepare('SELECT 1 AS found FROM cli_token WHERE user_id = ? LIMIT 1')
				.bind(Number(userId)).first();
			return !!row;
		}
		const row = await c.env.db.prepare("SELECT 1 AS found FROM user WHERE user_id = ? AND cli_token <> '' LIMIT 1")
			.bind(Number(userId)).first();
		return !!row;
	},

	async verify(c, token) {
		if (!token) return null;
		const tokenHash = 'sha256$' + await cryptoUtils.hashSecret(token);
		if (!await tableReady(c)) {
			const userRow = await orm(c).select().from(user)
				.where(and(
					eq(user.cliToken, tokenHash),
					eq(user.isDel, isDel.NORMAL),
					eq(user.status, userConst.status.NORMAL),
				)).get();
			if (!userRow) return null;
			return {
				user: userRow,
				token: { id: null, name: '', scopes: [...CLI_TOKEN_SCOPES], legacy: true },
			};
		}
		const row = await c.env.db.prepare(`SELECT token_id AS id, user_id AS userId, name, scopes,
				last_used_at AS lastUsedAt, expires_at AS expiresAt
			FROM cli_token WHERE token_hash = ?`).bind(tokenHash).first();
		if (!row) return null;
		const now = Date.now();
		if (row.expiresAt !== null && row.expiresAt !== undefined && Number(row.expiresAt) <= now) return null;
		const userRow = await orm(c).select().from(user)
			.where(and(
				eq(user.userId, row.userId),
				eq(user.isDel, isDel.NORMAL),
				eq(user.status, userConst.status.NORMAL),
			)).get();
		if (!userRow) return null;
		if (row.lastUsedAt === null || row.lastUsedAt === undefined
			|| now - Number(row.lastUsedAt) >= CLI_TOKEN_LAST_USED_THROTTLE_MS) {
			await c.env.db.prepare('UPDATE cli_token SET last_used_at = ? WHERE token_id = ?')
				.bind(now, row.id).run();
		}
		return {
			user: userRow,
			token: { id: row.id, name: row.name || '', scopes: parseScopes(row.scopes), legacy: false },
		};
	},
};

export default cliTokenService;
