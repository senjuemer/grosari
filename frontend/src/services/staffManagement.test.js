import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../database/localDb'
import {
  createMobileCashier,
  deleteCashier,
  disableCashier,
  enableCashier,
  listStaff,
  resetCashierPin,
  updateCashierInformation,
} from './staffManagement'
import { verifyOfflinePinLogin } from './mobilePinAuth'

const user = {
  id: 'local-owner-id',
  storeId: 'local-store-id',
  storeName: 'Local Store',
  storeRole: 'owner',
  role: 'admin',
  offlineAuthenticated: true,
}

describe('local staff management', () => {
  beforeEach(async () => {
    await db.open()
    await db.localPinAuth.clear()
    await db.localPinAuth.add({
      mobileNumber: '+639171111111',
      userId: user.id,
      storeId: user.storeId,
      storeName: user.storeName,
      storeRole: 'owner',
      role: 'admin',
      displayName: 'Store Owner',
      status: 'active',
    })
  })

  afterEach(async () => {
    await db.localPinAuth.clear()
  })

  it('creates local cashier credentials with a salted PIN verifier and lists only safe profile fields', async () => {
    const cashier = await createMobileCashier({
      user,
      firstName: 'Maria',
      lastName: 'Santos',
      mobileNumber: '09175550102',
      pin: '123456',
      confirmPin: '123456',
    })

    expect(cashier).toMatchObject({
      user_id: expect.any(String),
      role: 'cashier',
      status: 'active',
      display_name: 'Maria Santos',
      first_name: 'Maria',
      last_name: 'Santos',
      mobile_number: '+639175550102',
    })
    expect(cashier).not.toHaveProperty('pin')
    expect(cashier).not.toHaveProperty('hashHex')

    const credential = await db.localPinAuth.get('+639175550102')
    expect(credential.hashHex).not.toBe('123456')
    expect(credential.saltHex).toBeTruthy()
    expect(credential).not.toHaveProperty('pin')
    expect(await listStaff({ user })).toMatchObject({
      localOnly: true,
      transportEnabled: false,
      memberships: [{ user_id: cashier.user_id, mobile_number: '+639175550102' }],
    })
    await expect(verifyOfflinePinLogin({ mobileNumber: '09175550102', pin: '123456' })).resolves.toMatchObject({
      id: cashier.user_id,
      storeRole: 'cashier',
    })
  })

  it('requires PIN confirmation, prevents duplicate mobile accounts, and validates Philippine numbers', async () => {
    await expect(createMobileCashier({
      user,
      fullName: 'Duplicate',
      mobileNumber: '09171111111',
      pin: '123456',
      confirmPin: '123456',
    })).rejects.toThrow(/already exists/)
    await expect(createMobileCashier({
      user,
      fullName: 'Cashier',
      mobileNumber: '09175550102',
      pin: '123456',
      confirmPin: '654321',
    })).rejects.toThrow(/do not match/)
    await expect(createMobileCashier({
      user,
      fullName: 'Cashier',
      mobileNumber: '12345',
      pin: '123456',
      confirmPin: '123456',
    })).rejects.toThrow(/valid Philippine mobile/i)
  })

  it('updates account details, resets PIN, enforces inactive status, and deletes only the cashier account', async () => {
    const cashier = await createMobileCashier({
      user,
      firstName: 'Cashier',
      lastName: 'One',
      mobileNumber: '09175550102',
      pin: '123456',
      confirmPin: '123456',
    })

    await updateCashierInformation({
      user,
      employeeId: cashier.user_id,
      firstName: 'Cashier',
      lastName: 'Updated',
      mobileNumber: '09175550103',
    })
    expect(await db.localPinAuth.get('+639175550102')).toBeUndefined()
    expect(await db.localPinAuth.get('+639175550103')).toMatchObject({
      userId: cashier.user_id,
      displayName: 'Cashier Updated',
      firstName: 'Cashier',
      lastName: 'Updated',
    })

    await resetCashierPin({ user, employeeId: cashier.user_id, newPin: '654321', confirmPin: '654321' })
    await expect(verifyOfflinePinLogin({ mobileNumber: '09175550103', pin: '123456' })).rejects.toThrow(/Invalid PIN/i)

    await disableCashier({ user, employeeId: cashier.user_id })
    await expect(verifyOfflinePinLogin({ mobileNumber: '09175550103', pin: '654321' })).rejects.toThrow(/inactive/i)
    await enableCashier({ user, employeeId: cashier.user_id })
    await expect(verifyOfflinePinLogin({ mobileNumber: '09175550103', pin: '654321' })).resolves.toMatchObject({ id: cashier.user_id })

    await deleteCashier({ user, employeeId: cashier.user_id })
    expect(await db.localPinAuth.get('+639175550103')).toBeUndefined()
    expect(await db.localPinAuth.get('+639171111111')).toMatchObject({ userId: user.id })
  })

  it('keeps an ambiguous legacy full name readable without splitting it', async () => {
    await createMobileCashier({
      user,
      fullName: 'Maria Elena de la Cruz',
      mobileNumber: '09175550102',
      pin: '123456',
      confirmPin: '123456',
    })
    const listed = await listStaff({ user })
    expect(listed.memberships[0]).toMatchObject({
      display_name: 'Maria Elena de la Cruz',
      first_name: '',
      last_name: '',
    })
  })

  it('requires an authenticated local owner for all staff reads and writes', async () => {
    await expect(listStaff({ user: { ...user, storeRole: 'cashier' } })).rejects.toThrow(/local Store Owner/i)
    await expect(listStaff({ user: { ...user, offlineAuthenticated: false } })).rejects.toThrow(/local Store Owner/i)
  })
})
