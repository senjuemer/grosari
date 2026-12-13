import { describe, expect, it } from 'vitest'
import { apiUrl, normalizeApiOrigin } from './api'

describe('API URL configuration', () => {
  it('uses relative paths for local Vite proxy behavior when unset', () => {
    expect(normalizeApiOrigin('')).toBe('')
    expect(apiUrl('/api/health', '')).toBe('/api/health')
  })

  it('normalizes a clean HTTP(S) origin', () => {
    expect(normalizeApiOrigin('https://api.example.test/')).toBe('https://api.example.test')
    expect(apiUrl('/api/auth/me', 'https://api.example.test')).toBe('https://api.example.test/api/auth/me')
  })

  it.each([
    'not-a-url',
    'ftp://api.example.test',
    'https://user:pass@api.example.test',
    'https://api.example.test/api',
    'https://api.example.test?token=secret',
  ])('rejects unsafe API URL %s', (value) => {
    expect(() => normalizeApiOrigin(value)).toThrow()
  })

  it('rejects non-absolute API paths', () => {
    expect(() => apiUrl('api/health', '')).toThrow()
  })
})

