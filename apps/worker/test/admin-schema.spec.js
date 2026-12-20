import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../src';
import { dbInit } from '../src/init/init';
import cryptoUtils from '../src/utils/crypto-utils';
import { markInstalled } from './installed-instance';

const PASSWORD = 'schema-fixture-password';
const ADMIN = 'schema-admin@example.com';
const MEMBER = 'schema-member@example.com';
const runtime = {
  ...env,
  SETUP_SECRET: undefined,
  AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
  API_RATE_LIMITER: { limit: async () => ({ success: true }) },
};
const context = () => {
  const values = new Map();
  return { env: runtime, get: key => values.get(key), set: (key, value) => values.set(key, value) };
};

async function api(path, { method = 'GET', cookie, body, origin = 'http://localhost' } = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request('http://localhost/api' + path, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      Origin: origin,
      'Content-Type': 'application/json',
      'Accept-Language': 'en',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), runtime, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function login(email = ADMIN) {
  const response = await api('/login', { method: 'POST', body: { email, password: PASSWORD } });
  expect(response.status).toBe(200);
  return response.headers.get('set-cookie').split(';')[0];
}

let adminCookie, memberCookie;
beforeAll(async () => {
  await dbInit.migrate(context());
  await markInstalled(env, ['example.com'], []);
  for (const [email, isAdmin] of [[ADMIN, 1], [MEMBER, 0]]) {
    const material = await cryptoUtils.hashPassword(PASSWORD);
    const row = await env.db.prepare(
      'INSERT INTO user(email, password, salt, is_admin) VALUES (?, ?, ?, ?) RETURNING user_id AS id'
    ).bind(email, material.hash, material.salt, isAdmin).first();
    await env.db.prepare('INSERT INTO account(email, user_id) VALUES (?, ?)').bind(email, row.id).run();
  }
  adminCookie = await login(ADMIN);
  memberCookie = await login(MEMBER);
});

describe.sequential('admin schema endpoint (v1.2.0 baseline)', () => {
  it('rejects anonymous and regular member requests with 401/403', async () => {
    expect((await api('/admin/schema')).status).toBe(401);
    expect((await api('/admin/schema', { cookie: memberCookie })).status).toBe(403);
  });

  it('rejects cross-origin requests even with administrator session', async () => {
    expect((await api('/admin/schema', { cookie: adminCookie, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('returns current and latest schema version 1201 for administrator', async () => {
    const response = await api('/admin/schema', { cookie: adminCookie });
    expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data.currentVersion).toMatchObject({ id: 1202, label: 'v1.2.2' });
    expect(data.latestVersion).toMatchObject({ id: 1202, label: 'v1.2.2' });
    expect(data.upgradeRequired).toBe(false);
    expect(data.pendingPatches).toEqual([]);
    expect(data.history.some(item => item.version === 1201)).toBe(true);
  });
});
