const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
import { getSupabaseRequestContext } from './supabaseRequestContext.js'

export class SupabaseAuthorizationQueryError extends Error {
  constructor(kind, message, cause) {
    super(message)
    this.name = 'SupabaseAuthorizationQueryError'
    this.kind = kind
    if (cause) this.cause = cause
  }
}

function assertUuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a valid UUID.`)
  }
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
      assertUuid(userId, 'userId')
      assertUuid(storeId, 'storeId')
      const queryClient = await resolveClient(request)
      const query = queryClient
        .from('store_memberships')
        .select('role,status')
        .eq('user_id', userId)
        .eq('store_id', storeId)
        .maybeSingle()
      const data = await runSingleQuery(query, 'membership_query_failed', 'membership')
      if (data === null) return null
      if (typeof data.role !== 'string' || typeof data.status !== 'string') {
        throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Membership data is incomplete.')
      }
      return { role: data.role, status: data.status }
    },

    async getStore({ storeId, request }) {
      assertUuid(storeId, 'storeId')
      const queryClient = await resolveClient(request)
      const query = queryClient
        .from('stores')
        .select('status')
        .eq('id', storeId)
        .maybeSingle()
      const data = await runSingleQuery(query, 'store_query_failed', 'store')
      if (data === null) return null
      if (typeof data.status !== 'string') {
        throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Store data is incomplete.')
      }
      return { status: data.status }
    },

    async getRolePermissions({ role, request }) {
      if (role !== 'owner' && role !== 'cashier') {
        throw new TypeError('role must be an existing store role.')
      }
      const queryClient = await resolveClient(request)
      const query = queryClient
        .from('role_permissions')
        .select('roles!inner(code),permissions!inner(code)')
        .eq('roles.code', role)
      const data = await runSingleQuery(query, 'permission_query_failed', 'role-permission')
      if (data === null) return []
      if (!Array.isArray(data)) {
        throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Role-permission data is incomplete.')
      }

      const permissions = []
      for (const row of data) {
        const roleCode = relationCode(row.roles)
        const permissionCode = relationCode(row.permissions)
        if (!roleCode || !permissionCode || roleCode !== role) {
          throw new SupabaseAuthorizationQueryError('incomplete_authorization_data', 'Role-permission data is incomplete.')
        }
        permissions.push(permissionCode)
      }
      return [...new Set(permissions)]
    },
  }
}

