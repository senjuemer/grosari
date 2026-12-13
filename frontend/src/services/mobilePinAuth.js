import { db } from '../database/localDb'
import { createSecureUuid } from '../database/localScope'
import { isLocalOnlyMode, supabase } from './supabase'
import {
  isValidPin,
  normalizePhMobile,
} from '../utils/phMobile'
import { buildFullName, formatFullName, normalizeNamePart } from '../utils/name'

export const LOCKOUT_MAX_ATTEMPTS = 5
export const LOCKOUT_DURATION_MS = 3 * 60_000
const PBKDF2_ITERATIONS = 100_000
const AUTH_DEVICE_ID_KEY = 'grosari:auth-device-id:v1'
const PIN_LOCKOUT_PREFIX = 'grosari:pin-lockout:v1:'
const ACTIVE_PIN_LOCKOUT_KEY = 'grosari:active-pin-lockout:v1'
const API_SESSION_TOKEN_KEY = 'grosari:api-token'
let memoryFallbackDeviceId = ''
let memoryFallbackApiToken = ''

export function getApiSessionToken() {
  try {
    const token = globalThis.sessionStorage?.getItem(API_SESSION_TOKEN_KEY)
    return token && token.trim() ? token.trim() : (memoryFallbackApiToken || null)
  } catch {
    return memoryFallbackApiToken || null
  }
}

export function setApiSessionToken(token) {
  const clean = typeof token === 'string' && token.trim() ? token.trim() : ''
  memoryFallbackApiToken = clean
  try {
    if (!clean) {
      globalThis.sessionStorage?.removeItem(API_SESSION_TOKEN_KEY)
    } else {
      globalThis.sessionStorage?.setItem(API_SESSION_TOKEN_KEY, clean)
    }
  } catch {
    /* ignore storage limits */
  }
}

export function clearApiSessionToken() {
  setApiSessionToken('')
}

function mapBackendUserProfile(userRow, storeRow = null) {
  if (!userRow) return null
  const firstName = normalizeNamePart(userRow.first_name)
  const lastName = normalizeNamePart(userRow.last_name)
  const storeRole = userRow.role === 'owner' ? 'owner' : 'cashier'
  const storeId = userRow.store_id != null ? String(userRow.store_id) : null
  const storeName = storeRow?.store_name || 'Grosari Store'
  return {
    id: String(userRow.user_id ?? userRow.id),
    mobileNumber: normalizePhMobile(userRow.mobile_number) || userRow.mobile_number || '',
    firstName,
    lastName,
    displayName: formatFullName({ firstName, lastName }),
    avatarPath: userRow.profile_picture || null,
    storeId,
    storeName,
    storeRole,
    role: storeRole === 'owner' ? 'admin' : 'cashier',
    memberships: storeId ? [{ storeId, storeRole, storeName }] : [],
    needsOnboarding: storeId == null,
    apiAuthenticated: true,
    offlineAuthenticated: false,
  }
}

