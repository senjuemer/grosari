import { db } from '../database/localDb'
import { createSecureUuid } from '../database/localScope'
import { isLocalOnlyMode, supabase } from './supabase'
import {
  isValidPassword,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
} from '../utils/authCredentials'
import { buildFullName, formatFullName, normalizeNamePart } from '../utils/name'
import { isOwnerRoleValue, isOwnerUser } from '../utils/userRole'
import { buildApiUrl } from './apiBaseUrl'

export const LOCKOUT_MAX_ATTEMPTS = 5
export const LOCKOUT_DURATION_MS = 3 * 60_000
const PBKDF2_ITERATIONS = 100_000
const AUTH_REQUEST_TIMEOUT_MS = 60_000
const COLD_START_HINT_DELAY_MS = 3500
const AUTH_DEVICE_ID_KEY = 'grosari:auth-device-id:v1'
const LOGIN_LOCKOUT_PREFIX = 'grosari:login-lockout:v1:'
const ACTIVE_LOGIN_LOCKOUT_KEY = 'grosari:active-login-lockout:v1'
const API_SESSION_TOKEN_KEY = 'grosari:api-token'
const ALLOWED_BUSINESS_TYPES = new Set(['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other'])

let memoryFallbackDeviceId = ''
let memoryFallbackApiToken = ''

export function getApiSessionToken() {
  try {
    const sessionTok = globalThis.sessionStorage?.getItem(API_SESSION_TOKEN_KEY)
    if (sessionTok && sessionTok.trim()) return sessionTok.trim()
    const localTok = globalThis.localStorage?.getItem(API_SESSION_TOKEN_KEY)
    if (localTok && localTok.trim()) {
      globalThis.sessionStorage?.setItem(API_SESSION_TOKEN_KEY, localTok.trim())
      return localTok.trim()
    }
    return memoryFallbackApiToken || null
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
      globalThis.localStorage?.removeItem(API_SESSION_TOKEN_KEY)
    } else {
      globalThis.sessionStorage?.setItem(API_SESSION_TOKEN_KEY, clean)
      globalThis.localStorage?.setItem(API_SESSION_TOKEN_KEY, clean)
    }
  } catch {
    /* ignore storage limits */
  }
}

export function clearApiSessionToken() {
  setApiSessionToken('')
}

function createRequestSignal(timeoutMs = AUTH_REQUEST_TIMEOUT_MS) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs)
  }
  return undefined
}

async function parseErrorMessage(response, fallbackMessage) {
  const data = response && typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
  const explicit = data?.message || data?.error?.message
  return {
    data,
    message: typeof explicit === 'string' && explicit.trim() ? explicit.trim() : fallbackMessage,
  }
}

/**
 * Executes an auth request with a 60s timeout and a cold-start warm-up retry
 * (`GET /api/health`) so mobile and desktop signups/logins recover seamlessly
 * when Render wakes up from idle sleep.
 */
async function authFetchWithColdStartWakeup(path, init = {}, { fetchImpl = globalThis.fetch, onStatusChange = null } = {}) {
  const url = buildApiUrl(path)
  let hintTimer = null
  if (typeof onStatusChange === 'function' && import.meta.env?.MODE !== 'test') {
    hintTimer = setTimeout(() => {
      onStatusChange('Connecting to server... this may take up to 50s on first load')
    }, COLD_START_HINT_DELAY_MS)
  }

  try {
    try {
      return await fetchImpl(url, {
        ...init,
        signal: init.signal || createRequestSignal(AUTH_REQUEST_TIMEOUT_MS),
      })
    } catch {
      onStatusChange?.('Connecting to server... this may take up to 50s on first load')
      await fetchImpl(buildApiUrl('/api/health'), {
        method: 'GET',
        signal: createRequestSignal(55_000),
      }).catch(() => null)
      return await fetchImpl(url, {
        ...init,
        signal: init.signal || createRequestSignal(AUTH_REQUEST_TIMEOUT_MS),
      })
    }
  } finally {
    if (hintTimer) clearTimeout(hintTimer)
  }
}

