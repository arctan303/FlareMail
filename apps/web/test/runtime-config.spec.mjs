import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRuntimePatch, normalizeOriginList, normalizeRuntimeConfig, setRuntimeConfigLocale } from '../src/utils/runtime-config.js'

const baseline = normalizeRuntimeConfig({
  revision: 7,
  allowedOrigins: [],
  turnstile: { enabled: true, siteKey: 'site-key', secretConfigured: true, failureThreshold: 3 },
})

test('runtime patch contains only changed sections and keeps blank secrets', () => {
  const patch = buildRuntimePatch({
    allowedOrigins: 'https://app.example.com\n',
    turnstile: { enabled: true, siteKey: 'site-key', secretInput: '', secretAction: 'keep', failureThreshold: 3 },
  }, baseline)
  assert.deepEqual(patch, { revision: 7, allowedOrigins: ['https://app.example.com'] })
  assert.equal(JSON.stringify(patch).includes('secret'), false)
})

test('secret clear carries the section primary key and disables the switch', () => {
  const patch = buildRuntimePatch({
    allowedOrigins: [],
    turnstile: { enabled: false, siteKey: 'site-key', secretInput: '', secretAction: 'clear', failureThreshold: 3 },
  }, baseline)
  assert.deepEqual(patch, { revision: 7, turnstile: { enabled: false, siteKey: '', secretAction: 'clear' } })
})

test('turnstile can be switched off without clearing keys and threshold changes are sent', () => {
  const disabled = buildRuntimePatch({
    allowedOrigins: [],
    turnstile: { enabled: false, siteKey: 'site-key', secretInput: '', secretAction: 'keep', failureThreshold: 3 },
  }, baseline)
  assert.deepEqual(disabled, { revision: 7, turnstile: { enabled: false, siteKey: 'site-key', secretAction: 'keep' } })

  const threshold = buildRuntimePatch({
    allowedOrigins: [],
    turnstile: { enabled: true, siteKey: 'site-key', secretInput: '', secretAction: 'keep', failureThreshold: 5 },
  }, baseline)
  assert.deepEqual(threshold, { revision: 7, turnstile: { siteKey: 'site-key', secretAction: 'keep', failureThreshold: 5 } })

  const emptyBaseline = normalizeRuntimeConfig({
    revision: 8,
    allowedOrigins: [],
    turnstile: { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 3 },
  })
  assert.throws(
    () => buildRuntimePatch({
      allowedOrigins: [],
      turnstile: { enabled: true, siteKey: '', secretInput: '', secretAction: 'keep', failureThreshold: 3 },
    }, emptyBaseline),
    /配置站点密钥/,
  )
  assert.throws(
    () => buildRuntimePatch({
      allowedOrigins: [],
      turnstile: { enabled: false, siteKey: 'site-key', secretInput: '', secretAction: 'keep', failureThreshold: 21 },
    }, baseline),
    /1 到 20/,
  )
})

test('origins reject paths while allowing strict HTTP or HTTPS origins', () => {
  assert.throws(() => normalizeOriginList('https://app.example.com/path'))
  assert.deepEqual(normalizeOriginList('http://app.example.com'), ['http://app.example.com'])
  assert.deepEqual(normalizeOriginList('http://127.0.0.1:5173\n'), ['http://127.0.0.1:5173'])
})

test('malformed runtime response is rejected without a saveable empty draft', () => {
  assert.equal(normalizeRuntimeConfig(null), null)
  assert.equal(normalizeRuntimeConfig({ revision: 1, allowedOrigins: ['https://good.example'] }), null)
  assert.equal(normalizeRuntimeConfig({ revision: 1, allowedOrigins: [], turnstile: { siteKey: 1, secretConfigured: false } }), null)
  assert.equal(normalizeRuntimeConfig({
    revision: 1, allowedOrigins: [], turnstile: { enabled: false, siteKey: '', secretConfigured: false },
  }), null)
  assert.equal(normalizeRuntimeConfig({
    revision: 1, allowedOrigins: [], turnstile: { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 0 },
  }), null)
  assert.equal(normalizeRuntimeConfig({
    revision: 1, allowedOrigins: [], turnstile: { enabled: 'false', siteKey: '', secretConfigured: false, failureThreshold: 3 },
  }), null)
  assert.deepEqual(normalizeRuntimeConfig({
    revision: 1, allowedOrigins: [], turnstile: { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 3 },
  }).turnstile, { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 3 })
})
function catchError(fn) {
  try { fn() } catch (error) { return error }
  throw new Error('expected the call to throw')
}

test('validation messages follow the locale set by the app', () => {
  // This module is unit-tested without bundler aliases, so it carries its own message
  // table; the setter is what keeps it in step with the interface language.
  const chinese = /[\u4e00-\u9fff]/
  try {
    setRuntimeConfigLocale('zh')
    assert.match(catchError(() => normalizeOriginList('https://app.example.com/path')).message, chinese)
    assert.equal(
      catchError(() => normalizeOriginList('https://app.example.com\nhttps://app.example.com')).message,
      '额外来源重复：https://app.example.com',
    )

    setRuntimeConfigLocale('en')
    assert.doesNotMatch(catchError(() => normalizeOriginList('https://app.example.com/path')).message, chinese)
    assert.equal(
      catchError(() => normalizeOriginList('https://app.example.com\nhttps://app.example.com')).message,
      'Duplicate extra origin: https://app.example.com',
    )
    assert.equal(
      catchError(() => normalizeOriginList('not a url')).message,
      'Enter a strict origin (for example https://mail.example.com).',
    )
  } finally {
    setRuntimeConfigLocale('zh')
  }
})

test('an unsupported locale falls back instead of leaving messages undefined', () => {
  setRuntimeConfigLocale('de')
  assert.match(catchError(() => normalizeOriginList('https://app.example.com/path')).message, /[\u4e00-\u9fff]/)
  setRuntimeConfigLocale('zh')
})