export function formatCountdownMMSS(remainingMs = 0) {
  const totalSeconds = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000))
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function getAuthDeviceId(storage = globalThis.localStorage) {
  try {
    const existing = storage?.getItem(AUTH_DEVICE_ID_KEY)
    if (existing && existing.trim()) return existing.trim()
    const created = globalThis.crypto?.randomUUID?.() || `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    storage?.setItem(AUTH_DEVICE_ID_KEY, created)
    return created
  } catch {
    if (!memoryFallbackDeviceId) {
      memoryFallbackDeviceId = globalThis.crypto?.randomUUID?.() || `dev-${Date.now()}`
    }
    return memoryFallbackDeviceId
  }
}

function lockoutStorageKey(normalizedMobile, deviceId = getAuthDeviceId()) {
  const safeDevice = String(deviceId || 'default').trim() || 'default'
  return `${PIN_LOCKOUT_PREFIX}${normalizedMobile}:${safeDevice}`
}

function readStoredLockout(normalizedMobile, deviceId = getAuthDeviceId(), now = Date.now(), storage = globalThis.localStorage) {
  if (!normalizedMobile) return { failedAttempts: 0, lockedUntil: 0 }
  try {
    const key = lockoutStorageKey(normalizedMobile, deviceId)
    const raw = storage?.getItem(key)
    if (!raw) return { failedAttempts: 0, lockedUntil: 0 }
    const parsed = JSON.parse(raw)
    const lockedUntil = Number(parsed?.lockedUntil || 0)
    const failedAttempts = Number(parsed?.failedAttempts || 0)
    if (lockedUntil > 0 && now >= lockedUntil) {
      storage?.removeItem(key)
      const activeRaw = storage?.getItem(ACTIVE_PIN_LOCKOUT_KEY)
      if (activeRaw) {
        const active = JSON.parse(activeRaw)
        if (active?.mobileNumber === normalizedMobile && (!active?.lockedUntil || now >= Number(active.lockedUntil))) {
          storage?.removeItem(ACTIVE_PIN_LOCKOUT_KEY)
        }
      }
      return { failedAttempts: 0, lockedUntil: 0 }
    }
    return {
      failedAttempts: Number.isFinite(failedAttempts) ? Math.max(0, failedAttempts) : 0,
      lockedUntil: Number.isFinite(lockedUntil) ? Math.max(0, lockedUntil) : 0,
    }
  } catch {
    return { failedAttempts: 0, lockedUntil: 0 }
  }
}

function writeStoredLockout(
  normalizedMobile,
  deviceId = getAuthDeviceId(),
  { failedAttempts = 0, lockedUntil = 0, now = Date.now() } = {},
  storage = globalThis.localStorage,
) {
  if (!normalizedMobile) return
  try {
    const key = lockoutStorageKey(normalizedMobile, deviceId)
    storage?.setItem(key, JSON.stringify({
      mobileNumber: normalizedMobile,
      deviceId,
      failedAttempts: Number(failedAttempts || 0),
      lockedUntil: Number(lockedUntil || 0),
      updatedAt: now,
    }))
    if (lockedUntil > now) {
      storage?.setItem(ACTIVE_PIN_LOCKOUT_KEY, JSON.stringify({
        mobileNumber: normalizedMobile,
        deviceId,
        lockedUntil: Number(lockedUntil),
      }))
    }
  } catch {
    /* ignore storage limits */
  }
}

function clearStoredLockout(normalizedMobile, deviceId = getAuthDeviceId(), storage = globalThis.localStorage) {
  if (!normalizedMobile) return
  try {
    storage?.removeItem(lockoutStorageKey(normalizedMobile, deviceId))
    const activeRaw = storage?.getItem(ACTIVE_PIN_LOCKOUT_KEY)
    if (activeRaw) {
      const active = JSON.parse(activeRaw)
      if (active?.mobileNumber === normalizedMobile) {
        storage?.removeItem(ACTIVE_PIN_LOCKOUT_KEY)
      }
    }
  } catch {
    /* ignore storage limits */
  }
}

export function getActiveStoredPinLockout({ now = Date.now(), deviceId = getAuthDeviceId(), storage = globalThis.localStorage } = {}) {
  try {
    const raw = storage?.getItem(ACTIVE_PIN_LOCKOUT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const normalized = normalizePhMobile(parsed?.mobileNumber)
    const lockedUntil = Number(parsed?.lockedUntil || 0)
    if (!normalized || lockedUntil <= now) {
      storage?.removeItem(ACTIVE_PIN_LOCKOUT_KEY)
      if (normalized) storage?.removeItem(lockoutStorageKey(normalized, parsed?.deviceId || deviceId))
      return null
    }
    return {
      locked: true,
      mobileNumber: normalized,
      deviceId: parsed?.deviceId || deviceId,
      lockedUntil,
      remainingMs: lockedUntil - now,
      remainingSeconds: Math.ceil((lockedUntil - now) / 1000),
      formattedCountdown: formatCountdownMMSS(lockedUntil - now),
    }
  } catch {
    return null
  }
}

function createPinLockoutError({ lockedUntil, now = Date.now(), message = null }) {
  const remainingMs = Math.max(0, Number(lockedUntil || 0) - now)
  const remainingSeconds = Math.ceil(remainingMs / 1000)
  const formatted = formatCountdownMMSS(remainingMs)
  return Object.assign(
    new Error(message || `Too many failed PIN attempts. Try again in ${formatted}.`),
    {
      code: 'PIN_LOCKED',
      locked: true,
      lockedUntil,
      remainingMs,
      remainingSeconds,
      failedAttempts: LOCKOUT_MAX_ATTEMPTS,
      formattedCountdown: formatted,
    },
  )
}

function shouldSkipDefaultTestFetch(fetchImpl) {
  return import.meta.env?.MODE === 'test' && fetchImpl === globalThis.fetch && !fetchImpl?.mock
}

async function reportPinAttemptToBackend({ mobileNumber, deviceId, success, fetchImpl = globalThis.fetch, now = Date.now() }) {
  if (typeof fetchImpl !== 'function' || shouldSkipDefaultTestFetch(fetchImpl)) {
    return { unreachable: true }
  }
  try {
    const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/pin/attempt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobileNumber, deviceId, success }),
    })
    const data = await response.json().catch(() => ({}))
    if (response.status === 429 || data?.locked) {
      const serverLockedUntil = Number(data?.lockedUntil || (now + (Number(data?.remainingSeconds || 180) * 1000)))
      return {
        locked: true,
        lockedUntil: serverLockedUntil,
        remainingSeconds: Number(data?.remainingSeconds || Math.ceil((serverLockedUntil - now) / 1000)),
        message: data?.message || null,
      }
    }
    return { locked: false, data }
  } catch {
    return { unreachable: true }
  }
}

export async function syncBackendPinLockout({ mobileNumber, deviceId = getAuthDeviceId(), fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized || typeof fetchImpl !== 'function' || shouldSkipDefaultTestFetch(fetchImpl)) {
    return null
  }
  try {
    const params = new URLSearchParams({ mobileNumber: normalized, deviceId })
    const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/pin/lockout?${params.toString()}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) return null
    const data = await response.json().catch(() => null)
    const serverLockedUntil = Number(data?.lockedUntil || 0)
    if (data?.locked && serverLockedUntil > now) {
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: serverLockedUntil, now })
      const existing = await db.localPinAuth.get(normalized).catch(() => null)
      if (existing) {
        await db.localPinAuth.update(normalized, { failedAttempts: 0, lockedUntil: serverLockedUntil }).catch(() => {})
      }
      return {
        locked: true,
        failedAttempts: LOCKOUT_MAX_ATTEMPTS,
        lockedUntil: serverLockedUntil,
        remainingMs: serverLockedUntil - now,
        remainingSeconds: Math.ceil((serverLockedUntil - now) / 1000),
        formattedCountdown: formatCountdownMMSS(serverLockedUntil - now),
      }
    }
    return null
  } catch {
    return null
  }
}

function getApiBaseUrl() {
  const configured = String(import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '')
  return configured
}

function getWebCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error('Secure WebCrypto PBKDF2 is unavailable in this environment.')
  }
  return globalThis.crypto
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hexToBytes(hex) {
  const normalized = String(hex || '')
  const out = new Uint8Array(normalized.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(normalized.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function constantTimeEqualHex(a, b) {
  const left = String(a || '')
  const right = String(b || '')
  if (!left || left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}

export async function derivePinVerifier(pin, existingSaltHex = null) {
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 numeric digits.')
  const crypto = getWebCrypto()
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16))
  const encoder = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(pin)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  )
  return {
    saltHex: bytesToHex(saltBytes),
    hashHex: bytesToHex(new Uint8Array(bits)),
    iterations: PBKDF2_ITERATIONS,
  }
}

export async function saveOfflinePinCredential({
  mobileNumber,
  pin,
  userProfile,
}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 numeric digits.')
  if (!userProfile?.id || !userProfile?.storeId) {
    throw new Error('Verified store user profile is required to save offline PIN access.')
  }

  const verifier = await derivePinVerifier(pin)
  const nowIso = new Date().toISOString()
  await db.localPinAuth.put({
    mobileNumber: normalized,
    userId: userProfile.id,
    storeId: userProfile.storeId,
    storeName: userProfile.storeName || 'Grosari Store',
    storeRole: userProfile.storeRole || (userProfile.role === 'admin' ? 'owner' : 'cashier'),
    role: userProfile.role || (userProfile.storeRole === 'owner' ? 'admin' : 'cashier'),
    firstName: normalizeNamePart(userProfile.firstName),
    lastName: normalizeNamePart(userProfile.lastName),
    displayName: formatFullName(userProfile),
    status: 'active',
    ...(typeof userProfile.email === 'string' && userProfile.email ? { email: userProfile.email } : {}),
    avatarPath: userProfile.avatarPath || null,
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: nowIso,
  })
}

export async function updateLocalOwnerProfile({
  user,
  firstName,
  lastName,
  displayName,
  mobileNumber,
} = {}) {
  if (!user?.offlineAuthenticated || !user?.id || !user?.storeId || user.storeRole !== 'owner') {
    throw new Error('An active local Store Owner session is required.')
  }
  const hasNameParts = firstName !== undefined || lastName !== undefined
  const cleanFirstName = normalizeNamePart(firstName)
  const cleanLastName = normalizeNamePart(lastName)
  const cleanName = hasNameParts
    ? buildFullName(cleanFirstName, cleanLastName)
    : normalizeNamePart(displayName)
  if (!cleanName || cleanName.length > 120 || (hasNameParts && (!cleanFirstName || !cleanLastName))) {
    throw new Error('Owner first and last names are required.')
  }
  const normalizedMobile = normalizePhMobile(mobileNumber)
  if (!normalizedMobile) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')

  const current = await db.localPinAuth.get(user.mobileNumber)
  if (!current || current.userId !== user.id || current.storeRole !== 'owner') {
    throw new Error('The local owner account could not be verified.')
  }
  const updated = {
    ...current,
    mobileNumber: normalizedMobile,
    displayName: cleanName,
    firstName: hasNameParts ? cleanFirstName : null,
    lastName: hasNameParts ? cleanLastName : null,
    updatedAt: new Date().toISOString(),
  }

  try {
    await db.transaction('rw', db.localPinAuth, db.storeProfiles, async () => {
      const duplicate = await db.localPinAuth.get(normalizedMobile)
      if (duplicate && duplicate.userId !== user.id) {
        throw new Error('An account with this mobile number already exists on this device.')
      }
      if (current.mobileNumber !== normalizedMobile) {
        await db.localPinAuth.add(updated)
        await db.localPinAuth.delete(current.mobileNumber)
      } else {
        await db.localPinAuth.put(updated)
      }
      const storeProfile = await db.storeProfiles.get(user.storeId)
      if (storeProfile) {
        await db.storeProfiles.put({
          ...storeProfile,
          ownerName: cleanName,
          updatedAt: new Date().toISOString(),
        })
      }
    })
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('An account with this mobile number already exists on this device.')
    }
    throw error
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:store-profile-updated', { detail: { storeId: user.storeId } }))
  }

  return {
    id: updated.userId,
    mobileNumber: updated.mobileNumber,
    displayName: updated.displayName,
    firstName: hasNameParts ? cleanFirstName : '',
    lastName: hasNameParts ? cleanLastName : '',
    avatarPath: updated.avatarPath || null,
    storeId: updated.storeId,
    storeName: updated.storeName,
    storeRole: updated.storeRole,
    role: updated.role,
    offlineAuthenticated: true,
  }
}

export async function getPinLockoutStatus({ mobileNumber, deviceId = getAuthDeviceId(), now = Date.now() }) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) {
    return { locked: false, failedAttempts: 0, lockedUntil: 0, remainingMs: 0, remainingSeconds: 0, formattedCountdown: '00:00' }
  }
  const localState = readStoredLockout(normalized, deviceId, now)
  const record = await db.localPinAuth.get(normalized)
  const dbLockedUntil = Number(record?.lockedUntil || 0)
  if (record && dbLockedUntil > 0 && now >= dbLockedUntil) {
    await db.localPinAuth.update(normalized, { failedAttempts: 0, lockedUntil: 0 }).catch(() => {})
  }
  const activeDbLockedUntil = dbLockedUntil > now ? dbLockedUntil : 0
  const lockedUntil = Math.max(activeDbLockedUntil, localState.lockedUntil)
  if (lockedUntil > now) {
    const remainingMs = lockedUntil - now
    return {
      locked: true,
      failedAttempts: LOCKOUT_MAX_ATTEMPTS,
      lockedUntil,
      remainingMs,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      formattedCountdown: formatCountdownMMSS(remainingMs),
    }
  }
  const dbFailed = dbLockedUntil > 0 && now >= dbLockedUntil ? 0 : Number(record?.failedAttempts || 0)
  return {
    locked: false,
    failedAttempts: Math.max(dbFailed, localState.failedAttempts),
    lockedUntil: 0,
    remainingMs: 0,
    remainingSeconds: 0,
    formattedCountdown: '00:00',
  }
}

export async function verifyOfflinePinLogin({ mobileNumber, pin, deviceId = getAuthDeviceId(), now = Date.now(), fetchImpl = globalThis.fetch }) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('Enter your 6-digit PIN.')

  const lockout = await getPinLockoutStatus({ mobileNumber: normalized, deviceId, now })
  if (lockout.locked) {
    throw createPinLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  const record = await db.localPinAuth.get(normalized)
  if (!record) {
    throw new Error('No local PIN account was found for this mobile number on this device.')
  }
  if (record.status === 'inactive') {
    throw new Error('This account is inactive on this device. Contact the Store Owner.')
  }

  const candidate = await derivePinVerifier(pin, record.saltHex)
  const matched = constantTimeEqualHex(candidate.hashHex, record.hashHex)

  if (!matched) {
    const nextAttempts = lockout.failedAttempts + 1
    if (nextAttempts >= LOCKOUT_MAX_ATTEMPTS) {
      let lockedUntil = now + LOCKOUT_DURATION_MS
      await db.localPinAuth.update(normalized, {
        failedAttempts: 0,
        lockedUntil,
      })
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil, now })
      const backendOutcome = await reportPinAttemptToBackend({
        mobileNumber: normalized,
        deviceId,
        success: false,
        fetchImpl,
        now,
      })
      if (backendOutcome?.locked && backendOutcome.lockedUntil > lockedUntil) {
        lockedUntil = backendOutcome.lockedUntil
        await db.localPinAuth.update(normalized, { failedAttempts: 0, lockedUntil }).catch(() => {})
        writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil, now })
      }
      throw createPinLockoutError({ lockedUntil, now })
    }
    await db.localPinAuth.update(normalized, {
      failedAttempts: nextAttempts,
      lockedUntil: 0,
    })
    writeStoredLockout(normalized, deviceId, { failedAttempts: nextAttempts, lockedUntil: 0, now })
    const backendOutcome = await reportPinAttemptToBackend({
      mobileNumber: normalized,
      deviceId,
      success: false,
      fetchImpl,
      now,
    })
    if (backendOutcome?.locked && backendOutcome.lockedUntil > now) {
      await db.localPinAuth.update(normalized, { failedAttempts: 0, lockedUntil: backendOutcome.lockedUntil }).catch(() => {})
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: backendOutcome.lockedUntil, now })
      throw createPinLockoutError({ lockedUntil: backendOutcome.lockedUntil, now, message: backendOutcome.message })
    }
    const remaining = LOCKOUT_MAX_ATTEMPTS - nextAttempts
    throw Object.assign(
      new Error(`Invalid PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`),
      {
        code: 'INVALID_PIN',
        locked: false,
        failedAttempts: nextAttempts,
        remainingAttempts: remaining,
      },
    )
  }

  const backendVerify = await reportPinAttemptToBackend({
    mobileNumber: normalized,
    deviceId,
    success: true,
    fetchImpl,
    now,
  })
  if (backendVerify?.locked && backendVerify.lockedUntil > now) {
    await db.localPinAuth.update(normalized, { failedAttempts: 0, lockedUntil: backendVerify.lockedUntil }).catch(() => {})
    writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: backendVerify.lockedUntil, now })
    throw createPinLockoutError({ lockedUntil: backendVerify.lockedUntil, now, message: backendVerify.message })
  }

  clearStoredLockout(normalized, deviceId)
  await db.localPinAuth.update(normalized, {
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date(now).toISOString(),
  })

  const displayName = formatFullName(record)
  return {
    id: record.userId,
    ...(typeof record.email === 'string' && record.email ? { email: record.email } : {}),
    mobileNumber: normalized,
    firstName: normalizeNamePart(record.firstName),
    lastName: normalizeNamePart(record.lastName),
    displayName,
    avatarPath: record.avatarPath || null,
    role: record.role || (record.storeRole === 'owner' ? 'admin' : 'cashier'),
    storeRole: record.storeRole || 'cashier',
    storeId: record.storeId,
    storeName: record.storeName || 'Store',
    memberships: [
      {
        storeId: record.storeId,
        storeRole: record.storeRole || 'cashier',
        storeName: record.storeName || 'Store',
      },
    ],
    needsOnboarding: false,
    offlineAuthenticated: true,
  }
}

export async function resetOfflinePinCredential({ mobileNumber, pin, deviceId = getAuthDeviceId() }) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 numeric digits.')
  const existing = await db.localPinAuth.get(normalized)
  if (!existing) return false
  const verifier = await derivePinVerifier(pin)
  clearStoredLockout(normalized, deviceId)
  await db.localPinAuth.update(normalized, {
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export async function sendOtpCode({
  mobileNumber,
  purpose = 'signup',
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')

  const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mobileNumber: normalized, purpose }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.message || 'Unable to send verification code.')
  }
  return data
}

export async function verifyOtpCode({
  mobileNumber,
  code,
  purpose = 'signup',
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  const trimmedCode = String(code || '').trim()
  if (!/^\d{6}$/.test(trimmedCode)) throw new Error('Enter the 6-digit verification code.')

  const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mobileNumber: normalized, code: trimmedCode, purpose }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.verified) {
    throw new Error(data.message || 'Invalid verification code.')
  }
  return data
}

async function verifyOtpVerificationToken({ mobileNumber, purpose, verificationToken, fetchImpl = globalThis.fetch }) {
  const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/otp/verification-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mobileNumber, purpose, verificationToken }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.verified) {
    throw new Error(data.message || 'Mobile verification is missing or expired. Verify your code again.')
  }
}

export async function signUpWithMobilePin({
  storeName,
  firstName,
  lastName,
  ownerFullName,
  mobileNumber,
  pin,
  verificationToken,
  otpCode,
  client = supabase,
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  const cleanStoreName = normalizeNamePart(storeName)
  const cleanFirstName = normalizeNamePart(firstName)
  const cleanLastName = normalizeNamePart(lastName)
  const cleanOwnerName = formatFullName({
    firstName: cleanFirstName,
    lastName: cleanLastName,
    fullName: ownerFullName,
  })
  if (!cleanStoreName) throw new Error('Store name is required.')
  if (!cleanOwnerName || cleanOwnerName.length > 120 || ((firstName !== undefined || lastName !== undefined) && (!cleanFirstName || !cleanLastName))) {
    throw new Error('Owner first and last names are required.')
  }
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 numeric digits.')

  let activeToken = verificationToken
  if (!activeToken && otpCode) {
    const otpResult = await verifyOtpCode({ mobileNumber: normalized, code: otpCode, purpose: 'signup', fetchImpl })
    activeToken = otpResult.verificationToken
  }
  if (!activeToken) throw new Error('Verify your mobile number with the 6-digit OTP first.')

  if (!isLocalOnlyMode()) {
    const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/mobile/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storeName: cleanStoreName,
        firstName: cleanFirstName || cleanOwnerName.split(/\s+/)[0] || cleanOwnerName,
        lastName: cleanLastName || cleanOwnerName.split(/\s+/).slice(1).join(' ') || cleanOwnerName,
        mobileNumber: normalized,
        pin,
        verificationToken: activeToken,
      }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.user) {
      throw new Error(data.message || 'Could not complete registration. Please try again.')
    }
    if (data.token) setApiSessionToken(data.token)
    const profile = mapBackendUserProfile(data.user, data.store)
    await saveOfflinePinCredential({ mobileNumber: normalized, pin, userProfile: profile }).catch(() => {})
    return profile
  }

  if (!client?.isLocalStub) {
    throw new Error('Mobile/PIN registration is only available in local-only mode.')
  }

  await verifyOtpVerificationToken({
    mobileNumber: normalized,
    purpose: 'signup',
    verificationToken: activeToken,
    fetchImpl,
  })

  const localUserId = createSecureUuid()
  const localStoreId = createSecureUuid()
  const nowIso = new Date().toISOString()
  const verifier = await derivePinVerifier(pin)
  const profile = {
    id: localUserId,
    mobileNumber: normalized,
    displayName: cleanOwnerName,
    ...(cleanFirstName && cleanLastName ? { firstName: cleanFirstName, lastName: cleanLastName } : {}),
    storeId: localStoreId,
    storeName: cleanStoreName,
    storeRole: 'owner',
    role: 'admin',
    memberships: [{ storeId: localStoreId, storeRole: 'owner', storeName: cleanStoreName }],
    needsOnboarding: false,
    offlineAuthenticated: true,
  }

  try {
    await db.transaction('rw', db.localPinAuth, db.storeProfiles, async () => {
      if (await db.localPinAuth.get(normalized)) {
        throw new Error('A local account with this mobile number already exists on this device. Sign in with your 6-digit PIN instead.')
      }
      await db.localPinAuth.add({
        mobileNumber: normalized,
        userId: localUserId,
        storeId: localStoreId,
        storeName: cleanStoreName,
        storeRole: 'owner',
        role: 'admin',
        displayName: cleanOwnerName,
        ...(cleanFirstName && cleanLastName ? { firstName: cleanFirstName, lastName: cleanLastName } : {}),
        status: 'active',
        saltHex: verifier.saltHex,
        hashHex: verifier.hashHex,
        iterations: verifier.iterations,
        failedAttempts: 0,
        lockedUntil: 0,
        updatedAt: nowIso,
      })
      await db.storeProfiles.add({
        storeId: localStoreId,
        storeName: cleanStoreName,
        ownerName: cleanOwnerName,
        contactNumber: normalized,
        address: '',
        tin: '',
        footerNote: 'Salamat po sa pagtangkilik!',
        receiptPrefix: 'RCP',
        paperWidth: '58',
        lowStockThreshold: 5,
        updatedAt: nowIso,
        settingsVersion: 1,
        pendingSync: false,
      })
    })
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('A local account with this mobile number already exists on this device. Sign in with your 6-digit PIN instead.')
    }
    throw error
  }

  return profile
}

export async function loginWithMobilePin({
  mobileNumber,
  pin,
  deviceId = getAuthDeviceId(),
  now = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('Enter your 6-digit PIN.')

  const lockout = await getPinLockoutStatus({ mobileNumber: normalized, deviceId, now })
  if (lockout.locked) {
    throw createPinLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  if (!isLocalOnlyMode() && typeof fetchImpl === 'function' && !shouldSkipDefaultTestFetch(fetchImpl)) {
    let response = null
    try {
      response = await fetchImpl(`${getApiBaseUrl()}/api/auth/pin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobileNumber: normalized, pin, deviceId }),
      })
    } catch {
      response = null
    }

    if (response) {
      const data = await response.json().catch(() => ({}))
      if (response.ok && data?.verified && data?.user) {
        clearStoredLockout(normalized, deviceId)
        if (data.token) setApiSessionToken(data.token)
        const profile = mapBackendUserProfile(data.user, data.store)
        await saveOfflinePinCredential({ mobileNumber: normalized, pin, userProfile: profile }).catch(() => {})
        return { mode: 'supabase', user: profile, token: data.token || null, mobileNumber: normalized }
      }
      if (response.status === 429 || data?.locked) {
        const lockedUntil = Number(data?.lockedUntil) || (now + LOCKOUT_DURATION_MS)
        writeStoredLockout(normalized, deviceId, { failedAttempts: LOCKOUT_MAX_ATTEMPTS, lockedUntil, now })
        throw createPinLockoutError({ lockedUntil, now, message: data?.message })
      }
      if (response.status === 401 || response.status === 400) {
        const failedAttempts = Number(data?.failedAttempts || lockout.failedAttempts + 1)
        writeStoredLockout(normalized, deviceId, { failedAttempts, lockedUntil: 0, now })
        const remaining = Number(data?.remainingAttempts ?? Math.max(0, LOCKOUT_MAX_ATTEMPTS - failedAttempts))
        throw Object.assign(new Error(data?.message || `Incorrect 6-digit PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`), {
          failedAttempts,
          remainingAttempts: remaining,
        })
      }
      if (response.status === 403 || response.status === 404) {
        throw new Error(data?.message || 'Unable to sign in with this mobile number.')
      }
    }
  }

  const offlineUser = await verifyOfflinePinLogin({ mobileNumber: normalized, pin, deviceId, now, fetchImpl })
  return { mode: 'offline', user: offlineUser, mobileNumber: normalized }
}

