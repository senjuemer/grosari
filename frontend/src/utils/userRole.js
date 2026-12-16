/**
 * Case-insensitive role helpers for consistent Owner vs. Cashier detection
 * across desktop and mobile sessions.
 */

export function isOwnerRoleValue(value) {
  const normalized = String(value || '').trim().toLowerCase()
  return normalized === 'owner' || normalized === 'admin'
}

export function isOwnerUser(user) {
  if (!user || typeof user !== 'object') return false
  if (isOwnerRoleValue(user.role) || isOwnerRoleValue(user.storeRole)) {
    return true
  }
  if (Array.isArray(user.memberships) && user.memberships.length > 0) {
    const activeStoreId = user.storeId != null ? String(user.storeId) : null
    return user.memberships.some((membership) => {
      if (!membership || typeof membership !== 'object') return false
      if (activeStoreId && membership.storeId != null && String(membership.storeId) !== activeStoreId) {
        return false
      }
      return isOwnerRoleValue(membership.storeRole || membership.role)
    })
  }
  return false
}

export function normalizeUserRoleFields(user) {
  if (!user || typeof user !== 'object') return user
  const rawRole = String(user.role || '').trim().toLowerCase()
  const rawStoreRole = String(user.storeRole || '').trim().toLowerCase()

  if (rawRole === 'onboarding' || rawRole === 'store-selection') {
    return user
  }

  const normalizedMemberships = Array.isArray(user.memberships)
    ? user.memberships.map((m) => {
        if (!m || typeof m !== 'object') return m
        const mRole = isOwnerRoleValue(m.storeRole || m.role) ? 'owner' : 'cashier'
        return { ...m, storeRole: mRole }
      })
    : user.memberships

  const hasRoleSignal = Boolean(rawRole || rawStoreRole || (Array.isArray(normalizedMemberships) && normalizedMemberships.length > 0))
  if (!hasRoleSignal) return user

  const owner = isOwnerUser({ ...user, memberships: normalizedMemberships })
  const storeRole = owner ? 'owner' : 'cashier'
  const role = owner ? 'admin' : 'cashier'

  if (
    user.storeRole === storeRole
    && user.role === role
    && normalizedMemberships === user.memberships
  ) {
    return user
  }

  return {
    ...user,
    storeRole,
    role,
    ...(normalizedMemberships !== undefined ? { memberships: normalizedMemberships } : {}),
  }
}
