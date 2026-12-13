export function getLocalScope(user) {
  if (
    !user ||
    typeof user.id !== 'string' ||
    !user.id.trim() ||
    typeof user.storeId !== 'string' ||
    !user.storeId.trim() ||
    !['owner', 'cashier'].includes(user.storeRole)
  ) {
    throw new Error('A verified active account and store are required for local data.')
  }

  return Object.freeze({
    userId: user.id,
    storeId: user.storeId,
    scopeKey: `${user.storeId}:${user.id}`,
    storeRole: user.storeRole,
  })
}

export function scopedFields(scope) {
  if (!scope?.userId || !scope?.storeId || scope.scopeKey !== `${scope.storeId}:${scope.userId}`) {
    throw new Error('A verified active account and store are required for local data.')
  }
  return { userId: scope.userId, storeId: scope.storeId, scopeKey: scope.scopeKey }
}

export function belongsToScope(record, scope) {
  return Boolean(record && record.storeId === scope.storeId && record.userId === scope.userId && record.scopeKey === scope.scopeKey)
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
