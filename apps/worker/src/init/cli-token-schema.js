// Schema patch 330: named CLI tokens with per-token scopes.
// Kept in a dedicated module so migration 330 can validate its own structures
// independently from the service layer that consumes them.

export const CLI_TOKEN_TABLE = `CREATE TABLE cli_token (token_id TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, last_used_at INTEGER, expires_at INTEGER)`;
export const CLI_TOKEN_INDEX = `CREATE INDEX idx_cli_token_user ON cli_token(user_id)`;

// Every legacy single token granted all CLI capabilities; the migrated row keeps
// that effective authority under the new scope model.
const LEGACY_SCOPES = '["mail:read","mail:send","mail:modify","webhook:manage"]';

const normalize = sql => String(sql).replace(/\s+/g, ' ').trim();

export async function cliTokenSchemaValid(c, allowMissing = false) {
	const table = await c.env.db.prepare(
		"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cli_token'"
	).first();
	if (!table) return allowMissing;
	if (normalize(table.sql) !== normalize(CLI_TOKEN_TABLE)) return false;
	const index = await c.env.db.prepare(
		"SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_cli_token_user'"
	).first();
	return !!index && normalize(index.sql) === normalize(CLI_TOKEN_INDEX);
}

export function cliTokenSchemaStatements(db) {
	return [
		db.prepare(CLI_TOKEN_TABLE.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ')),
		db.prepare(CLI_TOKEN_INDEX.replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ')),
		db.prepare(`INSERT OR IGNORE INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at, last_used_at, expires_at)
			SELECT 'legacy-' || user_id, user_id, '', cli_token, ?, ?, NULL, NULL
			FROM user WHERE cli_token LIKE 'sha256$%'`).bind(LEGACY_SCOPES, Date.now()),
		db.prepare("UPDATE user SET cli_token = '' WHERE cli_token <> ''"),
	];
}
