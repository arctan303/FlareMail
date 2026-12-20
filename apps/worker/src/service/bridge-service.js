import BizError from '../error/biz-error';
import cryptoUtils from '../utils/crypto-utils';
import accountService from './account-service';
import cliService from './cli-service';
import emailService from './email-service';
import starService from './star-service';
import mailRecoveryService from './mail-recovery-service';
import managedDomainService from './managed-domain-service';
import emailUtils from '../utils/email-utils';
import { attConst, emailConst, isDel } from '../const/entity-const';
import KvConst from '../const/kv-const';

const MAX_DOMAIN_LENGTH = 253;
const DEFAULT_NOTIFY_PORT = 443;
const NOTIFY_TIMEOUT_MS = 3000;
const HEALTH_TIMEOUT_MS = 5000;
const MAX_BATCH_IDS = 25;
const MAX_SYNC_LIMIT = 1000;
const BRIDGE_CONFIG_CACHE_TTL_SEC = 300;

const FORBIDDEN_DOMAIN_SUFFIXES = [
	'.local',
	'.localhost',
	'.internal',
	'.arpa',
	'.lan',
	'.localdomain',
];

function isIpv4Literal(host) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
	return host.split('.').every(part => Number(part) >= 0 && Number(part) <= 255);
}

export function normalizeBridgeDomain(value, { allowEmpty = false } = {}) {
	if (typeof value !== 'string') throw new BizError('Invalid bridge domain.', 400);
	const domain = value.trim().toLowerCase();
	if (!domain) {
		if (allowEmpty) return '';
		throw new BizError('Bridge domain is required when Bridge is enabled.', 400);
	}
	if (domain.length > MAX_DOMAIN_LENGTH
		|| domain.includes('://')
		|| domain.includes('/')
		|| domain.includes(':')
		|| domain.includes('*')
		|| /\s/.test(domain)
		|| domain.startsWith('.')
		|| domain.endsWith('.')) {
		throw new BizError('Invalid bridge domain. Enter a public hostname without scheme or port.', 400);
	}
	if (domain === 'localhost'
		|| isIpv4Literal(domain)
		|| FORBIDDEN_DOMAIN_SUFFIXES.some(suffix => domain.endsWith(suffix))) {
		throw new BizError('Bridge domain must be a public hostname (localhost, private domains, and IP literals are not allowed).', 400);
	}
	const labels = domain.split('.');
	if (labels.length < 2) {
		throw new BizError('Bridge domain must include a top-level domain.', 400);
	}
	for (const label of labels) {
		if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
			throw new BizError('Invalid bridge domain.', 400);
		}
	}
	const tld = labels[labels.length - 1];
	if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)) {
		throw new BizError('Bridge domain must end with a valid top-level domain.', 400);
	}
	return domain;
}

export function normalizeNotifyPort(value) {
	if (value === undefined || value === null || value === '') return DEFAULT_NOTIFY_PORT;
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new BizError('Invalid notify port. Must be between 1 and 65535.', 400);
	}
	return port;
}

function maskSecret(secret) {
	if (!secret) return '';
	if (secret.length <= 10) return '••••••••';
	return `${secret.slice(0, 6)}••••••${secret.slice(-4)}`;
}

function generateBridgeSecret() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return 'br_' + cryptoUtils.toBase64Url(bytes);
}

async function timingSafeStringEqual(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
	const [hashA, hashB] = await Promise.all([
		cryptoUtils.hashSecret(a),
		cryptoUtils.hashSecret(b),
	]);
	if (hashA.length !== hashB.length) return false;
	let diff = 0;
	for (let i = 0; i < hashA.length; i++) {
		diff |= hashA.charCodeAt(i) ^ hashB.charCodeAt(i);
	}
	return diff === 0;
}

function buildBridgeUrl(domain, notifyPort, path) {
	const portPart = notifyPort && Number(notifyPort) !== 443 ? `:${Number(notifyPort)}` : '';
	return `https://${domain}${portPart}${path}`;
}

async function hasBridgeTable(c) {
	const row = await c.env.db.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bridge_config'"
	).first();
	return !!row;
}

async function hasSyncEventTable(c) {
	const row = await c.env.db.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_sync_event'"
	).first();
	return !!row;
}

async function hasRawEmailColumns(c) {
	const cols = await c.env.db.prepare(`PRAGMA table_info('email')`).all();
	const names = new Set((cols.results || []).map(col => col.name));
	return names.has('raw_key') && names.has('raw_size');
}

async function invalidateConfigCache(c) {
	if (!c?.env?.kv) return;
	try {
		await c.env.kv.delete(KvConst.BRIDGE_CONFIG);
	} catch {}
}

