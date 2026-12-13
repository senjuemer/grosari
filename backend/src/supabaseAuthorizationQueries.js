import { getSupabaseRequestContext } from './supabaseRequestContext.js'
import { isSupportedEntityId, toBigIntId } from './supabaseClient.js'
import { CASHIER_PERMISSIONS, OWNER_PERMISSIONS } from './storeAuthorization.js'

export class SupabaseAuthorizationQueryError extends Error {
  constructor(kind, message, cause) {
    super(message)
    this.name = 'SupabaseAuthorizationQueryError'
    this.kind = kind
    if (cause) this.cause = cause
  }
}

function assertEntityId(value, label) {
  if (!isSupportedEntityId(value)) {
    throw new TypeError(`${label} must be a valid ID.`)
  }
}

function toDbId(value) {
  const numeric = toBigIntId(value)
  return numeric !== null ? numeric : value
}

function assertClient(client) {
  if (!client || typeof client.from !== 'function') {
    throw new TypeError('A Supabase query client is required.')
  }
}

async function runSingleQuery(query, kind, label) {
  try {
    const result = await query
    if (result?.error) {
      throw new SupabaseAuthorizationQueryError(kind, `Authorization ${label} query failed.`, result.error)
    }
    return result?.data ?? null
  } catch (error) {
    if (error instanceof SupabaseAuthorizationQueryError) throw error
    throw new SupabaseAuthorizationQueryError(kind, `Authorization ${label} query failed.`, error)
  }
}

function relationCode(value) {
  if (Array.isArray(value)) {
    if (value.length !== 1) return null
    return relationCode(value[0])
  }
  return typeof value?.code === 'string' ? value.code : null
}

export function createSupabaseAuthorizationQueries({ client, clientFactory } = {}) {
  if (!client && typeof clientFactory !== 'function') throw new TypeError('A request-scoped Supabase client factory is required.')
  if (client) assertClient(client)

  async function resolveClient(request) {
    if (typeof clientFactory === 'function') {
      const context = getSupabaseRequestContext(request)
      if (!context?.accessToken) throw new SupabaseAuthorizationQueryError('missing_request_credentials', 'Authorization request context is missing.')
      const scopedClient = await clientFactory({ request, accessToken: context.accessToken })
      assertClient(scopedClient)
      return scopedClient
    }
    return client
  }

  return {
    async getMembership({ userId, storeId, request }) {
      assertEntityId(userId, 'userId')
      assertEntityId(storeId, 'storeId')
      const queryClient = await resolveClient(request)
      const query = queryClient
        .from('users')
        .select('user_id,store_id,role,status')
        .eq('user_id', toDbId(userId))
        .eq('store_id', toDbId(storeId))
        .maybeSingle()
      const data = await runSingleQuery(query, 'membership_query_failed', 'membership')
      if (data === null) return null
      if (typeof data.role !== 'string' || typeof data.status !== 'string') {
        throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Membership data is incomplete.')
      }
      return { role: data.role, status: data.status }
    },

    async getStore({ storeId, request }) {
      assertEntityId(storeId, 'storeId')
      const queryClient = await resolveClient(request)
      const query = queryClient
        .from('store')
        .select('store_id')
        .eq('store_id', toDbId(storeId))
        .maybeSingle()
      const data = await runSingleQuery(query, 'store_query_failed', 'store')
      if (data === null) return null
      if (data.store_id === null || data.store_id === undefined) {
        throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Store data is incomplete.')
      }
      return { status: 'active' }
    },

    async getRolePermissions({ role }) {
      if (role !== 'owner' && role !== 'cashier') {
        throw new TypeError('role must be an existing store role.')
      }
      return role === 'owner' ? [...OWNER_PERMISSIONS] : [...CASHIER_PERMISSIONS]
    },
  }
}

