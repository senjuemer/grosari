import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { SignJWT } from 'jose'
import { rateLimit } from 'express-rate-limit'
import {
  hashPasswordScrypt,
  isValidPassword,
  normalizeEmail,
  normalizeUsername,
  verifyPasswordScrypt,
} from '../utils/authCredentials.js'
import { createSupabaseBackendClient, isValidServiceRoleKey } from '../supabaseClient.js'
import { sanitizeStoreRow, sanitizeUserRow } from '../supabase10TableService.js'
import { createMysql10TableClient } from '../mysql10TableService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../supabaseProduction.js'
import { sendPasswordResetCodeEmail } from '../emailService.js'

export const PIN_MAX_FAILED_ATTEMPTS = 5
export const PIN_LOCKOUT_MS = 3 * 60_000
export const MAX_FAILED_LOGIN_ATTEMPTS = PIN_MAX_FAILED_ATTEMPTS
export const LOGIN_LOCKOUT_MS = PIN_LOCKOUT_MS
const RESET_CODE_TTL_MS = 10 * 60_000
const RESET_RESEND_COOLDOWN_MS = 60_000
const RESET_MAX_ATTEMPTS = 5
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

function createSignedResetToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifySignedResetToken(token, secret, nowMs = Date.now()) {
  const parts = String(token || '').split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  const expected = createHmac('sha256', secret).update(body).digest('base64url')
  const actualBuf = Buffer.from(sig, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    if (!Number.isFinite(parsed.exp) || nowMs > parsed.exp) return null
    return parsed
  } catch {
    return null
  }
}

