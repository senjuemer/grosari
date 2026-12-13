import { clearSupabaseRequestContext } from './supabaseRequestContext.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const OWNER_PERMISSIONS = new Set([
  'catalog.read',
  'catalog.write',
  'sales.create',
  'sales.read_own',
  'customers.read',
  'customers.write',
  'credit.collect',
  'reports.read',
  'inventory.adjust',
  'staff.manage',
  'settings.manage',
  'finance.manage',
])

export const CASHIER_PERMISSIONS = new Set([
  'catalog.read',
  'sales.create',
  'sales.read_own',
  'customers.read',
  'customers.write',
  'credit.collect',
])

const ALL_PERMISSIONS = new Set([...OWNER_PERMISSIONS])

export class StoreAuthorizationInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StoreAuthorizationInputError'
  }
}

function readPath(request, path) {
  return path.split('.').reduce((value, part) => value?.[part], request)
}

export function storeIdSourceFromPaths(...paths) {
  if (!paths.length || paths.some((path) => typeof path !== 'string' || !path.trim())) {
    throw new TypeError('At least one route-specific store ID source is required.')
  }

  return (request) => {
    const values = paths
      .map((path) => readPath(request, path)?.toString().trim().toLowerCase())
      .filter(Boolean)
    const unique = [...new Set(values)]
    if (unique.length === 0) throw new StoreAuthorizationInputError('A store ID is required.')
    if (unique.length > 1) throw new StoreAuthorizationInputError('Conflicting store IDs were provided.')
    if (!UUID_PATTERN.test(unique[0])) throw new StoreAuthorizationInputError('The store ID is invalid.')
    return unique[0]
  }
}

function assertPermissionCode(permission) {
  if (typeof permission !== 'string' || !ALL_PERMISSIONS.has(permission)) {
    throw new TypeError('An existing store permission code is required.')
  }
}

function readIdentity(request, response) {
  const userId = request?.supabaseAuth?.userId
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
    response.status(401).json({ message: 'Authentication is required.' })
    return null
  }
  return userId
}

function deny(request, response) {
  clearSupabaseRequestContext(request)
  return response.status(403).json({ message: 'You are not authorized for this store.' })
}

async function loadStoreAccess(authorizationService, userId, storeId, request) {
  return authorizationService.getStoreAccess({ userId, storeId, request })
}

function hasActiveMembership(access) {
  return access?.membership?.status === 'active'
    && (access.membership.role === 'owner' || access.membership.role === 'cashier')
    && access?.store?.status === 'active'
}

function roleAllowsPermission(role, permission) {
  if (role === 'owner') return OWNER_PERMISSIONS.has(permission)
  if (role === 'cashier') return CASHIER_PERMISSIONS.has(permission)
  return false
}

function hasPermission(access, permission) {
  const permissions = access?.permissions
  return Array.isArray(permissions)
    ? permissions.includes(permission)
    : permissions instanceof Set && permissions.has(permission)
}

export function requireStoreMembership({ authorizationService, storeIdSource } = {}) {
  if (!authorizationService || typeof authorizationService.getStoreAccess !== 'function') {
    throw new TypeError('An authorization service with getStoreAccess is required.')
  }
  if (typeof storeIdSource !== 'function') {
    throw new TypeError('A route-specific store ID source is required.')
  }

  return async function storeMembershipMiddleware(request, response, next) {
    const userId = readIdentity(request, response)
    if (!userId) return undefined

    let storeId
    try {
      storeId = storeIdSource(request)
    } catch (error) {
      if (error instanceof StoreAuthorizationInputError) {
        clearSupabaseRequestContext(request)
        return response.status(400).json({ message: error.message })
      }
      return next(error)
    }

    try {
      const access = await loadStoreAccess(authorizationService, userId, storeId, request)
      if (!hasActiveMembership(access)) return deny(request, response)
      request.storeAuthorization = Object.freeze({ storeId, role: access.membership.role })
      return next()
    } catch (error) {
      clearSupabaseRequestContext(request)
      return next(error)
    }
  }
}

export function requireStorePermission({ authorizationService, storeIdSource, permission } = {}) {
  assertPermissionCode(permission)
  if (!authorizationService || typeof authorizationService.getStoreAccess !== 'function') {
    throw new TypeError('An authorization service with getStoreAccess is required.')
  }
  if (typeof storeIdSource !== 'function') {
    throw new TypeError('A route-specific store ID source is required.')
  }

  return async function storePermissionMiddleware(request, response, next) {
    const userId = readIdentity(request, response)
    if (!userId) return undefined

    let storeId
    try {
      storeId = storeIdSource(request)
    } catch (error) {
      if (error instanceof StoreAuthorizationInputError) {
        clearSupabaseRequestContext(request)
        return response.status(400).json({ message: error.message })
      }
      return next(error)
    }

    try {
      const access = await loadStoreAccess(authorizationService, userId, storeId, request)
      if (!hasActiveMembership(access)) return deny(request, response)
      if (!roleAllowsPermission(access.membership.role, permission) || !hasPermission(access, permission)) {
        return deny(request, response)
      }
      request.storeAuthorization = Object.freeze({ storeId, role: access.membership.role, permission })
      return next()
    } catch (error) {
      clearSupabaseRequestContext(request)
      return next(error)
    }
  }
}

