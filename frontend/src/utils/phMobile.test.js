import { describe, expect, it } from 'vitest'
import {
  formatPhMobileDisplay,
  fromDbPhMobile,
  generateRandomPin,
  getPhMobileMaxLength,
  isValidPhMobile,
  isValidPin,
  normalizePhMobile,
  sanitizePhMobileInput,
  toDbPhMobile,
  validatePhMobileInput,
} from './phMobile'
import { getLocalScope } from '../database/localScope'

describe('Philippine mobile number & PIN helpers', () => {
  it.each([
    ['09171234567', '+639171234567'],
    ['9171234567', '+639171234567'],
    ['639171234567', '+639171234567'],
    ['+639171234567', '+639171234567'],
    ['+63 917-123-4567', '+639171234567'],
    ['(0917) 123 4567', '+639171234567'],
  ])('normalizes %s -> %s', (input, expected) => {
    expect(normalizePhMobile(input)).toBe(expected)
    expect(isValidPhMobile(input)).toBe(true)
  })

  it.each([
    '',
    '08171234567',
    '0917123456',
    '0917123456789',
    '63917123456789',
    'abc',
    '+14155550123',
  ])('rejects invalid phone number %s', (input) => {
    expect(normalizePhMobile(input)).toBeNull()
    expect(validatePhMobileInput(input, { required: true }).valid).toBe(false)
  })

  it('enforces 09 (max 12 digits) and 63 (max 13 digits) input sanitization and errors', () => {
    expect(getPhMobileMaxLength('0917')).toBe(12)
    expect(getPhMobileMaxLength('6391')).toBe(13)
    expect(getPhMobileMaxLength('')).toBe(13)

    const valid09 = sanitizePhMobileInput('091712345678')
    expect(valid09).toEqual({ value: '091712345678', maxLength: 12, error: null })

    const over09 = sanitizePhMobileInput('0917123456789')
    expect(over09.value).toBe('091712345678')
    expect(over09.maxLength).toBe(12)
    expect(over09.error).toMatch(/09.*12/)

    const valid63 = sanitizePhMobileInput('6391712345678')
    expect(valid63).toEqual({ value: '6391712345678', maxLength: 13, error: null })

    const over63 = sanitizePhMobileInput('63917123456789')
    expect(over63.value).toBe('6391712345678')
    expect(over63.maxLength).toBe(13)
    expect(over63.error).toMatch(/63.*13/)

    const badPrefix = sanitizePhMobileInput('0817')
    expect(badPrefix.error).toMatch(/start with 09 or 63/)
  })

  it('formats PH mobile numbers cleanly for display', () => {
    expect(formatPhMobileDisplay('09171234567')).toBe('+63 917 123 4567')
  })

  it('validates and generates 6-digit numeric PINs', () => {
    expect(isValidPin('123456')).toBe(true)
    expect(isValidPin('000421')).toBe(true)
    expect(isValidPin('12345')).toBe(false)
    expect(isValidPin('1234567')).toBe(false)
    expect(isValidPin('12ab56')).toBe(false)
    const pin = generateRandomPin()
    expect(pin).toMatch(/^\d{6}$/)
  })

  it('converts phone numbers to VARCHAR(13) strings and normalizes BIGINT scope IDs', () => {
    expect(toDbPhMobile('+639171234567')).toBe('639171234567')
    expect(toDbPhMobile('09171234567')).toBe('09171234567')
    expect(toDbPhMobile('091712345678')).toBe('091712345678')
    expect(toDbPhMobile('6391712345678')).toBe('6391712345678')
    expect(fromDbPhMobile(639171234567)).toBe('639171234567')
    expect(fromDbPhMobile('09171234567')).toBe('09171234567')
    expect(fromDbPhMobile('9171234567')).toBe('09171234567')
    expect(toDbPhMobile('invalid')).toBeNull()
    expect(fromDbPhMobile(null)).toBeNull()

    const scope = getLocalScope({ id: 42, storeId: 10, storeRole: 'owner' })
    expect(scope.userId).toBe('42')
    expect(scope.storeId).toBe('10')
    expect(scope.scopeKey).toBe('10:42')
  })
})
