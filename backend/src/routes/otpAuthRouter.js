import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { SignJWT, jwtVerify } from 'jose'
import { rateLimit } from 'express-rate-limit'
import {
  hashPasswordScrypt,
  hashSecurityAnswer,
  isValidPassword,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  verifyPasswordScrypt,
  verifySecurityAnswer,
} from '../utils/authCredentials.js'
import { createSupabaseBackendClient, isValidServiceRoleKey } from '../supabaseClient.js'
import {
  AVATAR_BUCKET,
  buildStorageObjectPath,
  createSignedStorageUrl,
  dbId,
  removeFromStorageBucket,
  sanitizeStoreRow,
  sanitizeUserRow,
  uploadToStorageBucket,
} from '../supabase10TableService.js'
import { createMysql10TableClient } from '../mysql10TableService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../supabaseProduction.js'

export const PIN_MAX_FAILED_ATTEMPTS = 5
export const PIN_LOCKOUT_MS = 3 * 60_000
export const MAX_FAILED_LOGIN_ATTEMPTS = PIN_MAX_FAILED_ATTEMPTS
export const LOGIN_LOCKOUT_MS = PIN_LOCKOUT_MS
const RESET_TOKEN_TTL_MS = 10 * 60_000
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
 * Username + salted scrypt password authentication, 3-step Security Question
 * password reset, and 5-attempt / 3-minute (`03:00`) lockout enforcement
 * backed by `users` & `store`.
 */
