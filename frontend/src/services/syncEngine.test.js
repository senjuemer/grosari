import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import { OUTBOX_STATUS } from '../database/outboxState'
import { createSyncEngine } from './syncEngine'
import { ensureRegisteredStoreDevice, repairAndRecoverOutboxOperations, syncService } from './sync'

const user = { id: 'user-a', storeId: 'store-a', storeRole: 'cashier' }
const scope = { userId: user.id, storeId: user.storeId, scopeKey: 'store-a:user-a' }

function event(overrides = {}) {
  return {
    id: 'event-1', eventId: 'event-1', operationId: 'event-1', clientSaleId: 'sale-1', saleId: 'sale-1',
    storeId: scope.storeId, userId: scope.userId, scopeKey: scope.scopeKey, deviceId: 'device-a',
    createdAt: '2026-01-01T00:00:00.000Z', payload: { id: 'sale-1', storeId: scope.storeId },
    payloadFingerprint: 'local', status: OUTBOX_STATUS.READY_FOR_SYNC, attempts: 0, ...overrides,
  }
}

beforeEach(async () => { await db.delete(); await db.open() })
afterEach(async () => { await db.delete() })

it('uploads once, durably stores the acknowledgement, and prevents duplicate submission', async () => {
  const uploadSale = vi.fn().mockResolvedValue({ status: 'accepted', operationId: 'event-1', serverSaleId: 'server-1', acknowledgedAt: '2026-01-01T00:01:00.000Z' })
  await db.pendingSync.add(event())
  const engine = createSyncEngine({ transport: { uploadSale }, clock: () => new Date('2026-01-01T00:00:01.000Z') })
  expect((await engine.sync(user)).synced).toBe(1)
  expect((await engine.sync(user)).synced).toBe(0)
  expect(uploadSale).toHaveBeenCalledTimes(1)
  expect(await db.pendingSync.get('event-1')).toMatchObject({ status: OUTBOX_STATUS.SYNCED, acknowledgement: { serverSaleId: 'server-1' } })
})

it('retains a retryable event after a lost response and marks stock conflicts for review', async () => {
  await db.pendingSync.bulkAdd([event(), event({ id: 'event-2', eventId: 'event-2', operationId: 'event-2', saleId: 'sale-2', clientSaleId: 'sale-2' })])
  const transport = { uploadSale: vi.fn()
    .mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'UNKNOWN_OUTCOME' }))
    .mockResolvedValueOnce({ status: 'conflict', code: 'STOCK_CONFLICT' }) }
  const engine = createSyncEngine({ transport, clock: () => new Date('2026-01-01T00:00:01.000Z') })
  const result = await engine.uploadPending(user)
  expect(result.map((item) => item.status)).toEqual([OUTBOX_STATUS.RETRY_PENDING, OUTBOX_STATUS.CONFLICT])
  expect((await db.pendingSync.get('event-1')).payload).toEqual({ id: 'sale-1', storeId: 'store-a' })
})

it('rejects cross-store downloads atomically and never relabels local data', async () => {
  const engine = createSyncEngine({ transport: { uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ products: [{ id: 'bad', storeId: 'store-b' }] }) } })
  await expect(engine.downloadStoreUpdates(user)).rejects.toMatchObject({ code: 'STORE_SCOPE_MISMATCH' })
  expect(await db.storeProducts.count()).toBe(0)
})

it('downloads authorized store projections and preserves actor identity', async () => {
  const engine = createSyncEngine({ transport: { uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ products: [{ id: 'p1', storeId: 'store-a', stockBase: 5, version: 2 }], transactions: [{ id: 's1', storeId: 'store-a', actorId: user.id, operationId: 'server-op-1' }] }) } })
  await expect(engine.downloadStoreUpdates(user)).resolves.toEqual({ products: 1, transactions: 1 })
  expect(await db.storeTransactions.get(['store-a', 's1'])).toMatchObject({ actorId: user.id })
})

