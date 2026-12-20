import settingService from '../service/setting-service';
import userService from '../service/user-service';
import { intDB, ensureMigrationTable } from './schema';
import { migrations } from './migrations';
import { SCHEMA_PATCH_CATALOG, LATEST_SCHEMA_VERSION, getPatchMeta } from './patch-catalog';
import BizError from '../error/biz-error';
import setupSessionService from '../service/setup-session-service';
import managedDomainService from '../service/managed-domain-service';
import cryptoUtils from '../utils/crypto-utils';
import verifyUtils from '../utils/verify-utils';
import emailUtils from '../utils/email-utils';

const APPLICATION_TABLES = [
	'bridge_config',
	'cli_token',
	'mail_delivery_config',
	'mail_delivery_event',
	'account',
	'attachments',
	'contact',
	'email',
	'email_sync_event',
	'email_sync_meta',
	'object_delete_queue',
	'mail_provider_config',
	'runtime_config',
	'schema_migrations',
	'send_request',
	'session_revocation',
	'setting',
	'star',
];

const USER_OWNED_TABLES = [
	'cli_token',
	'mail_delivery_event',
	'account',
	'attachments',
	'contact',
	'email',
	'email_sync_event',
	'object_delete_queue',
	'send_request',
	'star',
];

const BOOTSTRAP_SCHEMA_TABLES = [
	'bridge_config',
	'cli_token',
	'mail_delivery_event',
	'mail_delivery_config',
	'account',
	'attachments',
	'contact',
	'email',
	'email_sync_event',
	'email_sync_meta',
	'installation_guard',
	'installation_state',
	'managed_domain',
	'object_delete_queue',
	'session_revocation',
	'mail_provider_config',
	'runtime_config',
	'schema_migrations',
	'send_request',
	'setting',
	'star',
	'user',
];

