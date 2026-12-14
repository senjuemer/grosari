import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../database/localDb'
import {
  createStaffCashier,
  deleteCashier,
  disableCashier,
  enableCashier,
  listStaff,
  resetCashierPassword,
  updateCashierInformation,
} from './staffManagement'
import { verifyOfflinePasswordLogin } from './mobilePinAuth'

const user = {
  id: 'local-owner-id',
  storeId: 'local-store-id',
  storeName: 'Local Store',
  storeRole: 'owner',
  role: 'admin',
  username: 'owner1',
  offlineAuthenticated: true,
}

describe('local staff management (username + password)', () => {
  beforeEach(async () => {
    await db.open()
    await db.localUserAuth.clear()
    await db.localUserAuth.add({
      username: 'owner1',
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
    await db.localUserAuth.clear()
  })

  it('creates local cashier credentials with a salted password hash and lists only safe profile fields', async () => {
    const cashier = await createStaffCashier({
      user,
      firstName: 'Maria',
      lastName: 'Santos',
      username: 'Cashier01',
      password: 'CashPass1',
      confirmPassword: 'CashPass1',
    })

    expect(cashier).toMatchObject({
      user_id: expect.any(String),
      role: 'cashier',
      status: 'active',
      display_name: 'Maria Santos',
      first_name: 'Maria',
      last_name: 'Santos',
      username: 'cashier01',
    })
    expect(cashier).not.toHaveProperty('password')
    expect(cashier).not.toHaveProperty('passwordHash')
    expect(cashier).not.toHaveProperty('hashHex')

    const credential = await db.localUserAuth.get('cashier01')
    expect(credential.passwordHash).toMatch(/^pbkdf2_sha256\$/)
    expect(credential.hashHex).not.toBe('CashPass1')
    expect(credential.saltHex).toBeTruthy()
    expect(await listStaff({ user })).toMatchObject({
      localOnly: true,
      transportEnabled: false,
      memberships: [{ user_id: cashier.user_id, username: 'cashier01' }],
    })
    await expect(verifyOfflinePasswordLogin({ username: 'CASHIER01', password: 'CashPass1' })).resolves.toMatchObject({
      id: cashier.user_id,
      storeRole: 'cashier',
    })
  })

  it('requires password confirmation, prevents duplicate usernames, and validates username & password rules', async () => {
    await expect(createStaffCashier({
      user,
      fullName: 'Duplicate',
      username: 'owner1',
      password: 'CashPass1',
      confirmPassword: 'CashPass1',
    })).rejects.toThrow(/already exists/)
    await expect(createStaffCashier({
      user,
      fullName: 'Cashier',
      username: 'cashier2',
      password: 'CashPass1',
      confirmPassword: 'CashPass2',
    })).rejects.toThrow(/do not match/)
    await expect(createStaffCashier({
      user,
      fullName: 'Cashier',
      username: 'too_long_name_13',
      password: 'CashPass1',
      confirmPassword: 'CashPass1',
    })).rejects.toThrow(/3 to 12 English letters and numbers/i)
    await expect(createStaffCashier({
      user,
      fullName: 'Cashier',
      username: 'cashier2',
      password: 'onlyletters',
      confirmPassword: 'onlyletters',
    })).rejects.toThrow(/letters and numbers/i)
  })

  it('updates account details, resets password, enforces disabled status, and deletes only the cashier account', async () => {
    const cashier = await createStaffCashier({
      user,
      firstName: 'Cashier',
      lastName: 'One',
      username: 'cash1',
      password: 'CashPass1',
      confirmPassword: 'CashPass1',
    })

    await updateCashierInformation({
      user,
      employeeId: cashier.user_id,
      firstName: 'Cashier',
      lastName: 'Updated',
      username: 'cash2',
    })
    expect(await db.localUserAuth.get('cash1')).toBeUndefined()
    expect(await db.localUserAuth.get('cash2')).toMatchObject({
      userId: cashier.user_id,
      displayName: 'Cashier Updated',
      firstName: 'Cashier',
      lastName: 'Updated',
    })

    await resetCashierPassword({ user, employeeId: cashier.user_id, newPassword: 'NewCash2', confirmPassword: 'NewCash2' })
    await expect(verifyOfflinePasswordLogin({ username: 'cash2', password: 'CashPass1' })).rejects.toThrow(/Invalid username or password/i)

    await disableCashier({ user, employeeId: cashier.user_id })
    await expect(verifyOfflinePasswordLogin({ username: 'cash2', password: 'NewCash2' })).rejects.toThrow(/disabled/i)
    await enableCashier({ user, employeeId: cashier.user_id })
    await expect(verifyOfflinePasswordLogin({ username: 'cash2', password: 'NewCash2' })).resolves.toMatchObject({ id: cashier.user_id })

    await deleteCashier({ user, employeeId: cashier.user_id })
    expect(await db.localUserAuth.get('cash2')).toBeUndefined()
    expect(await db.localUserAuth.get('owner1')).toMatchObject({ userId: user.id })
  })

  it('requires an authenticated local owner for all staff reads and writes', async () => {
    await expect(listStaff({ user: { ...user, storeRole: 'cashier' } })).rejects.toThrow(/local Store Owner/i)
    await expect(listStaff({ user: { ...user, offlineAuthenticated: false } })).rejects.toThrow(/local Store Owner/i)
  })
})