it('keeps expired sessions recoverable and revoked devices in durable review', async () => {
  await db.pendingSync.bulkAdd([event(), event({ id: 'event-2', eventId: 'event-2', operationId: 'event-2', saleId: 'sale-2', clientSaleId: 'sale-2' })])
  const engine = createSyncEngine({
    transport: { uploadSale: vi.fn().mockRejectedValueOnce(Object.assign(new Error('expired'), { code: 'AUTH_REQUIRED' })).mockRejectedValueOnce(Object.assign(new Error('revoked'), { code: 'DEVICE_REVOKED' })) },
  })
  const result = await engine.uploadPending(user)
  expect(result.map((item) => item.status)).toEqual([OUTBOX_STATUS.RETRY_PENDING, OUTBOX_STATUS.FAILED_REVIEW])
})

it('runs an authorization callback before each upload and blocks denied actors', async () => {
  await db.pendingSync.add(event())
  const authorize = vi.fn().mockRejectedValue(Object.assign(new Error('cashier disabled'), { code: 'STORE_ACCESS_DENIED' }))
  const engine = createSyncEngine({ transport: { uploadSale: vi.fn() }, authorize })
  const [result] = await engine.uploadPending(user)
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ operation: 'upload' }))
  expect(result.status).toBe(OUTBOX_STATUS.FAILED_REVIEW)
})

it('auto-registers the store device, binds pending null-device sales, and synchronizes with Supabase', async () => {
  localStorage.clear()
  const ownerUser = { id: '11111111-1111-4111-8111-111111111111', storeId: '22222222-1111-4111-8111-111111111111', storeRole: 'owner' }
  const deviceUuid = '33333333-1111-4111-8111-111111111111'
  const variantUuid = '44444444-1111-4111-8111-111111111111'
  const unitUuid = '55555555-1111-4111-8111-111111111111'
  const opUuid = '66666666-1111-4111-8111-111111111111'
  const saleUuid = '77777777-1111-4111-8111-111111111111'
  const snapshotUuid = '88888888-1111-4111-8111-111111111111'

  await db.storeProducts.put({
    id: variantUuid,
    serverVariantId: variantUuid,
    storeId: ownerUser.storeId,
    name: 'Milo 24g',
    stockBase: 10,
    stockVersion: 0,
    units: [{ id: unitUuid, serverUnitId: unitUuid, serverVariantId: variantUuid, label: 'pc', factor: 1, priceCentavos: 1200 }],
  })
  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    saleId: saleUuid,
    clientSaleId: saleUuid,
    storeId: ownerUser.storeId,
    userId: ownerUser.id,
    scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
    deviceId: null,
    createdAt: '2026-11-23T00:00:00.000Z',
    status: OUTBOX_STATUS.READY_FOR_SYNC,
    attempts: 0,
    payload: {
      id: saleUuid,
      storeId: ownerUser.storeId,
      userId: ownerUser.id,
      createdAt: '2026-11-23T00:00:00.000Z',
      receiptNumber: 'R-LOCAL-1',
      paymentMethod: 'cash',
      subtotalCentavos: 1200,
      discountCentavos: 0,
      totalCentavos: 1200,
      amountReceivedCentavos: 2000,
      changeCentavos: 800,
      items: [{ key: '1', productId: variantUuid, unitId: unitUuid, name: 'Milo 24g', quantity: 1, conversionFactor: 1, unitPriceCentavos: 1200, subtotalCentavos: 1200 }],
    },
  })

  const mockClient = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-123', user: { id: ownerUser.id } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: ownerUser.id, email_confirmed_at: '2026-11-23T00:00:00Z' } }, error: null })),
    },
    rpc: vi.fn(async (name, args) => {
      if (name === 'register_store_device') return { data: deviceUuid, error: null }
      if (name === 'assert_store_device') return { data: { store_id: ownerUser.storeId, user_id: ownerUser.id, device_id: deviceUuid, role: 'owner', status: 'active' }, error: null }
      if (name === 'complete_sale') return { data: { status: 'applied', sale_id: saleUuid, receipt_number: `R-${saleUuid}`, total: '12.00' }, error: null }
      if (name === 'begin_store_sync_snapshot') return { data: snapshotUuid, error: null }
      if (name === 'read_store_sync_snapshot') {
        const rows = args.section === 'products'
          ? [{ id: variantUuid, storeId: ownerUser.storeId, name: 'Milo 24g', stockBase: 9, stockVersion: 1, units: [{ id: unitUuid, factor: 1, priceCentavos: 1200 }] }]
          : args.section === 'appliedOperationIds' ? [opUuid] : []
        return { data: { snapshotId: snapshotUuid, storeId: ownerUser.storeId, section: args.section, offset: 0, rows, nextOffset: null }, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    }),
  }

  const device = await ensureRegisteredStoreDevice({ user: ownerUser, client: mockClient, allowHosted: true })
  expect(device.deviceId).toBe(deviceUuid)
  expect((await db.pendingSync.get(opUuid)).deviceId).toBe(deviceUuid)

  const syncOutcome = await syncService.sync(ownerUser, { client: mockClient, allowHosted: true })
  expect(syncOutcome).toMatchObject({ state: 'synced', message: 'Online and synced', synced: 1, pending: 0 })
  expect((await db.pendingSync.get(opUuid)).status).toBe(OUTBOX_STATUS.SYNCED)
  expect((await db.storeProducts.get([ownerUser.storeId, variantUuid])).stockBase).toBe(9)
})

