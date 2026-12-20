import { CAPABILITY_TABLES, CAPABILITY_TRIGGERS } from './capability-schema';
import { CLI_TOKEN_TABLE, CLI_TOKEN_INDEX } from './cli-token-schema';
import { DOMAIN_TRIGGERS } from './domain-schema';
import { SCHEMA_PATCH_CATALOG } from './patch-catalog';
import KvConst from '../const/kv-const';

export const BRIDGE_CONFIG_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS bridge_config (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
		domain TEXT NOT NULL DEFAULT '',
		secret TEXT NOT NULL DEFAULT '',
		notify_port INTEGER NOT NULL DEFAULT 443 CHECK (notify_port BETWEEN 1 AND 65535),
		revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
		update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	)
`;

export const EMAIL_SYNC_EVENT_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS email_sync_event (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL,
		email_id INTEGER NOT NULL,
		action TEXT NOT NULL DEFAULT 'upsert' CHECK (action IN ('upsert', 'delete')),
		create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	)
`;

export const EMAIL_SYNC_EVENT_INDEX_SQL = `
	CREATE INDEX IF NOT EXISTS idx_email_sync_event_user_seq ON email_sync_event(user_id, seq)
`;

export const EMAIL_SYNC_META_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS email_sync_meta (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		pruned_seq INTEGER NOT NULL DEFAULT 0 CHECK (pruned_seq >= 0)
	)
`;

export const CLEAN_SETTING_COLUMNS = [
	'register',
	'receive',
	'title',
	'many_email',
	'add_email',
	'auto_refresh',
	'add_email_verify',
	'register_verify',
	'add_verify_count',
	'send',
	'secret_key',
	'site_key',
	'forward_email',
	'forward_status',
	'resend_tokens',
	'no_recipient',
	'login_domain',
	'black_subject',
	'black_content',
	'black_from',
	'background',
	'login_opacity',
	'google_oauth_enabled',
	'google_client_id',
	'google_client_secret',
	'site_description',
	'site_logo',
	'site_favicon',
	'site_pwa_icons',
	'login_copy',
];

export const CLEAN_SETTING_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS setting (
		register INTEGER DEFAULT 1 NOT NULL,
		receive INTEGER DEFAULT 0 NOT NULL,
		title TEXT DEFAULT 'FlareMail' NOT NULL,
		many_email INTEGER DEFAULT 0 NOT NULL,
		add_email INTEGER DEFAULT 0 NOT NULL,
		auto_refresh INTEGER DEFAULT 0 NOT NULL,
		add_email_verify INTEGER DEFAULT 1 NOT NULL,
		register_verify INTEGER DEFAULT 1 NOT NULL,
		add_verify_count INTEGER DEFAULT 1 NOT NULL,
		send INTEGER DEFAULT 0 NOT NULL,
		secret_key TEXT,
		site_key TEXT,
		forward_email TEXT DEFAULT '' NOT NULL,
		forward_status INTEGER DEFAULT 1 NOT NULL,
		resend_tokens TEXT DEFAULT '{}' NOT NULL,
		no_recipient INTEGER DEFAULT 1 NOT NULL,
		login_domain INTEGER DEFAULT 0 NOT NULL,
		black_subject TEXT DEFAULT '' NOT NULL,
		black_content TEXT DEFAULT '' NOT NULL,
		black_from TEXT DEFAULT '' NOT NULL,
		background TEXT,
		login_opacity REAL DEFAULT 0.9 NOT NULL,
		google_oauth_enabled INTEGER DEFAULT 0 NOT NULL,
		google_client_id TEXT DEFAULT '' NOT NULL,
		google_client_secret TEXT DEFAULT '' NOT NULL,
		site_description TEXT DEFAULT '' NOT NULL,
		site_logo TEXT DEFAULT '' NOT NULL,
		site_favicon TEXT DEFAULT '' NOT NULL,
		site_pwa_icons TEXT DEFAULT '{}' NOT NULL,
		login_copy TEXT DEFAULT '{}' NOT NULL
	)
`;

export const CLEAN_USER_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS user (
		user_id INTEGER PRIMARY KEY AUTOINCREMENT,
		email TEXT NOT NULL,
		type INTEGER DEFAULT 1 NOT NULL,
		password TEXT NOT NULL,
		salt TEXT NOT NULL,
		status INTEGER DEFAULT 0 NOT NULL,
		is_admin INTEGER DEFAULT 0 NOT NULL CHECK (is_admin IN (0, 1)),
		create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
		active_time DATETIME,
		create_ip TEXT,
		active_ip TEXT,
		os TEXT,
		browser TEXT,
		device TEXT,
		sort TEXT DEFAULT '0',
		send_count INTEGER DEFAULT 0 NOT NULL,
		forward_status INTEGER DEFAULT 1 NOT NULL,
		forward_email TEXT DEFAULT '' NOT NULL,
		is_del INTEGER DEFAULT 0 NOT NULL,
		send_limit INTEGER DEFAULT 50 NOT NULL,
		account_limit INTEGER DEFAULT 10 NOT NULL,
		main_forward_status INTEGER DEFAULT 0 NOT NULL,
		google_sub TEXT DEFAULT '',
		google_email TEXT DEFAULT '',
		session_epoch INTEGER NOT NULL DEFAULT 0,
		preserved_session_hash TEXT NOT NULL DEFAULT '',
		unmatched_policy TEXT NOT NULL DEFAULT 'reject'
	)
