import { describe, expect, it } from 'vitest'
import { createUuid } from './uuid'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('UUID compatibility helper', () => {
  it('uses native randomUUID when available', () => {
    const expected = '12345678-1234-4123-8123-123456789abc'
    expect(createUuid({ randomUUID: () => expected })).toBe(expected)
  })

  it('falls back to getRandomValues when randomUUID is unavailable', () => {
    const value = createUuid({ getRandomValues: (bytes) => { bytes.fill(42); return bytes } })
    expect(value).toMatch(uuidPattern)
  })

  it('still creates a UUID when the Web Crypto API is unavailable', () => {
    expect(createUuid(null)).toMatch(uuidPattern)
  })
})
