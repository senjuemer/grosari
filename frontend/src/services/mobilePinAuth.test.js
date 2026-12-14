// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  derivePasswordVerifier,
  getActiveStoredLoginLockout,
  getLoginLockoutStatus,
  loginWithUsernamePassword,
  resetPasswordWithRecoveryCode,
  saveOfflineUserCredential,
  signUpWithUsernamePassword,
  updateLocalOwnerProfile,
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
}

describe('username/password auth offline PBKDF2, lockout & recovery workflows', () => {
  beforeEach(async () => {
    if (typeof localStorage !== 'undefined') localStorage.clear()
    await db.delete()
    await db.open()
  })

  afterEach(async () => {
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
      password: 'StorePass1',
      userProfile: profile,
    })

    const stored = await db.localUserAuth.get('elenastore1')
    expect(stored).toBeTruthy()
    expect(stored.passwordHash).toMatch(/^pbkdf2_sha256\$/)
    expect(JSON.stringify(stored)).not.toContain('StorePass1')

    const unlocked = await verifyOfflinePasswordLogin({ username: '  ELENASTORE1 ', password: 'StorePass1' })
    expect(unlocked).toMatchObject({
      id: 'owner-u1',
      storeId: 'store-u1',
      username: 'elenastore1',
      offlineAuthenticated: true,
    })
  })

  it('locks out username for 3 minutes after 5 failed offline attempts and unlocks cleanly', async () => {
    await saveOfflineUserCredential({
      username: 'elenastore1',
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

  it('supports hosted signup with recoveryCode, online login, and recovery-code password reset', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_URL', 'https://api.example.test')

    const signupFetch = vi.fn().mockResolvedValue({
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
          role: 'owner',
          status: 'active',
        },
        store: { store_id: 22, store_name: 'Nanay Nena Store' },
        token: 'jwt.token.value',
        recoveryCode: 'K7M9-P4R2',
      }),
    })

    const signedUp = await signUpWithUsernamePassword({
      storeName: 'Nanay Nena Store',
      firstName: 'Elena',
      lastName: 'Santos',
      username: 'NanayNena1',
      password: 'StorePass1',
      fetchImpl: signupFetch,
    })
    expect(signedUp.recoveryCode).toBe('K7M9-P4R2')
    expect(signedUp.user).toMatchObject({ id: '11', storeId: '22', username: 'nanaynena1' })

    const resetFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ reset: true, username: 'nanaynena1', recoveryCode: 'W3N8-Q5T6' }),
    })
    const resetResult = await resetPasswordWithRecoveryCode({
      username: 'NanayNena1',
      recoveryCode: 'K7M9-P4R2',
      newPassword: 'NewStorePass2',
      fetchImpl: resetFetch,
    })
    expect(resetResult).toEqual({ reset: true, username: 'nanaynena1', recoveryCode: 'W3N8-Q5T6' })

    const loginFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        verified: true,
        token: 'jwt.token.value',
        user: { user_id: 11, store_id: 22, username: 'nanaynena1', first_name: 'Elena', last_name: 'Santos', role: 'owner', status: 'active' },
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

  it('updates owner profile and username locally without requiring a mobile number', async () => {
    await saveOfflineUserCredential({
      username: 'olduser1',
      password: 'StorePass1',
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
    expect(await db.localUserAuth.get('newuser2')).toMatchObject({ firstName: 'Elena Maria', lastName: 'Santos' })
  })
})