`;

export const CLEAN_ACCOUNT_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS account (
		account_id INTEGER PRIMARY KEY AUTOINCREMENT,
		email TEXT NOT NULL,
		name TEXT NOT NULL DEFAULT '',
		status INTEGER DEFAULT 0 NOT NULL,
		latest_email_time DATETIME,
		create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
		user_id INTEGER NOT NULL,
		all_receive INTEGER DEFAULT 0 NOT NULL,
		sort INTEGER DEFAULT 0 NOT NULL,
		is_del INTEGER DEFAULT 0 NOT NULL,
		forward_status INTEGER DEFAULT 0 NOT NULL,
		is_default_send INTEGER DEFAULT 0 NOT NULL,
		signature TEXT NOT NULL DEFAULT ''
	)
`;

export const CLEAN_EMAIL_TABLE_SQL = `
	CREATE TABLE IF NOT EXISTS email (
		email_id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
		send_email TEXT,
		name TEXT,
		account_id INTEGER NOT NULL,
		user_id INTEGER NOT NULL,
		subject TEXT,
		code TEXT DEFAULT '' NOT NULL,
		text TEXT,
		content TEXT,
		cc TEXT DEFAULT '[]',
		bcc TEXT DEFAULT '[]',
		recipient TEXT,
		to_email TEXT DEFAULT '' NOT NULL,
		to_name TEXT DEFAULT '' NOT NULL,
		in_reply_to TEXT DEFAULT '',
		relation TEXT DEFAULT '',
		message_id TEXT DEFAULT '',
		type INTEGER DEFAULT 0 NOT NULL,
		status INTEGER DEFAULT 0 NOT NULL,
		resend_email_id TEXT,
		message TEXT,
		unread INTEGER DEFAULT 0 NOT NULL,
		reply_to TEXT NOT NULL DEFAULT '[]',
		deleted_at TEXT,
		trash_revision INTEGER NOT NULL DEFAULT 0 CHECK (trash_revision >= 0),
		delivery_provider TEXT NOT NULL DEFAULT '',
		delivery_recipients TEXT NOT NULL DEFAULT '[]',
		ingress_source TEXT NOT NULL DEFAULT '',
		raw_headers TEXT NOT NULL DEFAULT '',
		raw_key TEXT NOT NULL DEFAULT '',
		raw_size INTEGER NOT NULL DEFAULT 0,
		create_time DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
		is_del INTEGER DEFAULT 0 NOT NULL
	)
`;

