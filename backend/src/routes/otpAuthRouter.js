import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { SignJWT } from 'jose'
import { rateLimit } from 'express-rate-limit'
import {
  generateRecoveryCode,
  hashPasswordScrypt,
  hashRecoveryCode,
  isValidPassword,
  normalizeRecoveryCode,
  normalizeUsername,
  verifyPasswordScrypt,
  verifyRecoveryCode,
} from '../utils/authCredentials.js'
import { createSupabaseBackendClient, isValidServiceRoleKey } from '../supabaseClient.js'
import { sanitizeStoreRow, sanitizeUserRow } from '../supabase10TableService.js'
import { createMysql10TableClient } from '../mysql10TableService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../supabaseProduction.js'

export const PIN_MAX_FAILED_ATTEMPTS = 5
export const PIN_LOCKOUT_MS = 3 * 60_000
export const MAX_FAILED_LOGIN_ATTEMPTS = PIN_MAX_FAILED_ATTEMPTS
export const LOGIN_LOCKOUT_MS = PIN_LOCKOUT_MS
const MAX_LOCKOUT_ENTRIES = 2000
const STALE_LOCKOUT_RETENTION_MS = 30 * 60_000
const ALLOWED_BUSINESS_TYPES = new Set(['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other'])

function formatCountdownMMSS(remainingMs = 0) {
  const totalSeconds = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000))
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function sanitizeDeviceScope(deviceId) {
  const clean = String(deviceId || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64)
  return clean || 'default'
}