it('preserves local product images and emoji during snapshot reconciliation and recovers failed outbox events on manual sync', async () => {
  localStorage.clear()
  const cashierUser = { id: '99999999-1111-4111-8111-111111111111', storeId: '22222222-1111-4111-8111-111111111111', storeRole: 'cashier' }
  const deviceUuid = '33333333-1111-4111-8111-111111111111'
  const variantUuid = '14b1ccbd-7171-4781-a4a5-ecc161db7043'
  const catalogUuid = 'adde0e18-807e-48f8-9f3f-ccbfe9eb42c3'
  const unitUuid = '06e12463-f5a6-46e6-a993-faf98b39743d'
  const opUuid = '7b122c57-c1e4-41d5-b497-fe6653cfbb3d'
  const saleUuid = 'a3096dfd-e091-4c9f-a5f8-40dabcd0e32f'
  const snapshotUuid = '88888888-1111-4111-8111-111111111111'
  const sampleImage = 'data:image/jpeg;base64,kopiko'

  await db.storeProducts.put({
    id: variantUuid,
    serverVariantId: variantUuid,
    catalogProductId: catalogUuid,
    storeId: cashierUser.storeId,
    name: 'KOPIKO Blanca',
    image: sampleImage,
    emoji: '☕',
    stockBase: 10,
    stockVersion: 0,
    units: [{ id: unitUuid, serverUnitId: unitUuid, serverVariantId: variantUuid, label: 'Piece', factor: 1, priceCentavos: 1500 }],
  })
  // Simulate an event that was stuck in FAILED_REVIEW due to DEVICE_UNKNOWN before device registration completed
  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    saleId: saleUuid,
    clientSaleId: saleUuid,
    storeId: cashierUser.storeId,
    userId: cashierUser.id,
    scopeKey: `${cashierUser.storeId}:${cashierUser.id}`,
    deviceId: deviceUuid,
    createdAt: '2026-11-22T22:23:11.493Z',
    status: OUTBOX_STATUS.FAILED_REVIEW,
    lastErrorCode: 'DEVICE_UNKNOWN',
    attempts: 1,
    payload: {
      id: saleUuid,
      storeId: cashierUser.storeId,
      userId: cashierUser.id,
      createdAt: '2026-11-22T22:23:11.493Z',
      receiptNumber: 'R-LOCAL-KOPIKO',
      paymentMethod: 'cash',
      subtotalCentavos: 3000,
      discountCentavos: 0,
      totalCentavos: 3000,
      amountReceivedCentavos: 10000,
      changeCentavos: 7000,
      items: [{ key: '1', productId: variantUuid, unitId: unitUuid, name: 'KOPIKO Blanca', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1500, subtotalCentavos: 3000 }],
    },
  })

  const mockClient = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-cashier', user: { id: cashierUser.id } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: cashierUser.id, email_confirmed_at: '2026-11-23T00:00:00Z' } }, error: null })),
    },
    rpc: vi.fn(async (name, args) => {
      if (name === 'register_store_device') return { data: deviceUuid, error: null }
      if (name === 'assert_store_device') return { data: { store_id: cashierUser.storeId, user_id: cashierUser.id, device_id: deviceUuid, role: 'cashier', status: 'active' }, error: null }
      if (name === 'complete_sale') return { data: { status: 'applied', sale_id: saleUuid, receipt_number: `R-${saleUuid}`, total: '30.00' }, error: null }
      if (name === 'begin_store_sync_snapshot') return { data: snapshotUuid, error: null }
      if (name === 'read_store_sync_snapshot') {
        const rows = args.section === 'products'
          ? [{ id: variantUuid, catalogProductId: catalogUuid, storeId: cashierUser.storeId, name: 'KOPIKO Blanca', imagePath: null, stockBase: 8, stockVersion: 1, units: [{ id: unitUuid, factor: 1, priceCentavos: 1500 }] }]
          : args.section === 'transactions'
            ? [{ id: saleUuid, storeId: cashierUser.storeId, operationId: opUuid, actorId: cashierUser.id, createdAt: '2026-11-22T22:23:11.493Z', receiptNumber: `R-${saleUuid}`, paymentMethod: 'cash', subtotalCentavos: 3000, discountCentavos: 0, totalCentavos: 3000, amountReceivedCentavos: 10000, changeCentavos: 7000, items: [{ key: '9f2c', productId: variantUuid, unitId: unitUuid, name: 'KOPIKO Blanca', unitLabel: 'Piece', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1500, subtotalCentavos: 3000 }] }]
            : [opUuid]
        return { data: { snapshotId: snapshotUuid, storeId: cashierUser.storeId, section: args.section, offset: 0, rows, nextOffset: null }, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    }),
  }

  const outcome = await syncService.sync(cashierUser, { client: mockClient, allowHosted: true, manual: true })
  expect(outcome).toMatchObject({ state: 'synced', message: 'Online and synced', pending: 0 })
  const reconciledProduct = await db.storeProducts.get([cashierUser.storeId, variantUuid])
  expect(reconciledProduct.stockBase).toBe(8)
  expect(reconciledProduct.image).toBe(sampleImage)
  expect(reconciledProduct.emoji).toBe('☕')
})

