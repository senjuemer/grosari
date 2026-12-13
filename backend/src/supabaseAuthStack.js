import { decodeProtectedHeader, jwtVerify } from 'jose'
import { createSupabaseTokenVerifier, SupabaseTokenError } from './supabaseTokenVerifier.js'
import { requireSupabaseAuth } from './requireSupabaseAuth.js'
import { requireStoreMembership, requireStorePermission } from './storeAuthorization.js'
import { createSupabaseAuthorizationRepository } from './supabaseAuthorizationRepository.js'
import { createSupabaseAuthorizationQueries } from './supabaseAuthorizationQueries.js'
import { isSupportedEntityId } from './supabaseClient.js'

function validateRuntimeConfig(runtimeConfig) {
  const supabase = runtimeConfig?.supabase
  if (runtimeConfig?.backendMode !== 'supabase') throw new Error('Supabase auth stack requires BACKEND_MODE=supabase.')
  if (!supabase?.url || !supabase?.issuer || !supabase?.audience || !supabase?.jwksUrl) throw new Error('Complete Supabase URL, issuer, audience and JWKS configuration is required.')
  const project = new URL(supabase.url)
  const issuer = new URL(supabase.issuer)
  const jwks = new URL(supabase.jwksUrl)
  if (project.protocol !== 'https:' || issuer.href !== `${project.toString().replace(/\/$/, '')}/auth/v1` || supabase.audience !== 'authenticated') {
    throw new Error('Supabase issuer and audience do not match the trusted project configuration.')
  }
  if (jwks.protocol !== 'https:' || jwks.origin !== project.origin || jwks.pathname !== '/auth/v1/.well-known/jwks.json' || jwks.search || jwks.hash) {
    throw new Error('Supabase JWKS URL is not on the trusted project endpoint allowlist.')
  }
}

async function verifyInternalHs256Token(token, internalSecret) {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(internalSecret), {
    algorithms: ['HS256'],
  })
  if (typeof payload.exp !== 'number' || !isSupportedEntityId(payload.sub) || payload.role !== 'authenticated') {
    throw new SupabaseTokenError('Invalid session token.')
  }
  return Object.freeze({
    userId: String(payload.sub),
    role: payload.role,
    issuer: payload.iss,
    audience: payload.aud,
    expiresAt: payload.exp,
    notBefore: payload.nbf,
  })
}

export function createSupabaseAuthStack({ runtimeConfig, keyResolver, queryClientFactory } = {}) {
  validateRuntimeConfig(runtimeConfig)
  if (typeof keyResolver !== 'function') throw new TypeError('An injected JWKS key resolver is required.')
  if (typeof queryClientFactory !== 'function') throw new TypeError('A request-scoped Supabase query client factory is required.')

  const verifySupabaseEs256 = createSupabaseTokenVerifier({
    issuer: runtimeConfig.supabase.issuer,
    audience: runtimeConfig.supabase.audience,
    algorithms: ['ES256'],
    keyResolver,
  })
  const internalSecret = runtimeConfig?.otp?.tokenSecret || runtimeConfig?.jwtSecret || ''
  const verifyAccessToken = async (token) => {
    if (internalSecret && typeof token === 'string' && token.split('.').length === 3) {
      let header
      try {
        header = decodeProtectedHeader(token)
      } catch {
        throw new SupabaseTokenError('Malformed access token.')
      }
      if (header?.alg === 'HS256') {
        try {
          return await verifyInternalHs256Token(token, internalSecret)
        } catch (error) {
          if (error instanceof SupabaseTokenError) throw error
          throw new SupabaseTokenError('Access token verification failed.', error)
        }
      }
    }
    return verifySupabaseEs256(token)
  }
  const queries = createSupabaseAuthorizationQueries({ clientFactory: queryClientFactory })
  const authorizationService = createSupabaseAuthorizationRepository({ queries })

  return Object.freeze({
    verifyAccessToken,
    requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken }),
    requireStoreMembership: (storeIdSource) => requireStoreMembership({ authorizationService, storeIdSource }),
    requireStorePermission: (storeIdSource, permission) => requireStorePermission({ authorizationService, storeIdSource, permission }),
    authorizationService,
  })
}

/**
 * Auth stack for offline MySQL desktop mode (`BACKEND_MODE=mysql`), validating HS256
 * PIN session tokens and authorizing strictly against MySQL `users` & `store`.
 */
export function createMysqlAuthStack({ runtimeConfig, queryClientFactory } = {}) {
  if (typeof queryClientFactory !== 'function') throw new TypeError('A MySQL query client factory is required.')
  const internalSecret = runtimeConfig?.otp?.tokenSecret || runtimeConfig?.jwtSecret || ''
  if (!internalSecret) throw new TypeError('A signing secret is required for MySQL auth stack.')

  const verifyAccessToken = async (token) => {
    if (typeof token !== 'string' || !token.trim() || token.split('.').length !== 3) {
      throw new SupabaseTokenError('Malformed access token.')
    }
    let header
    try {
      header = decodeProtectedHeader(token)
    } catch {
      throw new SupabaseTokenError('Malformed access token.')
    }
    if (header?.alg !== 'HS256') {
      throw new SupabaseTokenError('Unsupported access-token algorithm.')
    }
    try {
      return await verifyInternalHs256Token(token, internalSecret)
    } catch (error) {
      if (error instanceof SupabaseTokenError) throw error
      throw new SupabaseTokenError('Access token verification failed.', error)
    }
  }

  const queries = createSupabaseAuthorizationQueries({ clientFactory: queryClientFactory })
  const authorizationService = createSupabaseAuthorizationRepository({ queries })

  return Object.freeze({
    verifyAccessToken,
    requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken }),
    requireStoreMembership: (storeIdSource) => requireStoreMembership({ authorizationService, storeIdSource }),
    requireStorePermission: (storeIdSource, permission) => requireStorePermission({ authorizationService, storeIdSource, permission }),
    authorizationService,
  })
}

