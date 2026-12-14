import { buildApiUrl, resolveApiBaseUrl } from './apiBaseUrl'
import { getApiSessionToken } from './mobilePinAuth'

export const MIN_SYNC_INTERVAL_MINUTES = 10
export const MAX_SYNC_INTERVAL_MINUTES = 24 * 60 // 1,440 minutes (24 hours)
export const DEFAULT_SYNC_INTERVAL_MINUTES = 10

export const SYNC_INTERVAL_PRESETS = [
  { id: '10m', label: 'Every 10 minutes', minutes: 10 },
  { id: '30m', label: 'Every 30 minutes', minutes: 30 },
  { id: '1h', label: 'Every 1 hour', minutes: 60 },
  { id: '6h', label: 'Every 6 hours', minutes: 360 },
  { id: '12h', label: 'Every 12 hours', minutes: 720 },
  { id: '24h', label: 'Every 24 hours', minutes: 1440 },
]

const SCHEDULE_STORAGE_PREFIX = 'grosari:sync-schedule:v1:'

function scheduleStorageKey(storeId) {
  return `${SCHEDULE_STORAGE_PREFIX}${storeId}`
}

export function toSyncIntervalMinutes(value, unit = 'minutes') {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return NaN
  if (unit === 'hours') {
    return Math.round(numeric * 60)
  }
  return Math.round(numeric)
}

export function validateSyncIntervalMinutes(minutes) {
  const num = Number(minutes)
  if (!Number.isInteger(num) || num < MIN_SYNC_INTERVAL_MINUTES || num > MAX_SYNC_INTERVAL_MINUTES) {
    throw new Error('Sync interval must be between 10 minutes and 24 hours.')
  }
  return num
}

export function formatSyncIntervalLabel(minutes) {
  const safe = Number.isInteger(minutes) && minutes >= MIN_SYNC_INTERVAL_MINUTES && minutes <= MAX_SYNC_INTERVAL_MINUTES
    ? minutes
    : DEFAULT_SYNC_INTERVAL_MINUTES
  if (safe % 60 === 0) {
    const hrs = safe / 60
    return hrs === 1 ? 'Every 1 hour' : `Every ${hrs} hours`
  }
  return `Every ${safe} minutes`
}

export function getStoreSyncSchedule(storeId, storage = globalThis.localStorage) {
  if (!storeId) {
    return { enabled: true, intervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES, updatedAt: null }
  }
  try {
    const raw = storage?.getItem(scheduleStorageKey(storeId))
    if (!raw) {
      return { enabled: true, intervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES, updatedAt: null }
    }
    const parsed = JSON.parse(raw)
    const validMinutes = validateSyncIntervalMinutes(parsed?.intervalMinutes)
    return {
      enabled: parsed?.enabled !== false,
      intervalMinutes: validMinutes,
      updatedAt: parsed?.updatedAt || null,
    }
  } catch {
    return { enabled: true, intervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES, updatedAt: null }
  }
}

export function persistStoreSyncScheduleLocally(
  { storeId, enabled = true, intervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES, updatedAt = new Date().toISOString() },
  storage = globalThis.localStorage,
) {
  if (!storeId) return null
  const validMinutes = validateSyncIntervalMinutes(intervalMinutes)
  const record = {
    enabled: Boolean(enabled),
    intervalMinutes: validMinutes,
    updatedAt,
  }
  try {
    storage?.setItem(scheduleStorageKey(storeId), JSON.stringify(record))
  } catch {
    /* ignore storage quota limits */
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('grosari:sync-schedule-updated', { detail: { storeId, ...record } }))
  }
  return record
}

export async function saveStoreSyncSchedule({
  storeId,
  enabled = true,
  intervalMinutes,
  syncRemote = true,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!storeId) throw new Error('Active store is required to update sync schedule.')
  const validMinutes = validateSyncIntervalMinutes(intervalMinutes)
  const localSaved = persistStoreSyncScheduleLocally({
    storeId,
    enabled,
    intervalMinutes: validMinutes,
    updatedAt: new Date().toISOString(),
  })

  const token = getApiSessionToken()
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (syncRemote && token && isOnline && typeof fetchImpl === 'function' && resolveApiBaseUrl({})) {
    try {
      const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(storeId)}/sync/schedule`), {
        method: 'PATCH',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ enabled: Boolean(enabled), intervalMinutes: validMinutes }),
      })
      if (response?.ok) {
        const remote = await response.json().catch(() => null)
        if (remote?.intervalMinutes) {
          return persistStoreSyncScheduleLocally({
            storeId,
            enabled: remote.enabled !== false,
            intervalMinutes: remote.intervalMinutes,
            updatedAt: remote.updatedAt || new Date().toISOString(),
          })
        }
      }
    } catch {
      /* retain locally saved schedule offline */
    }
  }

  return localSaved
}

export async function fetchStoreSyncSchedule({ storeId, fetchImpl = globalThis.fetch } = {}) {
  if (!storeId) return getStoreSyncSchedule(null)
  const local = getStoreSyncSchedule(storeId)
  const token = getApiSessionToken()
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (!token || !isOnline || typeof fetchImpl !== 'function' || !resolveApiBaseUrl({})) {
    return local
  }
  try {
    const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(storeId)}/sync/schedule`), {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    })
    if (response?.ok) {
      const remote = await response.json().catch(() => null)
      if (remote && Number.isInteger(Number(remote.intervalMinutes))) {
        return persistStoreSyncScheduleLocally({
          storeId,
          enabled: remote.enabled !== false,
          intervalMinutes: Number(remote.intervalMinutes),
          updatedAt: remote.updatedAt || null,
        })
      }
    }
  } catch {
    /* retain cached schedule */
  }
  return local
}

export function isLocalDesktopBackendOrigin(apiOrigin = resolveApiBaseUrl({})) {
  const raw = String(apiOrigin || '').trim()
  if (!raw) {
    if (typeof window !== 'undefined') {
      const host = String(window.location?.hostname || '').toLowerCase()
      return host === 'localhost' || host === '127.0.0.1' || host === '::1'
    }
    return false
  }
  try {
    const parsed = new URL(raw)
    const hostname = parsed.hostname.toLowerCase()
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

export function isLocalDesktopMysqlEnvironment(dualDbStatus = null, apiOrigin = resolveApiBaseUrl({})) {
  if (!isLocalDesktopBackendOrigin(apiOrigin)) {
    return false
  }
  if (!dualDbStatus || typeof dualDbStatus !== 'object') {
    return false
  }
  return Boolean(dualDbStatus.isLocalDesktopMysqlEnv || dualDbStatus.mysqlMirrorEnabled)
}