it('auto-recovers queued sales stuck in FAILED_REVIEW with UNMAPPED_PRODUCT_UNIT and syncs them cleanly', async () => {
  localStorage.clear()
  const ownerUser = { id: '11111111-1111-4111-8111-111111111112', storeId: '22222222-1111-4111-8111-111111111112', storeRole: 'owner' }
  const deviceUuid = '33333333-1111-4111-8111-111111111112'
  const productId = '501'
  const opUuid = '47fd4c64-1111-4111-8111-111111111112'
  const saleUuid = '2f99bb2e-1111-4111-8111-111111111112'
  const snapshotUuid = '88888888-1111-4111-8111-111111111112'

  // Legacy/cached cloud product missing serverVariantId & unit.serverUnitId
  await db.storeProducts.put({
    id: productId,
    catalogProductId: 501,
    storeId: ownerUser.storeId,
    name: 'Century Tuna 155g',
    baseUnit: 'pc',
    stockBase: 15,
    stockVersion: 0,
    units: [{ id: productId, label: 'Can', factor: 1, priceCentavos: 3500 }],
  })

  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    clientSaleId: saleUuid,
    saleId: saleUuid,
    storeId: ownerUser.storeId,
    userId: ownerUser.id,
    scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
    deviceId: deviceUuid,
    createdAt: '2026-12-14T11:51:00.000Z',
    status: OUTBOX_STATUS.FAILED_REVIEW,
    attempts: 2,
    manualReviewRequired: true,
    lastErrorCode: 'UNMAPPED_PRODUCT_UNIT',
    lastErrorClass: 'permanent',
    payload: {
      id: saleUuid,
      storeId: ownerUser.storeId,
      userId: ownerUser.id,
      createdAt: '2026-12-14T11:51:00.000Z',
      receiptNumber: 'R-LOCAL-TUNA',
      paymentMethod: 'cash',
      subtotalCentavos: 3500,
      discountCentavos: 0,
      totalCentavos: 3500,
      amountReceivedCentavos: 5000,
      changeCentavos: 1500,
      items: [{ key: '1', productId, unit: '', unitId: productId, name: 'Century Tuna 155g', quantity: 1, conversionFactor: 1, unitPriceCentavos: 3500, subtotalCentavos: 3500 }],
    },
  })

  const recovered = await repairAndRecoverOutboxOperations(ownerUser)
  expect(recovered).toBe(1)

  const queuedAfterRepair = await db.pendingSync.get(opUuid)
  expect(queuedAfterRepair.status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)
  expect(queuedAfterRepair.manualReviewRequired).toBe(false)
  expect(queuedAfterRepair.attempts).toBe(0)
  expect(queuedAfterRepair.payload.items[0].unit).toBe('piece')

  const mockClient = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-owner', user: { id: ownerUser.id } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: ownerUser.id } }, error: null })),
    },
    rpc: vi.fn(async (name, args) => {
      if (name === 'register_store_device') return { data: deviceUuid, error: null }
      if (name === 'assert_store_device') return { data: { store_id: ownerUser.storeId, user_id: ownerUser.id, device_id: deviceUuid, role: 'owner', status: 'active' }, error: null }
      if (name === 'complete_sale') return { data: { status: 'applied', sale_id: '9001', receipt_number: `R-${saleUuid}`, total: '35.00' }, error: null }
      if (name === 'begin_store_sync_snapshot') return { data: snapshotUuid, error: null }
      if (name === 'read_store_sync_snapshot') {
        const rows = args.section === 'products'
          ? [{ id: productId, catalogProductId: 501, storeId: ownerUser.storeId, name: 'Century Tuna 155g', stockBase: 14, stockVersion: 0, units: [{ id: productId, serverUnitId: productId, serverVariantId: productId, label: 'Can', factor: 1, priceCentavos: 3500 }] }]
          : args.section === 'transactions'
            ? [{ id: '9001', storeId: ownerUser.storeId, operationId: opUuid, actorId: ownerUser.id, createdAt: '2026-12-14T11:51:00.000Z', receiptNumber: `R-${saleUuid}`, paymentMethod: 'cash', subtotalCentavos: 3500, discountCentavos: 0, totalCentavos: 3500, amountReceivedCentavos: 5000, changeCentavos: 1500, items: [{ key: '1', productId, unitId: productId, name: 'Century Tuna 155g', unitLabel: 'Can', quantity: 1, conversionFactor: 1, unitPriceCentavos: 3500, subtotalCentavos: 3500 }] }]
            : [opUuid]
        return { data: { snapshotId: snapshotUuid, storeId: ownerUser.storeId, section: args.section, offset: 0, rows, nextOffset: null }, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    }),
  }

  const outcome = await syncService.sync(ownerUser, { client: mockClient, allowHosted: true, manual: true })
  expect(outcome).toMatchObject({ state: 'synced', synced: 1, pending: 0 })
  expect((await db.pendingSync.get(opUuid)).status).toBe(OUTBOX_STATUS.SYNCED)
})

