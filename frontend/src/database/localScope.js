function normalizeScopeId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && value.trim()) return value.trim()
  return ''
}

export function getLocalScope(user) {
  const userId = normalizeScopeId(user?.id ?? user?.user_id)
  const storeId = normalizeScopeId(user?.storeId ?? user?.store_id)
  if (
    !user ||
    !userId ||
    !storeId ||
    !['owner', 'cashier'].includes(user.storeRole)
  ) {
    throw new Error('A verified active account and store are required for local data.')
  }

  return Object.freeze({
    userId,
    storeId,
    scopeKey: `${storeId}:${userId}`,
    storeRole: user.storeRole,
  })
}

export function scopedFields(scope) {
  const userId = normalizeScopeId(scope?.userId)
  const storeId = normalizeScopeId(scope?.storeId)
  if (!userId || !storeId || scope.scopeKey !== `${storeId}:${userId}`) {
    throw new Error('A verified active account and store are required for local data.')
  }
  return { userId, storeId, scopeKey: scope.scopeKey }
}

export function belongsToScope(record, scope) {
  return Boolean(record && normalizeScopeId(record.storeId) === scope.storeId && normalizeScopeId(record.userId) === scope.userId && record.scopeKey === scope.scopeKey)
}

export function createSecureUuid(cryptoProvider = globalThis.crypto) {
  if (typeof cryptoProvider?.randomUUID === 'function') return cryptoProvider.randomUUID()
  if (typeof cryptoProvider?.getRandomValues !== 'function') {
    throw new Error('Secure random IDs are unavailable; this sale cannot be saved safely.')
  }
  const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
