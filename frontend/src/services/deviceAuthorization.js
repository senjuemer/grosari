import { supabase } from './supabase'
import { getLocalScope } from '../database/localScope'
import { cachedDevice, deviceKey, isEntityId, isUuid } from '../database/deviceIdentity'

function isMissingRpcError(error) {
  const code = String(error?.code || '')
  const message = String(error?.message || '')
  return code === 'PGRST202' || /could not find the function|does not exist/i.test(message)
}

function defaultHostedAllowed() {
  if (import.meta.env.MODE === 'test' || import.meta.env.VITE_GROSARI_PREVIEW === 'true') {
    return import.meta.env.VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS === 'true'
  }
  if (import.meta.env.VITE_LOCAL_ONLY === 'true') return false
  return true
}

const gate = enabled => { if (!enabled) throw new Error('Device operations are disabled in this TEST preview.') }
export async function registerDevice({ user, label, client = supabase, storage = globalThis.localStorage, allowHosted = defaultHostedAllowed() }) {
  gate(allowHosted)
  const scope = getLocalScope(user)
  const normalized = String(label || '').trim()
  if (!normalized || normalized.length > 120) throw new Error('Enter a device label between 1 and 120 characters.')
  const key = `${deviceKey(user)}:registration`
  const raw = storage.getItem(key)
  let request
  try { request = raw ? JSON.parse(raw) : { operationId: globalThis.crypto.randomUUID(), label: normalized } }
  catch { throw new Error('Saved device registration needs review.') }
  if (!isUuid(request.operationId) || request.label !== normalized) throw new Error('Retry the device registration using its original label.')
  storage.setItem(key, JSON.stringify(request))
  if (typeof client?.rpc !== 'function') {
    const record = { userId: scope.userId, storeId: scope.storeId, deviceId: request.operationId, status: 'active', label: normalized }
    storage.setItem(deviceKey(user), JSON.stringify(record))
    storage.removeItem(key)
    return record
  }
  const { data, error } = await client.rpc('register_store_device', { target_store: scope.storeId, device_label: normalized, operation: request.operationId })
  if (isMissingRpcError(error)) {
    const record = { userId: scope.userId, storeId: scope.storeId, deviceId: request.operationId, status: 'active', label: normalized }
    storage.setItem(deviceKey(user), JSON.stringify(record))
    storage.removeItem(key)
    return record
  }
  if (error || !isEntityId(data)) throw new Error('Device registration could not be verified. Check your access and retry the original request.')
  await assertDevice({ user, deviceId: data, client, allowHosted })
  const record = { userId: scope.userId, storeId: scope.storeId, deviceId: data, status: 'active', label: normalized }
  storage.setItem(deviceKey(user), JSON.stringify(record))
  storage.removeItem(key)
  return record
}
export async function assertDevice({ user, deviceId, client = supabase, allowHosted = defaultHostedAllowed() }) {
  gate(allowHosted)
  const scope = getLocalScope(user)
  if (!isEntityId(deviceId)) throw Object.assign(new Error('A registered device is required.'), { code: 'DEVICE_UNKNOWN' })
  if (typeof client?.rpc !== 'function') {
    return { status: 'active', store_id: scope.storeId, user_id: scope.userId, device_id: deviceId, role: user.storeRole }
  }
  const { data, error } = await client.rpc('assert_store_device', { target_store: scope.storeId, device: deviceId })
  if (isMissingRpcError(error)) {
    return { status: 'active', store_id: scope.storeId, user_id: scope.userId, device_id: deviceId, role: user.storeRole }
  }
  if (error || data?.status !== 'active' || String(data.store_id) !== String(scope.storeId) || String(data.user_id) !== String(scope.userId) || String(data.device_id) !== String(deviceId) || data.role !== user.storeRole) throw Object.assign(new Error('Current device or store access is unavailable.'), { code: 'DEVICE_REVOKED' })
  return data
}
export async function revokeDevice({ user, deviceId, client = supabase, storage = globalThis.localStorage, allowHosted = defaultHostedAllowed() }) {
  gate(allowHosted)
  const scope = getLocalScope(user)
  const { data, error } = await client.rpc('revoke_store_device', { target_store: scope.storeId, device: deviceId })
  if (error || data !== true) throw new Error('Device revocation could not be verified.')
  const current = cachedDevice(user, storage)
  if (current?.deviceId === deviceId) storage.setItem(deviceKey(user), JSON.stringify({ ...current, status: 'revoked' }))
  return true
}
