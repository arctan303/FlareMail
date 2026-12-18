import assert from 'node:assert/strict';
import test from 'node:test';

import {
  authenticatedLoginTarget,
  shouldProbeAuthenticatedSession,
} from '../src/utils/oauth-return.js';

test('已登录用户进入登录页时跳转到默认安全目标', () => {
  assert.equal(authenticatedLoginTarget('/inbox', 'https://mail.example.com'), '/');
  assert.equal(authenticatedLoginTarget('https://evil.example', 'https://mail.example.com'), '/');
  assert.equal(authenticatedLoginTarget(undefined, 'https://mail.example.com'), '/');
});

test('本地会话提示或 Google 登录回流时验证服务端邮件会话', () => {
  assert.equal(shouldProbeAuthenticatedSession({
    hasSessionHint: true,
    oauthJustLoggedIn: false,
  }), true);
  assert.equal(shouldProbeAuthenticatedSession({
    hasSessionHint: false,
    oauthJustLoggedIn: true,
  }), true);
  assert.equal(shouldProbeAuthenticatedSession({
    hasSessionHint: false,
    oauthJustLoggedIn: false,
    redirect: '/inbox',
    origin: 'https://mail.example.com',
  }), false);
});