function mapBackendUserProfile(userRow, storeRow = null, extra = {}) {
  if (!userRow) return null
  const firstName = normalizeNamePart(userRow.first_name)
  const lastName = normalizeNamePart(userRow.last_name)
  const isOwner = isOwnerRoleValue(userRow.role ?? userRow.storeRole)
  const storeRole = isOwner ? 'owner' : 'cashier'
  const rawStoreId = userRow.store_id ?? storeRow?.store_id ?? null
  const storeId = rawStoreId != null && String(rawStoreId).trim() ? String(rawStoreId).trim() : null
  const storeName = storeRow?.store_name || 'Grosari Store'
  const username = normalizeUsername(userRow.username) || (userRow.username ? String(userRow.username).trim().toLowerCase() : '')
  const securityQuestion = userRow.security_question ? String(userRow.security_question).trim() : (userRow.securityQuestion ? String(userRow.securityQuestion).trim() : null)
  const avatarPath = userRow.profile_picture || null
  const avatarUrl = userRow.avatarUrl || extra?.avatarUrl || null
  return {
    id: String(userRow.user_id ?? userRow.id),
    username,
    ...(securityQuestion ? { securityQuestion } : {}),
    firstName,
    lastName,
    displayName: formatFullName({ firstName, lastName }),
    avatarPath,
    profile_picture: avatarPath,
    avatarUrl,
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

function lockoutStorageKey(normalizedUsername, deviceId = getAuthDeviceId()) {
  const safeDevice = String(deviceId || 'default').trim() || 'default'
  return `${LOGIN_LOCKOUT_PREFIX}${normalizedUsername}:${safeDevice}`
}

function readStoredLockout(normalizedUsername, deviceId = getAuthDeviceId(), now = Date.now(), storage = globalThis.localStorage) {
  if (!normalizedUsername) return { failedAttempts: 0, lockedUntil: 0 }
  try {
    const key = lockoutStorageKey(normalizedUsername, deviceId)
    const raw = storage?.getItem(key)
    if (!raw) return { failedAttempts: 0, lockedUntil: 0 }
    const parsed = JSON.parse(raw)
    const lockedUntil = Number(parsed?.lockedUntil || 0)
    const failedAttempts = Number(parsed?.failedAttempts || 0)
    if (lockedUntil > 0 && now >= lockedUntil) {
      storage?.removeItem(key)
      const activeRaw = storage?.getItem(ACTIVE_LOGIN_LOCKOUT_KEY)
      if (activeRaw) {
        const active = JSON.parse(activeRaw)
        if (active?.username === normalizedUsername && (!active?.lockedUntil || now >= Number(active.lockedUntil))) {
          storage?.removeItem(ACTIVE_LOGIN_LOCKOUT_KEY)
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
  normalizedUsername,
  deviceId = getAuthDeviceId(),
  { failedAttempts = 0, lockedUntil = 0, now = Date.now() } = {},
  storage = globalThis.localStorage,
) {
  if (!normalizedUsername) return
  try {
    const key = lockoutStorageKey(normalizedUsername, deviceId)
    storage?.setItem(key, JSON.stringify({
      username: normalizedUsername,
      deviceId,
      failedAttempts: Number(failedAttempts || 0),
      lockedUntil: Number(lockedUntil || 0),
      updatedAt: now,
    }))
    if (lockedUntil > now) {
      storage?.setItem(ACTIVE_LOGIN_LOCKOUT_KEY, JSON.stringify({
        username: normalizedUsername,
        deviceId,
        lockedUntil: Number(lockedUntil),
      }))
    }
  } catch {
    /* ignore storage limits */
  }
}

function clearStoredLockout(normalizedUsername, deviceId = getAuthDeviceId(), storage = globalThis.localStorage) {
  if (!normalizedUsername) return
  try {
    storage?.removeItem(lockoutStorageKey(normalizedUsername, deviceId))
    const activeRaw = storage?.getItem(ACTIVE_LOGIN_LOCKOUT_KEY)
    if (activeRaw) {
      const active = JSON.parse(activeRaw)
      if (active?.username === normalizedUsername) {
        storage?.removeItem(ACTIVE_LOGIN_LOCKOUT_KEY)
      }
    }
  } catch {
    /* ignore storage limits */
  }
}

export function getActiveStoredLoginLockout({ now = Date.now(), deviceId = getAuthDeviceId(), storage = globalThis.localStorage } = {}) {
  try {
    const raw = storage?.getItem(ACTIVE_LOGIN_LOCKOUT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const normalized = normalizeUsername(parsed?.username)
    const lockedUntil = Number(parsed?.lockedUntil || 0)
    if (!normalized || lockedUntil <= now) {
      storage?.removeItem(ACTIVE_LOGIN_LOCKOUT_KEY)
      if (normalized) storage?.removeItem(lockoutStorageKey(normalized, parsed?.deviceId || deviceId))
      return null
    }
    return {
      locked: true,
      username: normalized,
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

export const getActiveStoredPinLockout = getActiveStoredLoginLockout

function createLoginLockoutError({ lockedUntil, now = Date.now(), message = null }) {
  const remainingMs = Math.max(0, Number(lockedUntil || 0) - now)
  const remainingSeconds = Math.ceil(remainingMs / 1000)
  const formatted = formatCountdownMMSS(remainingMs)
  return Object.assign(
    new Error(message || `Too many failed login attempts. Try again in ${formatted}.`),
    {
      code: 'LOGIN_LOCKED',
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

async function reportLoginAttemptToBackend({ username, deviceId, success, fetchImpl = globalThis.fetch, now = Date.now() }) {
  if (typeof fetchImpl !== 'function' || shouldSkipDefaultTestFetch(fetchImpl)) {
    return { unreachable: true }
  }
  try {
    const response = await fetchImpl(buildApiUrl('/api/auth/attempt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, deviceId, success }),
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

export async function syncBackendLoginLockout({ username, deviceId = getAuthDeviceId(), fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const normalized = normalizeUsername(username)
  if (!normalized || typeof fetchImpl !== 'function' || shouldSkipDefaultTestFetch(fetchImpl)) {
    return null
  }
  try {
    const params = new URLSearchParams({ username: normalized, deviceId })
    const response = await fetchImpl(buildApiUrl(`/api/auth/lockout?${params.toString()}`), {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) return null
    const data = await response.json().catch(() => null)
    const serverLockedUntil = Number(data?.lockedUntil || 0)
    if (data?.locked && serverLockedUntil > now) {
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: serverLockedUntil, now })
      const existing = await db.localUserAuth.get(normalized).catch(() => null)
      if (existing) {
        await db.localUserAuth.update(normalized, { failedAttempts: 0, lockedUntil: serverLockedUntil }).catch(() => {})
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

export const syncBackendPinLockout = syncBackendLoginLockout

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

/**
 * Derives a salted WebCrypto PBKDF2-SHA256 verifier for offline login storage.
 * Encodes cleanly as `pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>`.
 */
export async function derivePasswordVerifier(secret, existingSaltHex = null) {
  const rawSecret = String(secret ?? '')
  if (!rawSecret) throw new Error('Password secret is required.')
  const cryptoObj = getWebCrypto()
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : cryptoObj.getRandomValues(new Uint8Array(16))
  const encoder = new TextEncoder()
  const keyMaterial = await cryptoObj.subtle.importKey(
    'raw',
    encoder.encode(rawSecret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  )
  const bits = await cryptoObj.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  )
  const saltHex = bytesToHex(saltBytes)
  const hashHex = bytesToHex(new Uint8Array(bits))
  return {
    saltHex,
    hashHex,
    iterations: PBKDF2_ITERATIONS,
    encoded: `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${saltHex}$${hashHex}`,
  }
}

export async function verifyPasswordVerifier(secret, stored) {
  const rawSecret = String(secret ?? '')
  if (!rawSecret || !stored) return false
  if (typeof stored === 'string' && stored.startsWith('pbkdf2_sha256$')) {
    const parts = stored.split('$')
    if (parts.length !== 4) return false
    const [, , saltHex, hashHex] = parts
    const candidate = await derivePasswordVerifier(rawSecret, saltHex)
    return constantTimeEqualHex(candidate.hashHex, hashHex)
  }
  if (stored?.saltHex && stored?.hashHex) {
    const candidate = await derivePasswordVerifier(rawSecret, stored.saltHex)
    return constantTimeEqualHex(candidate.hashHex, stored.hashHex)
  }
  return false
}

export async function saveOfflineUserCredential({
  username,
  password,
  securityQuestion = null,
  securityAnswer = null,
  userProfile,
}) {
  const normalized = normalizeUsername(username)
  if (!normalized) throw new Error('Username must be 3 to 12 English letters and numbers only.')
  if (!isValidPassword(password)) {
    throw new Error('Password must be at least 6 characters and combine letters and numbers.')
  }
  if (!userProfile?.id || !userProfile?.storeId) {
    throw new Error('Verified store user profile is required to save offline access.')
  }

  const existing = await db.localUserAuth.get(normalized).catch(() => null)
  const cleanQuestion = normalizeSecurityQuestion(securityQuestion ?? userProfile?.securityQuestion ?? existing?.securityQuestion)
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
  const answerVerifier = cleanAnswer ? await derivePasswordVerifier(cleanAnswer) : null

  const verifier = await derivePasswordVerifier(password)
  const nowIso = new Date().toISOString()

  await db.localUserAuth.put({
    username: normalized,
    userId: userProfile.id,
    storeId: userProfile.storeId,
    storeName: userProfile.storeName || 'Grosari Store',
    storeRole: isOwnerUser(userProfile) ? 'owner' : 'cashier',
    role: isOwnerUser(userProfile) ? 'admin' : 'cashier',
    firstName: normalizeNamePart(userProfile.firstName),
    lastName: normalizeNamePart(userProfile.lastName),
    displayName: formatFullName(userProfile),
    ...(cleanQuestion ? { securityQuestion: cleanQuestion } : {}),
    ...(answerVerifier
      ? { securityAnswerHash: answerVerifier.encoded }
      : existing?.securityAnswerHash
        ? { securityAnswerHash: existing.securityAnswerHash }
        : {}),
    status: 'active',
    avatarPath: userProfile.avatarPath || null,
    passwordHash: verifier.encoded,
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
  username,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user?.offlineAuthenticated && !user?.apiAuthenticated && !getApiSessionToken()) {
    throw new Error('An active account session is required.')
  }
  const hasNameParts = firstName !== undefined || lastName !== undefined
  const cleanFirstName = normalizeNamePart(firstName)
  const cleanLastName = normalizeNamePart(lastName)
  const cleanName = hasNameParts
    ? buildFullName(cleanFirstName, cleanLastName)
    : normalizeNamePart(displayName)
  if (!cleanName || cleanName.length > 120 || (hasNameParts && (!cleanFirstName || !cleanLastName))) {
    throw new Error('First and last names are required.')
  }

  const nextUsername = username !== undefined ? normalizeUsername(username) : normalizeUsername(user.username)
  if (username !== undefined && !nextUsername) {
    throw new Error('Username must be 3 to 12 English letters and numbers only.')
  }

  let serverUser = null
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (!isLocalOnlyMode() && isOnline && getApiSessionToken()) {
    const first = cleanFirstName || cleanName.split(/\s+/)[0] || cleanName
    const last = cleanLastName || cleanName.split(/\s+/).slice(1).join(' ') || cleanName
    const response = await fetchImpl(buildApiUrl('/api/auth/profile'), {
      method: 'PATCH',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({
        firstName: first,
        lastName: last,
        ...(username !== undefined ? { username: nextUsername } : {}),
      }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.message || payload?.error?.message || 'Could not save your profile.')
    }
    serverUser = payload.user || null
  }

  const currentKey = normalizeUsername(user.username)
  const current = currentKey ? await db.localUserAuth.get(currentKey).catch(() => null) : null

  if (current) {
    const updated = {
      ...current,
      username: serverUser?.username || nextUsername || current.username,
      displayName: cleanName,
      firstName: hasNameParts ? cleanFirstName : current.firstName,
      lastName: hasNameParts ? cleanLastName : current.lastName,
      updatedAt: new Date().toISOString(),
    }

    await db.transaction('rw', db.localUserAuth, db.storeProfiles, async () => {
      if (updated.username && updated.username !== current.username) {
        const duplicate = await db.localUserAuth.get(updated.username)
        if (duplicate && duplicate.userId !== user.id) {
          throw new Error('An account with this username already exists on this device.')
        }
        await db.localUserAuth.add(updated)
        await db.localUserAuth.delete(current.username)
      } else {
        await db.localUserAuth.put(updated)
      }
      if (user.storeRole === 'owner' && user.storeId) {
        const storeProfile = await db.storeProfiles.get(user.storeId)
        if (storeProfile) {
          await db.storeProfiles.put({
            ...storeProfile,
            ownerName: cleanName,
            updatedAt: new Date().toISOString(),
          })
        }
      }
    })
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:profile-updated', { detail: { userId: user.id } }))
    if (user.storeRole === 'owner') {
      window.dispatchEvent(new CustomEvent('grosari:store-profile-updated', { detail: { storeId: user.storeId } }))
    }
  }

  return {
    id: user.id,
    username: serverUser?.username || nextUsername || user.username || '',
    displayName: cleanName,
    firstName: serverUser?.first_name || (hasNameParts ? cleanFirstName : (user.firstName || '')),
    lastName: serverUser?.last_name || (hasNameParts ? cleanLastName : (user.lastName || '')),
    avatarPath: serverUser?.profile_picture ?? user.avatarPath ?? null,
    ...(serverUser?.security_question || user.securityQuestion ? { securityQuestion: serverUser?.security_question || user.securityQuestion } : {}),
    storeId: user.storeId,
    storeName: user.storeName,
    storeRole: user.storeRole,
    role: user.role,
    ...(user.offlineAuthenticated ? { offlineAuthenticated: true } : {}),
    ...(user.apiAuthenticated ? { apiAuthenticated: true } : {}),
  }
}

export const updateMyProfile = updateLocalOwnerProfile

export async function getLoginLockoutStatus({ username, deviceId = getAuthDeviceId(), now = Date.now() }) {
  const normalized = normalizeUsername(username)
  if (!normalized) {
    return { locked: false, failedAttempts: 0, lockedUntil: 0, remainingMs: 0, remainingSeconds: 0, formattedCountdown: '00:00' }
  }
  const localState = readStoredLockout(normalized, deviceId, now)
  const record = await db.localUserAuth.get(normalized).catch(() => null)
  const dbLockedUntil = Number(record?.lockedUntil || 0)
  if (record && dbLockedUntil > 0 && now >= dbLockedUntil) {
    await db.localUserAuth.update(normalized, { failedAttempts: 0, lockedUntil: 0 }).catch(() => {})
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

export const getPinLockoutStatus = getLoginLockoutStatus

export async function verifyOfflinePasswordLogin({
  username,
  password,
  deviceId = getAuthDeviceId(),
  now = Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  const normalized = normalizeUsername(username)
  if (!normalized) throw new Error('Enter a valid username (3 to 12 English letters and numbers).')
  if (!String(password || '')) throw new Error('Enter your password.')

  const lockout = await getLoginLockoutStatus({ username: normalized, deviceId, now })
  if (lockout.locked) {
    throw createLoginLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  const record = await db.localUserAuth.get(normalized)
  if (!record) {
    throw new Error('No local account was found for this username on this device.')
  }
  if (record.status === 'inactive' || record.status === 'disabled') {
    throw new Error('This account is disabled on this device. Contact the Store Owner.')
  }

  const matched = await verifyPasswordVerifier(password, record.passwordHash || record)

  if (!matched) {
    const nextAttempts = lockout.failedAttempts + 1
    if (nextAttempts >= LOCKOUT_MAX_ATTEMPTS) {
      let lockedUntil = now + LOCKOUT_DURATION_MS
      await db.localUserAuth.update(normalized, {
        failedAttempts: 0,
        lockedUntil,
      })
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil, now })
      const backendOutcome = await reportLoginAttemptToBackend({
        username: normalized,
        deviceId,
        success: false,
        fetchImpl,
        now,
      })
      if (backendOutcome?.locked && backendOutcome.lockedUntil > lockedUntil) {
        lockedUntil = backendOutcome.lockedUntil
        await db.localUserAuth.update(normalized, { failedAttempts: 0, lockedUntil }).catch(() => {})
        writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil, now })
      }
      throw createLoginLockoutError({ lockedUntil, now })
    }
    await db.localUserAuth.update(normalized, {
      failedAttempts: nextAttempts,
      lockedUntil: 0,
    })
    writeStoredLockout(normalized, deviceId, { failedAttempts: nextAttempts, lockedUntil: 0, now })
    const backendOutcome = await reportLoginAttemptToBackend({
      username: normalized,
      deviceId,
      success: false,
      fetchImpl,
      now,
    })
    if (backendOutcome?.locked && backendOutcome.lockedUntil > now) {
      await db.localUserAuth.update(normalized, { failedAttempts: 0, lockedUntil: backendOutcome.lockedUntil }).catch(() => {})
      writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: backendOutcome.lockedUntil, now })
      throw createLoginLockoutError({ lockedUntil: backendOutcome.lockedUntil, now, message: backendOutcome.message })
    }
    const remaining = LOCKOUT_MAX_ATTEMPTS - nextAttempts
    throw Object.assign(
      new Error(`Invalid username or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`),
      {
        code: 'INVALID_CREDENTIALS',
        locked: false,
        failedAttempts: nextAttempts,
        remainingAttempts: remaining,
      },
    )
  }

  const backendVerify = await reportLoginAttemptToBackend({
    username: normalized,
    deviceId,
    success: true,
    fetchImpl,
    now,
  })
  if (backendVerify?.locked && backendVerify.lockedUntil > now) {
    await db.localUserAuth.update(normalized, { failedAttempts: 0, lockedUntil: backendVerify.lockedUntil }).catch(() => {})
    writeStoredLockout(normalized, deviceId, { failedAttempts: 0, lockedUntil: backendVerify.lockedUntil, now })
    throw createLoginLockoutError({ lockedUntil: backendVerify.lockedUntil, now, message: backendVerify.message })
  }

  clearStoredLockout(normalized, deviceId)
  await db.localUserAuth.update(normalized, {
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date(now).toISOString(),
  })

  const displayName = formatFullName(record)
  const recordIsOwner = isOwnerUser(record)
  return {
    id: record.userId,
    username: normalized,
    firstName: normalizeNamePart(record.firstName),
    lastName: normalizeNamePart(record.lastName),
    displayName,
    avatarPath: record.avatarPath || null,
    securityQuestion: record.securityQuestion || null,
    role: recordIsOwner ? 'admin' : 'cashier',
    storeRole: recordIsOwner ? 'owner' : 'cashier',
    storeId: record.storeId,
    storeName: record.storeName || 'Store',
    memberships: [
      {
        storeId: record.storeId,
        storeRole: recordIsOwner ? 'owner' : 'cashier',
        storeName: record.storeName || 'Store',
      },
    ],
    needsOnboarding: false,
    offlineAuthenticated: true,
  }
}

export async function signUpWithUsernamePassword({
  storeName,
  businessType = 'Sari-Sari Store',
  address = '',
  receiptMessage = 'Maraming salamat po!',
  firstName,
  lastName,
  ownerFullName,
  username,
  password,
  securityQuestion,
  securityAnswer,
  client = supabase,
  fetchImpl = globalThis.fetch,
  onStatusChange = null,
} = {}) {
  const cleanUsername = normalizeUsername(username)
  const cleanQuestion = normalizeSecurityQuestion(securityQuestion)
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
  const cleanStoreName = normalizeNamePart(storeName)
  const cleanFirstName = normalizeNamePart(firstName)
  const cleanLastName = normalizeNamePart(lastName)
  const cleanOwnerName = formatFullName({
    firstName: cleanFirstName,
    lastName: cleanLastName,
    fullName: ownerFullName,
  })
  const cleanType = ALLOWED_BUSINESS_TYPES.has(String(businessType || '').trim())
    ? String(businessType).trim()
    : 'Sari-Sari Store'

  if (!cleanStoreName) throw new Error('Store name is required.')
  if (!cleanOwnerName || cleanOwnerName.length > 120 || ((firstName !== undefined || lastName !== undefined) && (!cleanFirstName || !cleanLastName))) {
    throw new Error('Owner first and last names are required.')
  }
  if (!cleanUsername) throw new Error('Username must be 3 to 12 English letters and numbers only.')
  if (!isValidPassword(password)) {
    throw new Error('Password must be at least 6 characters and combine letters and numbers.')
  }
  if (!cleanQuestion) {
    throw new Error('Select or enter a security question (at least 5 characters).')
  }
  if (!cleanAnswer) {
    throw new Error('Enter a security answer (at least 2 characters).')
  }

  if (!isLocalOnlyMode()) {
    let response
    try {
      response = await authFetchWithColdStartWakeup(
        '/api/auth/signup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            storeName: cleanStoreName,
            businessType: cleanType,
            address: String(address || '').trim().slice(0, 500),
            receiptMessage: String(receiptMessage || 'Maraming salamat po!').trim().slice(0, 300),
            firstName: cleanFirstName || cleanOwnerName.split(/\s+/)[0] || cleanOwnerName,
            lastName: cleanLastName || cleanOwnerName.split(/\s+/).slice(1).join(' ') || cleanOwnerName,
            username: cleanUsername,
            password,
            securityQuestion: cleanQuestion,
            securityAnswer: cleanAnswer,
          }),
        },
        { fetchImpl, onStatusChange },
      )
    } catch (networkErr) {
      throw new Error(networkErr?.message || 'Unable to reach registration server. Check your connection and try again.')
    }

    const resStatus = response?.status ?? 0
    if (!response || !response.ok) {
      const { message } = await parseErrorMessage(response, `Registration failed (${resStatus || 'network'}).`)
      throw new Error(message)
    }

    const data = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
    if (!data?.user) {
      throw new Error(data?.message || 'Server returned an incomplete registration response.')
    }
    const token = data.token || data.session?.access_token || null
    if (token) setApiSessionToken(token)
    const profile = mapBackendUserProfile({
      ...data.user,
      security_question: data.user.security_question || cleanQuestion,
    }, data.store)
    await saveOfflineUserCredential({
      username: cleanUsername,
      password,
      securityQuestion: cleanQuestion,
      securityAnswer: cleanAnswer,
      userProfile: profile,
    }).catch(() => {})
    return {
      user: profile,
      store: data.store || null,
      token,
    }
  }

  if (!client?.isLocalStub) {
    throw new Error('Local registration is only available in local-only mode.')
  }

  const localUserId = createSecureUuid()
  const localStoreId = createSecureUuid()
  const nowIso = new Date().toISOString()
  const passwordVerifier = await derivePasswordVerifier(password)
  const answerVerifier = await derivePasswordVerifier(cleanAnswer)

  const profile = {
    id: localUserId,
    username: cleanUsername,
    securityQuestion: cleanQuestion,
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
    await db.transaction('rw', db.localUserAuth, db.storeProfiles, async () => {
      if (await db.localUserAuth.get(cleanUsername)) {
        throw new Error('Username is already taken.')
      }
      await db.localUserAuth.add({
        username: cleanUsername,
        userId: localUserId,
        storeId: localStoreId,
        storeName: cleanStoreName,
        storeRole: 'owner',
        role: 'admin',
        displayName: cleanOwnerName,
        ...(cleanFirstName && cleanLastName ? { firstName: cleanFirstName, lastName: cleanLastName } : {}),
        securityQuestion: cleanQuestion,
        securityAnswerHash: answerVerifier.encoded,
        status: 'active',
        passwordHash: passwordVerifier.encoded,
        saltHex: passwordVerifier.saltHex,
        hashHex: passwordVerifier.hashHex,
        iterations: passwordVerifier.iterations,
        failedAttempts: 0,
        lockedUntil: 0,
        updatedAt: nowIso,
      })
      await db.storeProfiles.add({
        storeId: localStoreId,
        storeName: cleanStoreName,
        ownerName: cleanOwnerName,
        businessType: cleanType,
        address: String(address || '').trim().slice(0, 500),
        contactNumber: '',
        tin: '',
        footerNote: String(receiptMessage || 'Maraming salamat po!').trim().slice(0, 300),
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
      throw new Error('Username is already taken.')
    }
    throw error
  }

  return { user: profile }
}

export const signUpWithMobilePin = signUpWithUsernamePassword

export async function loginWithUsernamePassword({
  username,
  password,
  deviceId = getAuthDeviceId(),
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  onStatusChange = null,
} = {}) {
  const normalized = normalizeUsername(username)
  if (!normalized) throw new Error('Enter a valid username (3 to 12 English letters and numbers).')
  if (!String(password || '')) throw new Error('Enter your password.')

  const lockout = await getLoginLockoutStatus({ username: normalized, deviceId, now })
  if (lockout.locked) {
    throw createLoginLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  if (!isLocalOnlyMode() && typeof fetchImpl === 'function' && !shouldSkipDefaultTestFetch(fetchImpl)) {
    let response = null
    try {
      response = await authFetchWithColdStartWakeup(
        '/api/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: normalized, password, deviceId }),
        },
        { fetchImpl, onStatusChange },
      )
    } catch {
      response = null
    }

    if (response) {
      const data = await response.json().catch(() => ({}))
      if (response.ok && data?.verified && data?.user) {
        clearStoredLockout(normalized, deviceId)
        const token = data.token || data.session?.access_token || null
        if (token) setApiSessionToken(token)
        const profile = mapBackendUserProfile(data.user, data.store, { avatarUrl: data.avatarUrl })
        await saveOfflineUserCredential({
          username: normalized,
          password,
          userProfile: profile,
        }).catch(() => {})
        return { mode: 'supabase', user: profile, token, username: normalized }
      }
      if (response.status === 429 || data?.locked) {
        const lockedUntil = Number(data?.lockedUntil) || (now + LOCKOUT_DURATION_MS)
        writeStoredLockout(normalized, deviceId, { failedAttempts: LOCKOUT_MAX_ATTEMPTS, lockedUntil, now })
        throw createLoginLockoutError({ lockedUntil, now, message: data?.message })
      }
      if (response.status === 401 || response.status === 400) {
        const failedAttempts = Number(data?.failedAttempts || lockout.failedAttempts + 1)
        writeStoredLockout(normalized, deviceId, { failedAttempts, lockedUntil: 0, now })
        const remaining = Number(data?.remainingAttempts ?? Math.max(0, LOCKOUT_MAX_ATTEMPTS - failedAttempts))
        throw Object.assign(new Error(data?.message || `Invalid username or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`), {
          failedAttempts,
          remainingAttempts: remaining,
        })
      }
      if (response.status === 403 || response.status === 404) {
        throw new Error(data?.message || 'Unable to sign in with this username.')
      }
    }
  }

  const offlineUser = await verifyOfflinePasswordLogin({ username: normalized, password, deviceId, now, fetchImpl })
  return { mode: 'offline', user: offlineUser, username: normalized }
}

export const loginWithMobilePin = loginWithUsernamePassword

// Step 1 of 3: Fetch account's Security Question by username
export async function fetchForgotPasswordQuestion({
  username,
  deviceId = getAuthDeviceId(),
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  onStatusChange = null,
} = {}) {
  const cleanUsername = normalizeUsername(username)
  if (!cleanUsername) throw new Error('Enter a valid username (3 to 12 English letters and numbers).')

  const lockout = await getLoginLockoutStatus({ username: cleanUsername, deviceId, now })
  if (lockout.locked) {
    throw createLoginLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  if (isLocalOnlyMode()) {
    const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
    if (!existing) throw new Error('No account found with that username.')
    if (!existing.securityQuestion || !existing.securityAnswerHash) {
      throw new Error('No security question is set for this account.')
    }
    return { username: cleanUsername, securityQuestion: existing.securityQuestion }
  }

  const response = await authFetchWithColdStartWakeup(
    '/api/auth/forgot-password/question',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanUsername, deviceId }),
    },
    { fetchImpl, onStatusChange },
  )
  if (!response) throw new Error('Could not reach server to look up security question.')
  const data = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
  if (response?.status === 429 || data?.locked) {
    const lockedUntil = Number(data?.lockedUntil) || (now + LOCKOUT_DURATION_MS)
    writeStoredLockout(cleanUsername, deviceId, { failedAttempts: LOCKOUT_MAX_ATTEMPTS, lockedUntil, now })
    throw createLoginLockoutError({ lockedUntil, now, message: data?.message })
  }
  if (!response?.ok || !data?.securityQuestion) {
    throw new Error(data?.message || 'Unable to look up security question.')
  }
  return {
    username: data.username || cleanUsername,
    securityQuestion: data.securityQuestion,
  }
}

// Step 2 of 3: Verify Security Answer (with 5-attempt / 3-minute lockout)
export async function verifyForgotPasswordAnswer({
  username,
  securityAnswer,
  deviceId = getAuthDeviceId(),
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  onStatusChange = null,
} = {}) {
  const cleanUsername = normalizeUsername(username)
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
  if (!cleanUsername) throw new Error('Enter a valid username (3 to 12 English letters and numbers).')
  if (!cleanAnswer) throw new Error('Enter your security answer (at least 2 characters).')

  const lockout = await getLoginLockoutStatus({ username: cleanUsername, deviceId, now })
  if (lockout.locked) {
    throw createLoginLockoutError({ lockedUntil: lockout.lockedUntil, now })
  }

  if (isLocalOnlyMode()) {
    const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
    if (!existing) throw new Error('No account found with that username.')
    const matched = await verifyPasswordVerifier(cleanAnswer, existing.securityAnswerHash)
    if (!matched) {
      const nextAttempts = (Number(lockout.failedAttempts || 0) || 0) + 1
      const locked = nextAttempts >= LOCKOUT_MAX_ATTEMPTS
      const lockedUntil = locked ? now + LOCKOUT_DURATION_MS : 0
      writeStoredLockout(cleanUsername, deviceId, { failedAttempts: nextAttempts, lockedUntil, now })
      await db.localUserAuth.update(cleanUsername, { failedAttempts: nextAttempts, lockedUntil }).catch(() => {})
      if (locked) throw createLoginLockoutError({ lockedUntil, now })
      const remaining = Math.max(1, LOCKOUT_MAX_ATTEMPTS - nextAttempts)
      throw Object.assign(new Error(`Incorrect security answer. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`), {
        failedAttempts: nextAttempts,
        remainingAttempts: remaining,
      })
    }
    clearStoredLockout(cleanUsername, deviceId)
    await db.localUserAuth.update(cleanUsername, { failedAttempts: 0, lockedUntil: 0 }).catch(() => {})
    return { verified: true, username: cleanUsername, resetToken: `offline:${cleanUsername}:${createSecureUuid()}` }
  }

  const response = await authFetchWithColdStartWakeup(
    '/api/auth/forgot-password/verify-answer',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanUsername, securityAnswer: cleanAnswer, deviceId }),
    },
    { fetchImpl, onStatusChange },
  )
  if (!response) throw new Error('Could not reach server to verify security answer.')
  const data = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
  if (response?.status === 429 || data?.locked) {
    const lockedUntil = Number(data?.lockedUntil) || (now + LOCKOUT_DURATION_MS)
    writeStoredLockout(cleanUsername, deviceId, { failedAttempts: LOCKOUT_MAX_ATTEMPTS, lockedUntil, now })
    throw createLoginLockoutError({ lockedUntil, now, message: data?.message })
  }
  if (!response?.ok || !data?.verified || !data?.resetToken) {
    const failedAttempts = Number(data?.failedAttempts || lockout.failedAttempts + 1)
    writeStoredLockout(cleanUsername, deviceId, { failedAttempts, lockedUntil: 0, now })
    const remaining = Number(data?.remainingAttempts ?? Math.max(0, LOCKOUT_MAX_ATTEMPTS - failedAttempts))
    throw Object.assign(new Error(data?.message || `Incorrect security answer. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`), {
      failedAttempts,
      remainingAttempts: remaining,
    })
  }
  clearStoredLockout(cleanUsername, deviceId)
  return {
    verified: true,
    username: data.username || cleanUsername,
    resetToken: data.resetToken,
  }
}

// Step 3 of 3: Reset password after Security Question verification
export async function resetPasswordWithSecurityAnswer({
  username,
  resetToken,
  securityAnswer = '',
  newPassword,
  deviceId = getAuthDeviceId(),
  fetchImpl = globalThis.fetch,
  onStatusChange = null,
} = {}) {
  const cleanUsername = normalizeUsername(username)
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
  if (!cleanUsername) throw new Error('Enter a valid username (3 to 12 English letters and numbers).')
  if (!isValidPassword(newPassword)) {
    throw new Error('New password must be at least 6 characters and combine letters and numbers.')
  }

  if (isLocalOnlyMode()) {
    const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
    if (!existing) throw new Error('No account found with that username.')
    const validOfflineToken = typeof resetToken === 'string' && resetToken.startsWith(`offline:${cleanUsername}:`)
    const validOfflineAnswer = cleanAnswer ? await verifyPasswordVerifier(cleanAnswer, existing.securityAnswerHash) : false
    if (!validOfflineToken && !validOfflineAnswer) {
      throw new Error('Security verification is invalid or expired.')
    }
    const passwordVerifier = await derivePasswordVerifier(newPassword)
    clearStoredLockout(cleanUsername, deviceId)
    await db.localUserAuth.update(cleanUsername, {
      passwordHash: passwordVerifier.encoded,
      saltHex: passwordVerifier.saltHex,
      hashHex: passwordVerifier.hashHex,
      iterations: passwordVerifier.iterations,
      failedAttempts: 0,
      lockedUntil: 0,
      updatedAt: new Date().toISOString(),
    })
    return { ok: true, reset: true, username: cleanUsername }
  }

  const response = await authFetchWithColdStartWakeup(
    '/api/auth/forgot-password/reset',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: cleanUsername,
        resetToken: String(resetToken || ''),
        ...(cleanAnswer ? { securityAnswer: cleanAnswer } : {}),
        newPassword,
        deviceId,
      }),
    },
    { fetchImpl, onStatusChange },
  )
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data?.ok) {
    throw new Error(data?.message || 'Could not update password.')
  }

  const cached = await db.localUserAuth.get(cleanUsername).catch(() => null)
  if (cached) {
    clearStoredLockout(cached.username, deviceId)
    const passwordVerifier = await derivePasswordVerifier(newPassword)
    await db.localUserAuth.update(cached.username, {
      passwordHash: passwordVerifier.encoded,
      saltHex: passwordVerifier.saltHex,
      hashHex: passwordVerifier.hashHex,
      iterations: passwordVerifier.iterations,
      failedAttempts: 0,
      lockedUntil: 0,
      updatedAt: new Date().toISOString(),
    }).catch(() => {})
  }

  return { ok: true, reset: true, username: cleanUsername }
}

export async function updateSecurityQuestion({
  user,
  currentPassword,
  securityQuestion,
  securityAnswer,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanQuestion = normalizeSecurityQuestion(securityQuestion)
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
  if (!String(currentPassword || '')) throw new Error('Enter your current password to confirm this change.')
  if (!cleanQuestion) throw new Error('Select or enter a security question (at least 5 characters).')
  if (!cleanAnswer) throw new Error('Enter a security answer (at least 2 characters).')

  const cleanUsername = normalizeUsername(user?.username)

  if (!isLocalOnlyMode() && getApiSessionToken()) {
    const response = await fetchImpl(buildApiUrl('/api/auth/security'), {
      method: 'PATCH',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({
        currentPassword,
        securityQuestion: cleanQuestion,
        securityAnswer: cleanAnswer,
      }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.ok) {
      throw new Error(data?.message || 'Could not update security question.')
    }
    if (cleanUsername) {
      const cached = await db.localUserAuth.get(cleanUsername).catch(() => null)
      if (cached) {
        const answerVerifier = await derivePasswordVerifier(cleanAnswer)
        await db.localUserAuth.update(cleanUsername, {
          securityQuestion: cleanQuestion,
          securityAnswerHash: answerVerifier.encoded,
          updatedAt: new Date().toISOString(),
        }).catch(() => {})
      }
    }
    return {
      ok: true,
      securityQuestion: data.user?.security_question || cleanQuestion,
    }
  }

  if (!cleanUsername) throw new Error('An active account username is required.')
  const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
  if (!existing) throw new Error('Account not found on this device.')
  const validCurrent = await verifyPasswordVerifier(currentPassword, existing)
  if (!validCurrent) throw new Error('Current password is incorrect.')

  const answerVerifier = await derivePasswordVerifier(cleanAnswer)
  await db.localUserAuth.update(cleanUsername, {
    securityQuestion: cleanQuestion,
    securityAnswerHash: answerVerifier.encoded,
    updatedAt: new Date().toISOString(),
  })
  return { ok: true, securityQuestion: cleanQuestion }
}

export async function verifyCurrentPassword({
  user,
  currentPassword,
  fetchImpl = globalThis.fetch,
} = {}) {
  const secret = String(currentPassword ?? '')
  if (!secret) throw new Error('Enter your current password.')
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false

  if (!isLocalOnlyMode() && isOnline && getApiSessionToken()) {
    const response = await fetchImpl(buildApiUrl('/api/auth/verify-password'), {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({ currentPassword: secret }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload?.verified) {
      throw new Error(payload?.message || 'Current password is incorrect.')
    }
    return { verified: true }
  }

  const cleanUsername = normalizeUsername(user?.username)
  if (!cleanUsername) throw new Error('An active account username is required.')
  const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
  if (!existing) throw new Error('Account not found on this device.')
  const validCurrent = await verifyPasswordVerifier(secret, existing)
  if (!validCurrent) throw new Error('Current password is incorrect.')
  return { verified: true }
}

export async function changePasswordWithCurrent({
  user,
  currentPassword,
  newPassword,
  fetchImpl = globalThis.fetch,
} = {}) {
  const current = String(currentPassword ?? '')
  const next = String(newPassword ?? '')
  if (!current) throw new Error('Enter your current password first.')
  if (!isValidPassword(next)) {
    throw new Error('New password must be at least 6 characters and combine letters and numbers.')
  }

  const cleanUsername = normalizeUsername(user?.username)
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false

  if (!isLocalOnlyMode() && getApiSessionToken()) {
    if (!isOnline) {
      throw new Error('Connect to the internet to update your account password.')
    }
    const response = await fetchImpl(buildApiUrl('/api/auth/password'), {
      method: 'PATCH',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({ currentPassword: current, newPassword: next }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.message || 'Could not update password.')
    }
    if (cleanUsername) {
      const cached = await db.localUserAuth.get(cleanUsername).catch(() => null)
      if (cached) {
        const verifier = await derivePasswordVerifier(next)
        await db.localUserAuth.update(cleanUsername, {
          passwordHash: verifier.encoded,
          saltHex: verifier.saltHex,
          hashHex: verifier.hashHex,
          iterations: verifier.iterations,
          failedAttempts: 0,
          lockedUntil: 0,
          updatedAt: new Date().toISOString(),
        }).catch(() => {})
      }
    }
    return { ok: true, message: payload?.message || 'Password updated successfully.' }
  }

  if (!cleanUsername) throw new Error('An active account username is required.')
  const existing = await db.localUserAuth.get(cleanUsername).catch(() => null)
  if (!existing) throw new Error('Account not found on this device.')
  const validCurrent = await verifyPasswordVerifier(current, existing)
  if (!validCurrent) throw new Error('Current password is incorrect.')

  const verifier = await derivePasswordVerifier(next)
  await db.localUserAuth.update(cleanUsername, {
    passwordHash: verifier.encoded,
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  })
  return { ok: true, message: 'Password updated successfully.' }
}