export function createOtpAuthRouter(
  runtimeConfig = {},
  {
    clock = () => Date.now(),
    supabaseClient = null,
    mysqlPool = null,
    dbClient: dbClientOverride = null,
    dualDbSync = null,
    readCache = null,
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

  // Key: `${username}:${deviceScope}` -> { username, failedAttempts, lockedUntil, updatedAt }
  const loginLockouts = new Map()
  // Key: resetToken jti -> expiresAt
  const consumedResetTokens = new Map()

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

  function pruneConsumedTokens(now) {
    if (consumedResetTokens.size <= 500) return
    for (const [jti, exp] of consumedResetTokens.entries()) {
      if (now > exp) {
        consumedResetTokens.delete(jti)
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
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,password_hash,security_question,created_at,updated_at')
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
      const avatarUrl = userRow.profile_picture
        ? await createSignedStorageUrl(dbClient, { bucket: AVATAR_BUCKET, path: userRow.profile_picture }).catch(() => null)
        : null
      const sanitizedUser = sanitizeUserRow(userRow)
      return res.json({
        verified: true,
        username,
        token,
        session: token ? { access_token: token } : null,
        avatarUrl,
        user: { ...sanitizedUser, ...(avatarUrl ? { avatarUrl } : {}) },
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
      const password = String(req.body?.password ?? '')
      const securityQuestion = normalizeSecurityQuestion(req.body?.securityQuestion ?? req.body?.security_question)
      const securityAnswer = normalizeSecurityAnswer(req.body?.securityAnswer ?? req.body?.security_answer)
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
      if (!isValidPassword(password)) {
        return res.status(400).json({ error: 'INVALID_PASSWORD', message: 'Password must be at least 6 characters and combine English letters and numbers.' })
      }
      if (!securityQuestion) {
        return res.status(400).json({ error: 'INVALID_SECURITY_QUESTION', message: 'Choose or enter a security question (at least 5 characters).' })
      }
      if (!securityAnswer) {
        return res.status(400).json({ error: 'INVALID_SECURITY_ANSWER', message: 'Enter a security answer (at least 2 characters).' })
      }
      if (!storeName || !firstName || !lastName) {
        return res.status(400).json({ error: 'MISSING_PROFILE_FIELDS', message: 'Store name, first name, and last name are required.' })
      }

      const existingUser = await dbClient.from('users').select('user_id').eq('username', username).maybeSingle()
      if (existingUser.error) {
        return res.status(500).json({
          error: 'REGISTRATION_LOOKUP_FAILED',
          message: existingUser.error?.message || 'Could not verify username availability.',
        })
      }
      if (existingUser.data) {
        return res.status(409).json({ error: 'USERNAME_TAKEN', message: 'Username is already taken.' })
      }

      const passwordHash = hashPasswordScrypt(password)
      const securityAnswerHash = hashSecurityAnswer(securityAnswer)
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
          security_question: securityQuestion,
          security_answer_hash: securityAnswerHash,
          pin_hash_hex: null,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single()

      if (userInsert.error || !userInsert.data) {
        if (userInsert.error?.code === '23505' || userInsert.error?.code === 'ER_DUP_ENTRY') {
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
        await Promise.resolve(dbClient.from('users').delete().eq('user_id', createdUser.user_id)).catch(() => {})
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
        await Promise.resolve(dbClient.from('store').delete().eq('store_id', createdStore.store_id)).catch(() => {})
        await Promise.resolve(dbClient.from('users').delete().eq('user_id', createdUser.user_id)).catch(() => {})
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

  // Step 1 of 3: Fetch Security Question for username (without exposing hash)
  router.post('/auth/forgot-password/question', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Password reset service is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      if (!username) {
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Username must be 3 to 12 English letters and numbers only.' })
      }

      const now = clock()
      const { state } = getLockoutRecord(username, req.body?.deviceId, now)
      if (state.lockedUntil && now < state.lockedUntil) {
        const payload = buildLockoutPayload(state, now)
        return res.status(429).json({
          error: 'LOCKED_OUT',
          username,
          ...payload,
          message: `Too many failed attempts. Try again in ${payload.formattedCountdown}.`,
        })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,username,status,security_question,security_answer_hash')
        .eq('username', username)
        .maybeSingle()

      if (userErr) {
        return res.status(500).json({ error: 'LOOKUP_FAILED', message: userErr.message || 'Could not look up username.' })
      }
      if (!userRow) {
        return res.status(404).json({ error: 'USER_NOT_FOUND', message: 'No account found with that username.' })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'This account is disabled. Contact your Store Owner.' })
      }
      const question = normalizeSecurityQuestion(userRow.security_question)
      if (!question || !userRow.security_answer_hash) {
        return res.status(400).json({
          error: 'NO_SECURITY_QUESTION',
          message: 'No security question is set for this account. Ask your Store Owner or contact support.',
        })
      }

      return res.json({
        username,
        securityQuestion: question,
      })
    } catch (error) {
      return next(error)
    }
  })

  // Step 2 of 3: Verify Security Answer with 5-attempt / 3-minute (03:00) lockout
  router.post('/auth/forgot-password/verify-answer', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Password reset service is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      const answerRaw = req.body?.securityAnswer ?? req.body?.answer ?? ''
      if (!username) {
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Username must be 3 to 12 English letters and numbers only.' })
      }
      if (!normalizeSecurityAnswer(answerRaw)) {
        return res.status(400).json({ error: 'INVALID_SECURITY_ANSWER', message: 'Enter your security answer (at least 2 characters).' })
      }

      const now = clock()
      const { key, state } = getLockoutRecord(username, req.body?.deviceId, now)
      if (state.lockedUntil && now < state.lockedUntil) {
        const payload = buildLockoutPayload(state, now)
        return res.status(429).json({
          verified: false,
          username,
          ...payload,
          message: `Too many failed attempts. Try again in ${payload.formattedCountdown}.`,
        })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,username,status,security_question,security_answer_hash')
        .eq('username', username)
        .maybeSingle()

      if (userErr) {
        return res.status(500).json({ error: 'LOOKUP_FAILED', message: userErr.message || 'Could not look up username.' })
      }
      if (!userRow) {
        return res.status(404).json({ error: 'USER_NOT_FOUND', message: 'No account found with that username.' })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'This account is disabled. Contact your Store Owner.' })
      }
      if (!userRow.security_answer_hash) {
        return res.status(400).json({ error: 'NO_SECURITY_QUESTION', message: 'No security question is set for this account.' })
      }

      if (!verifySecurityAnswer(answerRaw, userRow.security_answer_hash)) {
        const failure = recordFailedAttempt({ key, state, username, now })
        const body = {
          ...failure.body,
          error: failure.status === 429 ? 'LOCKED_OUT' : 'ANSWER_MISMATCH',
          message: failure.status === 429
            ? `Too many incorrect answers. Try again in ${failure.body.formattedCountdown}.`
            : `Incorrect security answer. ${failure.body.remainingAttempts} attempt${failure.body.remainingAttempts === 1 ? '' : 's'} remaining.`,
        }
        return res.status(failure.status).json(body)
      }

      clearAllLockoutsForUser(username)
      const resetToken = createSignedResetToken(
        {
          sub: username,
          uid: String(userRow.user_id),
          jti: randomUUID(),
          purpose: 'security_question_reset',
          iat: now,
          exp: now + RESET_TOKEN_TTL_MS,
        },
        resetTokenSecret,
      )

      return res.json({
        verified: true,
        username,
        resetToken,
        expiresInSeconds: Math.round(RESET_TOKEN_TTL_MS / 1000),
      })
    } catch (error) {
      return next(error)
    }
  })

  // Step 3 of 3: Verify resetToken (or direct securityAnswer) and save new password_hash
  router.post('/auth/forgot-password/reset', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Password reset service is not configured on this server.' })
      }
      const username = normalizeUsername(req.body?.username)
      const resetToken = String(req.body?.resetToken ?? '').trim()
      const answerRaw = req.body?.securityAnswer ?? req.body?.answer ?? ''
      const newPassword = String(req.body?.newPassword ?? '')

      if (!username) {
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Username must be 3 to 12 English letters and numbers only.' })
      }
      if (!isValidPassword(newPassword)) {
        return res.status(400).json({
          error: 'INVALID_PASSWORD',
          message: 'New password must be at least 6 characters and combine English letters and numbers.',
        })
      }

      const now = clock()
      pruneConsumedTokens(now)

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,status,security_answer_hash')
        .eq('username', username)
        .maybeSingle()

      if (userErr) {
        return res.status(500).json({ error: 'LOOKUP_FAILED', message: userErr.message || 'Could not look up username.' })
      }
      if (!userRow) {
        return res.status(404).json({ error: 'USER_NOT_FOUND', message: 'No account found with that username.' })
      }
      if (userRow.status !== 'active') {
        return res.status(403).json({ error: 'ACCOUNT_DISABLED', message: 'This account is disabled. Contact your Store Owner.' })
      }

      const tokenPayload = resetToken ? verifySignedResetToken(resetToken, resetTokenSecret, now) : null
      const tokenValid = Boolean(
        tokenPayload
        && tokenPayload.sub === username
        && String(tokenPayload.uid) === String(userRow.user_id)
        && tokenPayload.purpose === 'security_question_reset'
        && (!tokenPayload.jti || !consumedResetTokens.has(tokenPayload.jti)),
      )

      let answerValid = false
      if (!tokenValid && answerRaw) {
        const { key, state } = getLockoutRecord(username, req.body?.deviceId, now)
        if (state.lockedUntil && now < state.lockedUntil) {
          const payload = buildLockoutPayload(state, now)
          return res.status(429).json({
            verified: false,
            username,
            ...payload,
            message: `Too many incorrect answers. Try again in ${payload.formattedCountdown}.`,
          })
        }
        answerValid = Boolean(userRow.security_answer_hash && verifySecurityAnswer(answerRaw, userRow.security_answer_hash))
        if (!answerValid) {
          const failure = recordFailedAttempt({ key, state, username, now })
          return res.status(failure.status).json({
            ...failure.body,
            error: 'RESET_UNAUTHORIZED',
            message: failure.status === 429
              ? `Too many incorrect answers. Try again in ${failure.body.formattedCountdown}.`
              : 'Security answer is incorrect.',
          })
        }
      }

      if (!tokenValid && !answerValid) {
        return res.status(401).json({ error: 'RESET_UNAUTHORIZED', message: 'Security verification is invalid or expired.' })
      }

      const passwordHash = hashPasswordScrypt(newPassword)
      const updated = await dbClient
        .from('users')
        .update({
          password_hash: passwordHash,
          updated_at: new Date(now).toISOString(),
        })
        .eq('user_id', userRow.user_id)

      if (updated.error) {
        return res.status(500).json({
          error: 'PASSWORD_UPDATE_FAILED',
          message: updated.error?.message || 'Could not update password.',
        })
      }

      if (tokenPayload?.jti) {
        consumedResetTokens.set(tokenPayload.jti, tokenPayload.exp)
      }
      clearAllLockoutsForUser(username)
      await dualDbSync?.mirrorStoreActivity({ storeId: userRow.store_id ?? null, entityType: 'user' }).catch(() => {})

      return res.json({
        ok: true,
        reset: true,
        username,
      })
    } catch (error) {
      return next(error)
    }
  })

  // Authenticated profile security question + answer update
  router.patch('/auth/security', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Security settings service is unavailable.' })
      }
      const authHeader = String(req.get('authorization') || '')
      const token = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || ''
      if (!token) {
        return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sign in again to update your security question.' })
      }
      let subject = null
      try {
        const verified = await jwtVerify(token, new TextEncoder().encode(signingSecret))
        subject = verified?.payload?.sub || null
      } catch {
        subject = null
      }
      if (!subject) {
        return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Your session is invalid or expired. Sign in again.' })
      }

      const currentPassword = String(req.body?.currentPassword ?? '')
      const securityQuestion = normalizeSecurityQuestion(req.body?.securityQuestion ?? req.body?.security_question)
      const securityAnswer = normalizeSecurityAnswer(req.body?.securityAnswer ?? req.body?.security_answer)

      if (!currentPassword) {
        return res.status(400).json({ error: 'INVALID_PASSWORD', message: 'Enter your current password to confirm this change.' })
      }
      if (!securityQuestion) {
        return res.status(400).json({ error: 'INVALID_SECURITY_QUESTION', message: 'Choose or enter a security question (at least 5 characters).' })
      }
      if (!securityAnswer) {
        return res.status(400).json({ error: 'INVALID_SECURITY_ANSWER', message: 'Enter a security answer (at least 2 characters).' })
      }

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,password_hash,status')
        .eq('user_id', dbId(subject))
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({ error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }
      if (!verifyPasswordScrypt(currentPassword, userRow.password_hash)) {
        return res.status(401).json({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect.' })
      }

      const nowIso = new Date(clock()).toISOString()
      const { data: updated, error: updateErr } = await dbClient
        .from('users')
        .update({
          security_question: securityQuestion,
          security_answer_hash: hashSecurityAnswer(securityAnswer),
          updated_at: nowIso,
        })
        .eq('user_id', dbId(subject))
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .single()

      if (updateErr || !updated) {
        return res.status(500).json({
          error: 'SECURITY_UPDATE_FAILED',
          message: updateErr?.message || 'Could not update your security question.',
        })
      }

      await dualDbSync?.mirrorStoreActivity({ storeId: userRow.store_id ?? null, entityType: 'user' }).catch(() => {})
      return res.json({
        ok: true,
        securityQuestion: updated.security_question || securityQuestion,
        user: sanitizeUserRow(updated),
      })
    } catch (error) {
      return next(error)
    }
  })

  async function authenticateBearerSubject(req, res, fallbackMessage = 'Sign in again to manage your account.') {
    if (!dbClient) {
      res.status(503).json({ error: 'AUTH_UNAVAILABLE', message: 'Account service is unavailable on this server.' })
      return null
    }
    const authHeader = String(req.get('authorization') || '')
    const token = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || ''
    if (!token) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: fallbackMessage })
      return null
    }
    try {
      const verified = await jwtVerify(token, new TextEncoder().encode(signingSecret))
      const subject = verified?.payload?.sub || null
      if (!subject) {
        res.status(401).json({ error: 'UNAUTHORIZED', message: 'Your session is invalid or expired. Sign in again.' })
        return null
      }
      return String(subject)
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Your session is invalid or expired. Sign in again.' })
      return null
    }
  }

  function parseAvatarDataUrl(dataUrl) {
    const raw = String(dataUrl || '').trim()
    if (!raw) return null
    const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(raw)
    let contentType = 'image/jpeg'
    let base64Body = ''
    if (match) {
      contentType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()
      base64Body = match[2].replace(/\s+/g, '')
    } else if (/^[A-Za-z0-9+/=\r\n]{32,}$/.test(raw) && !raw.startsWith('http')) {
      base64Body = raw.replace(/\s+/g, '')
    } else {
      return null
    }
    const buffer = Buffer.from(base64Body, 'base64')
    if (!buffer || buffer.length <= 0 || buffer.length > 5 * 1024 * 1024) return null
    const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg'
    return { contentType, ext, buffer }
  }

  // Authenticated profile read (works for both owner and cashier, returning signed avatarUrl via service_role)
  router.get('/auth/profile', limiter, async (req, res, next) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined
      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .eq('user_id', dbId(subject))
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({ error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }
      const avatarUrl = userRow.profile_picture
        ? await createSignedStorageUrl(dbClient, { bucket: AVATAR_BUCKET, path: userRow.profile_picture }).catch(() => null)
        : null
      const sanitizedUser = sanitizeUserRow(userRow)
      return res.set('Cache-Control', 'no-store').json({
        user: { ...sanitizedUser, avatarUrl },
        avatarPath: userRow.profile_picture || null,
        avatarUrl,
      })
    } catch (error) {
      return next(error)
    }
  })

  // Authenticated profile name/username update (works for both owner and cashier)
  router.patch('/auth/profile', limiter, async (req, res, next) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined

      const firstName = String(req.body?.firstName ?? req.body?.first_name ?? '').trim().slice(0, 60)
      const lastName = String(req.body?.lastName ?? req.body?.last_name ?? '').trim().slice(0, 60)
      const rawUsername = req.body?.username
      const nextUsername = rawUsername !== undefined ? normalizeUsername(rawUsername) : undefined

      if (!firstName || !lastName) {
        return res.status(400).json({ error: 'INVALID_NAME', message: 'First and last names are required.' })
      }
      if (rawUsername !== undefined && !nextUsername) {
        return res.status(400).json({ error: 'INVALID_USERNAME', message: 'Username must be 3 to 12 English letters and numbers only.' })
      }

      const uid = dbId(subject)
      const { data: existingUser, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,role,status')
        .eq('user_id', uid)
        .maybeSingle()

      if (userErr || !existingUser) {
        return res.status(userErr ? 500 : 404).json({ error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }

      if (nextUsername && nextUsername !== String(existingUser.username || '').toLowerCase()) {
        const dup = await dbClient.from('users').select('user_id').eq('username', nextUsername).maybeSingle()
        if (dup.error) {
          return res.status(500).json({ error: 'LOOKUP_FAILED', message: dup.error.message || 'Could not verify username.' })
        }
        if (dup.data && String(dup.data.user_id) !== String(existingUser.user_id)) {
          return res.status(409).json({ error: 'USERNAME_TAKEN', message: 'Username is already taken.' })
        }
      }

      const nowIso = new Date(clock()).toISOString()
      const { data: updated, error: updateErr } = await dbClient
        .from('users')
        .update({
          first_name: firstName,
          last_name: lastName,
          ...(nextUsername ? { username: nextUsername } : {}),
          updated_at: nowIso,
        })
        .eq('user_id', uid)
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .single()

      if (updateErr || !updated) {
        return res.status(500).json({ error: 'PROFILE_UPDATE_FAILED', message: updateErr?.message || 'Could not save profile.' })
      }

      if (existingUser.role === 'owner' && existingUser.store_id != null) {
        const ownerName = `${firstName} ${lastName}`.trim().slice(0, 160)
        await Promise.resolve(
          dbClient
            .from('store')
            .update({ owner_name: ownerName, updated_at: nowIso })
            .eq('store_id', dbId(existingUser.store_id)),
        ).catch(() => {})
      }

      if (existingUser.store_id != null) {
        readCache?.invalidatePrefix(`store:${existingUser.store_id}:`)
      }
      await dualDbSync?.mirrorStoreActivity({ storeId: existingUser.store_id ?? null, entityType: 'user' }).catch(() => {})
      return res.json({
        ok: true,
        user: sanitizeUserRow(updated),
      })
    } catch (error) {
      return next(error)
    }
  })

  // Authenticated self-service avatar upload via backend service_role (bypasses browser Storage RLS)
  router.post('/auth/profile/avatar', limiter, async (req, res) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined
      const { imageDataUrl, dataUrl, profilePicture, previousAvatarPath } = req.body || {}
      const rawImageInput = imageDataUrl || dataUrl || null
      const uid = dbId(subject)

      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,profile_picture,status')
        .eq('user_id', uid)
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({
          error: 'ACCOUNT_NOT_FOUND',
          message: userErr?.message || 'Account not found.',
        })
      }

      let nextPath = typeof profilePicture === 'string' && !profilePicture.startsWith('http')
        ? profilePicture.trim().slice(0, 200)
        : null

      if (rawImageInput) {
        const parsed = parseAvatarDataUrl(rawImageInput)
        if (!parsed) {
          return res.status(400).json({ error: 'INVALID_AVATAR', message: 'Upload a valid PNG, JPEG, or WebP image (max 5 MB).' })
        }
        const storageScope = userRow.store_id != null ? String(userRow.store_id) : 'users'
        nextPath = buildStorageObjectPath(`avatars/${userRow.user_id}/avatar`, storageScope, parsed.ext, clock()).slice(0, 200)
        try {
          await uploadToStorageBucket(dbClient, {
            bucket: AVATAR_BUCKET,
            path: nextPath,
            buffer: parsed.buffer,
            contentType: parsed.contentType,
          })
        } catch (storageErr) {
          return res.status(502).json({
            error: storageErr?.code || 'AVATAR_STORAGE_FAILED',
            message: storageErr?.message || 'Could not store profile picture in cloud storage.',
          })
        }
      }

      const nowIso = new Date(clock()).toISOString()
      const { data: updated, error: updateErr } = await dbClient
        .from('users')
        .update({ profile_picture: nextPath, updated_at: nowIso })
        .eq('user_id', uid)
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .single()

      if (updateErr || !updated) {
        if (rawImageInput && nextPath) {
          await removeFromStorageBucket(dbClient, { bucket: AVATAR_BUCKET, path: nextPath })
        }
        return res.status(500).json({ error: 'AVATAR_UPDATE_FAILED', message: updateErr?.message || 'Could not save profile picture.' })
      }

      const oldPath = previousAvatarPath || userRow.profile_picture
      if (rawImageInput && oldPath && oldPath !== nextPath) {
        await removeFromStorageBucket(dbClient, { bucket: AVATAR_BUCKET, path: oldPath })
      }

      const avatarUrl = nextPath
        ? await createSignedStorageUrl(dbClient, { bucket: AVATAR_BUCKET, path: nextPath }).catch(() => null)
        : null
      if (userRow.store_id != null) {
        readCache?.invalidatePrefix(`store:${userRow.store_id}:`)
      }
      await dualDbSync?.mirrorStoreActivity({ storeId: userRow.store_id ?? null, entityType: 'user' }).catch(() => {})
      const sanitizedUpdated = sanitizeUserRow(updated)
      return res.set('Cache-Control', 'no-store').json({
        ok: true,
        avatarPath: nextPath,
        avatarUrl,
        user: { ...sanitizedUpdated, avatarUrl },
      })
    } catch (error) {
      return res.status(500).json({
        error: error?.code || 'AVATAR_UPLOAD_ERROR',
        message: error?.message || 'Could not upload profile picture.',
      })
    }
  })

  // Authenticated self-service avatar delete
  router.delete('/auth/profile/avatar', limiter, async (req, res, next) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined
      const uid = dbId(subject)
      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,profile_picture')
        .eq('user_id', uid)
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({ error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }
      const pathToRemove = req.body?.avatarPath || userRow.profile_picture || null
      if (pathToRemove) {
        await removeFromStorageBucket(dbClient, { bucket: AVATAR_BUCKET, path: pathToRemove })
      }
      const nowIso = new Date(clock()).toISOString()
      const { data: updated, error: updateErr } = await dbClient
        .from('users')
        .update({ profile_picture: null, updated_at: nowIso })
        .eq('user_id', uid)
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .single()

      if (updateErr || !updated) {
        return res.status(500).json({ error: 'AVATAR_DELETE_FAILED', message: updateErr?.message || 'Could not remove profile picture.' })
      }
      if (userRow.store_id != null) {
        readCache?.invalidatePrefix(`store:${userRow.store_id}:`)
      }
      await dualDbSync?.mirrorStoreActivity({ storeId: userRow.store_id ?? null, entityType: 'user' }).catch(() => {})
      return res.set('Cache-Control', 'no-store').json({
        ok: true,
        deleted: true,
        avatarPath: null,
        avatarUrl: null,
        user: { ...sanitizeUserRow(updated), avatarUrl: null },
      })
    } catch (error) {
      return next(error)
    }
  })

  // Step 1 of Privacy & Security inline password change: verify current password
  router.post('/auth/verify-password', limiter, async (req, res, next) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined
      const currentPassword = String(req.body?.currentPassword ?? '')
      if (!currentPassword) {
        return res.status(400).json({ verified: false, error: 'INVALID_PASSWORD', message: 'Enter your current password.' })
      }
      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,password_hash,status')
        .eq('user_id', dbId(subject))
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({ verified: false, error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }
      if (!verifyPasswordScrypt(currentPassword, userRow.password_hash)) {
        return res.status(401).json({ verified: false, error: 'INVALID_PASSWORD', message: 'Current password is incorrect.' })
      }
      return res.json({ verified: true })
    } catch (error) {
      return next(error)
    }
  })

  // Step 2 of Privacy & Security inline password change: save new salted scrypt password
  router.patch('/auth/password', limiter, async (req, res, next) => {
    try {
      const subject = await authenticateBearerSubject(req)
      if (!subject) return undefined
      const currentPassword = String(req.body?.currentPassword ?? '')
      const newPassword = String(req.body?.newPassword ?? '')
      if (!currentPassword) {
        return res.status(400).json({ error: 'INVALID_PASSWORD', message: 'Current password verification is required.' })
      }
      if (!isValidPassword(newPassword)) {
        return res.status(400).json({
          error: 'INVALID_NEW_PASSWORD',
          message: 'New password must be at least 6 characters and combine English letters and numbers.',
        })
      }

      const uid = dbId(subject)
      const { data: userRow, error: userErr } = await dbClient
        .from('users')
        .select('user_id,store_id,username,password_hash,status')
        .eq('user_id', uid)
        .maybeSingle()

      if (userErr || !userRow) {
        return res.status(userErr ? 500 : 404).json({ error: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' })
      }
      if (!verifyPasswordScrypt(currentPassword, userRow.password_hash)) {
        return res.status(401).json({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect.' })
      }

      const nowIso = new Date(clock()).toISOString()
      const { data: updated, error: updateErr } = await dbClient
        .from('users')
        .update({
          password_hash: hashPasswordScrypt(newPassword),
          updated_at: nowIso,
        })
        .eq('user_id', uid)
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .single()

      if (updateErr || !updated) {
        return res.status(500).json({ error: 'PASSWORD_UPDATE_FAILED', message: updateErr?.message || 'Could not update password.' })
      }
      if (userRow.username) {
        clearAllLockoutsForUser(normalizeUsername(userRow.username) || userRow.username)
      }
      await dualDbSync?.mirrorStoreActivity({ storeId: userRow.store_id ?? null, entityType: 'user' }).catch(() => {})
      return res.json({
        ok: true,
        message: 'Password updated successfully.',
        user: sanitizeUserRow(updated),
      })
    } catch (error) {
      return next(error)
    }
  })

  return router
}

export const createAuthRouter = createOtpAuthRouter