it('resolves temporary offline product UUIDs by barcode/name to server BIGINT ID and clears duplicate/idempotent retries', async () => {
  localStorage.clear()
  const ownerUser = { id: '11111111-1111-4111-8111-111111111113', storeId: '22222222-1111-4111-8111-111111111113', storeRole: 'owner' }
  const deviceUuid = '33333333-1111-4111-8111-111111111113'
  const tempProductUuid = '99999999-1111-4111-8111-111111111113'
  const tempUnitUuid = 'aaaaaaaa-1111-4111-8111-111111111113'
  const serverProductId = '502'
  const opUuid = 'bbbbbbbb-1111-4111-8111-111111111113'
  const saleUuid = 'cccccccc-1111-4111-8111-111111111113'
  const snapshotUuid = '88888888-1111-4111-8111-111111111113'

  // Server product hydrated cleanly under BIGINT '502' while offline sale still holds tempProductUuid + barcode
  await db.storeProducts.put({
    id: serverProductId,
    serverVariantId: serverProductId,
    catalogProductId: 502,
    storeId: ownerUser.storeId,
    name: 'Lucky Me Pancit Canton',
    barcode: '4807770270017',
    baseUnit: 'pack',
    stockBase: 20,
    stockVersion: 0,
    units: [{ id: serverProductId, serverUnitId: serverProductId, serverVariantId: serverProductId, label: 'Pack', factor: 1, priceCentavos: 1800 }],
  })

  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    clientSaleId: saleUuid,
    saleId: saleUuid,
    storeId: ownerUser.storeId,
    userId: ownerUser.id,
    scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
    deviceId: deviceUuid,
    createdAt: '2026-12-14T12:15:00.000Z',
    status: OUTBOX_STATUS.RETRY_PENDING,
    attempts: 2,
    lastErrorCode: 'SERVER_WAKING',
    payload: {
      id: saleUuid,
      storeId: ownerUser.storeId,
      userId: ownerUser.id,
      createdAt: '2026-12-14T12:15:00.000Z',
      receiptNumber: 'R-20261214-PANCIT',
      paymentMethod: 'cash',
      subtotalCentavos: 3600,
      discountCentavos: 0,
      totalCentavos: 3600,
      amountReceivedCentavos: 5000,
      changeCentavos: 1400,
      items: [{
        key: '1',
        productId: tempProductUuid,
        unitId: tempUnitUuid,
        name: 'Lucky Me Pancit Canton',
        barcode: '4807770270017',
        unit: 'pkgs',
        quantity: 2,
        conversionFactor: 1,
        unitPriceCentavos: 1800,
        subtotalCentavos: 3600,
      }],
    },
  })

  const recovered = await repairAndRecoverOutboxOperations(ownerUser)
  expect(recovered).toBe(1)

  const repaired = await db.pendingSync.get(opUuid)
  expect(repaired.payload.items[0].productId).toBe(serverProductId)
  expect(repaired.payload.items[0].unitId).toBe(serverProductId)
  expect(repaired.status).toBe(OUTBOX_STATUS.READY_FOR_SYNC)

  const completeSalePayloads = []
  const mockClient = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-owner', user: { id: ownerUser.id } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: ownerUser.id } }, error: null })),
    },
    rpc: vi.fn(async (name, args) => {
      if (name === 'register_store_device') return { data: deviceUuid, error: null }
      if (name === 'assert_store_device') return { data: { store_id: ownerUser.storeId, user_id: ownerUser.id, device_id: deviceUuid, role: 'owner', status: 'active' }, error: null }
      if (name === 'complete_sale') {
        completeSalePayloads.push(args.payload)
        return { data: { status: 'applied', sale_id: '9502', receipt_number: args.payload.receipt_number, total: '36.00' }, error: null }
      }
      if (name === 'begin_store_sync_snapshot') return { data: snapshotUuid, error: null }
      if (name === 'read_store_sync_snapshot') {
        const rows = args.section === 'products'
          ? [{ id: serverProductId, catalogProductId: 502, storeId: ownerUser.storeId, name: 'Lucky Me Pancit Canton', stockBase: 18, stockVersion: 0, units: [{ id: serverProductId, serverUnitId: serverProductId, serverVariantId: serverProductId, label: 'Pack', factor: 1, priceCentavos: 1800 }] }]
          : args.section === 'transactions'
            ? [{ id: '9502', storeId: ownerUser.storeId, operationId: opUuid, actorId: ownerUser.id, createdAt: '2026-12-14T12:15:00.000Z', receiptNumber: 'R-20261214-PANCIT', paymentMethod: 'cash', subtotalCentavos: 3600, discountCentavos: 0, totalCentavos: 3600, amountReceivedCentavos: 5000, changeCentavos: 1400, items: [{ key: '1', productId: serverProductId, unitId: serverProductId, name: 'Lucky Me Pancit Canton', unitLabel: 'Pack', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1800, subtotalCentavos: 3600 }] }]
            : [opUuid]
        return { data: { snapshotId: snapshotUuid, storeId: ownerUser.storeId, section: args.section, offset: 0, rows, nextOffset: null }, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    }),
  }

  const outcome = await syncService.sync(ownerUser, { client: mockClient, allowHosted: true, manual: true })
  expect(outcome).toMatchObject({ state: 'synced', synced: 1, pending: 0 })
  expect(completeSalePayloads[0].items[0].expected_variant_id).toBe(serverProductId)
  expect(completeSalePayloads[0].receipt_number).toBe('R-20261214-PANCIT')
  expect((await db.pendingSync.get(opUuid)).status).toBe(OUTBOX_STATUS.SYNCED)
})

