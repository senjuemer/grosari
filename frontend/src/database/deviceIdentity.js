import { getLocalScope } from './localScope'

export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
export const isBigIntId = value => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) || (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim()))
export const toBigIntId = value => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}
export const isEntityId = value => isUuid(value) || isBigIntId(value)
export function deviceKey(user) { return `grosari:device:v1:${getLocalScope(user).scopeKey}` }
export function cachedDevice(user, storage = globalThis.localStorage) {
  const scope = getLocalScope(user)
  try {
    const record = JSON.parse(storage.getItem(deviceKey(user)))
    return String(record?.storeId ?? '') === scope.storeId && String(record.userId ?? '') === scope.userId && record.status === 'active' && isEntityId(record.deviceId) ? record : null
  } catch { return null }
}
