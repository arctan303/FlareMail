import BizError from '../error/biz-error';

const MAX_ORIGINS = 32;
const MAX_SECRET_LENGTH = 512;
const DEFAULT_TURNSTILE_FAILURE_THRESHOLD = 3;
const MAX_TURNSTILE_FAILURE_THRESHOLD = 20;

function validOrigin(value, { issuer = false } = {}) {
	if (typeof value !== 'string' || !value || value.length > 255 || value.includes('*')) {
		throw new BizError(issuer ? 'Invalid OAuth issuer.' : 'Invalid origin.');
	}
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new BizError(issuer ? 'Invalid OAuth issuer.' : 'Invalid origin.');
	}
	if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
		|| url.pathname !== '/' || url.search || url.hash) {
		throw new BizError(issuer ? 'Invalid OAuth issuer.' : 'Invalid origin.');
	}
	if (issuer && url.protocol !== 'https:' && url.hostname !== '127.0.0.1') {
		throw new BizError('Invalid OAuth issuer.');
	}
	return url.origin;
}

export function normalizeAllowedOrigins(value) {
	if (!Array.isArray(value) || value.length > MAX_ORIGINS) {
		throw new BizError('Invalid allowed origins.');
	}
	const result = value.map(origin => validOrigin(origin));
	if (new Set(result).size !== result.length) throw new BizError('Duplicate allowed origin.');
	return result.sort();
}

// Retained for historical migration 322 validation; live settings no longer
// accept OAuth provider credentials.
export function normalizeIssuer(value) {
	if (value === '') return '';
	return validOrigin(value, { issuer: true });
}

export function normalizeRuntimeSecret(value, field, { allowEmpty = true } = {}) {
	if (value === '' && allowEmpty) return '';
	if (typeof value !== 'string' || !value || value.length > MAX_SECRET_LENGTH || /\s/.test(value)) {
		throw new BizError(`Invalid ${field} secret.`);
	}
	return value;
}

export function normalizeTurnstileSiteKey(value) {
	if (value === '') return '';
	if (typeof value !== 'string' || value.length > 255 || /\s/.test(value)) {
		throw new BizError('Invalid Turnstile site key.');
	}
	return value;
}

