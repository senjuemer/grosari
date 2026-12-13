import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import { deviceKey } from '../database/deviceIdentity'
import { saveGcashService } from './gcash'
import { DUPLICATE_GCASH_REFERENCE_MESSAGE } from './cloudLedgers'

const user = { id: 'user-a', storeId: 'store-a', storeRole: 'owner' }
const VALID_DEVICE_ID = '11111111-1111-4111-8111-111111111111'

describe('GCash cash-in and cash-out records & duplicate protection', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
    globalThis.localStorage?.removeItem?.(deviceKey(user))
  })

  it('stores the receipt details and transaction date separately from record time', async () => {
    const record = await saveGcashService({
      user,
      kind: 'cash-out',
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amountCentavos: 20000,
      serviceFeeCentavos: 500,
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      allowHosted: false,
    })

    expect(record).toMatchObject({
      type: 'gcash',
      kind: 'cash-out',
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amountCentavos: 20000,
      serviceFeeCentavos: 500,
      reference: '0047 525 186118',
      transactionAt: new Date('2026-11-21T18:43').toISOString(),
      status: 'recorded',
      storeId: user.storeId,
      userId: user.id,
    })
    expect(await db.appRecords.get(record.id)).toMatchObject(record)
  })

  it('rejects duplicate GCash references locally (whitespace-insensitive) and shows exact message', async () => {
    await saveGcashService({
      user,
      kind: 'cash-in',
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amountCentavos: 20000,
      serviceFeeCentavos: 500,
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      allowHosted: false,
    })

    await expect(saveGcashService({
      user,
      kind: 'cash-in',
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amountCentavos: 20000,
      serviceFeeCentavos: 500,
      reference: '0047525186118',
      transactionAt: '2026-11-21T18:43',
      allowHosted: false,
    })).rejects.toThrow(DUPLICATE_GCASH_REFERENCE_MESSAGE)
    expect(await db.appRecords.count()).toBe(1)
  })

  it('cleans up pending duplicate row and surfaces exact error when cloud DB returns 23505', async () => {
    const mockClient = {
      from: vi.fn(() => ({
        select: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: '23505', message: 'DUPLICATE_GCASH_REFERENCE: already exists' },
            }),
          }),
        }),
      })),
      storage: null,
    }
    globalThis.localStorage?.setItem?.(
      deviceKey(user),
      JSON.stringify({ userId: user.id, storeId: user.storeId, deviceId: VALID_DEVICE_ID, status: 'active' }),
    )

    await expect(saveGcashService({
      user,
      kind: 'cash-in',
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amountCentavos: 20000,
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      client: mockClient,
      allowHosted: true,
    })).rejects.toThrow('This GCash reference number has already been recorded. Please review the existing transaction.')

    expect(await db.appRecords.count()).toBe(0)
  })

  it('rejects invalid service amounts and missing references', async () => {
    const base = {
      user,
      kind: 'cash-in',
      name: 'A Customer',
      phone: '',
      amountCentavos: 0,
      reference: '',
      transactionAt: '2026-10-01T16:22',
      allowHosted: false,
    }

    await expect(saveGcashService(base)).rejects.toThrow('amount greater than zero')
    await expect(saveGcashService({ ...base, amountCentavos: 100 })).rejects.toThrow('reference number is required')
    expect(await db.appRecords.count()).toBe(0)
  })

  it('fails closed without a verified user and store context', async () => {
    await expect(saveGcashService({
      user: null,
      kind: 'cash-in',
      name: 'Customer',
      phone: '',
      amountCentavos: 100,
      reference: 'ref',
      transactionAt: '2026-10-01T16:22',
      allowHosted: false,
    })).rejects.toThrow('verified active account and store')
    expect(await db.appRecords.count()).toBe(0)
  })
})
