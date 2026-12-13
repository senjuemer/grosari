import { describe, expect, it, vi } from 'vitest'
import { AuthenticatedApiError, SupabaseSessionExpiredError, createAuthenticatedApiClient } from './authenticatedApi'

const origin = 'https://api.example.test'

function response(status, body = {}) {
  return { status, ok: status >= 200 && status < 300, json: async () => body }
}

describe('request-scoped authenticated API client', () => {
  it('sends the current session token only to the configured API origin', async () => {
    const fetchImpl = vi.fn(async () => response(200, { authenticated: true }))
    const client = createAuthenticatedApiClient({
      apiOrigin: origin,
      getAccessToken: async () => 'test-only-token',
      fetchImpl,
    })
    await expect(client.json('/api/auth/diagnostic')).resolves.toEqual({ authenticated: true })
    expect(fetchImpl).toHaveBeenCalledWith(`${origin}/api/auth/diagnostic`, expect.objectContaining({
      credentials: 'omit',
      headers: expect.objectContaining({ Authorization: 'Bearer test-only-token' }),
    }))
  })

  it('fails closed when the session is missing or expired without making a request', async () => {
    const fetchImpl = vi.fn()
    const client = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => null, fetchImpl })
    await expect(client.request('/api/auth/diagnostic')).rejects.toBeInstanceOf(SupabaseSessionExpiredError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sanitizes unauthorized and non-success responses', async () => {
    const unauthorized = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => 'token', fetchImpl: async () => response(401, { token: 'secret' }) })
    await expect(unauthorized.request('/api/auth/diagnostic')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })

    const failed = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => 'token', fetchImpl: async () => response(503, { detail: 'private server detail' }) })
    await expect(failed.request('/api/auth/diagnostic')).rejects.toBeInstanceOf(AuthenticatedApiError)
    await expect(failed.request('/api/auth/diagnostic')).rejects.not.toThrow(/private|secret|token/i)
  })

  it('sanitizes network and timeout failures without exposing underlying errors', async () => {
    const client = createAuthenticatedApiClient({
      apiOrigin: origin,
      getAccessToken: async () => 'secret-token',
      fetchImpl: async () => { throw new Error('timeout while sending Bearer secret-token') },
    })
    await expect(client.request('/api/inventory')).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
    await expect(client.request('/api/inventory')).rejects.not.toThrow(/timeout|secret-token|Bearer/i)
  })

  it('rejects caller-supplied Authorization and untrusted API origins', async () => {
    expect(() => createAuthenticatedApiClient({ apiOrigin: '', getAccessToken: async () => 'token' })).toThrow(/trusted.*origin/i)
    const client = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => 'token', fetchImpl: vi.fn() })
    await expect(client.request('/api/auth/diagnostic', { headers: { authorization: 'Bearer caller-token' } }))
      .rejects.toThrow(/managed by the Supabase session provider/i)
  })

  it('does not persist or expose the token through the client result', async () => {
    const client = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => 'secret-token', fetchImpl: async () => response(200, {}) })
    const result = await client.request('/api/auth/diagnostic')
    expect(result).not.toHaveProperty('accessToken')
    expect(JSON.stringify(result)).not.toMatch(/secret-token/)
  })
})
