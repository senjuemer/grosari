import { getLocalScope } from './localScope'

export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
export function deviceKey(user) { return `grosari:device:v1:${getLocalScope(user).scopeKey}` }
export function cachedDevice(user, storage = globalThis.localStorage) {
  const scope = getLocalScope(user)
  try {
    const record = JSON.parse(storage.getItem(deviceKey(user)))
    return record?.storeId === scope.storeId && record.userId === scope.userId && record.status === 'active' && isUuid(record.deviceId) ? record : null
  } catch { return null }
}