async function signSessionToken({ user, runtimeConfig, signingSecret }) {
  if (!signingSecret) return null
  const secretKey = new TextEncoder().encode(signingSecret)
  const builder = new SignJWT({
    role: 'authenticated',
    storeId: user.store_id != null ? String(user.store_id) : undefined,
    storeRole: user.role,
    username: user.username ? String(user.username).toLowerCase() : undefined,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(String(user.user_id))
    .setIssuedAt()
    .setExpirationTime('12h')
  if (runtimeConfig?.supabase?.issuer) builder.setIssuer(runtimeConfig.supabase.issuer)
  if (runtimeConfig?.supabase?.audience) builder.setAudience(runtimeConfig.supabase.audience)
  return builder.sign(secretKey)
}

function resolveSupabaseClient(runtimeConfig, injectedClient) {
  if (injectedClient) return injectedClient
  if (runtimeConfig?.backendMode !== 'supabase') return null
  const url = runtimeConfig?.supabase?.url
  const serviceRoleKey = runtimeConfig?.supabase?.serviceRoleKey || runtimeConfig?.supabaseServiceRoleKey || ''
  const publishableKey = runtimeConfig?.supabasePublishableKey || ''
  if (!url || url.endsWith('.invalid')) return null
  if (!isValidServiceRoleKey(serviceRoleKey) && !publishableKey) return null
  try {
    return createSupabaseBackendClient({
      supabaseUrl: url,
      serviceRoleKey,
      publishableKey,
    })
  } catch {
    return null
  }
}

function resolveAuthDbClient(runtimeConfig, { supabaseClient = null, mysqlPool = null, dbClient = null } = {}) {
  if (dbClient) return dbClient
  const mysqlClient = mysqlPool
    ? createMysql10TableClient({ pool: mysqlPool, defaultSyncStatus: 'pending' })
    : null
  if (runtimeConfig?.backendMode === 'mysql') {
    return mysqlClient
  }
  const supaClient = resolveSupabaseClient(runtimeConfig, supabaseClient)
  if (supaClient && mysqlClient) {
    return wrapSupabaseClientWithMysqlFallback({ supabaseClient: supaClient, mysqlClient })
  }
  return supaClient || mysqlClient
}

/**
 * Username + salted scrypt password authentication, recovery-code password reset,
 * and 5-attempt / 3-minute (`03:00`) lockout enforcement backed by `users` & `store`.
 */
export function createOtpAuthRouter(
  runtimeConfig = {},
  { clock = () => Date.now(), supabaseClient = null, mysqlPool = null, dbClient: dbClientOverride = null } = {},
) {
  const router = Router()
  const dbClient = resolveAuthDbClient(runtimeConfig, { supabaseClient, mysqlPool, dbClient: dbClientOverride })
  const nodeEnv = runtimeConfig.nodeEnv || process.env.NODE_ENV || 'development'
  const otpCfg = runtimeConfig.otp || {}
  const configuredSecret = otpCfg.tokenSecret || runtimeConfig.jwtSecret || process.env.OTP_TOKEN_SECRET || ''
  const hasValidProductionSecret = Buffer.byteLength(configuredSecret, 'utf8') >= 32
  const signingSecret = nodeEnv === 'production'
    ? (hasValidProductionSecret ? configuredSecret : '')
    : (configuredSecret || randomBytes(32).toString('hex'))

  // Key: `${username}:${deviceScope}` -> { username, failedAttempts, lockedUntil, updatedAt }
  const loginLockouts = new Map()

  function pruneLockouts(now) {
    if (loginLockouts.size <= MAX_LOCKOUT_ENTRIES) return
    for (const [entryKey, entry] of loginLockouts.entries()) {
      const expiredLock = entry.lockedUntil > 0 && now >= entry.lockedUntil
      const staleIdle = now - (entry.updatedAt || 0) > STALE_LOCKOUT_RETENTION_MS
      if (expiredLock || staleIdle) {
        loginLockouts.delete(entryKey)
      }
    }
  }

  function getLockoutRecord(username, deviceId, now) {
    const scope = sanitizeDeviceScope(deviceId)
    const key = `${username}:${scope}`
    let state = loginLockouts.get(key) || null

    if ((!state || !state.lockedUntil || now >= state.lockedUntil) && scope === 'default') {
      for (const entry of loginLockouts.values()) {
        if (entry.username === username && entry.lockedUntil > now) {
          if (!state || entry.lockedUntil > state.lockedUntil) {
            state = entry
          }
        }
      }
    }

    if (!state) {
      return { key, state: { username, failedAttempts: 0, lockedUntil: 0, updatedAt: now } }
    }

    if (state.lockedUntil > 0 && now >= state.lockedUntil) {
      const cleared = { ...state, failedAttempts: 0, lockedUntil: 0, updatedAt: now }
      loginLockouts.set(key, cleared)
      return { key, state: cleared }
    }

    return { key, state }
  }

  function clearAllLockoutsForUser(username) {
    for (const [entryKey, entry] of loginLockouts.entries()) {
      if (entry.username === username) {
        loginLockouts.delete(entryKey)
      }
    }
  }

  function buildLockoutPayload(state, now) {
    const locked = Boolean(state.lockedUntil && now < state.lockedUntil)
    const remainingMs = locked ? Math.max(0, state.lockedUntil - now) : 0
    const remainingSeconds = locked ? Math.ceil(remainingMs / 1000) : 0
    return {
      locked,
      failedAttempts: locked ? PIN_MAX_FAILED_ATTEMPTS : Number(state.failedAttempts || 0),
      lockedUntil: locked ? state.lockedUntil : 0,
      remainingMs,
      remainingSeconds,
      retryAfterSeconds: remainingSeconds,
      formattedCountdown: formatCountdownMMSS(remainingMs),
    }
  }

  function recordFailedAttempt({ key, state, username, now }) {
    pruneLockouts(now)
    const nextFailed = Number(state.failedAttempts || 0) + 1
    if (nextFailed >= PIN_MAX_FAILED_ATTEMPTS) {
      const lockedState = {
        ...state,
        username,
        failedAttempts: 0,
        lockedUntil: now + PIN_LOCKOUT_MS,
        updatedAt: now,
      }
      loginLockouts.set(key, lockedState)
      const payload = buildLockoutPayload(lockedState, now)
      return {
        status: 429,
        body: {
          verified: false,
          username,
          ...payload,
          message: `Too many failed login attempts. Try again in ${payload.formattedCountdown}.`,
        },
      }
    }

    const updatedState = {
      ...state,
      username,
      failedAttempts: nextFailed,
      lockedUntil: 0,
      updatedAt: now,
    }
    loginLockouts.set(key, updatedState)
    const remaining = PIN_MAX_FAILED_ATTEMPTS - nextFailed
    return {
      status: 401,
      body: {
        verified: false,
        username,
        ...buildLockoutPayload(updatedState, now),
        remainingAttempts: remaining,
        message: `Invalid username or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      },
    }
  }

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  })

  router.use('/auth', (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  function handleLockoutStatus(req, res) {
    const username = normalizeUsername(req.query?.username ?? req.body?.username)
    if (!username) {
      return res.status(400).json({ message: 'Enter a valid username (3 to 12 English letters and numbers).' })
    }
    const deviceId = req.query?.deviceId ?? req.body?.deviceId
    const now = clock()
    const { state } = getLockoutRecord(username, deviceId, now)
    return res.json({
      username,
      ...buildLockoutPayload(state, now),
    })
  }

  router.get('/auth/lockout', limiter, handleLockoutStatus)
  router.post('/auth/lockout', limiter, handleLockoutStatus)
  router.get('/auth/pin/lockout', limiter, handleLockoutStatus)
  router.post('/auth/pin/lockout', limiter, handleLockoutStatus)

  function handleLoginAttempt(req, res) {
    const username = normalizeUsername(req.body?.username)
    if (!username) {
      return res.status(400).json({ message: 'Enter a valid username (3 to 12 English letters and numbers).' })
    }
    if (typeof req.body?.success !== 'boolean') {
      return res.status(400).json({ message: 'A boolean attempt outcome is required.' })
    }

    const deviceId = req.body?.deviceId
    const now = clock()
    const { key, state } = getLockoutRecord(username, deviceId, now)

    if (state.lockedUntil && now < state.lockedUntil) {
      const payload = buildLockoutPayload(state, now)
      return res.status(429).json({
        verified: false,
        username,
        ...payload,
        message: `Too many failed login attempts. Try again in ${payload.formattedCountdown}.`,
      })
    }

    if (req.body.success) {
      const resetState = { ...state, username, failedAttempts: 0, lockedUntil: 0, updatedAt: now }
      loginLockouts.set(key, resetState)
      return res.json({ ok: true, username, ...buildLockoutPayload(resetState, now) })
    }

    const failure = recordFailedAttempt({ key, state, username, now })
    return res.status(failure.status).json(failure.body)
  }

  router.post('/auth/attempt', limiter, handleLoginAttempt)
  router.post('/auth/pin/attempt', limiter, handleLoginAttempt)

  async function handleLogin(req, res, next) {
    try {
      const username = normalizeUsername(req.body?.username)
      const password = String(req.body?.password ?? '')
      if (!username) {
        return res.status(400).json({ message: 'Enter a valid username (3 to 12 English letters and numbers).' })
      }
      if (!password) {
        return res.status(400).json({ message: 'Password is required.' })
      }

      const now = clock()
      const { key, state } = getLockoutRecord(username, req.body?.deviceId, now)
      if (state.lockedUntil && now < state.lockedUntil) {
        const payload = buildLockoutPayload(state, now)
        return res.status(429).json({
          verified: false,
          username,
          ...payload,
          message: `Too many failed login attempts. Try again in ${payload.formattedCountdown}.`,
        })
      }

      if (!dbClient) {
        return res.status(404).json({
          verified: false,
          message: 'No account found for this username.',
        })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,password_hash,created_at,updated_at')
        .eq('username', username)
        .maybeSingle()

      if (userErr) {
        return res.status(503).json({ verified: false, message: 'Authentication service temporarily unavailable.' })
      }
      if (!userRow) {
        return res.status(404).json({
          verified: false,
          message: 'No account found for this username.',
        })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({
          verified: false,
          message: 'This account is disabled. Contact the Store Owner.',
        })
      }

      const matched = verifyPasswordScrypt(password, userRow.password_hash)
      if (!matched) {
        const failure = recordFailedAttempt({ key, state, username, now })
        return res.status(failure.status).json(failure.body)
      }

      let storeRow = null
      if (userRow.store_id != null) {
        const storeRes = await dbClient
          .from('store')
          .select('store_id,user_id,store_name,owner_name,business_type,address,contact_number,receipt_message,gcash_account_name,gcash_qr_path,timezone,currency,created_at,updated_at')
          .eq('store_id', userRow.store_id)
          .maybeSingle()
        if (!storeRes.error && storeRes.data) {
          storeRow = sanitizeStoreRow(storeRes.data)
        }
      }

      clearAllLockoutsForUser(username)
      const token = await signSessionToken({ user: userRow, runtimeConfig, signingSecret })
      return res.json({
        verified: true,
        username,
        token,
        session: token ? { access_token: token } : null,
        user: sanitizeUserRow(userRow),
        store: storeRow,
      })
    } catch (error) {
      return next(error)
    }
  }

  router.post('/auth/login', limiter, handleLogin)
  router.post('/auth/pin/verify', limiter, handleLogin)

  async function handleSignUp(req, res, next) {
    try {
      if (!dbClient) {
        return res.status(503).json({ message: 'Store registration is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      const password = String(req.body?.password ?? '')
      const storeName = String(req.body?.storeName || '').trim().slice(0, 160)
      const firstName = String(req.body?.firstName || '').trim().slice(0, 60)
      const lastName = String(req.body?.lastName || '').trim().slice(0, 60)
      const rawType = String(req.body?.businessType || 'Sari-Sari Store').trim()
      const businessType = ALLOWED_BUSINESS_TYPES.has(rawType) ? rawType : 'Sari-Sari Store'
      const address = String(req.body?.address || '').trim().slice(0, 500)
      const receiptMessage = String(req.body?.receiptMessage || 'Maraming salamat po!').trim().slice(0, 300) || 'Maraming salamat po!'

      if (!username) {
        return res.status(400).json({ message: 'Username must be 3 to 12 English letters and numbers only.' })
      }
      if (!isValidPassword(password)) {
        return res.status(400).json({ message: 'Password must be at least 6 characters and combine English letters and numbers.' })
      }
      if (!storeName || !firstName || !lastName) {
        return res.status(400).json({ message: 'Store name, first name, and last name are required.' })
      }

      const existing = await dbClient.from('users').select('user_id').eq('username', username).maybeSingle()
      if (existing.error) return res.status(503).json({ message: 'Registration service temporarily unavailable.' })
      if (existing.data) return res.status(409).json({ message: 'An account with this username already exists.' })

      const recoveryCode = generateRecoveryCode()
      const passwordHash = hashPasswordScrypt(password)
      const recoveryCodeHash = hashRecoveryCode(recoveryCode)
      const nowIso = new Date(clock()).toISOString()

      const userInsert = await dbClient
        .from('users')
        .insert({
          store_id: null,
          username,
          mobile_number: null,
          first_name: firstName,
          last_name: lastName,
          role: 'owner',
          status: 'active',
          password_hash: passwordHash,
          recovery_code_hash: recoveryCodeHash,
          pin_hash_hex: null,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single()

      if (userInsert.error || !userInsert.data) {
        if (userInsert.error?.code === '23505') {
          return res.status(409).json({ message: 'An account with this username already exists.' })
        }
        return res.status(503).json({ message: 'Could not create owner user account.' })
      }

      const createdUser = userInsert.data
      const ownerName = `${firstName} ${lastName}`.trim().slice(0, 160)
      const storeInsert = await dbClient
        .from('store')
        .insert({
          user_id: createdUser.user_id,
          store_name: storeName,
          owner_name: ownerName,
          business_type: businessType,
          address,
          contact_number: null,
          receipt_message: receiptMessage,
          timezone: 'Asia/Manila',
          currency: 'PHP',
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single()

      if (storeInsert.error || !storeInsert.data) {
        await dbClient.from('users').delete().eq('user_id', createdUser.user_id).catch(() => {})
        return res.status(503).json({ message: 'Could not create store record.' })
      }

      const createdStore = storeInsert.data
      const userUpdate = await dbClient
        .from('users')
        .update({
          store_id: createdStore.store_id,
          updated_at: nowIso,
        })
        .eq('user_id', createdUser.user_id)
        .select('*')
        .single()

      const finalUser = userUpdate.data || { ...createdUser, store_id: createdStore.store_id }
      if (dbClient?.isMysql10Table || dbClient?.defaultSyncStatus === 'pending') {
        await dbClient.from('sync').insert({
          store_id: createdStore.store_id,
          pos_id: null,
          entity_type: 'user',
          status: 'pending',
          created_at: nowIso,
          synced_at: null,
        }).catch(() => {})
      }
      const token = await signSessionToken({ user: finalUser, runtimeConfig, signingSecret })
      return res.status(201).json({
        user: sanitizeUserRow(finalUser),
        store: sanitizeStoreRow(createdStore),
        token,
        session: token ? { access_token: token } : null,
        recoveryCode,
      })
    } catch (error) {
      return next(error)
    }
  }

  router.post('/auth/signup', limiter, handleSignUp)
  router.post('/auth/mobile/signup', limiter, handleSignUp)

  async function handleResetPassword(req, res, next) {
    try {
      if (!dbClient) {
        return res.status(503).json({ message: 'Password recovery is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      const recoveryCode = normalizeRecoveryCode(req.body?.recoveryCode)
      const newPassword = String(req.body?.newPassword ?? '')

      if (!username) {
        return res.status(400).json({ message: 'Enter a valid username (3 to 12 English letters and numbers).' })
      }
      if (!recoveryCode) {
        return res.status(400).json({ message: 'Enter your 8-character recovery code.' })
      }
      if (!isValidPassword(newPassword)) {
        return res.status(400).json({ message: 'New password must be at least 6 characters and combine English letters and numbers.' })
      }

      const existing = await dbClient
        .from('users')
        .select('user_id,username,status,recovery_code_hash')
        .eq('username', username)
        .maybeSingle()

      if (existing.error) return res.status(503).json({ message: 'Password reset service temporarily unavailable.' })
      if (!existing.data) return res.status(404).json({ message: 'No account found for this username.' })
      if (existing.data.status !== 'active') {
        return res.status(403).json({ message: 'This account is disabled. Contact the Store Owner.' })
      }
      if (!verifyRecoveryCode(recoveryCode, existing.data.recovery_code_hash)) {
        return res.status(401).json({ message: 'Invalid recovery code.' })
      }

      const now = clock()
      const nextRecoveryCode = generateRecoveryCode()
      const updated = await dbClient
        .from('users')
        .update({
          password_hash: hashPasswordScrypt(newPassword),
          recovery_code_hash: hashRecoveryCode(nextRecoveryCode),
          updated_at: new Date(now).toISOString(),
        })
        .eq('user_id', existing.data.user_id)

      if (updated.error) return res.status(503).json({ message: 'Could not update password.' })

      clearAllLockoutsForUser(username)
      return res.json({
        reset: true,
        username,
        recoveryCode: nextRecoveryCode,
      })
    } catch (error) {
      return next(error)
    }
  }

  router.post('/auth/reset-password', limiter, handleResetPassword)
  router.post('/auth/mobile/reset-pin', limiter, handleResetPassword)

  return router
}

export const createAuthRouter = createOtpAuthRouter

// Keep unused timingSafeEqual reference if callers expect timing-safe token helpers loaded.
export { timingSafeEqual }
