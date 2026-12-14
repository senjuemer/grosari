/**
 * Production Supabase bootstrapper.
 *
 * Creates the auth stack and Supabase clients for the 10-table schema.
 * Supports `sb_secret_...` and legacy `service_role` keys via
 * `SUPABASE_SERVICE_ROLE_KEY` alongside `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.
 */
import { createRemoteJWKSet } from 'jose'
import { createClient } from '@supabase/supabase-js'
import { createSupabaseAuthStack } from './supabaseAuthStack.js'
import { createUserScopedSupabaseClientFactory } from './supabaseInventoryReader.js'
import { createSupabaseDiagnosticRouter } from './routes/supabaseDiagnosticRouter.js'
import { createSupabaseBackendClient, isValidPublishableKey, isValidServiceRoleKey } from './supabaseClient.js'
import { createMysql10TableClient, isSupabaseUnreachableError } from './mysql10TableService.js'

function wrapBuilderWithFallback(initialSupaBuilder, mysqlClient, table) {
  let supaBuilder = initialSupaBuilder
  const ops = []
  let terminal = null
  const replay = (targetBuilder) => {
    let b = targetBuilder
    for (const [method, args] of ops) {
      b = b[method](...args)
    }
    return terminal ? b[terminal.method](...terminal.args) : b
  }
  const handleResult = async (supaPromise) => {
    try {
      const res = await supaPromise
      if (res?.error && isSupabaseUnreachableError(res.error)) {
        return replay(mysqlClient.from(table))
      }
      return res
    } catch (err) {
      if (isSupabaseUnreachableError(err)) {
        return replay(mysqlClient.from(table))
      }
      throw err
    }
  }
  const step = (method) => (...args) => {
    ops.push([method, args])
    supaBuilder = supaBuilder[method](...args)
    return proxy
  }
  const proxy = {
    select: step('select'),
    insert: step('insert'),
    upsert: step('upsert'),
    update: step('update'),
    delete: step('delete'),
    eq: step('eq'),
    is: step('is'),
    in: step('in'),
    gt: step('gt'),
    gte: step('gte'),
    lte: step('lte'),
    ilike: step('ilike'),
    order: step('order'),
    limit: step('limit'),
    range: step('range'),
    single() { terminal = { method: 'single', args: [] }; return handleResult(supaBuilder.single()) },
    maybeSingle() { terminal = { method: 'maybeSingle', args: [] }; return handleResult(supaBuilder.maybeSingle()) },
    then(resolve, reject) { return handleResult(supaBuilder).then(resolve, reject) },
    catch(fn) { return handleResult(supaBuilder).catch(fn) },
  }
  return proxy
}

export function wrapSupabaseClientWithMysqlFallback({ supabaseClient, mysqlClient } = {}) {
  if (!mysqlClient) return supabaseClient
  if (!supabaseClient) return mysqlClient
  return {
    storage: supabaseClient.storage,
    auth: supabaseClient.auth,
    from(table) {
      return wrapBuilderWithFallback(supabaseClient.from(table), mysqlClient, table)
    },
  }
}

export function bootstrapSupabaseProduction(runtimeConfig, { mysqlPool = null } = {}) {
  const { supabase } = runtimeConfig
  if (!supabase?.url || !supabase?.jwksUrl) {
    throw new Error('Supabase URL and JWKS configuration are required for production.')
  }
  const publishableKey = runtimeConfig.supabasePublishableKey
  const serviceRoleKey = runtimeConfig.supabaseServiceRoleKey || supabase.serviceRoleKey || ''
  if (!isValidPublishableKey(publishableKey) && !isValidServiceRoleKey(serviceRoleKey)) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY or SUPABASE_SERVICE_ROLE_KEY is required for Supabase mode.')
  }

  const keyResolver = createRemoteJWKSet(new URL(supabase.jwksUrl))

  const primaryFactory = isValidServiceRoleKey(serviceRoleKey)
    ? ({ accessToken } = {}) =>
      createSupabaseBackendClient({
        supabaseUrl: supabase.url,
        serviceRoleKey,
        publishableKey,
        accessToken,
        createClientImpl: createClient,
      })
    : createUserScopedSupabaseClientFactory({
      createClient,
      projectUrl: supabase.url,
      publishableKey,
    })

  const mysqlFallbackClient = mysqlPool ? createMysql10TableClient({ pool: mysqlPool, defaultSyncStatus: 'pending' }) : null
  const clientFactory = mysqlFallbackClient
    ? ({ accessToken } = {}) => wrapSupabaseClientWithMysqlFallback({
      supabaseClient: primaryFactory({ accessToken }),
      mysqlClient: mysqlFallbackClient,
    })
    : primaryFactory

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
    primaryClientFactory: primaryFactory,
    diagnosticRouter,
  })
}
