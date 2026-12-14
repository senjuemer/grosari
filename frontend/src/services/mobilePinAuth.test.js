// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  derivePasswordVerifier,
  getActiveStoredLoginLockout,
  getLoginLockoutStatus,
  loginWithUsernamePassword,
  resetPasswordWithEmailCode,
  saveOfflineUserCredential,
  sendForgotPasswordCode,
  signUpWithUsernamePassword,
  updateLocalOwnerProfile,
  verifyForgotPasswordCode,
  verifyOfflinePasswordLogin,
  verifyPasswordVerifier,
} from './mobilePinAuth'

const profile = {
  id: 'owner-u1',
  storeId: 'store-u1',
  storeName: 'Tindahan ni Nanay',
  storeRole: 'owner',
  role: 'admin',
  email: 'elena@grosari.ph',
  firstName: 'Elena',
  lastName: 'Santos',
  displayName: 'Elena Santos',
}

describe('username, email & password auth offline PBKDF2, cold-start wakeup & Gmail OTP reset', () => {
  beforeEach(async () => {
    if (typeof localStorage !== 'undefined') localStorage.clear()
    await db.delete()
    await db.open()
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    await db.delete()
  })

  it('stores salted PBKDF2 verifier (never plaintext) and unlocks case-insensitively', async () => {
    const verifier = await derivePasswordVerifier('StorePass1')
    expect(verifier.encoded).toMatch(/^pbkdf2_sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
    expect(await verifyPasswordVerifier('StorePass1', verifier.encoded)).toBe(true)
    expect(await verifyPasswordVerifier('WrongPass1', verifier.encoded)).toBe(false)

    await saveOfflineUserCredential({
      username: 'ElenaStore1',
      email: 'Elena@Grosari.PH',
      password: 'StorePass1',
      userProfile: profile,
    })

    const stored = await db.localUserAuth.get('elenastore1')
    expect(stored).toBeTruthy()
    expect(stored.email).toBe('elena@grosari.ph')
    expect(stored.passwordHash).toMatch(/^pbkdf2_sha256\$/)
    expect(JSON.stringify(stored)).not.toContain('StorePass1')

    const unlocked = await verifyOfflinePasswordLogin({ username: '  ELENASTORE1 ', password: 'StorePass1' })
    expect(unlocked).toMatchObject({
      id: 'owner-u1',
      storeId: 'store-u1',
      username: 'elenastore1',
      email: 'elena@grosari.ph',
      offlineAuthenticated: true,
    })
  })

  it('locks out username for 3 minutes after 5 failed offline attempts and unlocks cleanly', async () => {
    await saveOfflineUserCredential({
      username: 'elenastore1',
      email: 'elena@grosari.ph',
      password: 'StorePass1',
      userProfile: profile,
    })

    const t0 = 1_700_000_000_000
    for (let i = 1; i <= 4; i += 1) {
      await expect(
        verifyOfflinePasswordLogin({ username: 'elenastore1', password: 'WrongPass9', now: t0 + i * 1000 }),
      ).rejects.toThrow(`Invalid username or password. ${5 - i} attempt`)
    }

    let fifthError = null
    try {
      await verifyOfflinePasswordLogin({ username: 'elenastore1', password: 'WrongPass9', now: t0 + 5000 })
    } catch (err) {
      fifthError = err
    }
    expect(fifthError).toBeTruthy()
    expect(fifthError.locked).toBe(true)
    expect(fifthError.lockedUntil).toBe(t0 + 5000 + 3 * 60_000)
    expect(fifthError.message).toMatch(/03:00/i)

    const storedActive = getActiveStoredLoginLockout({ now: t0 + 6000 })
    expect(storedActive).toMatchObject({
      username: 'elenastore1',
      locked: true,
      lockedUntil: t0 + 5000 + 3 * 60_000,
    })

    await expect(
      verifyOfflinePasswordLogin({ username: 'elenastore1', password: 'StorePass1', now: t0 + 60_000 }),
    ).rejects.toThrow(/Too many failed login attempts/i)

    const afterExpiryStatus = await getLoginLockoutStatus({
      username: 'elenastore1',
      now: t0 + 5000 + 3 * 60_000,
    })
    expect(afterExpiryStatus.locked).toBe(false)
    expect(afterExpiryStatus.failedAttempts).toBe(0)
  })

  it('surfaces exact backend signup error messages, wakes sleeping server on network timeout, and completes 3-step email reset', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', '')
    vi.stubEnv('VITE_API_URL', 'https://api.example.test')

    // Exact 409 error surfaced without generic masking
    const dupFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'EMAIL_TAKEN', message: 'Email address is already registered.' }),
    })
    await expect(signUpWithUsernamePassword({
      storeName: 'Nanay Nena Store',
      firstName: 'Elena',
      lastName: 'Santos',
      username: 'NanayNena1',
      email: 'Elena@Gmail.COM',
      password: 'StorePass1',
      fetchImpl: dupFetch,
    })).rejects.toThrow('Email address is already registered.')

    // Cold-start retry warms /api/health and succeeds on retry
    const wakeupCalls = []
    const statusMessages = []
    let attempt = 0
    const coldStartFetch = vi.fn(async (url) => {
      wakeupCalls.push(url)
      if (url.endsWith('/api/health')) {
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) }
      }
      attempt += 1
      if (attempt === 1) throw new Error('Network timeout')
      return {
        ok: true,
        status: 201,
        json: async () => ({
          user: {
            user_id: 11,
            store_id: 22,
            username: 'nanaynena1',
            email: 'elena@gmail.com',
            mobile_number: null,
            first_name: 'Elena',
            last_name: 'Santos',
            role: 'owner',
            status: 'active',
          },
          store: { store_id: 22, store_name: 'Nanay Nena Store' },
          token: 'jwt.token.value',
        }),
      }
    })

    const signedUp = await signUpWithUsernamePassword({
      storeName: 'Nanay Nena Store',
      firstName: 'Elena',
      lastName: 'Santos',
      username: 'NanayNena1',
      email: 'Elena@Gmail.COM',
      password: 'StorePass1',
      fetchImpl: coldStartFetch,
      onStatusChange: (msg) => statusMessages.push(msg),
    })
    expect(wakeupCalls).toEqual([
      'https://api.example.test/api/auth/signup',
      'https://api.example.test/api/health',
      'https://api.example.test/api/auth/signup',
    ])
    expect(statusMessages[0]).toMatch(/Connecting to server/i)
    expect(signedUp.user).toMatchObject({
      id: '11',
      storeId: '22',
      username: 'nanaynena1',
      email: 'elena@gmail.com',
    })

    // 3-Step Email Forgot Password Flow
    const sendCodeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ sent: true, email: 'elena@gmail.com', cooldownSeconds: 60 }),
    })
    expect(await sendForgotPasswordCode({ email: 'Elena@Gmail.COM', fetchImpl: sendCodeFetch })).toMatchObject({
      sent: true,
      email: 'elena@gmail.com',
      cooldownSeconds: 60,
    })

    const verifyCodeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ verified: true, email: 'elena@gmail.com', resetToken: 'signed.reset.token' }),
    })
    expect(await verifyForgotPasswordCode({
      email: 'elena@gmail.com',
      code: '482910',
      fetchImpl: verifyCodeFetch,
    })).toMatchObject({ verified: true, resetToken: 'signed.reset.token' })

    const resetFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, reset: true, email: 'elena@gmail.com' }),
    })
    expect(await resetPasswordWithEmailCode({
      email: 'elena@gmail.com',
      code: '482910',
      resetToken: 'signed.reset.token',
      newPassword: 'NewStorePass2',
      fetchImpl: resetFetch,
    })).toEqual({ ok: true, reset: true, email: 'elena@gmail.com' })

    const loginFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        verified: true,
        token: 'jwt.token.value',
        user: { user_id: 11, store_id: 22, username: 'nanaynena1', email: 'elena@gmail.com', first_name: 'Elena', last_name: 'Santos', role: 'owner', status: 'active' },
        store: { store_id: 22, store_name: 'Nanay Nena Store' },
      }),
    })
    const loggedIn = await loginWithUsernamePassword({
      username: 'NanayNena1',
      password: 'NewStorePass2',
      fetchImpl: loginFetch,
    })
    expect(loggedIn.mode).toBe('supabase')
    expect(loggedIn.user.email).toBe('elena@gmail.com')
  })

  it('updates owner profile, email, and username locally without requiring a mobile number', async () => {
    await saveOfflineUserCredential({
      username: 'olduser1',
      email: 'old@grosari.ph',
      password: 'StorePass1',
      userProfile: { ...profile, username: 'olduser1', email: 'old@grosari.ph' },
    })

    const updated = await updateLocalOwnerProfile({
      user: { ...profile, username: 'olduser1', email: 'old@grosari.ph', offlineAuthenticated: true },
      firstName: 'Elena Maria',
      lastName: 'Santos',
      username: 'newuser2',
      email: 'new@grosari.ph',
    })
    expect(updated.username).toBe('newuser2')
    expect(updated.email).toBe('new@grosari.ph')
    expect(await db.localUserAuth.get('olduser1')).toBeUndefined()
    expect(await db.localUserAuth.get('newuser2')).toMatchObject({
      firstName: 'Elena Maria',
      lastName: 'Santos',
      email: 'new@grosari.ph',
    })
  })

  it('normalizes VITE_API_BASE_URL and falls back to Render on grosari.vercel.app', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_URL', '')
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com/api/')

    const urls = []
    const fetchMock = vi.fn(async (url) => {
      urls.push(url)
      return {
        ok: true,
        status: 201,
        json: async () => ({
          user: { user_id: 55, store_id: 66, username: 'verceluser1', email: 'v@grosari.ph', role: 'owner', status: 'active' },
          store: { store_id: 66, store_name: 'Vercel Store' },
          token: 'tok-55',
        }),
      }
    })

    await signUpWithUsernamePassword({
      storeName: 'Vercel Store',
      firstName: 'Ana',
      lastName: 'Reyes',
      username: 'verceluser1',
      email: 'v@grosari.ph',
      password: 'StorePass1',
      fetchImpl: fetchMock,
    })

    vi.stubEnv('VITE_API_BASE_URL', '')
    vi.stubEnv('VITE_API_URL', '')
    vi.stubGlobal('location', { ...window.location, hostname: 'grosari.vercel.app' })
    await signUpWithUsernamePassword({
      storeName: 'Vercel Store 2',
      firstName: 'Ana',
      lastName: 'Reyes',
      username: 'verceluser2',
      email: 'v2@grosari.ph',
      password: 'StorePass1',
      fetchImpl: fetchMock,
    })

    expect(urls).toEqual([
      'https://grosari-backend.onrender.com/api/auth/signup',
      'https://grosari-backend.onrender.com/api/auth/signup',
    ])
  })
})