async function readRawConfig(c, { bypassCache = false } = {}) {
	if (!bypassCache && c?.env?.kv) {
		try {
			const cached = await c.env.kv.get(KvConst.BRIDGE_CONFIG, { type: 'json' });
			if (cached && typeof cached === 'object') {
				return cached.missing ? null : (cached.config || null);
			}
		} catch {}
	}
	if (!await hasBridgeTable(c)) {
		if (c?.env?.kv) {
			try {
				await c.env.kv.put(KvConst.BRIDGE_CONFIG, JSON.stringify({ missing: true }), { expirationTtl: BRIDGE_CONFIG_CACHE_TTL_SEC });
			} catch {}
		}
		return null;
	}
	const row = await c.env.db.prepare(`
		SELECT enabled, domain, secret, notify_port AS notifyPort, revision, update_time AS updateTime
		FROM bridge_config
		WHERE id = 1
	`).first();
	if (!row) return null;
	const config = {
		enabled: Number(row.enabled) === 1,
		domain: String(row.domain || ''),
		secret: String(row.secret || ''),
		notifyPort: Number(row.notifyPort) || DEFAULT_NOTIFY_PORT,
		revision: Number(row.revision) || 0,
		updateTime: row.updateTime || '',
	};
	if (c?.env?.kv) {
		try {
			await c.env.kv.put(KvConst.BRIDGE_CONFIG, JSON.stringify({ missing: false, config }), { expirationTtl: BRIDGE_CONFIG_CACHE_TTL_SEC });
		} catch {}
	}
	return config;
}

function serializeAdminConfig(raw, { includeSecret = false } = {}) {
	if (!raw) {
		return {
			enabled: false,
			domain: '',
			notifyPort: DEFAULT_NOTIFY_PORT,
			hasSecret: false,
			secretMasked: '',
			revision: 0,
			upgradeRequired: true,
		};
	}
	const out = {
		enabled: raw.enabled,
		domain: raw.domain,
		notifyPort: raw.notifyPort,
		hasSecret: Boolean(raw.secret),
		secretMasked: maskSecret(raw.secret),
		revision: raw.revision,
		upgradeRequired: false,
	};
	if (includeSecret && raw.secret) {
		out.secret = raw.secret;
	}
	return out;
}

function positiveId(value, name = 'ID') {
	const id = Number(value);
	if (!Number.isSafeInteger(id) || id <= 0) throw new BizError(`Invalid ${name}.`, 400);
	return id;
}

function parseMessageIds(value) {
	return String(value || '').match(/<[^<>\r\n\s]+>/g) || [];
}