const dbInit = {
	...migrations,
	intDB,
	ensureMigrationTable,

	async migrate(c) {
		let existingUserTable = await c.env.db.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user'`
		).first();
		const bootstrap = await c.env.db.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'installation_bootstrap'`,
		).first();
		if (bootstrap) {
			const anyUser = existingUserTable
				? await c.env.db.prepare('SELECT 1 AS found FROM user LIMIT 1').first()
				: null;
			if (!anyUser && !await this.hasUserOwnedData(c)) {
				await c.env.db.batch(BOOTSTRAP_SCHEMA_TABLES.map(table => (
					c.env.db.prepare(`DROP TABLE IF EXISTS ${table}`)
				)));
				existingUserTable = null;
			}
		}
		if (existingUserTable) {
			const anyUser = await c.env.db.prepare('SELECT 1 AS found FROM user LIMIT 1').first();
			if (!anyUser && !await this.hasUserOwnedData(c)) {
				existingUserTable = null;
			}
		}

		if (existingUserTable) {
			if (await migrations.isBaselineApplied(c)) {
				await settingService.refresh(c);
				return;
			}
			await migrations.upgradeFrom332To1200(c);
			await settingService.refresh(c);
			return;
		}

		await intDB(c);
		await settingService.refresh(c);
	},

	async setupStatus(c) {
		const userTable = await c.env.db.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user'`
		).first();
		if (!userTable) {
			const residualTable = await this.findApplicationTable(c);
			const bootstrap = await c.env.db.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'installation_bootstrap'`,
			).first();
			const setupSupported = !residualTable || !!bootstrap;
			return {
				setupRequired: true,
				upgradeRequired: false,
				upgradeSupported: setupSupported,
			};
		}

		const anyUser = await c.env.db.prepare(
			`SELECT 1 AS found FROM user LIMIT 1`
		).first();
		const schema = await this.inspectExistingSchema(c);

		if (!anyUser) {
			if (schema.current) {
				const installation = await c.env.db.prepare(
					'SELECT status FROM installation_state WHERE id = 1',
				).first();
				if (installation?.status === 'installed') {
					return {
						setupRequired: false,
						upgradeRequired: false,
						upgradeSupported: false,
					};
				}
			}
			const setupSupported = schema.upgradeSupported && !await this.hasUserOwnedData(c);
			return {
				setupRequired: true,
				upgradeRequired: false,
				upgradeSupported: setupSupported,
			};
		}

		return {
			setupRequired: false,
			upgradeRequired: !schema.current,
			upgradeBlocking: !schema.compatible,
			upgradeSupported: schema.upgradeSupported,
		};
	},

	async inspectExistingSchema(c) {
		if (!await this.hasTable(c, 'schema_migrations')) {
			return { current: false, compatible: false, upgradeSupported: false };
		}
		if (await migrations.isBaselineApplied(c)) {
			return { current: true, compatible: true, upgradeSupported: true };
		}
		try {
			const preflight = await migrations.preflightUpgrade(c);
			const compatible = preflight.status === 'upgrade-120x-to-latest';
			return { current: false, compatible, upgradeSupported: true };
		} catch (error) {
			if (this.requiresManualRecovery(error)) {
				return { current: false, compatible: false, upgradeSupported: false };
			}
			throw error;
		}
	},

	requiresManualRecovery(error) {
		const message = String(error?.message || '').toLowerCase();
		return message.includes('请先升级到 v1.1.4')
			|| message.includes('before upgrading to v1.2.0')
			|| message.includes('manual recovery required')
			|| message.includes('exactly one setting row');
	},

	async findApplicationTable(c) {
		const placeholders = APPLICATION_TABLES.map(() => '?').join(', ');
		return c.env.db.prepare(`
			SELECT name
			FROM sqlite_master
			WHERE type = 'table' AND name IN (${placeholders})
			LIMIT 1
		`).bind(...APPLICATION_TABLES).first();
	},

	async hasUserOwnedData(c) {
		const placeholders = USER_OWNED_TABLES.map(() => '?').join(', ');
		const existing = await c.env.db.prepare(`
			SELECT name
			FROM sqlite_master
			WHERE type = 'table' AND name IN (${placeholders})
		`).bind(...USER_OWNED_TABLES).all();
		const tables = (existing.results || []).map(row => row.name);
		if (tables.length === 0) return false;
		const predicates = tables
			.map(table => `EXISTS(SELECT 1 FROM ${table} LIMIT 1)`)
			.join('\nOR ');
		const row = await c.env.db.prepare(`SELECT (${predicates}) AS found`).first();
		return Number(row?.found || 0) === 1;
	},

	async setup(c, params) {
		if (!params || typeof params !== 'object' || Array.isArray(params)
			|| Object.keys(params).length !== 4
			|| !['setupSession', 'email', 'password', 'domains'].every(key => Object.hasOwn(params, key))) {
			throw new BizError('Invalid setup request.');
		}
		await setupSessionService.require(c, params.setupSession);
		const domains = managedDomainService.normalizeInput(params.domains);
		const email = String(params.email || '').trim().toLowerCase();
		if (!verifyUtils.isEmail(email)) throw new BizError('Invalid administrator email.');
		if (!domains.includes(emailUtils.getDomain(email))) {
			throw new BizError('Administrator email must use a managed domain.');
		}
		const passwordError = cryptoUtils.passwordPolicyError(params.password);
		if (passwordError) throw new BizError(passwordError);
		const status = await this.setupStatus(c);
		if (!status.setupRequired) {
			throw new BizError('System setup has already been completed', 409);
		}
		if (!status.upgradeSupported) {
			throw new BizError('This database schema requires manual recovery before setup.', 409);
		}

		await c.env.db.prepare(`
				CREATE TABLE IF NOT EXISTS installation_bootstrap (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					owner TEXT NOT NULL DEFAULT '',
					lease_expires_at INTEGER NOT NULL DEFAULT 0,
					started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
				)
			`).run();
		await c.env.db.prepare('INSERT OR IGNORE INTO installation_bootstrap(id) VALUES (1)').run();
		const owner = crypto.randomUUID();
		const now = Date.now();
		const claim = await c.env.db.prepare(`
			UPDATE installation_bootstrap
			SET owner = ?, lease_expires_at = ?
			WHERE id = 1 AND (owner = '' OR lease_expires_at <= ?)
			RETURNING owner
		`).bind(owner, now + 10 * 60_000, now).first();
		if (claim?.owner !== owner) throw new BizError('Setup is already in progress.', 409);
		try {
			await this.migrate(c);
			await setupSessionService.require(c, params.setupSession);
			const finalStatus = await this.setupStatus(c);
			if (!finalStatus.setupRequired || !finalStatus.upgradeSupported) {
				throw new BizError('System setup is no longer available in the current state.', 409);
			}
			await userService.createInitialAdmin(c, { email, password: params.password, domains });
		} catch (error) {
			await c.env.db.prepare(`
				UPDATE installation_bootstrap SET owner = '', lease_expires_at = 0 WHERE id = 1 AND owner = ?
			`).bind(owner).run().catch(() => {});
			const latest = await this.setupStatus(c);
			if (!latest.setupRequired) throw new BizError('System setup has already been completed', 409);
			throw error;
		}
		await c.env.db.prepare('DROP TABLE IF EXISTS installation_bootstrap').run();
		return { adminEmail: email };
	},

	async setupUpgrade(c) {
		const status = await this.setupStatus(c);
		if (status.setupRequired || !status.upgradeRequired) {
			throw new BizError('Database upgrade is not available in the current state.', 409);
		}
		if (!status.upgradeSupported) {
			throw new BizError(
				'请先升级到 v1.1.4 并应用补丁至 332，再升级 v1.2.0。 / Please upgrade to v1.1.4 and apply patches up to 332 before upgrading to v1.2.0.',
				409,
			);
		}

		await this.migrate(c);

		const completed = await this.setupStatus(c);
		if (completed.upgradeRequired) {
			throw new Error('Database upgrade did not produce a current schema');
		}
		return { upgraded: true };
	},

	async upgrade(c) {
		await this.migrate(c);
		return { upgraded: true };
	},

	async getSchemaInfo(c) {
		const hasMigrationTable = await this.hasTable(c, 'schema_migrations');
		let appliedRows = [];
		if (hasMigrationTable) {
			const rows = await c.env.db.prepare(
				'SELECT version, applied_time AS appliedTime FROM schema_migrations ORDER BY version DESC'
			).all();
			appliedRows = rows.results || [];
		}

		const appliedSet = new Set(appliedRows.map(r => Number(r.version)));
		const maxAppliedVersion = appliedRows.length > 0
			? Math.max(...appliedRows.map(r => Number(r.version)))
			: null;

		const currentMeta = maxAppliedVersion ? getPatchMeta(maxAppliedVersion) : null;
		const latestMeta = getPatchMeta(LATEST_SCHEMA_VERSION);

		const status = await this.setupStatus(c);

		const history = appliedRows.map(row => {
			const meta = getPatchMeta(row.version);
			return {
				version: Number(row.version),
				label: meta.label,
				descKey: meta.descKey,
				appliedTime: row.appliedTime,
			};
		});

		const pendingPatches = SCHEMA_PATCH_CATALOG
			.filter(p => !appliedSet.has(p.version))
			.map(p => ({
				version: p.version,
				label: p.label,
				descKey: p.descKey,
			}));

		return {
			currentVersion: currentMeta ? {
				id: currentMeta.version,
				label: currentMeta.label,
			} : null,
			latestVersion: {
				id: latestMeta.version,
				label: latestMeta.label,
			},
			upgradeRequired: status.upgradeRequired,
			upgradeBlocking: status.upgradeBlocking,
			upgradeSupported: status.upgradeSupported,
			pendingPatches,
			history,
		};
	}
};

export { dbInit };
