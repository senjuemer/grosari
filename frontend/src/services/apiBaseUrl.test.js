import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PRODUCTION_API_URL,
  buildApiUrl,
  normalizeApiBaseUrl,
  resolveApiBaseUrl,
} from './apiBaseUrl'

describe('apiBaseUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('strips trailing slashes and trailing /api segments cleanly', () => {
    expect(normalizeApiBaseUrl('  https://grosari-backend.onrender.com/  ')).toBe('https://grosari-backend.onrender.com')
    expect(normalizeApiBaseUrl('https://grosari-backend.onrender.com/api')).toBe('https://grosari-backend.onrender.com')
    expect(normalizeApiBaseUrl('https://grosari-backend.onrender.com/api/')).toBe('https://grosari-backend.onrender.com')
    expect(normalizeApiBaseUrl('')).toBe('')
  })

  it('prefers VITE_API_BASE_URL over VITE_API_URL when configured', () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://custom-api.example.com/api/')
    vi.stubEnv('VITE_API_URL', 'https://legacy-api.example.com')

    expect(resolveApiBaseUrl()).toBe('https://custom-api.example.com')
    expect(buildApiUrl('/api/auth/signup')).toBe('https://custom-api.example.com/api/auth/signup')
    expect(buildApiUrl('api/health')).toBe('https://custom-api.example.com/api/health')
  })

  it('falls back to Render backend on grosari.vercel.app when env vars are unset', () => {
    expect(resolveApiBaseUrl({
      env: { VITE_API_BASE_URL: '', VITE_API_URL: '', VITE_LOCAL_ONLY: 'false', PROD: true },
      locationObj: { hostname: 'grosari.vercel.app' },
    })).toBe(DEFAULT_PRODUCTION_API_URL)

    expect(buildApiUrl('/api/auth/signup', {
      env: { VITE_API_BASE_URL: '', VITE_API_URL: '' },
      locationObj: { hostname: 'grosari-preview.vercel.app' },
    })).toBe(`${DEFAULT_PRODUCTION_API_URL}/api/auth/signup`)
  })

  it('falls back to Render backend for non-localhost PROD deployments unless local-only', () => {
    expect(resolveApiBaseUrl({
      env: { VITE_API_BASE_URL: '', VITE_API_URL: '', VITE_LOCAL_ONLY: 'false', PROD: true },
      locationObj: { hostname: 'pos.grosari.ph' },
    })).toBe(DEFAULT_PRODUCTION_API_URL)

    expect(resolveApiBaseUrl({
      env: { VITE_API_BASE_URL: '', VITE_API_URL: '', VITE_LOCAL_ONLY: 'true', PROD: true },
      locationObj: { hostname: 'pos.grosari.ph' },
    })).toBe('')

    expect(resolveApiBaseUrl({
      env: { VITE_API_BASE_URL: '', VITE_API_URL: '', VITE_LOCAL_ONLY: 'false', PROD: true },
      locationObj: { hostname: 'localhost' },
    })).toBe('')
  })
})
