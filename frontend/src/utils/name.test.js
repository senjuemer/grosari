import { describe, expect, it } from 'vitest'
import { buildFullName, formatFullName, normalizeNamePart } from './name'

describe('personal name helpers', () => {
  it('trims and collapses whitespace without changing name capitalization or punctuation', () => {
    expect(normalizeNamePart("  Ana   María O'Neil-Santos  ")).toBe("Ana María O'Neil-Santos")
    expect(buildFullName(' Ana  María ', " O'Neil-Santos ")).toBe("Ana María O'Neil-Santos")
  })

  it('prefers explicit first and last names and preserves ambiguous legacy names unchanged', () => {
    expect(formatFullName({ firstName: 'Maria', lastName: 'de la Cruz', fullName: 'Old Name' })).toBe('Maria de la Cruz')
    expect(formatFullName({ displayName: 'Maria Elena de la Cruz' })).toBe('Maria Elena de la Cruz')
    expect(formatFullName({ firstName: 'Maria', displayName: 'Maria Elena de la Cruz' })).toBe('Maria Elena de la Cruz')
    expect(formatFullName({ first_name: 'Juan', last_name: 'Dela Cruz' })).toBe('Juan Dela Cruz')
  })
})
