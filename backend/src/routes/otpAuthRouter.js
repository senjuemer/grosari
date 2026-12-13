import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { SignJWT } from 'jose'
import { rateLimit } from 'express-rate-limit'
import { fromDbPhMobile, isValidPin, normalizePhMobile, toDbPhMobile } from '../utils/phMobile.js'
import { createSupabaseBackendClient, isValidServiceRoleKey } from '../supabaseClient.js'
import { hashPinHex, sanitizeStoreRow, sanitizeUserRow, verifyPinHex } from '../supabase10TableService.js'
import { createMysql10TableClient } from '../mysql10TableService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../supabaseProduction.js'

const OTP_TTL_MS = 5 * 60_000
const OTP_RESEND_COOLDOWN_MS = 60_000
const OTP_MAX_VERIFY_ATTEMPTS = 5
export const PIN_MAX_FAILED_ATTEMPTS = 5
export const PIN_LOCKOUT_MS = 3 * 60_000
const VERIFY_TOKEN_TTL_MS = 10 * 60_000
const VALID_PURPOSES = new Set(['signup', 'reset_pin'])
const MAX_LOCKOUT_ENTRIES = 2000
const STALE_LOCKOUT_RETENTION_MS = 30 * 60_000

function hashCodeBcrypt(code) {
  return bcrypt.hash(code, 10)
}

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

function createSignedVerificationToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifySignedVerificationToken(token, secret, nowMs = Date.now()) {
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

async function sendViaSemaphore({ mobileNumber, otp, config }) {
  const payload = {
    apikey: config.semaphoreApiKey,
    number: mobileNumber.replace(/^\+/, ''),
    message: `Your Grosari POS verification code is {otp}. Valid for 5 minutes. Never share this code.`,
    code: otp,
    ...(config.semaphoreSenderName ? { sendername: config.semaphoreSenderName } : {}),
  }
  const response = await fetch('https://api.semaphore.co/api/v4/otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    throw new Error(`Semaphore SMS delivery failed (${response.status}).`)
  }
  return { provider: 'semaphore' }
}

async function sendViaTwilio({ mobileNumber, otp, config }) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.twilioAccountSid)}/Messages.json`
  const form = new URLSearchParams({
    To: mobileNumber,
    From: config.twilioFromNumber,
    Body: `Your Grosari POS verification code is ${otp}. Valid for 5 minutes. Never share this code.`,
  })
  const auth = Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64')
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  })
  if (!response.ok) {
    throw new Error(`Twilio SMS delivery failed (${response.status}).`)
  }
  return { provider: 'twilio' }
}

async function signSessionToken({ user, runtimeConfig, signingSecret }) {
  if (!signingSecret) return null
  const secretKey = new TextEncoder().encode(signingSecret)
  const builder = new SignJWT({
    role: 'authenticated',
    storeId: user.store_id != null ? String(user.store_id) : undefined,
    storeRole: user.role,
    mobileNumber: fromDbPhMobile(user.mobile_number),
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
 * OTP verification and 5-attempt / 3-minute PIN lockout enforcement for PH mobile auth.
 * Connects to `users` and `store` tables in Supabase or MySQL 10-table mode.
 */
export function createOtpAuthRouter(
  runtimeConfig = {},
  { clock = () => Date.now(), smsSender, supabaseClient = null, mysqlPool = null, dbClient: dbClientOverride = null } = {},
) {
  const router = Router()
  const dbClient = resolveAuthDbClient(runtimeConfig, { supabaseClient, mysqlPool, dbClient: dbClientOverride })
  const nodeEnv = runtimeConfig.nodeEnv || process.env.NODE_ENV || 'development'
  const backendMode = runtimeConfig.backendMode || ''
  const otpCfg = runtimeConfig.otp || {}
  const devEchoEnabled =
    nodeEnv !== 'production' &&
    (otpCfg.devEcho === true || otpCfg.devEcho === 'true' || process.env.OTP_DEV_ECHO === 'true')
  const configuredSecret = otpCfg.tokenSecret || runtimeConfig.jwtSecret || process.env.OTP_TOKEN_SECRET || ''
  const hasValidProductionSecret = Buffer.byteLength(configuredSecret, 'utf8') >= 32
  const signingSecret = nodeEnv === 'production'
    ? (hasValidProductionSecret ? configuredSecret : '')
    : (configuredSecret || randomBytes(32).toString('hex'))

  // Key: `${purpose}:${mobileNumber}`
  const otpStore = new Map()
  // Key: `${mobileNumber}:${deviceScope}` -> { mobileNumber, failedAttempts, lockedUntil, updatedAt, pinHash? }
  const pinLockouts = new Map()

  function pruneExpiredOtps(now) {
    if (otpStore.size <= 200) return
    for (const [entryKey, entry] of otpStore.entries()) {
      if (now > entry.expiresAt) {
        otpStore.delete(entryKey)
      }
    }
  }

  function prunePinLockouts(now) {
    if (pinLockouts.size <= MAX_LOCKOUT_ENTRIES) return
    for (const [entryKey, entry] of pinLockouts.entries()) {
      const expiredLock = entry.lockedUntil > 0 && now >= entry.lockedUntil
      const staleIdle = now - (entry.updatedAt || 0) > STALE_LOCKOUT_RETENTION_MS
      if ((expiredLock || staleIdle) && !entry.pinHash) {
        pinLockouts.delete(entryKey)
      }
    }
  }

  function getPinLockoutRecord(mobileNumber, deviceId, now) {
    const scope = sanitizeDeviceScope(deviceId)
    const key = `${mobileNumber}:${scope}`
    let state = pinLockouts.get(key) || null

    // If a direct API call omits deviceId, honor any active lockout on that mobile number across scopes.
    if ((!state || !state.lockedUntil || now >= state.lockedUntil) && scope === 'default') {
      for (const entry of pinLockouts.values()) {
        if (entry.mobileNumber === mobileNumber && entry.lockedUntil > now) {
          if (!state || entry.lockedUntil > state.lockedUntil) {
            state = entry
          }
        }
      }
    }

    if (!state) {
      return { key, state: { mobileNumber, failedAttempts: 0, lockedUntil: 0, updatedAt: now, pinHash: null } }
    }

    if (state.lockedUntil > 0 && now >= state.lockedUntil) {
      const cleared = {
        ...state,
        failedAttempts: 0,
        lockedUntil: 0,
        updatedAt: now,
      }
      pinLockouts.set(key, cleared)
      return { key, state: cleared }
    }

    return { key, state }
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

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  })

  router.use('/auth/otp', limiter, (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  router.use('/auth/pin', limiter, (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  async function dispatchSmsOtp(mobileNumber, otp) {
    if (backendMode === 'local') {
      if (devEchoEnabled) return { provider: 'dev_echo', devOtp: otp }
      const err = new Error('Local development OTP echo is disabled. No SMS provider is used in local mode.')
      err.statusCode = 503
      throw err
    }
    if (typeof smsSender === 'function') {
      return smsSender({ mobileNumber, otp, config: otpCfg })
    }
    if (otpCfg.semaphoreApiKey) {
      return sendViaSemaphore({ mobileNumber, otp, config: otpCfg })
    }
    if (otpCfg.twilioAccountSid && otpCfg.twilioAuthToken && otpCfg.twilioFromNumber) {
      return sendViaTwilio({ mobileNumber, otp, config: otpCfg })
    }
    if (devEchoEnabled) {
      return { provider: 'dev_echo', devOtp: otp }
    }
    const err = new Error('SMS OTP gateway is not configured. Contact your administrator.')
    err.statusCode = 503
    throw err
  }

  router.post('/auth/otp/send', async (req, res, next) => {
    try {
      const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
      const purpose = String(req.body?.purpose || 'signup').trim()
      if (!mobileNumber) {
        return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
      }
      if (!VALID_PURPOSES.has(purpose)) {
        return res.status(400).json({ message: 'Invalid OTP purpose.' })
      }

      const key = `${purpose}:${mobileNumber}`
      const now = clock()
      const existing = otpStore.get(key)
      if (existing && now - existing.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - existing.lastSentAt)) / 1000)
        return res.status(429).json({
          message: `Please wait ${retryAfterSeconds}s before requesting a new code.`,
          retryAfterSeconds,
        })
      }

      const otp = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const otpHash = await hashCodeBcrypt(otp)
      const delivery = await dispatchSmsOtp(mobileNumber, otp)

      pruneExpiredOtps(now)
      otpStore.set(key, {
        otpHash,
        createdAt: now,
        lastSentAt: now,
        expiresAt: now + OTP_TTL_MS,
        attempts: 0,
      })

      return res.json({
        sent: true,
        mobileNumber,
        purpose,
        cooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
        provider: delivery?.provider || 'sms',
        // Strictly gated: never return devOtp in production
        ...(devEchoEnabled && nodeEnv !== 'production' && delivery?.devOtp ? { devOtp: delivery.devOtp } : {}),
      })
    } catch (error) {
      if (error.statusCode === 503) {
        return res.status(503).json({ message: error.message })
      }
      return next(error)
    }
  })

  router.post('/auth/otp/verify', async (req, res, next) => {
    try {
      const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
      const purpose = String(req.body?.purpose || 'signup').trim()
      const code = String(req.body?.code ?? req.body?.otp ?? '').trim()

      if (!mobileNumber) {
        return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
      }
      if (!VALID_PURPOSES.has(purpose)) {
        return res.status(400).json({ message: 'Invalid OTP purpose.' })
      }
      if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ message: 'Enter the 6-digit verification code.' })
      }

      const key = `${purpose}:${mobileNumber}`
      const record = otpStore.get(key)
      const now = clock()
      if (!record || now > record.expiresAt) {
        if (!signingSecret) {
          return res.status(503).json({ message: 'OTP verification is not configured on this server.' })
        }
        otpStore.delete(key)
        return res.status(400).json({ message: 'Verification code expired or not found. Request a new code.' })
      }

      if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
        if (!signingSecret) {
          return res.status(503).json({ message: 'OTP verification is not configured on this server.' })
        }
        otpStore.delete(key)
        return res.status(429).json({ message: 'Too many invalid OTP attempts. Request a new code.' })
      }

      const matched = await bcrypt.compare(code, record.otpHash)
      if (!matched) {
        record.attempts += 1
        otpStore.set(key, record)
        const remaining = OTP_MAX_VERIFY_ATTEMPTS - record.attempts
        if (remaining <= 0) {
          if (!signingSecret) {
            return res.status(503).json({ message: 'OTP verification is not configured on this server.' })
          }
          otpStore.delete(key)
          return res.status(429).json({ message: 'Too many invalid OTP attempts. Request a new code.' })
        }
        return res.status(401).json({
          message: `Incorrect verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
          remainingAttempts: remaining,
        })
      }

      if (!signingSecret) {
        return res.status(503).json({ message: 'OTP verification is not configured on this server.' })
      }
      otpStore.delete(key)
      const verificationToken = createSignedVerificationToken(
        {
          sub: mobileNumber,
          purpose,
          iat: now,
          exp: now + VERIFY_TOKEN_TTL_MS,
        },
        signingSecret,
      )
      return res.json({
        verified: true,
        mobileNumber,
        purpose,
        verificationToken,
        expiresInSeconds: Math.round(VERIFY_TOKEN_TTL_MS / 1000),
      })
    } catch (error) {
      return next(error)
    }
  })

  router.post('/auth/otp/verification-token', (req, res) => {
    const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
    const purpose = String(req.body?.purpose || '').trim()
    const verificationToken = String(req.body?.verificationToken || '').trim()
    if (!mobileNumber || !VALID_PURPOSES.has(purpose)) {
      return res.status(400).json({ message: 'A valid mobile number and OTP purpose are required.' })
    }
    if (!signingSecret) {
      return res.status(503).json({ message: 'OTP verification is not configured on this server.' })
    }
    const payload = verifySignedVerificationToken(verificationToken, signingSecret, clock())
    if (!payload || payload.sub !== mobileNumber || payload.purpose !== purpose) {
      return res.status(401).json({ verified: false, message: 'Mobile verification is missing, expired, or for a different purpose.' })
    }
    return res.json({ verified: true, mobileNumber, purpose })
  })

  function handlePinLockoutStatus(req, res) {
    const mobileNumber = normalizePhMobile(req.query?.mobileNumber ?? req.body?.mobileNumber ?? req.body?.phone)
    if (!mobileNumber) {
      return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
    }
    const deviceId = req.query?.deviceId ?? req.body?.deviceId
    const now = clock()
    const { state } = getPinLockoutRecord(mobileNumber, deviceId, now)
    return res.json({
      mobileNumber,
      ...buildLockoutPayload(state, now),
    })
  }

  router.get('/auth/pin/lockout', handlePinLockoutStatus)
  router.post('/auth/pin/lockout', handlePinLockoutStatus)

  function recordFailedPinAttempt({ key, state, mobileNumber, now }) {
    prunePinLockouts(now)
    const nextFailed = Number(state.failedAttempts || 0) + 1
    if (nextFailed >= PIN_MAX_FAILED_ATTEMPTS) {
      const lockedState = {
        ...state,
        mobileNumber,
        failedAttempts: 0,
        lockedUntil: now + PIN_LOCKOUT_MS,
        updatedAt: now,
      }
      pinLockouts.set(key, lockedState)
      const payload = buildLockoutPayload(lockedState, now)
      return {
        status: 429,
        body: {
          verified: false,
          mobileNumber,
          ...payload,
          message: `Too many failed PIN attempts. Try again in ${payload.formattedCountdown}.`,
        },
      }
    }

    const updatedState = {
      ...state,
      mobileNumber,
      failedAttempts: nextFailed,
      lockedUntil: 0,
      updatedAt: now,
    }
    pinLockouts.set(key, updatedState)
    const remaining = PIN_MAX_FAILED_ATTEMPTS - nextFailed
    return {
      status: 401,
      body: {
        verified: false,
        mobileNumber,
        ...buildLockoutPayload(updatedState, now),
        remainingAttempts: remaining,
        message: `Invalid PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      },
    }
  }

  router.post('/auth/pin/attempt', (req, res) => {
    const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
    if (!mobileNumber) {
      return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
    }
    if (typeof req.body?.success !== 'boolean') {
      return res.status(400).json({ message: 'A boolean attempt outcome is required.' })
    }

    const deviceId = req.body?.deviceId
    const now = clock()
    const { key, state } = getPinLockoutRecord(mobileNumber, deviceId, now)

    if (state.lockedUntil && now < state.lockedUntil) {
      const payload = buildLockoutPayload(state, now)
      return res.status(429).json({
        verified: false,
        mobileNumber,
        ...payload,
        message: `Too many failed PIN attempts. Try again in ${payload.formattedCountdown}.`,
      })
    }

    if (req.body.success) {
      const resetState = {
        ...state,
        mobileNumber,
        failedAttempts: 0,
        lockedUntil: 0,
        updatedAt: now,
      }
      pinLockouts.set(key, resetState)
      return res.json({
        ok: true,
        mobileNumber,
        ...buildLockoutPayload(resetState, now),
      })
    }

    const failure = recordFailedPinAttempt({ key, state, mobileNumber, now })
    return res.status(failure.status).json(failure.body)
  })

  router.post('/auth/pin/verify', async (req, res, next) => {
    try {
      const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
      const pin = String(req.body?.pin ?? '').trim()
      if (!mobileNumber) {
        return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
      }
      if (!isValidPin(pin)) {
        return res.status(400).json({ message: 'Enter your 6-digit PIN.' })
      }

      const now = clock()
      const { key, state } = getPinLockoutRecord(mobileNumber, req.body?.deviceId, now)
      if (state.lockedUntil && now < state.lockedUntil) {
        const payload = buildLockoutPayload(state, now)
        return res.status(429).json({
          verified: false,
          mobileNumber,
          ...payload,
          message: `Too many failed PIN attempts. Try again in ${payload.formattedCountdown}.`,
        })
      }

      if (dbClient) {
        const dbMobile = toDbPhMobile(mobileNumber)
        const { data: userRow, error: userErr } = await dbClient
          .from('users')
          .select('user_id,store_id,mobile_number,first_name,last_name,profile_picture,role,status,pin_hash_hex,created_at,updated_at')
          .eq('mobile_number', dbMobile)
          .maybeSingle()

        if (userErr) {
          return res.status(503).json({ verified: false, message: 'Authentication service temporarily unavailable.' })
        }
        if (!userRow) {
          return res.status(404).json({
            verified: false,
            message: 'No PIN credential found for this mobile number.',
          })
        }
        if (userRow.status !== 'active') {
          return res.status(403).json({
            verified: false,
            message: 'This account is disabled. Contact the Store Owner.',
          })
        }

        const matchedDb = verifyPinHex(pin, userRow.pin_hash_hex, userRow.user_id)
        if (!matchedDb) {
          const failure = recordFailedPinAttempt({ key, state, mobileNumber, now })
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

        const clearedState = {
          ...state,
          mobileNumber,
          failedAttempts: 0,
          lockedUntil: 0,
          updatedAt: now,
        }
        pinLockouts.set(key, clearedState)
        const token = await signSessionToken({ user: userRow, runtimeConfig, signingSecret })
        return res.json({
          verified: true,
          mobileNumber,
          token,
          user: sanitizeUserRow(userRow),
          store: storeRow,
        })
      }

      // Never accept pinHash from req.body; only verify against a server-stored hash if present.
      const targetHash = state.pinHash
      if (!targetHash) {
        return res.status(404).json({
          verified: false,
          message: 'No PIN credential found for this mobile number.',
        })
      }

      const ok = await bcrypt.compare(pin, targetHash)
      if (!ok) {
        const failure = recordFailedPinAttempt({ key, state, mobileNumber, now })
        return res.status(failure.status).json(failure.body)
      }

      const clearedState = {
        ...state,
        mobileNumber,
        failedAttempts: 0,
        lockedUntil: 0,
        updatedAt: now,
      }
      pinLockouts.set(key, clearedState)
      return res.json({ verified: true, mobileNumber })
    } catch (error) {
      return next(error)
    }
  })

  router.post('/auth/mobile/signup', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ message: 'Supabase registration is not configured on this server.' })
      }
      const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
      const storeName = String(req.body?.storeName || '').trim().slice(0, 160)
      const firstName = String(req.body?.firstName || '').trim().slice(0, 60)
      const lastName = String(req.body?.lastName || '').trim().slice(0, 60)
      const pin = String(req.body?.pin || '').trim()
      const verificationToken = String(req.body?.verificationToken || '').trim()

      if (!mobileNumber) return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
      if (!storeName || !firstName || !lastName) return res.status(400).json({ message: 'Store name, first name, and last name are required.' })
      if (!isValidPin(pin)) return res.status(400).json({ message: 'PIN must be exactly 6 numeric digits.' })
      if (!signingSecret) return res.status(503).json({ message: 'OTP verification is not configured on this server.' })

      const tokenPayload = verifySignedVerificationToken(verificationToken, signingSecret, clock())
      if (!tokenPayload || tokenPayload.sub !== mobileNumber || tokenPayload.purpose !== 'signup') {
        return res.status(401).json({ message: 'Mobile verification is missing, expired, or for a different purpose.' })
      }

      const dbMobile = toDbPhMobile(mobileNumber)
      const existing = await dbClient.from('users').select('user_id').eq('mobile_number', dbMobile).maybeSingle()
      if (existing.error) return res.status(503).json({ message: 'Registration service temporarily unavailable.' })
      if (existing.data) return res.status(409).json({ message: 'An account with this mobile number already exists.' })

      const nowIso = new Date(clock()).toISOString()
      const userInsert = await dbClient
        .from('users')
        .insert({
          store_id: null,
          mobile_number: dbMobile,
          first_name: firstName,
          last_name: lastName,
          role: 'owner',
          status: 'active',
          pin_hash_hex: '0'.repeat(64),
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('*')
        .single()

      if (userInsert.error || !userInsert.data) {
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
          business_type: String(req.body?.businessType || 'Sari-Sari Store').trim().slice(0, 30),
          address: String(req.body?.address || '').trim().slice(0, 500),
          contact_number: dbMobile,
          receipt_message: 'Maraming salamat po!',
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
      const pinHashHex = hashPinHex(pin, createdUser.user_id)
      const userUpdate = await dbClient
        .from('users')
        .update({
          store_id: createdStore.store_id,
          pin_hash_hex: pinHashHex,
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
      })
    } catch (error) {
      return next(error)
    }
  })

  router.post('/auth/mobile/reset-pin', limiter, async (req, res, next) => {
    try {
      if (!dbClient) {
        return res.status(503).json({ message: 'Supabase PIN recovery is not configured on this server.' })
      }
      const mobileNumber = normalizePhMobile(req.body?.mobileNumber ?? req.body?.phone)
      const newPin = String(req.body?.newPin || '').trim()
      const verificationToken = String(req.body?.verificationToken || '').trim()
      if (!mobileNumber) return res.status(400).json({ message: 'Enter a valid Philippine mobile number (+639XXXXXXXXX).' })
      if (!isValidPin(newPin)) return res.status(400).json({ message: 'PIN must be exactly 6 numeric digits.' })
      if (!signingSecret) return res.status(503).json({ message: 'OTP verification is not configured on this server.' })

      const tokenPayload = verifySignedVerificationToken(verificationToken, signingSecret, clock())
      if (!tokenPayload || tokenPayload.sub !== mobileNumber || tokenPayload.purpose !== 'reset_pin') {
        return res.status(401).json({ message: 'Mobile verification is missing, expired, or for a different purpose.' })
      }

      const dbMobile = toDbPhMobile(mobileNumber)
      const existing = await dbClient.from('users').select('user_id,status').eq('mobile_number', dbMobile).maybeSingle()
      if (existing.error) return res.status(503).json({ message: 'PIN reset service temporarily unavailable.' })
      if (!existing.data) return res.status(404).json({ message: 'No account found for this mobile number.' })

      const now = clock()
      const pinHashHex = hashPinHex(newPin, existing.data.user_id)
      const updated = await dbClient
        .from('users')
        .update({ pin_hash_hex: pinHashHex, updated_at: new Date(now).toISOString() })
        .eq('user_id', existing.data.user_id)
      if (updated.error) return res.status(503).json({ message: 'Could not update PIN.' })

      const { key } = getPinLockoutRecord(mobileNumber, req.body?.deviceId, now)
      pinLockouts.set(key, { mobileNumber, failedAttempts: 0, lockedUntil: 0, updatedAt: now, pinHash: null })

      return res.json({ reset: true, mobileNumber })
    } catch (error) {
      return next(error)
    }
  })

  return router
}
