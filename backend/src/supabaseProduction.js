/**
 * Production Supabase bootstrapper.
 *
 * Creates the auth stack and user-scoped clients for read-only hosted routes.
 * Every dependency is explicit
 * and injected — no service-role keys, no elevated clients, no shared
 * mutable state.
 */
import { createRemoteJWKSet } from 'jose'
import { createClient } from '@supabase/supabase-js'
import { createSupabaseAuthStack } from './supabaseAuthStack.js'
import { createUserScopedSupabaseClientFactory } from './supabaseInventoryReader.js'
import { createSupabaseDiagnosticRouter } from './routes/supabaseDiagnosticRouter.js'

export function bootstrapSupabaseProduction(runtimeConfig) {
  const { supabase } = runtimeConfig
  if (!supabase?.url || !supabase?.jwksUrl) {
    throw new Error('Supabase URL and JWKS configuration are required for production.')
  }
  const publishableKey = runtimeConfig.supabasePublishableKey
  if (!publishableKey?.startsWith('sb_publishable_')) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY is required for production Supabase mode.')
  }

  // JWKS key resolver — jose fetches and caches the public keys from the
  // Supabase auth endpoint. No service-role or secret key is involved.
  const keyResolver = createRemoteJWKSet(new URL(supabase.jwksUrl))

  // User-scoped client factory: every request gets an isolated Supabase
  // client pinned to the caller's access token. Never elevated.
  const clientFactory = createUserScopedSupabaseClientFactory({
    createClient,
    projectUrl: supabase.url,
    publishableKey,
  })

  // Auth stack: JWT verification → store membership → store permission.
  const authStack = createSupabaseAuthStack({
    runtimeConfig,
    keyResolver,
    queryClientFactory: clientFactory,
  })

  const diagnosticRouter = createSupabaseDiagnosticRouter({
    requireSupabaseAuth: authStack.requireSupabaseAuth,
  })

  return Object.freeze({
    authStack,
    clientFactory,
    diagnosticRouter,
  })
}