// Historical migration 322 reads the legacy row shape, including the dormant
// OAuth provider columns. Keep this exported shape unchanged for migrations.
export function normalizeStoredRuntimeRow(row) {
	if (!row || !Number.isSafeInteger(Number(row.revision)) || Number(row.revision) < 0) {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	let allowedOrigins;
	let turnstileSiteKey;
	let turnstileSecret;
	let oauthIssuer;
	let oauthSecret;
	try {
		allowedOrigins = normalizeAllowedOrigins(JSON.parse(row.allowedOrigins));
		turnstileSiteKey = normalizeTurnstileSiteKey(row.turnstileSiteKey || '');
		turnstileSecret = normalizeRuntimeSecret(row.turnstileSecret || '', 'Turnstile');
		oauthIssuer = normalizeIssuer(row.oauthIssuer || '');
		oauthSecret = normalizeRuntimeSecret(row.oauthSecret || '', 'OAuth');
	} catch {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	if (!!turnstileSiteKey !== !!turnstileSecret || !!oauthIssuer !== !!oauthSecret) {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	return {
		revision: Number(row.revision),
		allowedOrigins,
		turnstile: { siteKey: turnstileSiteKey, secret: turnstileSecret },
		oauth: { issuer: oauthIssuer, secret: oauthSecret },
	};
}

function normalizeLiveRuntimeRow(row) {
	if (!row || !Number.isSafeInteger(Number(row.revision)) || Number(row.revision) < 0) {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	let allowedOrigins;
	let turnstileSiteKey;
	let turnstileSecret;
	let turnstileEnabled;
	let turnstileFailureThreshold;
	try {
		allowedOrigins = normalizeAllowedOrigins(JSON.parse(row.allowedOrigins));
		turnstileSiteKey = normalizeTurnstileSiteKey(row.turnstileSiteKey || '');
		turnstileSecret = normalizeRuntimeSecret(row.turnstileSecret || '', 'Turnstile');
		turnstileEnabled = Number(row.turnstileEnabled);
		turnstileFailureThreshold = Number(row.turnstileFailureThreshold);
	} catch {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	if (!!turnstileSiteKey !== !!turnstileSecret
		|| ![0, 1].includes(turnstileEnabled)
		|| !Number.isInteger(turnstileFailureThreshold)
		|| turnstileFailureThreshold < 1
		|| turnstileFailureThreshold > MAX_TURNSTILE_FAILURE_THRESHOLD
		|| (turnstileEnabled === 1 && !turnstileSiteKey)) {
		throw new BizError('Runtime configuration is invalid.', 500);
	}
	return {
		revision: Number(row.revision),
		allowedOrigins,
		turnstile: {
			enabled: turnstileEnabled === 1,
			siteKey: turnstileSiteKey,
			secret: turnstileSecret,
			failureThreshold: turnstileFailureThreshold,
		},
	};
}

async function read(c) {
	let row;
	try {
		row = await c.env.db.prepare(`
			SELECT revision, allowed_origins AS allowedOrigins,
				turnstile_site_key AS turnstileSiteKey, turnstile_secret AS turnstileSecret,
				turnstile_enabled AS turnstileEnabled,
				turnstile_failure_threshold AS turnstileFailureThreshold
			FROM runtime_config WHERE id = 1
		`).first();
	} catch (error) {
		const message = String(error?.message || '');
		if (/no such table/i.test(message)) {
			throw new BizError('Runtime configuration is unavailable.', 503);
		}
		if (!/no such column/i.test(message)) throw error;
		// A database that has not applied patch 332 yet must still be able to log in
		// with the previous behavior: configured keys were always active at 3 failures.
		try {
			row = await c.env.db.prepare(`
				SELECT revision, allowed_origins AS allowedOrigins,
					turnstile_site_key AS turnstileSiteKey, turnstile_secret AS turnstileSecret
				FROM runtime_config WHERE id = 1
			`).first();
		} catch (legacyError) {
			if (/no such table/i.test(String(legacyError?.message || ''))) {
				throw new BizError('Runtime configuration is unavailable.', 503);
			}
			throw legacyError;
		}
		if (!row) throw new BizError('Runtime configuration is unavailable.', 503);
		const legacyConfigured = Boolean(row.turnstileSiteKey && row.turnstileSecret);
		row = {
			...row,
			turnstileEnabled: legacyConfigured ? 1 : 0,
			turnstileFailureThreshold: DEFAULT_TURNSTILE_FAILURE_THRESHOLD,
		};
	}
	if (!row) throw new BizError('Runtime configuration is unavailable.', 503);
	return normalizeLiveRuntimeRow(row);
}

function publicValue(row) {
	return {
		revision: row.revision,
		allowedOrigins: row.allowedOrigins,
		turnstile: {
			enabled: row.turnstile.enabled,
			siteKey: row.turnstile.siteKey,
			secretConfigured: !!row.turnstile.secret,
			failureThreshold: row.turnstile.failureThreshold,
		},
	};
}

function requireTurnstileSection(section) {
	if (!section || typeof section !== 'object' || Array.isArray(section)) {
		throw new BizError('Invalid Turnstile configuration.');
	}
	const allowed = new Set(['siteKey', 'secretAction', 'secret', 'enabled', 'failureThreshold']);
	if (Object.keys(section).some(key => !allowed.has(key))
		|| !Object.hasOwn(section, 'siteKey')
		|| !['keep', 'replace', 'clear'].includes(section.secretAction)) {
		throw new BizError('Invalid Turnstile configuration.');
	}
	if (Object.hasOwn(section, 'enabled') && typeof section.enabled !== 'boolean') {
		throw new BizError('Invalid Turnstile configuration.');
	}
	if (Object.hasOwn(section, 'failureThreshold')
		&& (!Number.isInteger(section.failureThreshold)
			|| section.failureThreshold < 1
			|| section.failureThreshold > MAX_TURNSTILE_FAILURE_THRESHOLD)) {
		throw new BizError('Invalid Turnstile failure threshold.');
	}
}

function applySecret(section, current, field) {
	if (section.secretAction === 'keep') {
		if (Object.hasOwn(section, 'secret')) throw new BizError(`Invalid ${field} secret action.`);
		return current;
	}
	if (section.secretAction === 'clear') {
		if (Object.hasOwn(section, 'secret') && section.secret !== '') {
			throw new BizError(`Invalid ${field} secret action.`);
		}
		return '';
	}
	return normalizeRuntimeSecret(section.secret, field, { allowEmpty: false });
}

const runtimeConfigService = {
	read,
	async private(c) {
		return read(c);
	},
	async get(c) {
		return publicValue(await read(c));
	},

	async update(c, body) {
		if (!body || typeof body !== 'object' || Array.isArray(body)
			|| !Number.isSafeInteger(body.revision) || body.revision < 0) {
			throw new BizError('Invalid runtime configuration request.');
		}
		const keys = Object.keys(body);
		if (keys.some(key => !['revision', 'allowedOrigins', 'turnstile'].includes(key))
			|| keys.length < 2) {
			throw new BizError('Invalid runtime configuration request.');
		}
		const current = await read(c);
		if (current.revision !== body.revision) {
			throw new BizError('Runtime configuration changed; reload and try again.', 409);
		}
		const next = structuredClone(current);
		if (Object.hasOwn(body, 'allowedOrigins')) {
			next.allowedOrigins = normalizeAllowedOrigins(body.allowedOrigins);
		}
		if (Object.hasOwn(body, 'turnstile')) {
			requireTurnstileSection(body.turnstile);
			next.turnstile.siteKey = normalizeTurnstileSiteKey(body.turnstile.siteKey);
			next.turnstile.secret = applySecret(body.turnstile, current.turnstile.secret, 'Turnstile');
			if (Object.hasOwn(body.turnstile, 'enabled')) next.turnstile.enabled = body.turnstile.enabled;
			if (Object.hasOwn(body.turnstile, 'failureThreshold')) {
				next.turnstile.failureThreshold = body.turnstile.failureThreshold;
			}
			if (!!next.turnstile.siteKey !== !!next.turnstile.secret) {
				throw new BizError('Turnstile site key and secret must be configured together.');
			}
			if (next.turnstile.enabled && !next.turnstile.siteKey) {
				throw new BizError('Turnstile site key and secret must be configured before enabling.');
			}
		}
		let saved;
		try {
			saved = await c.env.db.prepare(`
				UPDATE runtime_config SET allowed_origins = ?,
					turnstile_site_key = ?, turnstile_secret = ?,
					turnstile_enabled = ?, turnstile_failure_threshold = ?,
					revision = revision + 1, update_time = CURRENT_TIMESTAMP
				WHERE id = 1 AND revision = ?
			`).bind(
				JSON.stringify(next.allowedOrigins),
				next.turnstile.siteKey,
				next.turnstile.secret,
				next.turnstile.enabled ? 1 : 0,
				next.turnstile.failureThreshold,
				body.revision,
			).run();
		} catch (error) {
			if (/no such column/i.test(String(error?.message || ''))) {
				throw new BizError('Runtime configuration requires a database upgrade.', 503);
			}
			throw error;
		}
		if (Number(saved.meta?.changes || 0) !== 1) {
			throw new BizError('Runtime configuration changed; reload and try again.', 409);
		}
		return this.get(c);
	},
};

export default runtimeConfigService;
