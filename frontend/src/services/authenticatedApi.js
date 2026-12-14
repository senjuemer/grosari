import { apiUrl, normalizeApiOrigin } from './api.js'
import { resolveApiBaseUrl } from './apiBaseUrl.js'

function readStoredApiToken() {
  try {
    const token = globalThis.sessionStorage?.getItem('grosari:api-token')
      || globalThis.localStorage?.getItem('grosari:api-token')
    return typeof token === 'string' && token.trim() ? token.trim() : null
  } catch {
    return null
  }
}

export class SupabaseSessionExpiredError extends Error {
  constructor() {
    super('Your Supabase session is missing or expired. Sign in again.')
    this.name = 'SupabaseSessionExpiredError'
    this.code = 'SESSION_EXPIRED'
    this.status = 401
  }
}

export class AuthenticatedApiError extends Error {
  constructor(status, code = status === 401 ? 'UNAUTHORIZED' : 'API_REQUEST_FAILED') {
    super(status === 401
      ? 'The API session is no longer authorized.'
      : status === 0
        ? 'The API request could not be completed.'
        : `The API request failed with status ${status}.`)
    this.name = 'AuthenticatedApiError'
    this.status = status
    this.code = code
  }
}

function hasAuthorizationHeader(headers) {
  return Object.keys(headers || {}).some((name) => name.toLowerCase() === 'authorization')
}

export function createAuthenticatedApiClient({ getAccessToken, apiOrigin = resolveApiBaseUrl(), fetchImpl = globalThis.fetch } = {}) {
  if (typeof getAccessToken !== 'function') throw new TypeError('A Supabase session access-token provider is required.')
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.')
  const trustedOrigin = normalizeApiOrigin(apiOrigin)
  if (!trustedOrigin) throw new Error('A trusted VITE_API_URL origin is required for authenticated API requests.')

  return Object.freeze({
    async request(path, options = {}) {
      const headers = typeof Headers !== 'undefined' && options.headers instanceof Headers
        ? Object.fromEntries(options.headers.entries())
        : { ...(options.headers || {}) }
      if (hasAuthorizationHeader(headers)) throw new TypeError('Authorization is managed by the Supabase session provider.')

      const providerToken = await getAccessToken()
      const accessToken = (typeof providerToken === 'string' && providerToken.trim())
        ? providerToken.trim()
        : readStoredApiToken()
      if (typeof accessToken !== 'string' || !accessToken.trim()) throw new SupabaseSessionExpiredError()

      let response
      try {
        response = await fetchImpl(apiUrl(path, trustedOrigin), {
          ...options,
          credentials: 'omit',
          headers: {
            Accept: 'application/json',
            ...headers,
            Authorization: `Bearer ${accessToken}`,
          },
        })
      } catch {
        throw new AuthenticatedApiError(0, 'NETWORK_ERROR')
      }

      if (response.status === 401) throw new AuthenticatedApiError(401)
      if (!response.ok) throw new AuthenticatedApiError(response.status)
      return response
    },
    async json(path, options = {}) {
      const response = await this.request(path, options)
      return response.json()
    },
  })
}
