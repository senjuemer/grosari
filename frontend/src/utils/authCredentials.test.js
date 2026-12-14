import { describe, expect, it } from 'vitest'
import {
  formatUsernameHandle,
  isValidEmail,
  isValidPassword,
  isValidUsername,
  normalizeEmail,
  normalizeUsername,
  sanitizeUsernameInput,
} from './authCredentials'

describe('authCredentials validation', () => {
  it('enforces 3-12 English alphanumeric usernames and normalizes case', () => {
    expect(isValidUsername('ab')).toBe(false)
    expect(isValidUsername('user01')).toBe(true)
    expect(isValidUsername('UserName1234')).toBe(true)
    expect(isValidUsername('thirteen12345')).toBe(false)
    expect(isValidUsername('user_name')).toBe(false)
    expect(isValidUsername('user name')).toBe(false)
    expect(normalizeUsername('  ElenaStore1  ')).toBe('elenastore1')
    expect(formatUsernameHandle('Elena1')).toBe('@elena1')
    expect(sanitizeUsernameInput('Elena_01!abcdef')).toBe('Elena01abcde')
  })

  it('normalizes and validates email addresses', () => {
    expect(normalizeEmail('  Owner@Grosari.PH  ')).toBe('owner@grosari.ph')
    expect(isValidEmail('owner@grosari.ph')).toBe(true)
    expect(isValidEmail('invalid-email')).toBe(false)
    expect(isValidEmail('')).toBe(false)
  })

  it('requires password with both letters and numbers and minimum 6 characters', () => {
    expect(isValidPassword('abc12')).toBe(false)
    expect(isValidPassword('abcdef')).toBe(false)
    expect(isValidPassword('123456')).toBe(false)
    expect(isValidPassword('Store1')).toBe(true)
    expect(isValidPassword('MyStore2026!')).toBe(true)
  })
})
