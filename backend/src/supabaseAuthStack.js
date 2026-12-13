import { createSupabaseTokenVerifier } from './supabaseTokenVerifier.js'
import { requireSupabaseAuth } from './requireSupabaseAuth.js'
import { requireStoreMembership, requireStorePermission } from './storeAuthorization.js'
import { createSupabaseAuthorizationRepository } from './supabaseAuthorizationRepository.js'
import { createSupabaseAuthorizationQueries } from './supabaseAuthorizationQueries.js'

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

export function createSupabaseAuthStack({ runtimeConfig, keyResolver, queryClientFactory } = {}) {
  validateRuntimeConfig(runtimeConfig)
  if (typeof keyResolver !== 'function') throw new TypeError('An injected JWKS key resolver is required.')
  if (typeof queryClientFactory !== 'function') throw new TypeError('A request-scoped Supabase query client factory is required.')

  const verifyAccessToken = createSupabaseTokenVerifier({
    issuer: runtimeConfig.supabase.issuer,
    audience: runtimeConfig.supabase.audience,
    algorithms: ['ES256'],
    keyResolver,
  })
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

