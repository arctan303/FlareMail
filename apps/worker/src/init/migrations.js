import {
	BRIDGE_CONFIG_TABLE_SQL,
	CLEAN_SETTING_COLUMNS,
	CLEAN_SETTING_TABLE_SQL,
	EMAIL_SYNC_EVENT_INDEX_SQL,
	EMAIL_SYNC_EVENT_TABLE_SQL,
	EMAIL_SYNC_META_TABLE_SQL,
	ensureMigrationTable,
} from './schema';
import { LATEST_SCHEMA_VERSION, MIN_UPGRADE_SCHEMA_VERSION } from './patch-catalog';
import KvConst from '../const/kv-const';

export const migrations = {
	ensureMigrationTable,

	async hasTable(c, tableName) {
		const row = await c.env.db.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`
		).bind(tableName).first();
		return !!row;
	},

	async hasMigrationMarker(c, version) {
		if (!await this.hasTable(c, 'schema_migrations')) return false;
		const row = await c.env.db.prepare(
			`SELECT version FROM schema_migrations WHERE version = ?`
		).bind(version).first();
		return !!row;
	},

	async getMaxAppliedVersion(c) {
		if (!await this.hasTable(c, 'schema_migrations')) return 0;
		const row = await c.env.db.prepare(
			`SELECT MAX(version) AS maxVersion FROM schema_migrations`
		).first();
		return Number(row?.maxVersion || 0);
	},

	async isV1200BaselineApplied(c) {
		if (!await this.hasMigrationMarker(c, 1200)) return false;
		const [accountCols, emailCols, settingCols] = await Promise.all([
			c.env.db.prepare(`PRAGMA table_info('account')`).all(),
			c.env.db.prepare(`PRAGMA table_info('email')`).all(),
			c.env.db.prepare(`PRAGMA table_info('setting')`).all(),
		]);
		const hasSignature = (accountCols.results || []).some(col => col.name === 'signature');
		const hasRawHeaders = (emailCols.results || []).some(col => col.name === 'raw_headers');
		const hasR2Domain = (settingCols.results || []).some(col => col.name === 'r2_domain');
		const hasOauth = await this.hasTable(c, 'oauth');
		const hasAdminConfirmation = await this.hasTable(c, 'admin_confirmation');
		return hasSignature && hasRawHeaders && !hasR2Domain && !hasOauth && !hasAdminConfirmation;
	},

	async isBaselineApplied(c) {
		if (!await this.isV1200BaselineApplied(c)) return false;
		if (!await this.hasMigrationMarker(c, LATEST_SCHEMA_VERSION)) return false;
		if (!await this.hasTable(c, 'bridge_config')) return false;
		if (!await this.hasTable(c, 'email_sync_event')) return false;
		if (!await this.hasTable(c, 'email_sync_meta')) return false;
		const emailCols = await c.env.db.prepare(`PRAGMA table_info('email')`).all();
		const names = new Set((emailCols.results || []).map(col => col.name));
		return names.has('raw_key') && names.has('raw_size');
	},

	async preflightUpgrade(c) {
		const maxVersion = await this.getMaxAppliedVersion(c);
		if (maxVersion >= LATEST_SCHEMA_VERSION) return { status: 'current', maxVersion };
		if (maxVersion >= 1200 && await this.isV1200BaselineApplied(c)) {
			return { status: 'upgrade-120x-to-latest', maxVersion };
		}
		if (maxVersion < MIN_UPGRADE_SCHEMA_VERSION) {
			throw new Error(
				'请先升级到 v1.1.4 并应用补丁至 332，再升级 v1.2.0。 / Please upgrade to v1.1.4 and apply patches up to 332 before upgrading to v1.2.0.'
			);
		}
		if (!await this.hasTable(c, 'setting')) {
			throw new Error('Existing database is missing the setting table; manual recovery required.');
		}
		const settingCount = await c.env.db.prepare(`SELECT COUNT(*) AS count FROM setting`).first();
		if (Number(settingCount?.count || 0) !== 1) {
			throw new Error('Migration requires exactly one setting row; manual recovery required.');
		}
		return { status: 'upgrade-332-to-1200', maxVersion };
	},

	async upgradeFrom1200To1201(c) {
		const db = c.env.db;
		await db.batch([
			db.prepare(BRIDGE_CONFIG_TABLE_SQL),
			db.prepare(`INSERT OR IGNORE INTO bridge_config(id) VALUES (1)`),
			db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1201)`),
		]);
	},

	async upgradeTo1202(c) {
		const db = c.env.db;
		const emailColsRes = await db.prepare(`PRAGMA table_info('email')`).all();
		const emailCols = new Set((emailColsRes.results || []).map(col => col.name));
		const statements = [
			db.prepare(BRIDGE_CONFIG_TABLE_SQL),
			db.prepare(`INSERT OR IGNORE INTO bridge_config(id) VALUES (1)`),
			db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1201)`),
		];
		if (!emailCols.has('raw_key')) {
			statements.push(db.prepare(`ALTER TABLE email ADD COLUMN raw_key TEXT NOT NULL DEFAULT ''`));
		}
		if (!emailCols.has('raw_size')) {
			statements.push(db.prepare(`ALTER TABLE email ADD COLUMN raw_size INTEGER NOT NULL DEFAULT 0`));
		}
		statements.push(
			db.prepare(EMAIL_SYNC_EVENT_TABLE_SQL),
			db.prepare(EMAIL_SYNC_EVENT_INDEX_SQL),
			db.prepare(EMAIL_SYNC_META_TABLE_SQL),
			db.prepare(`INSERT OR IGNORE INTO email_sync_meta(id, pruned_seq) VALUES (1, 0)`),
			db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1202)`),
		);
		await db.batch(statements);
		if (c?.env?.kv) {
			try { await c.env.kv.delete(KvConst.BRIDGE_CONFIG); } catch {}
		}
	},

	async upgradeFrom332To1200(c) {
		const preflight = await this.preflightUpgrade(c);
		if (preflight.status === 'current' && await this.isBaselineApplied(c)) return;
		if (preflight.status === 'upgrade-120x-to-latest') {
			await this.upgradeTo1202(c);
			return;
		}

		const db = c.env.db;
		const [accountColsRes, emailColsRes, userColsRes, settingColsRes] = await Promise.all([
			db.prepare(`PRAGMA table_info('account')`).all(),
			db.prepare(`PRAGMA table_info('email')`).all(),
			db.prepare(`PRAGMA table_info('user')`).all(),
			db.prepare(`PRAGMA table_info('setting')`).all(),
		]);
		const accountCols = new Set((accountColsRes.results || []).map(col => col.name));
		const emailCols = new Set((emailColsRes.results || []).map(col => col.name));
		const userCols = new Set((userColsRes.results || []).map(col => col.name));
		const settingCols = new Set((settingColsRes.results || []).map(col => col.name));

		const statements = [];

		// 1. Drop retired dead tables
		statements.push(db.prepare(`DROP TABLE IF EXISTS oauth`));
		statements.push(db.prepare(`DROP TABLE IF EXISTS admin_confirmation`));

		// 2. Rebuild setting table cleanly with a single atomic copy
		const cleanCols = CLEAN_SETTING_COLUMNS.filter(col => settingCols.has(col));
		const colList = cleanCols.join(', ');
		const createTempSql = CLEAN_SETTING_TABLE_SQL.replace(
			'CREATE TABLE IF NOT EXISTS setting',
			'CREATE TABLE setting_v1200'
		);
		statements.push(db.prepare(`DROP TABLE IF EXISTS setting_v1200`));
		statements.push(db.prepare(createTempSql));
		statements.push(db.prepare(`INSERT INTO setting_v1200 (${colList}) SELECT ${colList} FROM setting`));
		statements.push(db.prepare(`DROP TABLE setting`));
		statements.push(db.prepare(`ALTER TABLE setting_v1200 RENAME TO setting`));

		// 3. Clear legacy columns on user table if present
		const userResets = [];
		if (userCols.has('reg_key_id')) userResets.push('reg_key_id = 0');
		if (userCols.has('cli_token')) userResets.push("cli_token = ''");
		if (userResets.length > 0) {
			statements.push(db.prepare(`UPDATE user SET ${userResets.join(', ')}`));
		}

		// 4. Add new 1.2.0 columns
		if (!accountCols.has('signature')) {
			statements.push(db.prepare(`ALTER TABLE account ADD COLUMN signature TEXT NOT NULL DEFAULT ''`));
		}
		if (!emailCols.has('raw_headers')) {
			statements.push(db.prepare(`ALTER TABLE email ADD COLUMN raw_headers TEXT NOT NULL DEFAULT ''`));
		}
		if (!emailCols.has('raw_key')) {
			statements.push(db.prepare(`ALTER TABLE email ADD COLUMN raw_key TEXT NOT NULL DEFAULT ''`));
		}
		if (!emailCols.has('raw_size')) {
			statements.push(db.prepare(`ALTER TABLE email ADD COLUMN raw_size INTEGER NOT NULL DEFAULT 0`));
		}

		// 5. Mark schema 1200 baseline applied and apply 1201/1202 patches
		statements.push(db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1200)`));
		statements.push(db.prepare(BRIDGE_CONFIG_TABLE_SQL));
		statements.push(db.prepare(`INSERT OR IGNORE INTO bridge_config(id) VALUES (1)`));
		statements.push(db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1201)`));
		statements.push(db.prepare(EMAIL_SYNC_EVENT_TABLE_SQL));
		statements.push(db.prepare(EMAIL_SYNC_EVENT_INDEX_SQL));
		statements.push(db.prepare(EMAIL_SYNC_META_TABLE_SQL));
		statements.push(db.prepare(`INSERT OR IGNORE INTO email_sync_meta(id, pruned_seq) VALUES (1, 0)`));
		statements.push(db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (1202)`));

		await db.batch(statements);
		if (c?.env?.kv) {
			try { await c.env.kv.delete(KvConst.BRIDGE_CONFIG); } catch {}
		}
	},
};