export async function ensureMigrationTable(c) {
	await c.env.db.prepare(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		)
	`).run();
}

export async function intDB(c) {
	const db = c.env.db;
	await db.batch([
		db.prepare(`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				version INTEGER PRIMARY KEY,
				applied_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`),
		db.prepare(CLEAN_EMAIL_TABLE_SQL),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS star (
				star_id INTEGER PRIMARY KEY AUTOINCREMENT,
				user_id INTEGER NOT NULL,
				email_id INTEGER NOT NULL,
				create_time DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS attachments (
				att_id INTEGER PRIMARY KEY AUTOINCREMENT,
				user_id INTEGER NOT NULL,
				email_id INTEGER NOT NULL,
				account_id INTEGER NOT NULL,
				key TEXT NOT NULL,
				filename TEXT,
				mime_type TEXT,
				size INTEGER,
				status INTEGER DEFAULT 0 NOT NULL,
				type INTEGER DEFAULT 0 NOT NULL,
				disposition TEXT,
				related TEXT,
				content_id TEXT,
				encoding TEXT,
				create_time DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL
			)
		`),
		db.prepare(CLEAN_USER_TABLE_SQL),
		db.prepare(CLEAN_ACCOUNT_TABLE_SQL),
		db.prepare(CLEAN_SETTING_TABLE_SQL),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS contact (
				contact_id INTEGER PRIMARY KEY AUTOINCREMENT,
				user_id INTEGER NOT NULL,
				name TEXT NOT NULL,
				email TEXT NOT NULL,
				phone TEXT,
				remark TEXT,
				group_name TEXT,
				create_time DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
				update_time DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
				is_del INTEGER DEFAULT 0 NOT NULL
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS send_request (
				user_id INTEGER NOT NULL,
				request_id TEXT NOT NULL,
				email_id INTEGER,
				status TEXT NOT NULL DEFAULT 'pending',
				delivery_status INTEGER,
				warning TEXT NOT NULL DEFAULT '',
				recipient_count INTEGER NOT NULL DEFAULT 0,
				quota_reserved INTEGER NOT NULL DEFAULT 0,
				payload_hash TEXT NOT NULL DEFAULT '',
				send_account_id INTEGER,
				create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
				completed_time DATETIME,
				PRIMARY KEY (user_id, request_id)
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS object_delete_queue (
				key TEXT PRIMARY KEY,
				create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
				claim_time DATETIME
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS managed_domain (
				domain TEXT PRIMARY KEY COLLATE NOCASE,
				enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
				create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS installation_state (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				status TEXT NOT NULL CHECK (status IN ('pending', 'installed')),
				revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
				legacy_domain_imported INTEGER NOT NULL DEFAULT 0 CHECK (legacy_domain_imported IN (0, 1)),
				update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS installation_guard (
				valid INTEGER NOT NULL CHECK (valid = 1)
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS runtime_config (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
				allowed_origins TEXT NOT NULL DEFAULT '[]',
				turnstile_site_key TEXT NOT NULL DEFAULT '',
				turnstile_secret TEXT NOT NULL DEFAULT '',
				turnstile_enabled INTEGER NOT NULL DEFAULT 0 CHECK (turnstile_enabled IN (0, 1)),
				turnstile_failure_threshold INTEGER NOT NULL DEFAULT 3,
				update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS mail_provider_config (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				provider TEXT NOT NULL DEFAULT 'resend' CHECK (provider IN ('resend', 'cloudflare'))
			)
		`),
		db.prepare(BRIDGE_CONFIG_TABLE_SQL),
		db.prepare(EMAIL_SYNC_EVENT_TABLE_SQL),
		db.prepare(EMAIL_SYNC_META_TABLE_SQL),
		db.prepare(`
			CREATE TABLE IF NOT EXISTS session_revocation (
				session_hash TEXT NOT NULL PRIMARY KEY,
				user_id INTEGER NOT NULL,
				expires_at INTEGER NOT NULL
			)
		`),
		...Object.values(CAPABILITY_TABLES).map(sql => db.prepare(sql.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS '))),
		db.prepare(CLI_TOKEN_TABLE.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ')),
		// Indexes
		db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_single_admin ON user(is_admin) WHERE is_admin = 1'),
		db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_email_nocase ON user (email COLLATE NOCASE)'),
		db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_account_email_nocase ON account (email COLLATE NOCASE)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_email_user_id_account_id ON email(user_id, account_id)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_contact_user_id ON contact(user_id, is_del)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_contact_email ON contact(email)'),
		db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_star_user_email ON star(user_id, email_id)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_email_user_type_del_id ON email(user_id, type, is_del, email_id)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_attachment_user_key ON attachments(user_id, key)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_attachment_email ON attachments(email_id)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_attachment_key ON attachments(key)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_attachment_account ON attachments(account_id)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_object_delete_queue_time ON object_delete_queue(create_time)'),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_session_revocation_expires ON session_revocation(expires_at)'),
		db.prepare('CREATE INDEX IF NOT EXISTS mail_delivery_provider ON mail_delivery_event(provider_id, occurred_at)'),
		db.prepare(CLI_TOKEN_INDEX.replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ')),
		db.prepare(EMAIL_SYNC_EVENT_INDEX_SQL),
		// Triggers
		...Object.values(DOMAIN_TRIGGERS).map(sql => db.prepare(sql.replace('CREATE TRIGGER ', 'CREATE TRIGGER IF NOT EXISTS '))),
		...Object.values(CAPABILITY_TRIGGERS).map(sql => db.prepare(sql.replace('CREATE TRIGGER ', 'CREATE TRIGGER IF NOT EXISTS '))),
		// Default singleton rows
		db.prepare(`
			INSERT INTO setting (
				register, receive, add_email, many_email, title, auto_refresh, register_verify, add_email_verify
			)
			SELECT 1, 0, 0, 0, 'FlareMail', 0, 1, 1
			WHERE NOT EXISTS (SELECT 1 FROM setting)
		`),
		db.prepare(`INSERT OR IGNORE INTO installation_state(id, status, revision, legacy_domain_imported) VALUES (1, 'pending', 0, 0)`),
		db.prepare(`INSERT OR IGNORE INTO runtime_config(id, revision) VALUES (1, 0)`),
		db.prepare(`INSERT OR IGNORE INTO mail_provider_config(id, provider) VALUES (1, 'resend')`),
		db.prepare(`INSERT OR IGNORE INTO mail_delivery_config(id) VALUES (1)`),
		db.prepare(`INSERT OR IGNORE INTO bridge_config(id) VALUES (1)`),
		db.prepare(`INSERT OR IGNORE INTO email_sync_meta(id, pruned_seq) VALUES (1, 0)`),
		...SCHEMA_PATCH_CATALOG.map(patch => db.prepare(`INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)`).bind(patch.version)),
	]);
	if (c?.env?.kv) {
		try {
			await c.env.kv.delete(KvConst.BRIDGE_CONFIG);
		} catch {}
	}
}
