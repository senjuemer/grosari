// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  derivePasswordVerifier,
  fetchForgotPasswordQuestion,
  getActiveStoredLoginLockout,
  getLoginLockoutStatus,
  loginWithUsernamePassword,
  resetPasswordWithSecurityAnswer,
  saveOfflineUserCredential,
  signUpWithUsernamePassword,
  updateLocalOwnerProfile,
  updateSecurityQuestion,
  verifyForgotPasswordAnswer,
  verifyOfflinePasswordLogin,
  verifyPasswordVerifier,
} from './mobilePinAuth'

const profile = {
  id: 'owner-u1',
  storeId: 'store-u1',
  storeName: 'Tindahan ni Nanay',
  storeRole: 'owner',
  role: 'admin',
  firstName: 'Elena',
  lastName: 'Santos',
  displayName: 'Elena Santos',
  securityQuestion: 'What was the name of your first pet?',
}

describe('username, password & security question auth offline PBKDF2, cold-start wakeup & 3-step reset', () => {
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

  it('stores salted PBKDF2 verifiers for password and security answer (never plaintext) and unlocks case-insensitively', async () => {
    const verifier = await derivePasswordVerifier('StorePass1')
    expect(verifier.encoded).toMatch(/^pbkdf2_sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
    expect(await verifyPasswordVerifier('StorePass1', verifier.encoded)).toBe(true)
    expect(await verifyPasswordVerifier('WrongPass1', verifier.encoded)).toBe(false)

    await saveOfflineUserCredential({
      username: 'ElenaStore1',
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
      userProfile: profile,
    })

    const stored = await db.localUserAuth.get('elenastore1')
    expect(stored).toBeTruthy()
    expect(stored.securityQuestion).toBe('What was the name of your first pet?')
    expect(stored.passwordHash).toMatch(/^pbkdf2_sha256\$/)
    expect(stored.securityAnswerHash).toMatch(/^pbkdf2_sha256\$/)
    expect(JSON.stringify(stored)).not.toContain('StorePass1')
    expect(JSON.stringify(stored)).not.toContain('Bantay')
    expect(JSON.stringify(stored)).not.toContain('bantay')

    const unlocked = await verifyOfflinePasswordLogin({ username: '  ELENASTORE1 ', password: 'StorePass1' })
    expect(unlocked).toMatchObject({
      id: 'owner-u1',
      storeId: 'store-u1',
      username: 'elenastore1',
      securityQuestion: 'What was the name of your first pet?',
      offlineAuthenticated: true,
    })
  })

  it('locks out username for 3 minutes after 5 failed offline attempts and unlocks cleanly', async () => {
    await saveOfflineUserCredential({
      username: 'elenastore1',
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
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

  it('surfaces exact backend signup error messages, wakes sleeping server on network timeout, and completes 3-step security question reset', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', '')
    vi.stubEnv('VITE_API_URL', 'https://api.example.test')

    // Exact 409 error surfaced without generic masking
    const dupFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'USERNAME_TAKEN', message: 'Username is already taken.' }),
    })
    await expect(signUpWithUsernamePassword({
      storeName: 'Nanay Nena Store',
      firstName: 'Elena',
      lastName: 'Santos',
      username: 'NanayNena1',
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
      fetchImpl: dupFetch,
    })).rejects.toThrow('Username is already taken.')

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
            mobile_number: null,
            first_name: 'Elena',
            last_name: 'Santos',
            security_question: 'What was the name of your first pet?',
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
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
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
      securityQuestion: 'What was the name of your first pet?',
    })

    // 3-Step Security Question Forgot Password Flow
    const questionFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ username: 'nanaynena1', securityQuestion: 'What was the name of your first pet?' }),
    })
    expect(await fetchForgotPasswordQuestion({ username: 'NanayNena1', fetchImpl: questionFetch })).toEqual({
      username: 'nanaynena1',
      securityQuestion: 'What was the name of your first pet?',
    })

    const verifyAnswerFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ verified: true, username: 'nanaynena1', resetToken: 'signed.reset.token' }),
    })
    expect(await verifyForgotPasswordAnswer({
      username: 'nanaynena1',
      securityAnswer: '  Bantay ',
      fetchImpl: verifyAnswerFetch,
    })).toMatchObject({ verified: true, resetToken: 'signed.reset.token' })

    const resetFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, reset: true, username: 'nanaynena1' }),
    })
    expect(await resetPasswordWithSecurityAnswer({
      username: 'nanaynena1',
      resetToken: 'signed.reset.token',
      newPassword: 'NewStorePass2',
      fetchImpl: resetFetch,
    })).toEqual({ ok: true, reset: true, username: 'nanaynena1' })

    const loginFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        verified: true,
        token: 'jwt.token.value',
        user: {
          user_id: 11,
          store_id: 22,
          username: 'nanaynena1',
          first_name: 'Elena',
          last_name: 'Santos',
          security_question: 'What was the name of your first pet?',
          role: 'owner',
          status: 'active',
        },
        store: { store_id: 22, store_name: 'Nanay Nena Store' },
      }),
    })
    const loggedIn = await loginWithUsernamePassword({
      username: 'NanayNena1',
      password: 'NewStorePass2',
      fetchImpl: loginFetch,
    })
    expect(loggedIn.mode).toBe('supabase')
    expect(loggedIn.user.username).toBe('nanaynena1')
  })

  it('updates owner profile and security question locally without email or mobile number', async () => {
    await saveOfflineUserCredential({
      username: 'olduser1',
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
      userProfile: { ...profile, username: 'olduser1' },
    })

    const updated = await updateLocalOwnerProfile({
      user: { ...profile, username: 'olduser1', offlineAuthenticated: true },
      firstName: 'Elena Maria',
      lastName: 'Santos',
      username: 'newuser2',
    })
    expect(updated.username).toBe('newuser2')
    expect(await db.localUserAuth.get('olduser1')).toBeUndefined()
    expect(await db.localUserAuth.get('newuser2')).toMatchObject({
      firstName: 'Elena Maria',
      lastName: 'Santos',
    })

    const secUpdated = await updateSecurityQuestion({
      user: { ...updated, username: 'newuser2', offlineAuthenticated: true },
      currentPassword: 'StorePass1',
      securityQuestion: 'What city were you born in?',
      securityAnswer: 'Quezon City',
    })
    expect(secUpdated).toEqual({
      ok: true,
      securityQuestion: 'What city were you born in?',
    })

    const storedAfter = await db.localUserAuth.get('newuser2')
    expect(storedAfter.securityQuestion).toBe('What city were you born in?')
    expect(await verifyPasswordVerifier('quezon city', storedAfter.securityAnswerHash)).toBe(true)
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
          user: { user_id: 55, store_id: 66, username: 'verceluser1', security_question: 'What was the name of your first pet?', role: 'owner', status: 'active' },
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
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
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
      password: 'StorePass1',
      securityQuestion: 'What was the name of your first pet?',
      securityAnswer: 'Bantay',
      fetchImpl: fetchMock,
    })

    expect(urls).toEqual([
      'https://grosari-backend.onrender.com/api/auth/signup',
      'https://grosari-backend.onrender.com/api/auth/signup',
    ])
  })
})
