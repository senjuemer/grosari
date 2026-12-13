// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  getActiveStoredPinLockout,
  getPinLockoutStatus,
  loginWithMobilePin,
  resetOfflinePinCredential,
  resetPinWithOtp,
  saveOfflinePinCredential,
  sendOtpCode,
  signUpWithMobilePin,
  derivePinVerifier,
  updateLocalOwnerProfile,
  verifyOfflinePinLogin,
  verifyOtpCode,
} from './mobilePinAuth'

const profile = {
  id: 'owner-pin-1',
  storeId: 'store-pin-1',
  storeName: 'Tindahan ni Nanay',
  storeRole: 'owner',
  role: 'admin',
  displayName: 'Elena Santos',
}

describe('mobilePinAuth offline PBKDF2, lockout & OTP workflows', () => {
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

  it('stores salted PBKDF2 verifier (never plaintext) and unlocks offline with valid 6-digit PIN', async () => {
    await saveOfflinePinCredential({
      mobileNumber: '09171234567',
      pin: '482910',
      userProfile: profile,
    })

    const stored = await db.localPinAuth.get('+639171234567')
    expect(stored).toBeTruthy()
    expect(stored.hashHex).toHaveLength(64)
    expect(stored.saltHex).toHaveLength(32)
    expect(JSON.stringify(stored)).not.toContain('482910')

    const unlocked = await verifyOfflinePinLogin({ mobileNumber: '+63 917 123 4567', pin: '482910' })
    expect(unlocked).toMatchObject({
      id: 'owner-pin-1',
      storeId: 'store-pin-1',
      mobileNumber: '+639171234567',
      offlineAuthenticated: true,
    })
  })

  it('locks out account for 3 minutes after 5 failed offline PIN attempts and unlocks cleanly', async () => {
    await saveOfflinePinCredential({
      mobileNumber: '09171234567',
      pin: '112233',
      userProfile: profile,
    })

    const t0 = 1_700_000_000_000
    for (let i = 1; i <= 4; i += 1) {
      await expect(
        verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '999999', now: t0 + i * 1000 }),
      ).rejects.toThrow(`Invalid PIN. ${5 - i} attempt`)
    }

    let fifthError = null
    try {
      await verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '999999', now: t0 + 5000 })
    } catch (err) {
      fifthError = err
    }
    expect(fifthError).toBeTruthy()
    expect(fifthError.locked).toBe(true)
    expect(fifthError.lockedUntil).toBe(t0 + 5000 + 3 * 60_000)
    expect(fifthError.message).toMatch(/03:00|3 minutes/i)

    const lockout = await getPinLockoutStatus({ mobileNumber: '09171234567', now: t0 + 6000 })
    expect(lockout.locked).toBe(true)
    expect(lockout.lockedUntil).toBe(t0 + 5000 + 3 * 60_000)

    // Persisted in localStorage for instant UI reload resume
    const storedActive = getActiveStoredPinLockout({ now: t0 + 6000 })
    expect(storedActive).toMatchObject({
      mobileNumber: '+639171234567',
      locked: true,
      lockedUntil: t0 + 5000 + 3 * 60_000,
    })

    // Even the correct PIN is blocked during the 3-minute cooldown
    await expect(
      verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '112233', now: t0 + 60_000 }),
    ).rejects.toThrow(/Too many failed PIN attempts/i)

    // Still locked at 2m 59s elapsed
    const almostExpired = await getPinLockoutStatus({
      mobileNumber: '09171234567',
      now: t0 + 5000 + 3 * 60_000 - 1000,
    })
    expect(almostExpired.locked).toBe(true)
    expect(almostExpired.remainingSeconds).toBe(1)

    // Unlocks automatically at 00:00 (>= lockedUntil) and resets failedAttempts to 0
    const afterExpiryStatus = await getPinLockoutStatus({
      mobileNumber: '09171234567',
      now: t0 + 5000 + 3 * 60_000,
    })
    expect(afterExpiryStatus.locked).toBe(false)
    expect(afterExpiryStatus.failedAttempts).toBe(0)

    const unlocked = await verifyOfflinePinLogin({
      mobileNumber: '09171234567',
      pin: '112233',
      now: t0 + 5000 + 3 * 60_000,
    })
    expect(unlocked.offlineAuthenticated).toBe(true)
    expect(getActiveStoredPinLockout({ now: t0 + 5000 + 3 * 60_000 + 10 })).toBeNull()
  })

  it('resets failedAttempts to 0 on successful PIN login before the 5th failure', async () => {
    await saveOfflinePinCredential({
      mobileNumber: '09171234567',
      pin: '112233',
      userProfile: profile,
    })

    const t0 = 1_700_000_100_000
    for (let i = 1; i <= 3; i += 1) {
      await expect(
        verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '000000', now: t0 + i * 1000 }),
      ).rejects.toThrow(/Invalid PIN/i)
    }

    const beforeSuccess = await getPinLockoutStatus({ mobileNumber: '09171234567', now: t0 + 4000 })
    expect(beforeSuccess.failedAttempts).toBe(3)

    const loggedIn = await verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '112233', now: t0 + 5000 })
    expect(loggedIn.offlineAuthenticated).toBe(true)

    const afterSuccess = await getPinLockoutStatus({ mobileNumber: '09171234567', now: t0 + 6000 })
    expect(afterSuccess.failedAttempts).toBe(0)
    expect(afterSuccess.locked).toBe(false)
  })

  it('resets offline PIN verifier and clears lockout', async () => {
    await saveOfflinePinCredential({ mobileNumber: '09171234567', pin: '123456', userProfile: profile })
    await resetOfflinePinCredential({ mobileNumber: '+639171234567', pin: '654321' })
    await expect(verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '123456' })).rejects.toThrow(/Invalid PIN/i)
    const unlocked = await verifyOfflinePinLogin({ mobileNumber: '09171234567', pin: '654321' })
    expect(unlocked.storeId).toBe('store-pin-1')
  })

  it('updates owner profile details without changing the saved PIN verifier', async () => {
    await saveOfflinePinCredential({
      mobileNumber: '09171234567',
      pin: '135790',
      userProfile: profile,
    })
    const before = await db.localPinAuth.get('+639171234567')
    const user = { ...profile, mobileNumber: '+639171234567', offlineAuthenticated: true }

    await db.storeProfiles.add({ storeId: user.storeId, storeName: user.storeName, ownerName: 'Elena Santos' })
    const updated = await updateLocalOwnerProfile({
      user,
      firstName: 'Elena',
      lastName: 'Reyes',
      mobileNumber: '09175550102',
    })
    const after = await db.localPinAuth.get('+639175550102')

    expect(updated).toMatchObject({
      displayName: 'Elena Reyes',
      firstName: 'Elena',
      lastName: 'Reyes',
      mobileNumber: '+639175550102',
    })
    expect(after).toMatchObject({
      hashHex: before.hashHex,
      saltHex: before.saltHex,
      iterations: before.iterations,
    })
    expect(await db.storeProfiles.get(user.storeId)).toMatchObject({ ownerName: 'Elena Reyes' })
    await expect(verifyOfflinePinLogin({
      mobileNumber: '+639175550102',
      pin: '135790',
    })).resolves.toMatchObject({ id: profile.id })
  })

  it('reads legacy fullName-only local accounts without splitting or changing the verifier', async () => {
    const verifier = await derivePinVerifier('246810')
    await db.localPinAuth.add({
      mobileNumber: '+639171234568',
      userId: 'legacy-owner',
      storeId: 'legacy-store',
      storeName: 'Legacy Store',
      storeRole: 'owner',
      role: 'admin',
      fullName: 'Maria Elena de la Cruz',
      status: 'active',
      ...verifier,
      failedAttempts: 0,
      lockedUntil: 0,
    })

    await expect(verifyOfflinePinLogin({
      mobileNumber: '+639171234568',
      pin: '246810',
    })).resolves.toMatchObject({
      displayName: 'Maria Elena de la Cruz',
      firstName: '',
      lastName: '',
    })
    expect(await db.localPinAuth.get('+639171234568')).toMatchObject({
      hashHex: verifier.hashHex,
      saltHex: verifier.saltHex,
      fullName: 'Maria Elena de la Cruz',
    })
  })

  it('sends OTP, verifies code, and resets PIN via API + updates Dexie verifier', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    await saveOfflinePinCredential({ mobileNumber: '09171234567', pin: '111111', userProfile: profile })

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sent: true, mobileNumber: '+639171234567', cooldownSeconds: 60 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ verified: true, verificationToken: 'tok-abc' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ verified: true, mobileNumber: '+639171234567', purpose: 'reset_pin' }),
      })

    const sent = await sendOtpCode({ mobileNumber: '09171234567', purpose: 'reset_pin', fetchImpl: fetchMock })
    expect(sent.cooldownSeconds).toBe(60)

    const verified = await verifyOtpCode({
      mobileNumber: '09171234567',
      code: '777888',
      purpose: 'reset_pin',
      fetchImpl: fetchMock,
    })
    expect(verified.verificationToken).toBe('tok-abc')

    const reset = await resetPinWithOtp({
      mobileNumber: '09171234567',
      verificationToken: verified.verificationToken,
      newPin: '888999',
      fetchImpl: fetchMock,
    })
    expect(reset.reset).toBe(true)

    const unlocked = await verifyOfflinePinLogin({ mobileNumber: '+639171234567', pin: '888999' })
    expect(unlocked.id).toBe('owner-pin-1')
  })

  it('registers and authenticates a local store owner in IndexedDB when VITE_LOCAL_ONLY=true', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    const stubClient = { isLocalStub: true }
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ verified: true, mobileNumber: '+639171234567', purpose: 'signup' }),
    })

    const profile = await signUpWithMobilePin({
      storeName: 'Tindahan Local',
      firstName: 'Maria',
      lastName: 'Cruz',
      mobileNumber: '09171234567',
      pin: '135790',
      verificationToken: 'local-verified-token',
      client: stubClient,
      fetchImpl,
    })

    expect(profile.storeName).toBe('Tindahan Local')
    expect(profile.storeRole).toBe('owner')
    expect(profile.role).toBe('admin')
    expect(profile.offlineAuthenticated).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith('/api/auth/otp/verification-token', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        mobileNumber: '+639171234567',
        purpose: 'signup',
        verificationToken: 'local-verified-token',
      }),
    }))

    const savedProfile = await db.storeProfiles.get(profile.storeId)
    expect(savedProfile?.storeName).toBe('Tindahan Local')
    expect(await db.localPinAuth.get('+639171234567')).toMatchObject({
      firstName: 'Maria',
      lastName: 'Cruz',
      displayName: 'Maria Cruz',
    })

    const loginOutcome = await loginWithMobilePin({
      mobileNumber: '+639171234567',
      pin: '135790',
      client: stubClient,
    })
    expect(loginOutcome.mode).toBe('offline')
    expect(loginOutcome.user.storeId).toBe(profile.storeId)
  })

  it('rejects duplicate local registrations and unverified OTP tokens without writing account records', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    const stubClient = { isLocalStub: true }
    const invalidTokenFetch = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ verified: false, message: 'Mobile verification is missing or expired.' }),
    })
    const input = {
      storeName: 'Tindahan Local',
      firstName: 'Maria',
      lastName: 'Cruz',
      mobileNumber: '9 171 234 567',
      pin: '135790',
      verificationToken: 'forged-token',
      client: stubClient,
    }

    await expect(signUpWithMobilePin({ ...input, fetchImpl: invalidTokenFetch })).rejects.toThrow(/verification is missing or expired/i)
    expect(await db.localPinAuth.count()).toBe(0)
    expect(await db.storeProfiles.count()).toBe(0)

    const validTokenFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ verified: true }),
    })

    await signUpWithMobilePin({ ...input, verificationToken: 'valid-token', fetchImpl: validTokenFetch })
    await expect(signUpWithMobilePin({ ...input, verificationToken: 'valid-token', fetchImpl: validTokenFetch }))
      .rejects.toThrow(/already exists on this device/i)
    expect(await db.localPinAuth.count()).toBe(1)
    expect(await db.storeProfiles.count()).toBe(1)
  })

  it('rejects names containing only whitespace before OTP or account changes', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    await expect(signUpWithMobilePin({
      storeName: 'Tindahan Local',
      firstName: '   ',
      lastName: 'Cruz',
      mobileNumber: '09171234567',
      pin: '135790',
      verificationToken: 'unused-token',
      client: { isLocalStub: true },
      fetchImpl: vi.fn(),
    })).rejects.toThrow(/first and last names are required/i)
    expect(await db.localPinAuth.count()).toBe(0)
    expect(await db.storeProfiles.count()).toBe(0)
  })

  it('does not claim to reset a local PIN when no matching device account exists', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    const fetchImpl = vi.fn()
    await expect(resetPinWithOtp({
      mobileNumber: '09171234567',
      verificationToken: 'valid-token',
      newPin: '654321',
      fetchImpl,
    })).rejects.toThrow(/no local PIN account was found/i)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
