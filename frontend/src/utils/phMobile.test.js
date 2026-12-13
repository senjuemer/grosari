import { describe, expect, it } from 'vitest'
import {
  formatPhMobileDisplay,
  fromDbPhMobile,
  generateRandomPin,
  isValidPhMobile,
  isValidPin,
  normalizePhMobile,
  toDbPhMobile,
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
    '+638171234567',
    '0917123456',
    '091712345678',
    'abc',
    '+14155550123',
  ])('rejects invalid phone number %s', (input) => {
    expect(normalizePhMobile(input)).toBeNull()
    expect(isValidPhMobile(input)).toBe(false)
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

  it('converts between E.164 +639XXXXXXXXX and 12-digit BIGINT 639XXXXXXXXX and normalizes BIGINT scope IDs', () => {
    expect(toDbPhMobile('+639171234567')).toBe(639171234567)
    expect(toDbPhMobile('09171234567')).toBe(639171234567)
    expect(fromDbPhMobile(639171234567)).toBe('+639171234567')
    expect(fromDbPhMobile('639171234567')).toBe('+639171234567')
    expect(toDbPhMobile('invalid')).toBeNull()
    expect(fromDbPhMobile(null)).toBeNull()

    const scope = getLocalScope({ id: 42, storeId: 10, storeRole: 'owner' })
    expect(scope.userId).toBe('42')
    expect(scope.storeId).toBe('10')
    expect(scope.scopeKey).toBe('10:42')
  })
})