export async function resetPinWithOtp({
  mobileNumber,
  verificationToken,
  newPin,
  deviceId = getAuthDeviceId(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const normalized = normalizePhMobile(mobileNumber)
  if (!normalized) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(newPin)) throw new Error('PIN must be exactly 6 numeric digits.')
  if (!verificationToken) throw new Error('Verify your mobile OTP code first.')

  if (!isLocalOnlyMode()) {
    const response = await fetchImpl(`${getApiBaseUrl()}/api/auth/mobile/reset-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobileNumber: normalized, newPin, verificationToken, deviceId }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.reset) {
      throw new Error(data.message || 'Could not update PIN.')
    }
    clearStoredLockout(normalized, deviceId)
    await resetOfflinePinCredential({ mobileNumber: normalized, pin: newPin }).catch(() => {})
    return { reset: true, mobileNumber: normalized }
  }

  if (!await db.localPinAuth.get(normalized)) {
    throw new Error('No local PIN account was found for this mobile number on this device.')
  }
  await verifyOtpVerificationToken({
    mobileNumber: normalized,
    purpose: 'reset_pin',
    verificationToken,
    fetchImpl,
  })
  await resetOfflinePinCredential({ mobileNumber: normalized, pin: newPin })
  return { reset: true, mobileNumber: normalized }
}
