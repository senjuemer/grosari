import {
  CASHIER_PERMISSIONS,
  OWNER_PERMISSIONS,
} from './storeAuthorization.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KNOWN_ROLES = new Set(['owner', 'cashier'])
const KNOWN_PERMISSIONS = new Set([...OWNER_PERMISSIONS])

function assertUuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a valid UUID.`)
  }
}

function assertQueries(queries) {
  for (const name of ['getMembership', 'getStore', 'getRolePermissions']) {
    if (typeof queries?.[name] !== 'function') {
      throw new TypeError(`Authorization query ${name} is required.`)
    }
  }
}

function rolePermissions(role, permissions) {
  const allowed = role === 'owner' ? OWNER_PERMISSIONS : CASHIER_PERMISSIONS
  if (!KNOWN_ROLES.has(role)) return []
  if (!Array.isArray(permissions)) return []
  return [...new Set(permissions.filter((permission) => allowed.has(permission) && KNOWN_PERMISSIONS.has(permission)))]
}

/**
 * The query interface is intentionally injected. A production Supabase adapter
 * can implement these methods with a user-scoped client/RLS or an approved
 * server-side repository. This module never creates a service-role client and
 * never caches authorization decisions.
 */
export function createSupabaseAuthorizationRepository({ queries } = {}) {
  assertQueries(queries)

  return {
    async getStoreAccess({ userId, storeId, request }) {
      assertUuid(userId, 'userId')
      assertUuid(storeId, 'storeId')

      const membershipArgs = request ? { userId, storeId, request } : { userId, storeId }
      const storeArgs = request ? { storeId, request } : { storeId }
      const [membership, store] = await Promise.all([
        queries.getMembership(membershipArgs),
        queries.getStore(storeArgs),
      ])

      if (!membership || !store) {
        return { membership: membership || null, store: store || null, permissions: [] }
      }

      const role = membership.role
      const permissions = KNOWN_ROLES.has(role)
        ? rolePermissions(role, await queries.getRolePermissions(request ? { role, request } : { role }))
        : []

      return {
        membership: { role, status: membership.status },
        store: { status: store.status },
        permissions,
      }
    },

    async hasPermission({ userId, storeId, permission, request }) {
      if (typeof permission !== 'string' || !KNOWN_PERMISSIONS.has(permission)) {
        throw new TypeError('permission must be an existing permission code.')
      }
      const access = await this.getStoreAccess({ userId, storeId, request })
      return access.membership?.status === 'active'
        && access.store?.status === 'active'
        && access.permissions.includes(permission)
    },
  }
}

