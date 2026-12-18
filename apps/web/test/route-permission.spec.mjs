import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessRoute } from '../src/utils/route-permission.js';

test('routes without a permission requirement stay open', () => {
  assert.equal(canAccessRoute(undefined, []), true);
  assert.equal(canAccessRoute({}, []), true);
  assert.equal(canAccessRoute({ perm: '' }, []), true);
});

test('missing or empty permKeys allow navigation until login permissions load', () => {
  assert.equal(canAccessRoute({ perm: 'setting:query' }, undefined), true);
  assert.equal(canAccessRoute({ perm: 'setting:query' }, []), true);
});

test('wildcard, string and array permissions are matched', () => {
  assert.equal(canAccessRoute({ perm: 'setting:query' }, ['*']), true);
  assert.equal(canAccessRoute({ perm: 'setting:query' }, ['setting:query']), true);
  assert.equal(canAccessRoute({ perm: 'setting:query' }, ['mail:read']), false);
  assert.equal(canAccessRoute({ perm: ['a', 'b'] }, ['b']), true);
  assert.equal(canAccessRoute({ perm: ['a', 'b'] }, ['c']), false);
});