it('accepts numeric BIGINT sale_id and recovers queued legacy sales stuck on INVALID_ACKNOWLEDGEMENT', async () => {
  localStorage.clear()
  const ownerUser = { id: '11111111-1111-4111-8111-111111111119', storeId: '22222222-1111-4111-8111-111111111119', storeRole: 'owner' }
  const deviceUuid = '33333333-1111-4111-8111-111111111119'
  const serverProductId = '702'
  const opUuid = '47fd4c64-1111-4111-8111-111111111119'
  const saleUuid = '2f99bb2e-1111-4111-8111-111111111119'
  const snapshotUuid = '88888888-1111-4111-8111-111111111119'

  await db.storeProducts.put({
    id: serverProductId,
    serverVariantId: serverProductId,
    catalogProductId: 702,
    storeId: ownerUser.storeId,
    name: 'Bear Brand 33g',
    baseUnit: 'sachet',
    stockBase: 20,
    stockVersion: 0,
    units: [{ id: serverProductId, serverUnitId: serverProductId, serverVariantId: serverProductId, label: 'Sachet', factor: 1, priceCentavos: 1200 }],
  })

  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    clientSaleId: saleUuid,
    saleId: saleUuid,
    storeId: ownerUser.storeId,
    userId: ownerUser.id,
    scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
    deviceId: deviceUuid,
    createdAt: '2026-12-14T11:51:50.000Z',
    status: OUTBOX_STATUS.FAILED_REVIEW,
    attempts: 2,
    manualReviewRequired: true,
    lastErrorCode: 'INVALID_ACKNOWLEDGEMENT',
    lastErrorClass: 'permanent',
    payload: {
      id: saleUuid,
      storeId: ownerUser.storeId,
      userId: ownerUser.id,
      createdAt: '2026-12-14T11:51:50.000Z',
      paymentMethod: 'Cash',
      subtotalCentavos: 2400,
      discountCentavos: 0,
      totalCentavos: 2400,
      amountReceivedCentavos: 5000,
      changeCentavos: 2600,
      items: [{
        key: '1',
        productId: serverProductId,
        unitId: serverProductId,
        name: 'Bear Brand 33g',
        unit: 'sachet',
        quantity: 2,
        conversionFactor: 1,
        unitPriceCentavos: 1200,
        subtotalCentavos: 2400,
      }],
    },
  })

  const recovered = await repairAndRecoverOutboxOperations(ownerUser)
  expect(recovered).toBe(1)

  const mockClient = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-owner', user: { id: ownerUser.id } } }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: { id: ownerUser.id } }, error: null })),
    },
    rpc: vi.fn(async (name, args) => {
      if (name === 'register_store_device') return { data: deviceUuid, error: null }
      if (name === 'assert_store_device') return { data: { store_id: ownerUser.storeId, user_id: ownerUser.id, device_id: deviceUuid, role: 'owner', status: 'active' }, error: null }
      if (name === 'complete_sale') {
        return {
          data: {
            status: 'applied',
            sale_id: 9503,
            receipt_number: args.payload.receipt_number,
            total: '24.00',
            deduplicated: true,
          },
          error: null,
        }
      }
      if (name === 'begin_store_sync_snapshot') return { data: snapshotUuid, error: null }
      if (name === 'read_store_sync_snapshot') {
        const rows = args.section === 'products'
          ? [{ id: serverProductId, catalogProductId: 702, storeId: ownerUser.storeId, name: 'Bear Brand 33g', stockBase: 18, stockVersion: 0, units: [{ id: serverProductId, serverUnitId: serverProductId, serverVariantId: serverProductId, label: 'Sachet', factor: 1, priceCentavos: 1200 }] }]
          : args.section === 'transactions'
            ? [{ id: '9503', storeId: ownerUser.storeId, operationId: opUuid, actorId: ownerUser.id, createdAt: '2026-12-14T11:51:50.000Z', receiptNumber: args.payload?.receipt_number || 'R-20261214-LEGACY', paymentMethod: 'cash', subtotalCentavos: 2400, discountCentavos: 0, totalCentavos: 2400, amountReceivedCentavos: 5000, changeCentavos: 2600, items: [{ key: '1', productId: serverProductId, unitId: serverProductId, name: 'Bear Brand 33g', unitLabel: 'Sachet', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1200, subtotalCentavos: 2400 }] }]
            : [opUuid]
        return { data: { snapshotId: snapshotUuid, storeId: ownerUser.storeId, section: args.section, offset: 0, rows, nextOffset: null }, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    }),
  }

  const outcome = await syncService.sync(ownerUser, { client: mockClient, allowHosted: true, manual: true })
  expect(outcome).toMatchObject({ state: 'synced', synced: 1, pending: 0 })
  expect(outcome.errorCode).toBeUndefined()
  expect((await db.pendingSync.get(opUuid)).status).toBe(OUTBOX_STATUS.SYNCED)
})