async function signSessionToken({ user, runtimeConfig, signingSecret }) {
  if (!signingSecret) return null
  const secretKey = new TextEncoder().encode(signingSecret)
  const builder = new SignJWT({
    role: 'authenticated',
    storeId: user.store_id != null ? String(user.store_id) : undefined,
    storeRole: user.role,
    username: user.username ? String(user.username).toLowerCase() : undefined,
    ...(user.email ? { email: String(user.email).toLowerCase() } : {}),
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
 * Username + salted scrypt password authentication, 3-step Gmail SMTP
 * verification-code password reset, and 5-attempt / 3-minute (`03:00`) lockout
 * enforcement backed by `users` & `store`.
 */
export function createOtpAuthRouter(
  runtimeConfig = {},
  {
    clock = () => Date.now(),
    supabaseClient = null,
    mysqlPool = null,
    dbClient: dbClientOverride = null,
    emailSender = null,
    dualDbSync = null,
  } = {},
) {
  const router = Router()
  const dbClient = resolveAuthDbClient(runtimeConfig, { supabaseClient, mysqlPool, dbClient: dbClientOverride })
  const nodeEnv = runtimeConfig.nodeEnv || process.env.NODE_ENV || 'development'
  const otpCfg = runtimeConfig.otp || {}
  const configuredSecret = otpCfg.tokenSecret || runtimeConfig.jwtSecret || process.env.OTP_TOKEN_SECRET || ''
  const hasValidProductionSecret = Buffer.byteLength(configuredSecret, 'utf8') >= 32
  const fallbackSecret = randomBytes(32).toString('hex')
  const signingSecret = hasValidProductionSecret ? configuredSecret : (configuredSecret || fallbackSecret)
  const resetTokenSecret = hasValidProductionSecret ? configuredSecret : (configuredSecret || fallbackSecret)

  const dispatchResetEmail = typeof emailSender === 'function'
    ? emailSender
    : ({ to, username, code }) => sendPasswordResetCodeEmail({ to, username, code, config: runtimeConfig })

  // Key: `${username}:${deviceScope}` -> { username, failedAttempts, lockedUntil, updatedAt }
  const loginLockouts = new Map()
  // Key: normalized lowercase email -> { userId, username, email, codeHash, createdAt, lastSentAt, expiresAt, attempts, verifiedToken }
  const resetCodes = new Map()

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

  function pruneResetCodes(now) {
    if (resetCodes.size <= 500) return
    for (const [entryKey, entry] of resetCodes.entries()) {
      if (now > entry.expiresAt) {
        resetCodes.delete(entryKey)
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
    if (!username) return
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
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Enter a valid username (3 to 12 English letters and numbers).' })
      }
      if (!password) {
        return res.status(400).json({ error: 'INVALID_PASSWORD', message: 'Password is required.' })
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
          error: 'ACCOUNT_NOT_FOUND',
          message: 'No account found for this username.',
        })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,email,mobile_number,first_name,last_name,profile_picture,role,status,password_hash,created_at,updated_at')
        .eq('username', username)
        .maybeSingle()

      if (userErr) {
        return res.status(503).json({ verified: false, error: 'AUTH_UNAVAILABLE', message: 'Authentication service temporarily unavailable.' })
      }
      if (!userRow) {
        return res.status(404).json({
          verified: false,
          error: 'ACCOUNT_NOT_FOUND',
          message: 'No account found for this username.',
        })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({
          verified: false,
          error: 'ACCOUNT_DISABLED',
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
        return res.status(503).json({ error: 'SIGNUP_UNAVAILABLE', message: 'Store registration is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      const email = normalizeEmail(req.body?.email)
      const password = String(req.body?.password ?? '')
      const storeName = String(req.body?.storeName || '').trim().slice(0, 160)
      const firstName = String(req.body?.firstName || '').trim().slice(0, 60)
      const lastName = String(req.body?.lastName || '').trim().slice(0, 60)
      const rawType = String(req.body?.businessType || 'Sari-Sari Store').trim()
      const businessType = ALLOWED_BUSINESS_TYPES.has(rawType) ? rawType : 'Sari-Sari Store'
      const address = String(req.body?.address || '').trim().slice(0, 500)
      const receiptMessage = String(req.body?.receiptMessage || 'Maraming salamat po!').trim().slice(0, 300) || 'Maraming salamat po!'

      if (!username) {
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Username must be 3 to 12 English letters and numbers only.' })
      }
      if (!email) {
        return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email address.' })
      }
      if (!isValidPassword(password)) {
        return res.status(400).json({ error: 'INVALID_PASSWORD', message: 'Password must be at least 6 characters and combine English letters and numbers.' })
      }
      if (!storeName || !firstName || !lastName) {
        return res.status(400).json({ error: 'MISSING_PROFILE_FIELDS', message: 'Store name, first name, and last name are required.' })
      }

      const [existingUser, existingEmail] = await Promise.all([
        dbClient.from('users').select('user_id').eq('username', username).maybeSingle(),
        dbClient.from('users').select('user_id').eq('email', email).maybeSingle(),
      ])
      if (existingUser.error || existingEmail.error) {
        const dbErr = existingUser.error || existingEmail.error
        return res.status(500).json({
          error: 'REGISTRATION_LOOKUP_FAILED',
          message: dbErr?.message || 'Could not verify account availability.',
        })
      }
      if (existingUser.data) {
        return res.status(409).json({ error: 'USERNAME_TAKEN', message: 'Username is already taken.' })
      }
      if (existingEmail.data) {
        return res.status(409).json({ error: 'EMAIL_TAKEN', message: 'Email address is already registered.' })
      }

      const passwordHash = hashPasswordScrypt(password)
      const nowIso = new Date(clock()).toISOString()

      const userInsert = await dbClient
        .from('users')
        .insert({
          store_id: null,
          username,
          email,
          mobile_number: null,
          first_name: firstName,
          last_name: lastName,
          role: 'owner',
          status: 'active',
          password_hash: passwordHash,
          pin_hash_hex: null,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single()

      if (userInsert.error || !userInsert.data) {
        if (userInsert.error?.code === '23505' || userInsert.error?.code === 'ER_DUP_ENTRY') {
          const msg = String(userInsert.error?.message || '')
          if (/email/i.test(msg)) {
            return res.status(409).json({ error: 'EMAIL_TAKEN', message: 'Email address is already registered.' })
          }
          return res.status(409).json({ error: 'USERNAME_TAKEN', message: 'Username is already taken.' })
        }
        return res.status(500).json({
          error: 'USER_CREATE_FAILED',
          message: userInsert.error?.message || 'Could not create owner user account.',
        })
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
        return res.status(500).json({
          error: 'STORE_CREATE_FAILED',
          message: storeInsert.error?.message || 'Could not create store record.',
        })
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

      if (userUpdate.error) {
        await dbClient.from('store').delete().eq('store_id', createdStore.store_id).catch(() => {})
        await dbClient.from('users').delete().eq('user_id', createdUser.user_id).catch(() => {})
        return res.status(500).json({
          error: 'USER_LINK_FAILED',
          message: userUpdate.error?.message || 'Could not link owner user account to store.',
        })
      }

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
      await dualDbSync?.mirrorStoreActivity({ storeId: createdStore.store_id, entityType: 'user' }).catch(() => {})
      return res.status(201).json({
        user: sanitizeUserRow(finalUser),
        store: sanitizeStoreRow(createdStore),
        token,
        session: token ? { access_token: token } : null,
      })
    } catch (error) {
      return next(error)
    }
  }

  router.post('/auth/signup', limiter, handleSignUp)
  router.post('/auth/mobile/signup', limiter, handleSignUp)

  // Step 1 of 3: Send 6-digit password reset code via Gmail SMTP
  router.post('/auth/forgot-password/send-code', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Password reset service is not configured on this server.' })
      }
      const email = normalizeEmail(req.body?.email)
      if (!email) {
        return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email address.' })
      }

      const now = clock()
      const existingEntry = resetCodes.get(email)
      if (existingEntry && now - existingEntry.lastSentAt < RESET_RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((RESET_RESEND_COOLDOWN_MS - (now - existingEntry.lastSentAt)) / 1000)
        return res.status(429).json({
          error: 'RESEND_COOLDOWN',
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds}s before requesting another code.`,
        })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,username,email,status')
        .eq('email', email)
        .maybeSingle()

      if (userErr) {
        return res.status(500).json({ error: 'EMAIL_LOOKUP_FAILED', message: userErr.message || 'Could not verify email address.' })
      }
      if (!userRow) {
        return res.status(404).json({ error: 'EMAIL_NOT_FOUND', message: 'No account found with that email address.' })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'This account is disabled. Contact your Store Owner.' })
      }

      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const codeHash = hashPasswordScrypt(code)
      pruneResetCodes(now)
      resetCodes.set(email, {
        userId: userRow.user_id,
        username: userRow.username ? String(userRow.username).toLowerCase() : '',
        email,
        codeHash,
        createdAt: now,
        lastSentAt: now,
        expiresAt: now + RESET_CODE_TTL_MS,
        attempts: 0,
        verifiedToken: null,
      })

      try {
        await dispatchResetEmail({
          to: email,
          username: userRow.username || '',
          code,
        })
      } catch (mailError) {
        resetCodes.delete(email)
        const status = mailError?.statusCode === 503 ? 503 : 502
        return res.status(status).json({
          error: mailError?.code || 'EMAIL_DELIVERY_FAILED',
          message: mailError?.code === 'SMTP_NOT_CONFIGURED'
            ? mailError.message
            : 'Could not send verification email right now. Please try again.',
        })
      }

      return res.json({
        sent: true,
        email,
        cooldownSeconds: Math.round(RESET_RESEND_COOLDOWN_MS / 1000),
        expiresInSeconds: Math.round(RESET_CODE_TTL_MS / 1000),
      })
    } catch (error) {
      return next(error)
    }
  })

  // Step 2 of 3: Verify the 6-digit email code (max 5 attempts)
  router.post('/auth/forgot-password/verify-code', limiter, (req, res, next) => {
    try {
      const email = normalizeEmail(req.body?.email)
      const code = String(req.body?.code ?? '').trim()
      if (!email) {
        return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email address.' })
      }
      if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'INVALID_CODE', message: 'Enter the 6-digit verification code sent to your email.' })
      }

      const entry = resetCodes.get(email)
      const now = clock()
      if (!entry || now > entry.expiresAt) {
        resetCodes.delete(email)
        return res.status(400).json({ error: 'CODE_EXPIRED', message: 'Verification code expired or not found. Request a new code.' })
      }
      if (entry.attempts >= RESET_MAX_ATTEMPTS) {
        resetCodes.delete(email)
        return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many invalid code attempts. Request a new code.' })
      }

      if (!verifyPasswordScrypt(code, entry.codeHash)) {
        entry.attempts += 1
        resetCodes.set(email, entry)
        const remaining = RESET_MAX_ATTEMPTS - entry.attempts
        if (remaining <= 0) {
          resetCodes.delete(email)
          return res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many invalid code attempts. Request a new code.' })
        }
        return res.status(401).json({
          error: 'CODE_MISMATCH',
          remainingAttempts: remaining,
          message: `Incorrect verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        })
      }

      const resetToken = createSignedResetToken(
        {
          sub: email,
          uid: String(entry.userId),
          purpose: 'password_reset',
          iat: now,
          exp: now + RESET_CODE_TTL_MS,
        },
        resetTokenSecret,
      )
      entry.verifiedToken = resetToken
      resetCodes.set(email, entry)

      return res.json({
        verified: true,
        email,
        resetToken,
        expiresInSeconds: Math.round(RESET_CODE_TTL_MS / 1000),
      })
    } catch (error) {
      return next(error)
    }
  })

  // Step 3 of 3: Verify token/code and update password_hash
  router.post('/auth/forgot-password/reset', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Password reset service is not configured on this server.' })
      }
      const email = normalizeEmail(req.body?.email)
      const code = String(req.body?.code ?? '').trim()
      const resetToken = String(req.body?.resetToken ?? '').trim()
      const newPassword = String(req.body?.newPassword ?? '')

      if (!email) {
        return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email address.' })
      }
      if (!isValidPassword(newPassword)) {
        return res.status(400).json({
          error: 'INVALID_PASSWORD',
          message: 'New password must be at least 6 characters and combine English letters and numbers.',
        })
      }

      const now = clock()
      const entry = resetCodes.get(email)
      if (!entry || now > entry.expiresAt) {
        resetCodes.delete(email)
        return res.status(401).json({ error: 'RESET_EXPIRED', message: 'Verification session expired. Request a new code.' })
      }

      const tokenPayload = resetToken ? verifySignedResetToken(resetToken, resetTokenSecret, now) : null
      const tokenValid = Boolean(
        tokenPayload
        && tokenPayload.sub === email
        && tokenPayload.purpose === 'password_reset'
        && entry.verifiedToken === resetToken,
      )
      const codeValid = /^\d{6}$/.test(code) && verifyPasswordScrypt(code, entry.codeHash)

      if (!tokenValid && !codeValid) {
        return res.status(401).json({ error: 'RESET_UNAUTHORIZED', message: 'Email verification is invalid or expired.' })
      }

      const passwordHash = hashPasswordScrypt(newPassword)
      const updated = await dbClient
        .from('users')
        .update({
          password_hash: passwordHash,
          updated_at: new Date(now).toISOString(),
        })
        .eq('user_id', entry.userId)

      if (updated.error) {
        return res.status(500).json({
          error: 'PASSWORD_UPDATE_FAILED',
          message: updated.error?.message || 'Could not update password.',
        })
      }

      clearAllLockoutsForUser(entry.username)
      resetCodes.delete(email)
      await dualDbSync?.mirrorStoreActivity({ entityType: 'user' }).catch(() => {})

      return res.json({
        ok: true,
        reset: true,
        email,
      })
    } catch (error) {
      return next(error)
    }
  })

  return router
}

export const createAuthRouter = createOtpAuthRouter
