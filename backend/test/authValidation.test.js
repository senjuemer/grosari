import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeEmail, validateCredentials } from '../src/authValidation.js'

test('normalizes email addresses', () => {
  assert.equal(normalizeEmail('  Cashier@Example.COM  '), 'cashier@example.com')
})

test('accepts a valid email and password', () => {
  assert.deepEqual(validateCredentials({ email: 'user@example.com', password: 'a-secure-password' }), {
    email: 'user@example.com',
    password: 'a-secure-password',
  })
})

test('rejects malformed email and weak or oversized passwords', () => {
  assert.equal(validateCredentials({ email: 'invalid', password: 'a-secure-password' }).error, 'Enter a valid email address.')
  assert.equal(validateCredentials({ email: 'user@example.com', password: 'short' }).error, 'Password must be between 12 and 72 characters.')
  assert.equal(validateCredentials({ email: 'user@example.com', password: 'x'.repeat(73) }).error, 'Password must be between 12 and 72 characters.')
})
