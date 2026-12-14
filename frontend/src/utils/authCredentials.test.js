import { describe, expect, it } from 'vitest'
import {
  CUSTOM_SECURITY_QUESTION_OPTION,
  SECURITY_QUESTIONS,
  formatUsernameHandle,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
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

  it('validates and normalizes security questions and answers case-insensitively', () => {
    expect(SECURITY_QUESTIONS.length).toBeGreaterThanOrEqual(4)
    expect(CUSTOM_SECURITY_QUESTION_OPTION).toBe('__custom__')
    expect(normalizeSecurityQuestion('  What   is your   favorite sari-sari snack?  ')).toBe('What is your favorite sari-sari snack?')
    expect(isValidSecurityQuestion('What?')).toBe(true)
    expect(isValidSecurityQuestion('Hi')).toBe(false)
    expect(normalizeSecurityAnswer('  Bantay   Jr.  ')).toBe('bantay jr.')
    expect(isValidSecurityAnswer('  ab  ')).toBe(true)
    expect(isValidSecurityAnswer(' a ')).toBe(false)
  })

  it('requires password with both letters and numbers and minimum 6 characters', () => {
    expect(isValidPassword('abc12')).toBe(false)
    expect(isValidPassword('abcdef')).toBe(false)
    expect(isValidPassword('123456')).toBe(false)
    expect(isValidPassword('Store1')).toBe(true)
    expect(isValidPassword('MyStore2026!')).toBe(true)
  })
})
