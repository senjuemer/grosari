import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, getScopedRecords, loadCart, saveCart } from '../database/localDb'
import { getLocalScope } from '../database/localScope'
import { OUTBOX_STATUS, transitionOutboxState } from '../database/outboxState'
import { scheduleScopedOutboxRetry, updateOutboxState } from '../database/outbox'
import { syncService } from './sync'
import { finalizeSale, getLocalStockShortages } from './sales'

const user = { id: 'user-a', storeId: 'store-a', storeRole: 'owner', email: 'owner@example.test' }
const otherUser = { id: 'user-b', storeId: 'store-a', storeRole: 'cashier', email: 'cashier@example.test' }
let attemptNumber = 0

function createAttempt() {
  attemptNumber += 1
  const suffix = String(attemptNumber).padStart(4, '0')
  return {
    clientSaleId: `sale-${suffix}`,
    eventId: `event-${suffix}`,
    createdAt: `2026-04-01T10:00:${suffix.slice(-2)}.000Z`,
    receiptNumber: `R-${suffix}`,
  }
}

function product(overrides = {}) {
  return {
    id: 'milo',
    name: 'Milo',
    stockBase: 96,
    baseUnit: 'piece',
    units: [
      { id: 'piece', label: 'piece', factor: 1, priceCentavos: 1000, allowFraction: false },
      { id: 'tie', label: 'tie of 12', factor: 12, priceCentavos: 10000, allowFraction: true },
      { id: 'quarter', label: 'quarter-piece', factor: 0.25, priceCentavos: 250, allowFraction: true },
    ],
    ...overrides,
  }
}

function cart(items) {
  return { discount: { type: 'fixed', value: 0 }, items }
}

function line(unitId, quantity, conversionFactor, unitPriceCentavos = 1000) {
  return {
    key: `milo:${unitId}:${quantity}`,
    productId: 'milo',
    name: 'Milo',
    quantity,
    unitId,
    unitLabel: unitId,
    unitPriceCentavos,
    conversionFactor,
  }
}

async function addProduct(userContext = user, details = product()) {
  await db.products.add({ ...details, ...getLocalScope(userContext) })
}

async function makeSale({ items = [line('piece', 1, 1)], payment = { method: 'cash', amountReceivedCentavos: 50000 }, userContext = user, attempt = createAttempt() } = {}) {
  const products = await getScopedRecords('products', userContext)
  return finalizeSale({
    cart: cart(items),
    products,
    payment,
    user: userContext,
    cashier: { name: 'Test Cashier' },
    store: { name: 'Test Store' },
    attempt,
  })
}