const bridgeService = {
	async getConfig(c) {
		const raw = await readRawConfig(c, { bypassCache: true });
		return serializeAdminConfig(raw);
	},

	async updateConfig(c, body = {}) {
		if (!await hasBridgeTable(c)) {
			throw new BizError('Database upgrade 1201 is required before configuring IMAP / SMTP Bridge.', 503);
		}
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			throw new BizError('Invalid bridge configuration payload.', 400);
		}
		const current = await readRawConfig(c, { bypassCache: true });
		const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(current?.enabled);
		const domain = body.domain !== undefined
			? normalizeBridgeDomain(body.domain, { allowEmpty: !enabled })
			: normalizeBridgeDomain(current?.domain || '', { allowEmpty: !enabled });
		const notifyPort = body.notifyPort !== undefined
			? normalizeNotifyPort(body.notifyPort)
			: (current?.notifyPort || DEFAULT_NOTIFY_PORT);

		let secret = current?.secret || '';
		let secretGenerated = false;
		if (enabled && !secret) {
			secret = generateBridgeSecret();
			secretGenerated = true;
		}

		await c.env.db.prepare(`
			INSERT INTO bridge_config (id, enabled, domain, secret, notify_port, revision, update_time)
			VALUES (1, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
			ON CONFLICT(id) DO UPDATE SET
				enabled = excluded.enabled,
				domain = excluded.domain,
				secret = excluded.secret,
				notify_port = excluded.notify_port,
				revision = bridge_config.revision + 1,
				update_time = CURRENT_TIMESTAMP
		`).bind(enabled ? 1 : 0, domain, secret, notifyPort).run();

		await invalidateConfigCache(c);
		const updated = await readRawConfig(c, { bypassCache: true });
		return serializeAdminConfig(updated, { includeSecret: secretGenerated });
	},

	async rotateSecret(c) {
		if (!await hasBridgeTable(c)) {
			throw new BizError('Database upgrade 1201 is required before configuring IMAP / SMTP Bridge.', 503);
		}
		const current = await readRawConfig(c, { bypassCache: true });
		const secret = generateBridgeSecret();
		await c.env.db.prepare(`
			INSERT INTO bridge_config (id, enabled, domain, secret, notify_port, revision, update_time)
			VALUES (1, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
			ON CONFLICT(id) DO UPDATE SET
				secret = excluded.secret,
				revision = bridge_config.revision + 1,
				update_time = CURRENT_TIMESTAMP
		`).bind(
			current?.enabled ? 1 : 0,
			current?.domain || '',
			secret,
			current?.notifyPort || DEFAULT_NOTIFY_PORT
		).run();

		await invalidateConfigCache(c);
		const updated = await readRawConfig(c, { bypassCache: true });
		return serializeAdminConfig(updated, { includeSecret: true });
	},

	async revealSecret(c) {
		const raw = await readRawConfig(c, { bypassCache: true });
		if (!raw) {
			throw new BizError('Database upgrade 1201 is required before configuring IMAP / SMTP Bridge.', 503);
		}
		if (!raw.secret) {
			throw new BizError('Bridge secret has not been generated yet.', 404);
		}
		return { secret: raw.secret };
	},

	async testConnection(c) {
		const raw = await readRawConfig(c, { bypassCache: true });
		if (!raw) {
			throw new BizError('Database upgrade 1201 is required before testing Bridge.', 503);
		}
		if (!raw.domain) {
			throw new BizError('Save a valid Bridge domain before testing the connection.', 400);
		}
		const domain = normalizeBridgeDomain(raw.domain);
		const notifyPort = normalizeNotifyPort(raw.notifyPort);
		if (!raw.secret) {
			throw new BizError('Bridge secret is not configured yet. Enable Bridge or rotate secret first.', 400);
		}

		const url = buildBridgeUrl(domain, notifyPort, '/health');
		const startedAt = Date.now();
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
		try {
			const response = await fetch(url, {
				method: 'GET',
				redirect: 'manual',
				headers: {
					'X-Bridge-Secret': raw.secret,
					'Accept': 'application/json',
				},
				signal: controller.signal,
			});
			const latencyMs = Date.now() - startedAt;
			if (response.status >= 300 && response.status < 400) {
				return {
					ok: false,
					status: response.status,
					latencyMs,
					error: `Bridge health endpoint returned unexpected HTTP redirect (${response.status}). Redirects are not followed for security.`,
				};
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch {
				payload = null;
			}
			if (response.status === 401 || response.status === 403) {
				return {
					ok: false,
					status: response.status,
					latencyMs,
					error: 'Bridge rejected X-Bridge-Secret. Verify the token matches your deployment command.',
				};
			}
			if (!response.ok) {
				return {
					ok: false,
					status: response.status,
					latencyMs,
					error: `Bridge health endpoint returned HTTP ${response.status}.`,
				};
			}
			return {
				ok: true,
				status: response.status,
				latencyMs,
				version: typeof payload?.version === 'string' ? payload.version : '',
			};
		} catch (error) {
			const latencyMs = Date.now() - startedAt;
			const isAbort = error?.name === 'AbortError';
			return {
				ok: false,
				status: 0,
				latencyMs,
				error: isAbort
					? `Connection timed out after ${HEALTH_TIMEOUT_MS}ms. Check DNS (grey cloud), firewall port ${notifyPort}, and TLS certificate.`
					: `Unable to reach ${url}: ${error?.message || 'network or TLS error'}.`,
			};
		} finally {
			clearTimeout(timer);
		}
	},

	async verifyBridgeSecret(c, providedSecret) {
		const raw = await readRawConfig(c);
		if (!raw || !raw.enabled || !raw.secret) {
			return { ok: false, reason: 'disabled' };
		}
		const matched = await timingSafeStringEqual(String(providedSecret || ''), raw.secret);
		return matched ? { ok: true, config: raw } : { ok: false, reason: 'invalid_secret' };
	},

	notify(c, { userId, emailId = 0, event = 'new_mail' } = {}) {
		if (!userId || !c?.env?.db) return;
		const task = (async () => {
			try {
				const raw = await readRawConfig(c);
				if (!raw || !raw.enabled || !raw.domain || !raw.secret) return;
				const url = buildBridgeUrl(raw.domain, raw.notifyPort, '/notify');
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);
				try {
					await fetch(url, {
						method: 'POST',
						redirect: 'manual',
						headers: {
							'Content-Type': 'application/json',
							'X-Bridge-Secret': raw.secret,
						},
						body: JSON.stringify({
							userId: Number(userId),
							emailId: Number(emailId) || 0,
							event: String(event || 'new_mail'),
							timestamp: Date.now(),
						}),
						signal: controller.signal,
					});
				} finally {
					clearTimeout(timer);
				}
			} catch (error) {
				console.warn('Bridge notify failed', error?.message || error?.name || 'unknown error');
			}
		})();

		if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
			c.executionCtx.waitUntil(task);
		}
		return task;
	},

	async recordChange(c, userId, emailIds, action = 'upsert', event = 'state_change') {
		const uid = Number(userId);
		if (!Number.isSafeInteger(uid) || uid <= 0 || !c?.env?.db) return;
		const rawList = Array.isArray(emailIds) ? emailIds : [emailIds];
		const ids = [...new Set(rawList.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
		if (ids.length === 0) return;
		const normalizedAction = action === 'delete' ? 'delete' : 'upsert';
		try {
			if (await hasSyncEventTable(c)) {
				const statements = [];
				for (let i = 0; i < ids.length; i += 30) {
					const chunk = ids.slice(i, i + 30);
					const placeholders = chunk.map(() => '(?, ?, ?)').join(', ');
					statements.push(
						c.env.db.prepare(`INSERT INTO email_sync_event (user_id, email_id, action) VALUES ${placeholders}`)
							.bind(...chunk.flatMap(id => [uid, id, normalizedAction]))
					);
				}
				if (statements.length > 0) {
					await c.env.db.batch(statements);
				}
			}
		} catch (error) {
			console.warn('Bridge recordChange failed', error?.message || error?.name || 'unknown error');
		}
		this.notify(c, { userId: uid, emailId: ids[0], event });
	},

	async pruneSyncEvents(c) {
		if (!c?.env?.db) return;
		try {
			if (!await hasSyncEventTable(c)) return;
			const row = await c.env.db.prepare(
				`SELECT COALESCE(MAX(seq), 0) AS maxPruned FROM email_sync_event WHERE create_time <= datetime('now', '-30 days')`
			).first();
			const maxPruned = Number(row?.maxPruned || 0);
			if (maxPruned <= 0) return;
			const hasMeta = await c.env.db.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_sync_meta'`
			).first();
			const statements = [];
			if (hasMeta) {
				statements.push(
					c.env.db.prepare(`
						INSERT INTO email_sync_meta (id, pruned_seq) VALUES (1, ?)
						ON CONFLICT(id) DO UPDATE SET pruned_seq = MAX(email_sync_meta.pruned_seq, excluded.pruned_seq)
					`).bind(maxPruned)
				);
			}
			statements.push(
				c.env.db.prepare(`DELETE FROM email_sync_event WHERE seq <= ?`).bind(maxPruned)
			);
			await c.env.db.batch(statements);
		} catch (error) {
			console.warn('Bridge pruneSyncEvents failed', error?.message || error?.name || 'unknown error');
		}
	},

	async syncStates(c, userId, query = {}) {
		const afterId = query.afterId === undefined || query.afterId === '' ? 0 : Number(query.afterId);
		if (!Number.isSafeInteger(afterId) || afterId < 0) throw new BizError('Invalid afterId.', 400);
		const sinceSeq = query.sinceSeq === undefined || query.sinceSeq === '' ? 0 : Number(query.sinceSeq);
		if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) throw new BizError('Invalid sinceSeq.', 400);
		const limit = query.limit === undefined || query.limit === '' ? 500 : Number(query.limit);
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SYNC_LIMIT) {
			throw new BizError(`Invalid limit. Must be between 1 and ${MAX_SYNC_LIMIT}.`, 400);
		}
		const accountId = query.accountId === undefined || query.accountId === '' ? null : positiveId(query.accountId, 'accountId');
		if (accountId !== null) {
			const owned = await accountService.selectOwnedById(c, accountId, userId);
			if (!owned) throw new BizError('Email account not found.', 404);
		}

		const [syncEventsReady, rawColsReady] = await Promise.all([
			hasSyncEventTable(c),
			hasRawEmailColumns(c),
		]);
		const rawSelect = rawColsReady
			? ', e.raw_key AS rawKey, e.raw_size AS rawSize'
			: ", '' AS rawKey, 0 AS rawSize";

		const mapStateRow = row => ({
			id: Number(row.id),
			accountId: Number(row.accountId),
			type: Number(row.type),
			isDel: Number(row.isDel) === isDel.DELETE,
			unread: Number(row.unread) === emailConst.unread.UNREAD,
			starred: Number(row.starred) === 1,
			deletedAt: row.deletedAt || null,
			createTime: row.createTime || '',
			hasRaw: Boolean(row.rawKey),
			rawSize: Number(row.rawSize) || 0,
		});

		let latestSeq = 0;
		let prunedSeq = 0;
		if (syncEventsReady) {
			const [seqRow, metaTable] = await Promise.all([
				c.env.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM email_sync_event WHERE user_id = ?`).bind(userId).first(),
				c.env.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_sync_meta'`).first(),
			]);
			latestSeq = Number(seqRow?.maxSeq || 0);
			if (metaTable) {
				const metaRow = await c.env.db.prepare(`SELECT pruned_seq AS prunedSeq FROM email_sync_meta WHERE id = 1`).first();
				prunedSeq = Number(metaRow?.prunedSeq || 0);
			}
		}

		let accountClause = '';
		if (accountId !== null) {
			accountClause = ' AND e.account_id = ?';
		}

		// Incremental delta sync when sinceSeq > 0, email_sync_event is available,
		// and sinceSeq is strictly newer than any pruned history watermark.
		if (sinceSeq > 0 && syncEventsReady && sinceSeq > prunedSeq) {
			if (latestSeq === 0 || sinceSeq >= latestSeq) {
				return {
					mode: 'delta',
					states: [],
					deletedIds: [],
					hasMore: false,
					nextAfterId: 0,
					syncSeq: Math.max(sinceSeq, latestSeq),
				};
			}

			const evRes = await c.env.db.prepare(`
				SELECT seq, email_id AS emailId, action
				FROM email_sync_event
				WHERE user_id = ? AND seq > ?
				ORDER BY seq ASC
				LIMIT ?
			`).bind(userId, sinceSeq, limit + 1).all();

			const evRows = evRes.results || [];
			const hasMore = evRows.length > limit;
			const evSlice = hasMore ? evRows.slice(0, limit) : evRows;
			const nextSyncSeq = evSlice.length > 0 ? Number(evSlice[evSlice.length - 1].seq) : sinceSeq;

			// Collapse multiple events for the same email_id (latest action wins)
			const latestByEmail = new Map();
			for (const ev of evSlice) {
				latestByEmail.set(Number(ev.emailId), String(ev.action || 'upsert'));
			}

			const upsertIds = [];
			const deletedSet = new Set();
			for (const [eid, act] of latestByEmail.entries()) {
				if (act === 'delete') {
					deletedSet.add(eid);
				} else {
					upsertIds.push(eid);
				}
			}

			const states = [];
			const foundUpsertSet = new Set();
			for (let i = 0; i < upsertIds.length; i += 80) {
				const chunk = upsertIds.slice(i, i + 80);
				const placeholders = chunk.map(() => '?').join(', ');
				// Query without accountId filter first so we can distinguish "belongs to another
				// alias of the same user" from "deleted/expired".
				const res = await c.env.db.prepare(`
					SELECT e.email_id AS id,
					       e.account_id AS accountId,
					       e.type AS type,
					       e.is_del AS isDel,
					       e.unread AS unread,
					       e.deleted_at AS deletedAt,
					       e.create_time AS createTime
					       ${rawSelect},
					       EXISTS (
					           SELECT 1 FROM star s WHERE s.user_id = e.user_id AND s.email_id = e.email_id
					       ) AS starred
					FROM email e
					WHERE e.user_id = ?
					  AND e.email_id IN (${placeholders})
					  AND e.status <> ?
					  AND (
					      e.is_del = 0
					      OR (e.is_del = 1 AND e.deleted_at IS NOT NULL AND e.deleted_at > datetime('now', '-30 days'))
					  )
					ORDER BY e.email_id ASC
				`).bind(userId, ...chunk, emailConst.status.SAVING).all();
				for (const row of (res.results || [])) {
					const mapped = mapStateRow(row);
					foundUpsertSet.add(mapped.id);
					if (accountId === null || mapped.accountId === accountId) {
						states.push(mapped);
					}
				}
			}

			for (const eid of upsertIds) {
				if (!foundUpsertSet.has(eid)) {
					deletedSet.add(eid);
				}
			}

			return {
				mode: 'delta',
				states,
				deletedIds: [...deletedSet],
				hasMore,
				nextAfterId: 0,
				syncSeq: nextSyncSeq,
			};
		}

		const result = await c.env.db.prepare(`
			SELECT e.email_id AS id,
			       e.account_id AS accountId,
			       e.type AS type,
			       e.is_del AS isDel,
			       e.unread AS unread,
			       e.deleted_at AS deletedAt,
			       e.create_time AS createTime
			       ${rawSelect},
			       EXISTS (
			           SELECT 1 FROM star s WHERE s.user_id = e.user_id AND s.email_id = e.email_id
			       ) AS starred
			FROM email e
			WHERE e.user_id = ?
			  AND e.email_id > ?
			  AND e.status <> ?
			  AND (
			      e.is_del = 0
			      OR (e.is_del = 1 AND e.deleted_at IS NOT NULL AND e.deleted_at > datetime('now', '-30 days'))
			  )
			  ${accountClause}
			ORDER BY e.email_id ASC
			LIMIT ?
		`).bind(userId, afterId, emailConst.status.SAVING, ...(accountId !== null ? [accountId] : []), limit + 1).all();

		const rows = result.results || [];
		const hasMore = rows.length > limit;
		const slice = hasMore ? rows.slice(0, limit) : rows;
		const states = slice.map(mapStateRow);
		const nextAfterId = states.length > 0 ? states[states.length - 1].id : afterId;
		return {
			mode: 'full',
			states,
			deletedIds: [],
			hasMore,
			nextAfterId,
			syncSeq: latestSeq,
		};
	},

	async getRawEmail(c, userId, emailId) {
		const id = positiveId(emailId, 'emailId');
		if (!c?.env?.r2) {
			throw new BizError('Raw message storage is not enabled.', 404);
		}
		if (!await hasRawEmailColumns(c)) {
			throw new BizError('Raw message not available.', 404);
		}
		const row = await c.env.db.prepare(`
			SELECT raw_key AS rawKey, raw_size AS rawSize
			FROM email
			WHERE user_id = ?
			  AND email_id = ?
			  AND status <> ?
			  AND (
			      is_del = 0
			      OR (is_del = 1 AND deleted_at IS NOT NULL AND deleted_at > datetime('now', '-30 days'))
			  )
			LIMIT 1
		`).bind(userId, id, emailConst.status.SAVING).first();
		if (!row || !row.rawKey) {
			throw new BizError('Raw message not available.', 404);
		}
		const obj = await c.env.r2.get(row.rawKey);
		if (!obj) {
			throw new BizError('Raw message not available.', 404);
		}
		return {
			emailId: id,
			body: obj.body,
			size: Number(obj.size || row.rawSize || 0),
		};
	},

	async getMessagesBatch(c, userId, body = {}) {
		const rawIds = body?.ids;
		if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BATCH_IDS) {
			throw new BizError(`Provide between 1 and ${MAX_BATCH_IDS} message IDs.`, 400);
		}
		const ids = [...new Set(rawIds.map(id => positiveId(id, 'emailId')))];
		const placeholders = ids.map(() => '?').join(', ');
		const rawColsReady = await hasRawEmailColumns(c);
		const rawSelect = rawColsReady
			? ', e.raw_key AS rawKey, e.raw_size AS rawSize'
			: ", '' AS rawKey, 0 AS rawSize";

		const [emailsRes, attsRes, starsRes] = await Promise.all([
			c.env.db.prepare(`
				SELECT e.email_id AS id,
				       e.account_id AS accountId,
				       a.email AS mailbox,
				       e.send_email AS sendEmail,
				       e.name AS fromName,
				       e.to_email AS toEmail,
				       e.to_name AS toName,
				       e.recipient AS recipient,
				       e.cc AS cc,
				       e.bcc AS bcc,
				       e.reply_to AS replyTo,
				       e.subject AS subject,
				       e.text AS text,
				       e.content AS html,
				       e.in_reply_to AS inReplyTo,
				       e.relation AS relation,
				       e.message_id AS messageId,
				       e.raw_headers AS rawHeaders,
				       e.type AS type,
				       e.status AS status,
				       e.unread AS unread,
				       e.is_del AS isDel,
				       e.deleted_at AS deletedAt,
				       e.create_time AS createTime
				       ${rawSelect}
				FROM email e
				LEFT JOIN account a ON a.account_id = e.account_id AND a.user_id = e.user_id
				WHERE e.user_id = ?
				  AND e.email_id IN (${placeholders})
				  AND e.status <> ?
				  AND (
				      e.is_del = 0
				      OR (e.is_del = 1 AND e.deleted_at IS NOT NULL AND e.deleted_at > datetime('now', '-30 days'))
				  )
				ORDER BY e.email_id ASC
			`).bind(userId, ...ids, emailConst.status.SAVING).all(),
			c.env.db.prepare(`
				SELECT att_id AS attId,
				       email_id AS emailId,
				       key,
				       filename,
				       mime_type AS mimeType,
				       size,
				       type,
				       disposition,
				       content_id AS contentId
				FROM attachments
				WHERE user_id = ?
				  AND email_id IN (${placeholders})
				  AND status = ?
				  AND type IN (?, ?)
				ORDER BY att_id ASC
			`).bind(userId, ...ids, attConst.status.NORMAL, attConst.type.ATT, attConst.type.EMBED).all(),
			c.env.db.prepare(`
				SELECT email_id AS emailId
				FROM star
				WHERE user_id = ? AND email_id IN (${placeholders})
			`).bind(userId, ...ids).all(),
		]);

		const starSet = new Set((starsRes.results || []).map(row => Number(row.emailId)));
		const attsByEmail = new Map();
		for (const attRow of (attsRes.results || [])) {
			const eid = Number(attRow.emailId);
			if (!attsByEmail.has(eid)) attsByEmail.set(eid, []);
			attsByEmail.get(eid).push({
				attId: Number(attRow.attId),
				key: attRow.key,
				filename: attRow.filename || 'attachment',
				mimeType: attRow.mimeType || 'application/octet-stream',
				size: Number(attRow.size) || 0,
				type: Number(attRow.type),
				disposition: attRow.disposition || (Number(attRow.type) === attConst.type.EMBED ? 'inline' : 'attachment'),
				contentId: attRow.contentId || '',
			});
		}

		const messages = (emailsRes.results || []).map(row => ({
			id: Number(row.id),
			accountId: Number(row.accountId),
			mailbox: row.mailbox || '',
			sendEmail: row.sendEmail || '',
			fromName: row.fromName || '',
			toEmail: row.toEmail || '',
			toName: row.toName || '',
			recipient: row.recipient || '[]',
			cc: row.cc || '[]',
			bcc: Number(row.type) === emailConst.type.SEND ? (row.bcc || '[]') : '[]',
			replyTo: row.replyTo || '[]',
			subject: row.subject || '',
			text: row.text || '',
			html: row.html || '',
			inReplyTo: row.inReplyTo || '',
			references: row.relation || '',
			messageId: row.messageId || '',
			rawHeaders: row.rawHeaders || '',
			type: Number(row.type),
			status: Number(row.status),
			unread: Number(row.unread) === emailConst.unread.UNREAD,
			starred: starSet.has(Number(row.id)),
			isDel: Number(row.isDel) === isDel.DELETE,
			deletedAt: row.deletedAt || null,
			createTime: row.createTime || '',
			hasRaw: Boolean(row.rawKey),
			rawSize: Number(row.rawSize) || 0,
			attachments: attsByEmail.get(Number(row.id)) || [],
		}));

		return { messages };
	},

	async lookupByMessageId(c, userId, messageId) {
		const target = String(messageId || '').trim();
		if (!target) throw new BizError('messageId is required.', 400);
		const row = await c.env.db.prepare(`
			SELECT e.email_id AS id,
			       e.account_id AS accountId,
			       a.email AS mailbox,
			       e.message_id AS messageId
			FROM email e
			LEFT JOIN account a ON a.account_id = e.account_id AND a.user_id = e.user_id
			WHERE e.user_id = ? AND e.message_id = ? COLLATE NOCASE AND e.status <> ?
			ORDER BY e.email_id DESC
			LIMIT 1
		`).bind(userId, target, emailConst.status.SAVING).first();
		if (!row) return { found: false };
		return {
			found: true,
			id: Number(row.id),
			accountId: Number(row.accountId),
			mailbox: row.mailbox || '',
			messageId: row.messageId || '',
		};
	},

	async updateFlags(c, userId, emailId, body = {}) {
		const id = positiveId(emailId, 'emailId');
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			throw new BizError('Invalid flags payload.', 400);
		}
		if (body.unread !== undefined) {
			if (typeof body.unread !== 'boolean') throw new BizError('unread must be a boolean.', 400);
			await cliService.markEmailRead(c, userId, id, { unread: body.unread });
		}
		if (body.starred !== undefined) {
			if (typeof body.starred !== 'boolean') throw new BizError('starred must be a boolean.', 400);
			if (body.starred) {
				await starService.add(c, { emailId: id }, userId);
			} else {
				await starService.cancel(c, { emailId: id }, userId);
			}
		}
		return { id, updated: true };
	},

	async trashEmail(c, userId, emailId) {
		const id = positiveId(emailId, 'emailId');
		await cliService.deleteEmail(c, userId, id);
		return { id, trashed: true };
	},

	async restoreEmail(c, userId, emailId) {
		const id = positiveId(emailId, 'emailId');
		await mailRecoveryService.restore(c, { emailIds: [id] }, userId);
		return { id, restored: true };
	},

	async purgeEmail(c, userId, emailId) {
		const id = positiveId(emailId, 'emailId');
		await mailRecoveryService.purge(c, { emailIds: [id] }, userId);
		return { id, purged: true };
	},

	async sendEmail(c, userId, params = {}) {
		if (!params || typeof params !== 'object' || Array.isArray(params)) {
			throw new BizError('Invalid send payload.', 400);
		}
		const overview = await cliService.overview(c, userId);
		const accounts = overview.accounts || [];
		const accountsById = new Map(accounts.map(a => [a.id, a]));
		const accountsByEmail = new Map(accounts.map(a => [String(a.email || '').toLowerCase(), a]));

		const primaryEmail = String(overview.email || '').toLowerCase();
		const defaultSend = overview.defaultSendAccountId ? accountsById.get(overview.defaultSendAccountId) : null;
		const requestedFrom = String(params.from || '').trim().toLowerCase();

		let resolvedAccount = null;
		if (params.accountId !== undefined && params.accountId !== null && params.accountId !== '') {
			const accId = positiveId(params.accountId, 'accountId');
			resolvedAccount = accountsById.get(accId) || null;
			if (!resolvedAccount) throw new BizError('Sender account not found.', 403);
		} else if (requestedFrom) {
			resolvedAccount = accountsByEmail.get(requestedFrom) || null;
			if (!resolvedAccount) {
				throw new BizError(`Sender address ${requestedFrom} is not an active alias on this account.`, 403);
			}
		} else {
			resolvedAccount = defaultSend || accounts.find(a => a.domainEnabled) || accounts[0] || null;
		}
		if (!resolvedAccount) throw new BizError('No available sender alias.', 400);

		// Look up replied message if In-Reply-To / References is present.
		let matchedReply = null;
		const candidateMsgIds = [
			...parseMessageIds(params.inReplyTo),
			...parseMessageIds(params.references).reverse(),
		];
		for (const msgId of candidateMsgIds) {
			const found = await this.lookupByMessageId(c, userId, msgId);
			if (found.found) {
				matchedReply = found;
				break;
			}
		}

		// Auto-follow original received alias on reply when the client sent with
		// the default/primary address (unless explicitly disabled, e.g. single-alias login).
		const autoFollow = params.autoFollowReply !== false;
		const isDefaultOrPrimaryFrom = !requestedFrom
			|| requestedFrom === primaryEmail
			|| (defaultSend && requestedFrom === String(defaultSend.email || '').toLowerCase());
		if (autoFollow && matchedReply && isDefaultOrPrimaryFrom) {
			const replyAccount = accountsById.get(matchedReply.accountId);
			if (replyAccount && replyAccount.domainEnabled) {
				resolvedAccount = replyAccount;
			}
		}

		const domainState = await managedDomainService.get(c);
		const enabledDomains = new Set((domainState.entries || [])
			.filter(entry => entry.enabled)
			.map(entry => String(entry.domain || '').toLowerCase()));
		if (!enabledDomains.has(emailUtils.getDomain(resolvedAccount.email).toLowerCase())) {
			throw new BizError('Sender domain is disabled.', 403);
		}

		const sendPayload = {
			accountId: resolvedAccount.id,
			name: params.fromName || resolvedAccount.name || emailUtils.getName(resolvedAccount.email),
			receiveEmail: Array.isArray(params.to) ? params.to : (params.to ? [params.to] : []),
			cc: Array.isArray(params.cc) ? params.cc : [],
			bcc: Array.isArray(params.bcc) ? params.bcc : [],
			subject: params.subject || '',
			text: params.text || '',
			content: params.html || '',
			attachments: Array.isArray(params.attachments) ? params.attachments : [],
			requestId: params.requestId || crypto.randomUUID(),
		};
		if (matchedReply) {
			sendPayload.sendType = 'reply';
			sendPayload.emailId = matchedReply.id;
		}

		const delivery = await emailService.send(c, sendPayload, userId, {
			requirePayloadHash: sendPayload.attachments.length > 0,
		});
		const sent = Array.isArray(delivery) ? delivery[0] : delivery;
		return {
			id: sent.emailId,
			status: sent.status,
			from: resolvedAccount.email,
			accountId: resolvedAccount.id,
			messageId: sent.messageId || '',
			requestId: sent.requestId || sendPayload.requestId,
			warning: sent.deliveryWarning || null,
		};
	},
};

export default bridgeService;