it('reconciles SALE_IDENTITY_CONFLICT cleanly when the sale is already hydrated from cloud without duplicating', async () => {
  localStorage.clear()
  const ownerUser = { id: '11111111-1111-4111-8111-111111111120', storeId: '22222222-1111-4111-8111-111111111120', storeRole: 'owner' }
  const opUuid = '47fd4c64-1111-4111-8111-111111111120'
  const localSaleUuid = '2f99bb2e-1111-4111-8111-111111111120'

  await db.storeTransactions.put({
    id: '9555',
    serverSaleId: '9555',
    storeId: ownerUser.storeId,
    actorId: ownerUser.id,
    receiptNumber: 'R-20261214-CONFLICT',
    totalCentavos: 7500,
    createdAt: '2026-12-14T11:51:50.000Z',
    syncStatus: OUTBOX_STATUS.SYNCED,
    items: [],
  })
  await db.storeTransactions.put({
    id: localSaleUuid,
    storeId: ownerUser.storeId,
    actorId: ownerUser.id,
    receiptNumber: 'R-20261214-CONFLICT',
    totalCentavos: 7500,
    createdAt: '2026-12-14T11:51:50.000Z',
    syncStatus: OUTBOX_STATUS.CONFLICT,
    items: [],
  })
  await db.pendingSync.put({
    id: opUuid,
    eventId: opUuid,
    operationId: opUuid,
    clientSaleId: localSaleUuid,
    saleId: localSaleUuid,
    storeId: ownerUser.storeId,
    userId: ownerUser.id,
    scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
    createdAt: '2026-12-14T11:51:50.000Z',
    status: OUTBOX_STATUS.CONFLICT,
    attempts: 2,
    manualReviewRequired: true,
    lastErrorCode: 'SALE_IDENTITY_CONFLICT',
    lastErrorClass: 'conflict',
    payload: {
      id: localSaleUuid,
      storeId: ownerUser.storeId,
      userId: ownerUser.id,
      createdAt: '2026-12-14T11:51:50.000Z',
      receiptNumber: 'R-20261214-CONFLICT',
      paymentMethod: 'cash',
      subtotalCentavos: 7500,
      discountCentavos: 0,
      totalCentavos: 7500,
      amountReceivedCentavos: 10000,
      changeCentavos: 2500,
      items: [],
    },
  })

  const recovered = await repairAndRecoverOutboxOperations(ownerUser)
  expect(recovered).toBe(1)
  expect((await db.pendingSync.get(opUuid)).status).toBe(OUTBOX_STATUS.SYNCED)
  expect(await db.storeTransactions.get([ownerUser.storeId, localSaleUuid])).toBeUndefined()
  expect(await db.storeTransactions.get([ownerUser.storeId, '9555'])).toBeTruthy()
})
