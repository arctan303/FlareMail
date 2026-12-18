import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { dbInit } from '../src/init/init';
import cryptoUtils from '../src/utils/crypto-utils';

function context(runtimeEnv = env) {
  const values = new Map();
  return { env: runtimeEnv, get: key => values.get(key), set: (key, value) => values.set(key, value) };
}

async function columnNames(table) {
  return (await env.db.prepare(`PRAGMA table_info('${table}')`).all()).results.map(column => column.name);
}

async function tableNames() {
  return (await env.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).results.map(row => row.name);
}

describe.sequential('dormant schema retirement migration', () => {
  it('retires dormant OAuth provider and webhook structures while retaining live tables', async () => {
    await dbInit.migrate(context());
    const tables = await tableNames();
    for (const table of ['oauth_authorization_code', 'webhook_config', 'webhook_delivery']) {
      expect(tables, table).not.toContain(table);
    }
    for (const table of ['oauth', 'mail_delivery_config', 'mail_delivery_event', 'cli_token', 'runtime_config', 'setting']) {
      expect(tables, table).toContain(table);
    }
    const settingColumns = await columnNames('setting');
    expect(settingColumns).toEqual(expect.arrayContaining(['google_oauth_enabled', 'google_client_id', 'google_client_secret']));
    for (const column of ['oauth_provider_enabled', 'oauth_provider_revision', 'oauth_provider_clients']) {
      expect(settingColumns, column).not.toContain(column);
    }
    const runtimeColumns = await columnNames('runtime_config');
    for (const column of ['revision', 'allowed_origins', 'turnstile_site_key', 'turnstile_secret', 'turnstile_enabled', 'turnstile_failure_threshold', 'update_time']) {
      expect(runtimeColumns, column).toContain(column);
    }
    for (const column of ['oauth_issuer', 'oauth_secret', 'legacy_imported']) {
      expect(runtimeColumns, column).not.toContain(column);
    }
    expect(await env.db.prepare('SELECT version FROM schema_migrations WHERE version = 331').first()).toEqual({ version: 331 });
    expect(await env.db.prepare('SELECT version FROM schema_migrations WHERE version = 332').first()).toEqual({ version: 332 });
    expect(await dbInit.v3_31Applied(context())).toBe(true);
    expect(await dbInit.v3_32Applied(context())).toBe(true);
    expect((await dbInit.inspectExistingSchema(context())).current).toBe(true);
  });

  it('strips the retired webhook scope from stored CLI tokens and stays idempotent', async () => {
    const token = 'cl_retire_schema_fixture_0123456789';
    const tokenHash = 'sha256$' + await cryptoUtils.hashSecret(token);
    await env.db.prepare(`INSERT INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind('ct_retire_schema', 1, 'Retire fixture', tokenHash,
        JSON.stringify(['mail:read', 'webhook:manage', 'mail:send', 'mail:read']), Date.now()).run();
    await env.db.prepare(`INSERT INTO cli_token(token_id, user_id, name, token_hash, scopes, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind('ct_retire_malformed', 1, 'Malformed fixture', 'sha256$' + 'b'.repeat(64), 'not-json "webhook:manage"', Date.now()).run();
    await env.db.prepare('DELETE FROM schema_migrations WHERE version = 331').run();

    await dbInit.v3_31DB(context());
    expect(await env.db.prepare('SELECT version FROM schema_migrations WHERE version = 331').first()).toEqual({ version: 331 });
    const normalized = await env.db.prepare('SELECT scopes FROM cli_token WHERE token_id = ?').bind('ct_retire_schema').first();
    expect(JSON.parse(normalized.scopes)).toEqual(['mail:read', 'mail:send']);
    const malformed = await env.db.prepare('SELECT scopes FROM cli_token WHERE token_id = ?').bind('ct_retire_malformed').first();
    expect(malformed.scopes).toBe('not-json "webhook:manage"');

    const before = await env.db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    await dbInit.v3_31DB(context());
    expect(await env.db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()).toEqual(before);
    expect(await dbInit.v3_31Applied(context())).toBe(true);
  });

  it('requires migration 330 before retiring and can resume after restoring the prerequisite', async () => {
    await env.db.prepare('DELETE FROM schema_migrations WHERE version IN (330, 331)').run();
    await expect(dbInit.v3_31DB(context())).rejects.toThrow('Dormant schema retirement migration requires manual recovery.');
    expect(dbInit.requiresManualRecovery(new Error('Dormant schema retirement migration requires manual recovery.'))).toBe(true);
    await env.db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (330)').run();
    await dbInit.v3_31DB(context());
    expect(await dbInit.v3_31Applied(context())).toBe(true);
    expect((await dbInit.inspectExistingSchema(context())).current).toBe(true);
  });

  it('completes a markerless current schema without recreating dormant structures', async () => {
    await env.db.prepare('DELETE FROM schema_migrations').run();
    await dbInit.migrate(context());
    expect(await dbInit.v3_31Applied(context())).toBe(true);
    expect((await dbInit.inspectExistingSchema(context())).current).toBe(true);
    const tables = await tableNames();
    for (const table of ['oauth_authorization_code', 'webhook_config', 'webhook_delivery']) {
      expect(tables, table).not.toContain(table);
    }
    const settingColumns = await columnNames('setting');
    for (const column of ['oauth_provider_enabled', 'oauth_provider_revision', 'oauth_provider_clients']) {
      expect(settingColumns, column).not.toContain(column);
    }
    expect(await env.db.prepare('SELECT version FROM schema_migrations WHERE version = 331').first()).toEqual({ version: 331 });
  });

  it('does not recreate retired structures when only an old patch marker is missing', async () => {
    await env.db.prepare('DELETE FROM schema_migrations WHERE version IN (317, 320, 327)').run();
    await dbInit.migrate(context());
    const tables = await tableNames();
    for (const table of ['oauth_authorization_code', 'webhook_config', 'webhook_delivery']) {
      expect(tables, table).not.toContain(table);
    }
    const settingColumns = await columnNames('setting');
    expect(settingColumns).not.toContain('oauth_provider_enabled');
    expect(await dbInit.v3_31Applied(context())).toBe(true);
    expect((await dbInit.inspectExistingSchema(context())).current).toBe(true);
  });
});
