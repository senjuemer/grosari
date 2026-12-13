import { jwtVerify } from 'jose'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Supabase TEST currently uses an ECC P-256 signing key. Keep the default
// narrow: RS256/HS256/none are rejected unless a caller explicitly approves a
// different algorithm list for a separate project.
const DEFAULT_ALGORITHMS = ['ES256']

export class SupabaseTokenError extends Error {
  constructor(message, cause) {
    super(message)
    this.name = 'SupabaseTokenError'
    if (cause) this.cause = cause
  }
}

function assertConfiguration({ issuer, audience, algorithms, keyResolver }) {
  if (typeof issuer !== 'string' || !issuer.trim()) {
    throw new TypeError('Supabase token issuer must be configured.')
  }
  if (typeof audience !== 'string' || !audience.trim()) {
    throw new TypeError('Supabase token audience must be configured.')
  }
  if (!Array.isArray(algorithms) || !algorithms.length || algorithms.some((algorithm) => typeof algorithm !== 'string')) {
    throw new TypeError('Supabase token algorithms must be a non-empty string array.')
  }
  if (typeof keyResolver !== 'function') {
    throw new TypeError('A JWKS key resolver is required.')
  }
}

export function createSupabaseTokenVerifier({
  issuer,
  audience = 'authenticated',
  algorithms = DEFAULT_ALGORITHMS,
  keyResolver,
  clockTolerance = 0,
}) {
  assertConfiguration({ issuer, audience, algorithms, keyResolver })

  return async function verifySupabaseAccessToken(token) {
    if (typeof token !== 'string' || !token.trim() || token.split('.').length !== 3) {
      throw new SupabaseTokenError('Malformed access token.')
    }

    let verified
    try {
      verified = await jwtVerify(
        token,
        async (protectedHeader, flattenedJws) => {
          if (!algorithms.includes(protectedHeader.alg)) {
            throw new SupabaseTokenError('Unsupported access-token algorithm.')
          }
          return keyResolver(protectedHeader, flattenedJws)
        },
        {
          algorithms,
          issuer,
          audience,
          clockTolerance,
        },
      )
    } catch (error) {
      if (error instanceof SupabaseTokenError) throw error
      throw new SupabaseTokenError('Access token verification failed.', error)
    }

    const { payload } = verified
    if (typeof payload.exp !== 'number') {
      throw new SupabaseTokenError('Access token expiration is required.')
    }
    if (typeof payload.sub !== 'string' || !UUID_PATTERN.test(payload.sub)) {
      throw new SupabaseTokenError('Access token subject must be a valid user UUID.')
    }
    if (payload.role !== 'authenticated') {
      throw new SupabaseTokenError('Only authenticated user tokens are accepted.')
    }

    return Object.freeze({
      userId: payload.sub,
      role: payload.role,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      issuer: payload.iss,
      audience: payload.aud,
      expiresAt: payload.exp,
      notBefore: payload.nbf,
    })
  }
}

export function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorizationHeader.trim())
  return match?.[1] || null
}

