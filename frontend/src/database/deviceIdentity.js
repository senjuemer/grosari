import { getLocalScope } from './localScope'

export const MAX_INT32 = 2_147_483_647
export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
export const isIntId = value => {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 && value <= MAX_INT32
  if (typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_INT32
  }
  return false
}
export const toIntId = value => (isIntId(value) ? Number(typeof value === 'string' ? value.trim() : value) : null)
export const isBigIntId = isIntId
export const toBigIntId = toIntId
export const isEntityId = value => isUuid(value) || isIntId(value)
export function deviceKey(user) { return `grosari:device:v1:${getLocalScope(user).scopeKey}` }
export function cachedDevice(user, storage = globalThis.localStorage) {
  const scope = getLocalScope(user)
  try {
    const record = JSON.parse(storage.getItem(deviceKey(user)))
    return String(record?.storeId ?? '') === scope.storeId && String(record.userId ?? '') === scope.userId && record.status === 'active' && isEntityId(record.deviceId) ? record : null
  } catch { return null }
}