describe('local-only cash sale and outbox', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
    await addProduct()
    attemptNumber = 0
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await db.delete()
  })

  it('saves an offline cash sale, stock change, and durable outbox event', async () => {
    const sale = await makeSale()
    const event = await db.pendingSync.get(sale.eventId)

    expect(sale).toMatchObject({
      paymentMethod: 'cash',
      amountReceivedCentavos: 50000,
      changeCentavos: 49000,
      storeId: user.storeId,
      userId: user.id,
      syncStatus: 'LOCAL_PENDING',
    })
    expect(event).toMatchObject({
      clientSaleId: sale.id,
      status: OUTBOX_STATUS.READY_FOR_SYNC,
      storeId: user.storeId,
      userId: user.id,
      schemaVersion: 2,
      operationId: sale.eventId,
      saleId: sale.id,
      deviceId: null,
      payload: { totalCentavos: 1000 },
      attempts: 0,
    })
    expect((await db.products.get('milo')).stockBase).toBe(95)
    expect(await db.transactions.count()).toBe(1)
  })

  it.each([undefined, NaN, Infinity, -1, 1000.5, '1000'])('rejects invalid tender %s without changing stock or saving records', async amountReceivedCentavos => {
    await expect(makeSale({ payment: { method: 'cash', amountReceivedCentavos } })).rejects.toThrow(/amount|tender/i)
    expect(await db.transactions.count()).toBe(0)
    expect(await db.pendingSync.count()).toBe(0)
    expect((await db.products.get('milo')).stockBase).toBe(96)
  })

  it('blocks offline sales that would create negative local stock', async () => {
    await db.products.update('milo', { stockBase: 3 })
    const attempt = createAttempt()

    await expect(makeSale({ items: [line('tie', 1, 12)], attempt }))
      .rejects.toMatchObject({ name: 'InsufficientLocalStockError' })
    expect(await db.transactions.count()).toBe(0)
    expect(await db.pendingSync.count()).toBe(0)
    expect((await db.products.get('milo')).stockBase).toBe(3)

    await expect(makeSale({ items: [line('tie', 1, 12)], attempt })).rejects
      .toMatchObject({ name: 'InsufficientLocalStockError', shortages: [{ requestedMilli: 12000, availableMilli: 3000 }] })
    expect(await db.transactions.count()).toBe(0)
    expect(await db.pendingSync.count()).toBe(0)
    expect((await db.products.get('milo')).stockBase).toBe(3)
  })

  it('aggregates repeated variant requirements across mixed selling units', async () => {
    await db.products.update('milo', { stockBase: 7 })
    const cartItems = [line('piece', 2, 1), line('tie', 0.5, 12)]
    expect(getLocalStockShortages({ cart: cart(cartItems), products: await getScopedRecords('products', user) }))
      .toMatchObject([{ requestedMilli: 8000, availableMilli: 7000, shortfallMilli: 1000 }])
    await expect(makeSale({ items: cartItems })).rejects.toMatchObject({ name: 'InsufficientLocalStockError' })
  })

  it('supports fractional base-unit conversions without floating-point drift', async () => {
    const sale = await makeSale({ items: [line('quarter', 0.5, 0.25, 250)] })
    expect(sale.items[0]).toMatchObject({ quantity: 0.5, conversionFactor: 0.25, baseQuantity: 0.125 })
    expect((await db.products.get('milo')).stockBase).toBe(95.875)
  })

  it('rejects unknown, changed, non-positive, and unrepresentable unit conversions', async () => {
    await expect(makeSale({ items: [line('unknown', 1, 1)] })).rejects.toThrow('unknown unit')
    await expect(makeSale({ items: [line('tie', 1, 10)] })).rejects.toThrow('conversion for Milo has changed')
    await expect(makeSale({ items: [line('piece', 0, 1)] })).rejects.toThrow('invalid quantity')
    await expect(makeSale({ items: [line('quarter', 0.333, 0.25)] })).rejects.toThrow('exceeds local stock precision')
    expect(await db.transactions.count()).toBe(0)
  })

  it('rejects non-cash offline payment methods without saving a sale', async () => {
    await expect(makeSale({ payment: { method: 'gcash', amountReceivedCentavos: 1000, confirmed: true } }))
      .rejects.toThrow('Only cash sales')
    expect(await db.transactions.count()).toBe(0)
    expect((await db.products.get('milo')).stockBase).toBe(96)
  })

  it('completes reference-verified GCash sales atomically and blocks duplicate GCash references offline', async () => {
    const first = await makeSale({
      payment: {
        method: 'gcash',
        confirmed: true,
        reference: '9012 3456 78901',
        senderName: 'MA*** A.',
        receiptAt: '2026-12-13T10:18:00.000Z',
        amountReceivedCentavos: 1000,
      },
    })
    expect(first).toMatchObject({
      paymentMethod: 'gcash',
      gcashReference: '9012345678901',
      gcashNormalizedReference: '9012345678901',
      gcashSenderName: 'MA*** A.',
      externalPaymentStatus: 'verified',
      changeCentavos: 0,
    })

    // Second sale with different attemptId but same normalized GCash reference is blocked offline
    await expect(
      makeSale({
        payment: {
          method: 'gcash',
          confirmed: true,
          reference: '9012345678901',
          senderName: 'MA*** A.',
          amountReceivedCentavos: 1000,
        },
      }),
    ).rejects.toThrow(/already been recorded/i)
    expect(await db.transactions.count()).toBe(1)
    expect((await db.products.get('milo')).stockBase).toBe(95)
  })

  it('prevents duplicate submission and duplicate stock deductions using stable IDs', async () => {
    const attempt = createAttempt()
    const first = await makeSale({ attempt })
    const retry = await makeSale({ attempt })
    expect(retry.id).toBe(first.id)
    expect((await db.products.get('milo')).stockBase).toBe(95)
    expect(await db.transactions.count()).toBe(1)
    expect(await db.pendingSync.count()).toBe(1)
    await expect(makeSale({ attempt, items: [line('piece', 2, 1)] })).rejects.toThrow('already used for a different sale')
  })

  it('rolls back stock and the sale if the outbox write fails', async () => {
    vi.spyOn(db.pendingSync, 'add').mockRejectedValue(new Error('simulated local outbox write failure'))
    await expect(makeSale()).rejects.toThrow('simulated local outbox write failure')
    expect((await db.products.get('milo')).stockBase).toBe(96)
    expect(await db.transactions.count()).toBe(0)
    expect(await db.pendingSync.count()).toBe(0)
  })

  it('preserves the sale, stock, and outbox across a database close and reopen', async () => {
    const sale = await makeSale()
    await db.close()
    await db.open()
    expect(await db.transactions.get(sale.id)).toMatchObject({ id: sale.id, totalCentavos: 1000 })
    expect(await db.pendingSync.get(sale.eventId)).toMatchObject({ status: OUTBOX_STATUS.READY_FOR_SYNC })
    expect((await db.products.get('milo')).stockBase).toBe(95)
  })

  it('isolates scoped sales and carts while preserving the original user queue after sign-out', async () => {
    const sale = await makeSale()
    await saveCart(cart([line('piece', 2, 1)]), user)

    expect(await getScopedRecords('transactions', otherUser)).toEqual([])
    expect(await getScopedRecords('pendingSync', otherUser)).toEqual([])
    expect(await loadCart(otherUser)).toMatchObject({ items: [] })

    await db.close()
    await db.open()
    expect(await getScopedRecords('pendingSync', otherUser)).toEqual([])
    expect(await getScopedRecords('pendingSync', user)).toMatchObject([{ id: sale.eventId }])
    expect((await db.pendingSync.get(sale.eventId)).status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)
  })

  it('fails closed when authenticated store or user context is missing', async () => {
    expect(() => getLocalScope(null)).toThrow('verified active account and store')
    await expect(makeSale({ userContext: null })).rejects.toThrow('verified active account and store')
    expect(await db.transactions.count()).toBe(0)
  })

  it('supports local retry-state transitions without making network calls', async () => {
    const sale = await makeSale()
    const retry = await updateOutboxState({ user, eventId: sale.eventId, nextStatus: OUTBOX_STATUS.RETRY_PENDING, errorCode: 'LOCAL_RETRY' })
    expect(retry).toMatchObject({ status: OUTBOX_STATUS.RETRY_PENDING, lastErrorCode: 'LOCAL_RETRY' })
    const ready = await updateOutboxState({ user, eventId: sale.eventId, nextStatus: OUTBOX_STATUS.READY_FOR_SYNC })
    expect(ready.status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await syncService.sync(user)).toMatchObject({ synced: 0, transportEnabled: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await db.pendingSync.get(sale.eventId)).status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)
  })

  it('persists bounded retry scheduling within the active account scope', async () => {
    const sale = await makeSale()
    const retry = await scheduleScopedOutboxRetry({
      user,
      eventId: sale.eventId,
      errorCode: 'TIMEOUT',
      errorClass: 'unknown_outcome',
      now: new Date('2026-04-01T10:00:00.000Z'),
      policy: { baseDelayMs: 1000, maxDelayMs: 5000, maxAttempts: 2 },
    })
    expect(retry).toMatchObject({
      status: OUTBOX_STATUS.RETRY_PENDING,
      attempts: 1,
      nextRetryAt: '2026-04-01T10:00:01.000Z',
      operationId: sale.eventId,
    })
    expect((await db.pendingSync.get(sale.eventId)).payload).toEqual(retry.payload)
    expect(await getScopedRecords('pendingSync', otherUser)).toEqual([])
  })

  it('keeps transport disabled and prevents any local event from being marked synced', async () => {
    const sale = await makeSale()
    const event = await db.pendingSync.get(sale.eventId)
    const syncing = transitionOutboxState(event, OUTBOX_STATUS.SYNCING)
    expect(() => transitionOutboxState(syncing, OUTBOX_STATUS.SYNCED)).toThrow('verified server acknowledgement')
    await expect(updateOutboxState({
      user,
      eventId: sale.eventId,
      nextStatus: OUTBOX_STATUS.SYNCED,
      acknowledgement: { status: 'applied', eventId: sale.eventId, serverSaleId: 'fake', acknowledgedAt: new Date().toISOString() },
    })).rejects.toThrow('Cloud transport is disabled')
    expect((await db.pendingSync.get(sale.eventId)).status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)
  })
})
