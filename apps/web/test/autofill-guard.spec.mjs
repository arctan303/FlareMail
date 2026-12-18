import test from 'node:test'
import assert from 'node:assert/strict'
import { hardenAutofill } from '../src/utils/autofill-guard.js'

function fakeField(attrs = {}) {
  return {
    dataset: {},
    attrs: { ...attrs },
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null },
    setAttribute(name, value) { this.attrs[name] = String(value) },
    hasAttribute(name) { return Object.hasOwn(this.attrs, name) },
  }
}

test('password fields become new-password and plain fields turn autocomplete off', () => {
  const password = fakeField({ type: 'password' })
  const plain = fakeField({ type: 'text' })
  const textarea = fakeField()
  const root = { querySelectorAll: () => [password, plain, textarea] }

  hardenAutofill(root)

  assert.equal(password.attrs.autocomplete, 'new-password')
  assert.equal(plain.attrs.autocomplete, 'off')
  assert.equal(textarea.attrs.autocomplete, 'off')
})

test('existing autocomplete hints and already hardened fields are preserved', () => {
  const explicit = fakeField({ type: 'text', autocomplete: 'one-time-code' })
  const hardened = fakeField({ type: 'password' })
  hardened.dataset.autofillGuard = '1'
  hardened.attrs.autocomplete = 'current-password'

  hardenAutofill({ querySelectorAll: () => [explicit, hardened] })

  assert.equal(explicit.attrs.autocomplete, 'one-time-code')
  assert.equal(hardened.attrs.autocomplete, 'current-password')
})

test('missing root is ignored', () => {
  assert.doesNotThrow(() => hardenAutofill(null))
  assert.doesNotThrow(() => hardenAutofill({}))
})
