// Same shape as utils/mail-list-time.js: this module is unit-tested directly, so it
// cannot import the app's i18n instance (no bundler aliases in that context). It keeps
// its own message table plus a setter instead, and utils/locale.js drives the setter.
const MESSAGES = {
  zh: {
    strictOriginRequired: '请输入严格的 origin（例如 https://mail.example.com）。',
    invalidOrigin: '请输入有效的 origin。',
    originExtras: 'Origin 不能包含路径、查询、片段或用户信息。',
    duplicateOrigin: '额外来源重复：{origin}',
    tooManyOrigins: '额外来源最多 32 个。',
    invalidTurnstileThreshold: '触发验证的失败次数需为 1 到 20 的整数。',
    turnstileKeysRequired: '请先配置站点密钥和验证密钥，再启用人机验证。',
  },
  en: {
    strictOriginRequired: 'Enter a strict origin (for example https://mail.example.com).',
    invalidOrigin: 'Enter a valid origin.',
    originExtras: 'An origin cannot contain a path, query, fragment or user information.',
    duplicateOrigin: 'Duplicate extra origin: {origin}',
    tooManyOrigins: 'At most 32 extra origins.',
    invalidTurnstileThreshold: 'The failure threshold must be a whole number from 1 to 20.',
    turnstileKeysRequired: 'Configure both the site key and secret key before enabling human verification.',
  },
}

const FALLBACK_LOCALE = 'zh'
let activeLocale = FALLBACK_LOCALE

export function setRuntimeConfigLocale(locale) {
  activeLocale = MESSAGES[locale] ? locale : FALLBACK_LOCALE
}

function message(key, values) {
  const table = MESSAGES[activeLocale] || MESSAGES[FALLBACK_LOCALE]
  const text = table[key] || MESSAGES[FALLBACK_LOCALE][key]
  return values
    ? text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''))
    : text
}

function sourceObject(value) {
  return value?.data && typeof value.data === 'object' ? value.data : value
}

export function normalizeStrictOrigin(value, { allowEmpty = false } = {}) {
  const text = String(value ?? '').trim()
  if (!text && allowEmpty) return ''
  if (!text || /\s/.test(text)) throw new Error(message('strictOriginRequired'))
  let parsed
  try { parsed = new URL(text) } catch { throw new Error(message('invalidOrigin')) }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error(message('originExtras'))
  return parsed.origin
}

export function normalizeOriginList(value) {
  const values = Array.isArray(value) ? value : String(value ?? '').split(/\r?\n/)
  const origins = []
  const seen = new Set()
  for (const item of values) {
    const text = String(item ?? '').trim()
    if (!text) continue
    const origin = normalizeStrictOrigin(text)
    if (seen.has(origin)) throw new Error(message('duplicateOrigin', { origin }))
    seen.add(origin)
    origins.push(origin)
  }
  if (origins.length > 32) throw new Error(message('tooManyOrigins'))
  return origins
}

export function normalizeRuntimeConfig(value) {
  const source = sourceObject(value)
  if (!source || typeof source !== 'object' || Array.isArray(source) || !Number.isSafeInteger(source.revision) || source.revision < 0 || !Array.isArray(source.allowedOrigins)) return null
  const turnstile = source.turnstile
  if (!turnstile || typeof turnstile !== 'object' || Array.isArray(turnstile)
    || typeof turnstile.enabled !== 'boolean'
    || typeof turnstile.siteKey !== 'string'
    || typeof turnstile.secretConfigured !== 'boolean'
    || !Number.isInteger(turnstile.failureThreshold)
    || turnstile.failureThreshold < 1
    || turnstile.failureThreshold > 20) return null
  try {
    return {
      revision: source.revision,
      allowedOrigins: normalizeOriginList(source.allowedOrigins),
      turnstile: {
        enabled: turnstile.enabled,
        siteKey: turnstile.siteKey,
        secretConfigured: turnstile.secretConfigured,
        failureThreshold: turnstile.failureThreshold,
      },
    }
  } catch { return null }
}

function sameList(a, b) { return JSON.stringify(a) === JSON.stringify(b) }

export function buildRuntimePatch(draft, baseline) {
  if (!draft || !baseline) return null
  const payload = { revision: baseline.revision }
  let changed = false
  const allowedOrigins = normalizeOriginList(draft.allowedOrigins)
  if (!sameList(allowedOrigins, baseline.allowedOrigins)) { payload.allowedOrigins = allowedOrigins; changed = true }
  const turnstile = {}
  const siteKey = String(draft.turnstile?.siteKey ?? '').trim()
  if (siteKey !== baseline.turnstile.siteKey) turnstile.siteKey = siteKey
  const turnstileSecret = String(draft.turnstile?.secretInput ?? '').trim()
  const turnstileAction = draft.turnstile?.secretAction === 'clear' ? 'clear' : turnstileSecret ? 'replace' : 'keep'
  const enabled = typeof draft.turnstile?.enabled === 'boolean' ? draft.turnstile.enabled : baseline.turnstile.enabled
  const failureThreshold = draft.turnstile?.failureThreshold === undefined
    ? baseline.turnstile.failureThreshold
    : Number(draft.turnstile.failureThreshold)
  if (!Number.isInteger(failureThreshold) || failureThreshold < 1 || failureThreshold > 20) {
    throw new Error(message('invalidTurnstileThreshold'))
  }
  const secretConfigured = turnstileAction === 'clear'
    ? false
    : turnstileAction === 'replace' ? Boolean(turnstileSecret) : baseline.turnstile.secretConfigured
  if (enabled && (!siteKey || !secretConfigured)) throw new Error(message('turnstileKeysRequired'))
  if (enabled !== baseline.turnstile.enabled) turnstile.enabled = enabled
  if (failureThreshold !== baseline.turnstile.failureThreshold) turnstile.failureThreshold = failureThreshold
  if (turnstileAction !== 'keep' || Object.keys(turnstile).length) {
    turnstile.siteKey = turnstileAction === 'clear' ? '' : siteKey
    turnstile.secretAction = turnstileAction
    if (turnstileAction === 'replace') turnstile.secret = turnstileSecret
    changed = true
  }
  if (Object.keys(turnstile).length) payload.turnstile = turnstile
  return changed ? payload : null
}
