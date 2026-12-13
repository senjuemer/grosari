import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db, getScopedRecord, getStoreCatalog, getStoreSales, putStoreCatalogRecord } from '../database/localDb'
import { createSyncEngine } from './syncEngine'

const owner = { id: 'o', storeId: 's', storeRole: 'owner' }
const cashier = { id: 'c', storeId: 's', storeRole: 'cashier' }
const now = new Date('2026-11-12T12:00:00Z')
const ack = { status: 'accepted', operationId: 'e', serverSaleId: 'server-sale', acknowledgedAt: now.toISOString() }
const pending = (extra = {}) => ({ id: 'e', eventId: 'e', operationId: 'e', saleId: 'local-sale', clientSaleId: 'local-sale', storeId: 's', userId: 'c', scopeKey: 's:c', deviceId: 'd', createdAt: now.toISOString(), status: 'READY_FOR_SYNC', attempts: 0, payload: { id: 'local-sale', storeId: 's', userId: 'c', items: [{ productId: 'p', quantity: 1, conversionFactor: 1 }] }, ...extra })
const engine = (transport) => createSyncEngine({ transport, clock: () => now })
beforeEach(async () => { await db.delete(); await db.open() })
afterEach(async () => { await db.delete() })

it('does not ship an unrestricted public backup export', () => {
  const html = readFileSync(new URL('../../public/local-backup.html', import.meta.url), 'utf8')
  expect(html).not.toMatch(/indexedDB\.open|getAll\(|localStorage\.getItem|createObjectURL/)
})

it('enforces cashier field and sale permissions at cache reads', async () => {
  await db.storeProducts.put({ id: 'p', storeId: 's', costCentavos: 123, purchase_cost: 1.23, name: 'Rice', stockBase: 4, units: [] })
  await db.storeTransactions.bulkPut([{ id: 'own', storeId: 's', actorId: 'c', totalCentavos: 100 }, { id: 'other', storeId: 's', actorId: 'o', totalCentavos: 200 }])
  expect((await getStoreCatalog(cashier))[0]).not.toHaveProperty('costCentavos')
  expect((await getStoreCatalog(cashier))[0]).not.toHaveProperty('purchase_cost')
  expect((await getStoreSales(cashier)).map(x => x.id)).toEqual(['own'])
  expect(await getStoreSales(owner)).toHaveLength(2)
})

it('recovers an abandoned SYNCING operation after restart using identical evidence', async () => {
  const original = pending({ status: 'SYNCING', lastAttemptAt: '2026-11-11T12:00:00Z' })
  await db.pendingSync.add(original)
  db.close(); await db.open()
  const uploadSale = vi.fn().mockResolvedValue(ack)
  await engine({ uploadSale }).uploadPending(cashier)
  expect(uploadSale).toHaveBeenCalledTimes(1)
  expect(uploadSale.mock.calls[0][0].event).toMatchObject({ operationId: original.operationId, payload: original.payload })
  expect((await db.pendingSync.get('e')).status).toBe('SYNCED')
})

it('atomically leases an event across two independent workers', async () => {
  await db.pendingSync.add(pending())
  const uploadSale = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 20)); return ack })
  await Promise.all([engine({ uploadSale }).uploadPending(cashier), engine({ uploadSale }).uploadPending(cashier)])
  expect(uploadSale).toHaveBeenCalledTimes(1)
})

it('rebases pending stock deductions and rejects older authoritative snapshots', async () => {
  await db.pendingSync.add(pending())
  await db.storeProducts.put({ id: 'p', storeId: 's', stockBase: 4, stockVersion: 3, authoritativeStockBase: 5 })
  const transport = { uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ products: [{ id: 'p', storeId: 's', stockBase: 5, stockVersion: 4 }] }) }
  await engine(transport).downloadStoreUpdates(owner)
  expect((await db.storeProducts.get(['s', 'p'])).stockBase).toBe(4)
  transport.downloadStoreUpdates.mockResolvedValue({ products: [{ id: 'p', storeId: 's', stockBase: 50, stockVersion: 2 }] })
  await expect(engine(transport).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
})

it('maps server identity to the existing local sale without double counting', async () => {
  await db.pendingSync.add(pending())
  await db.storeTransactions.put({ id: 'local-sale', storeId: 's', actorId: 'c', eventId: 'e', totalCentavos: 100, items: [] })
  await engine({ uploadSale: vi.fn().mockResolvedValue(ack) }).uploadPending(cashier)
  await engine({ uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ transactions: [{ id: 'server-sale', storeId: 's', actorId: 'c', operationId: 'e', totalCentavos: 100, items: [] }] }) }).downloadStoreUpdates(owner)
  const sales = await getStoreSales(owner)
  expect(sales).toHaveLength(1)
  expect(sales[0]).toMatchObject({ id: 'local-sale', serverSaleId: 'server-sale', totalCentavos: 100 })
})

it('resolves a lost response through reconciliation with the original operation ID', async () => {
  await db.pendingSync.add(pending())
  let instant = now
  const transport = { uploadSale: vi.fn().mockRejectedValue(Object.assign(new Error('response lost'), { code: 'UNKNOWN_OUTCOME' })), reconcileOperation: vi.fn().mockResolvedValue(ack) }
  const worker = createSyncEngine({ transport, clock: () => instant })
  await worker.uploadPending(cashier)
  const failed = await db.pendingSync.get('e')
  instant = new Date(failed.nextRetryAt)
  db.close(); await db.open()
  await worker.uploadPending(cashier)
  expect(transport.uploadSale).toHaveBeenCalledTimes(1)
  expect(transport.reconcileOperation.mock.calls[0][0].event.operationId).toBe('e')
  expect((await db.pendingSync.get('e')).payload).toEqual(pending().payload)
  expect((await db.pendingSync.get('e')).status).toBe('SYNCED')
})

it('does not claim a live lease and fences the response of an expired worker', async () => {
  await db.pendingSync.add(pending())
  let release, start
  const entered = new Promise(resolve => { start = resolve })
  const wait = new Promise(resolve => { release = resolve })
  let instant = now
  const slow = createSyncEngine({ clock: () => instant, leaseMs: 1000, transport: { uploadSale: async () => { start(); await wait; return { ...ack, serverSaleId: 'stale-server-id' } } } })
  const first = slow.uploadPending(cashier)
  await entered
  const uploadSale = vi.fn().mockResolvedValue(ack)
  const second = createSyncEngine({ clock: () => instant, leaseMs: 1000, transport: { uploadSale } })
  expect(await second.uploadPending(cashier)).toEqual([])
  instant = new Date(now.getTime() + 1001)
  await second.uploadPending(cashier)
  release(); await first
  expect((await db.pendingSync.get('e')).acknowledgement.serverSaleId).toBe('server-sale')
  expect(uploadSale).toHaveBeenCalledTimes(1)
})

it('keeps another user/store queue untouched across uploads', async () => {
  await db.pendingSync.bulkAdd([pending(), pending({ id: 'other', eventId: 'other', operationId: 'other', userId: 'o', scopeKey: 's:o' }), pending({ id: 'foreign', eventId: 'foreign', operationId: 'foreign', storeId: 'other-store', scopeKey: 'other-store:c' })])
  await engine({ uploadSale: vi.fn().mockResolvedValue(ack) }).uploadPending(cashier)
  expect((await db.pendingSync.get('other')).status).toBe('READY_FOR_SYNC')
  expect((await db.pendingSync.get('foreign')).storeId).toBe('other-store')
  expect((await db.pendingSync.get('foreign')).status).toBe('READY_FOR_SYNC')
})

it('sanitizes cashier downloads, rejects another actor, and protects owner reports', async () => {
  await engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ products: [{ id: 'p', storeId: 's', stockBase: 4, stockVersion: 1, costCentavos: 555, units: [{ id: 'base', cost: 555, priceCentavos: 100 }] }] }) }).downloadStoreUpdates(cashier)
  const product = await db.storeProducts.get(['s', 'p'])
  expect(product).not.toHaveProperty('costCentavos')
  expect(product.units[0]).not.toHaveProperty('cost')
  await expect(getStoreSales(cashier, { ownerOnly: true })).rejects.toThrow('Owner permission')
  await expect(putStoreCatalogRecord({ id: 'p', stockBase: 999 }, cashier)).rejects.toThrow('Owner permission')
  await expect(engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ transactions: [{ id: 'other-sale', storeId: 's', actorId: 'o', operationId: 'other' }] }) }).downloadStoreUpdates(cashier)).rejects.toMatchObject({ code: 'SALE_ACCESS_DENIED' })
  await db.products.put({ id: 'legacy', storeId: 's', userId: 'c', scopeKey: 's:c', costCentavos: 999 })
  expect(await getScopedRecord('products', 'legacy', cashier)).not.toHaveProperty('costCentavos')
})

it('keeps tombstones to hide legacy products and rejects stale resurrection', async () => {
  await db.products.put({ id: 'p', storeId: 's', userId: 'o', scopeKey: 's:o', stockBase: 5 })
  const transport = { uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ products: [{ id: 'p', storeId: 's', stockVersion: 2, deleted: true }] }) }
  await engine(transport).downloadStoreUpdates(owner)
  expect(await getStoreCatalog(owner)).toEqual([])
  transport.downloadStoreUpdates.mockResolvedValue({ products: [{ id: 'p', storeId: 's', stockVersion: 1, stockBase: 5 }] })
  await expect(engine(transport).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'STALE_SNAPSHOT' })
  expect((await db.storeProducts.get(['s', 'p'])).deleted).toBe(true)
  expect(await db.products.get('p')).toBeDefined()
})

it('preserves all pending evidence when authoritative stock is insufficient', async () => {
  await db.pendingSync.add(pending())
  await engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ products: [{ id: 'p', storeId: 's', stockVersion: 2, stockBase: 0 }] }) }).downloadStoreUpdates(owner)
  expect(await db.storeProducts.get(['s', 'p'])).toMatchObject({ stockBase: 0, stockConflict: true, pendingDeductionMilli: 1000 })
  expect((await db.pendingSync.get('e')).payload).toEqual(pending().payload)
})

it('uses explicit snapshot inclusion proof without deleting an uncertain outbox event', async () => {
  await db.pendingSync.add(pending())
  await engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ appliedOperationIds: ['e'], products: [{ id: 'p', storeId: 's', stockVersion: 2, stockBase: 4 }] }) }).downloadStoreUpdates(owner)
  expect((await db.storeProducts.get(['s', 'p'])).stockBase).toBe(4)
  expect((await db.pendingSync.get('e')).status).toBe('READY_FOR_SYNC')
})

it('rejects invalid versions and rolls back an entire mixed-store snapshot', async () => {
  await expect(engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ products: [{ id: 'p', storeId: 's', stockVersion: -1, stockBase: 4 }] }) }).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'INVALID_STOCK_VERSION' })
  await expect(engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ products: [{ id: 'p', storeId: 's', stockVersion: 1, stockBase: 4 }, { id: 'q', storeId: 'wrong', stockVersion: 1, stockBase: 4 }] }) }).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'STORE_SCOPE_MISMATCH' })
  expect(await db.storeProducts.count()).toBe(0)
})

it('rejects changes to an existing sale instead of rewriting its financial evidence', async () => {
  await db.storeTransactions.put({ id: 'server-sale', serverSaleId: 'server-sale', storeId: 's', actorId: 'c', operationId: 'e', totalCentavos: 100, items: [] })
  await expect(engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ transactions: [{ id: 'server-sale', storeId: 's', actorId: 'c', operationId: 'e', totalCentavos: 200, items: [] }] }) }).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'SALE_EVIDENCE_CONFLICT' })
  expect((await db.storeTransactions.get(['s', 'server-sale'])).totalCentavos).toBe(100)
})

it('reconciles Cashier sales when server items have UI properties stripped by visibleSale without false conflict', async () => {
  await db.storeTransactions.put({
    id: 'local-sale',
    serverSaleId: 'server-sale',
    storeId: 's',
    actorId: 'c',
    operationId: 'e',
    totalCentavos: 3000,
    items: [{ key: 'k1', productId: 'p1', unitId: 'u1', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1500, subtotalCentavos: 3000, allowFraction: false, quantityStep: 1, baseQuantity: 2 }],
  })
  const response = {
    transactions: [{
      id: 'server-sale',
      storeId: 's',
      actorId: 'c',
      operationId: 'e',
      totalCentavos: 3000,
      items: [{ key: 'k1', productId: 'p1', unitId: 'u1', quantity: 2, conversionFactor: 1, unitPriceCentavos: 1500, subtotalCentavos: 3000 }],
    }],
  }
  await engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => response }).downloadStoreUpdates(cashier)
  expect((await db.storeTransactions.get(['s', 'local-sale'])).syncStatus).toBe('SYNCED')
})

it('replays the original operation only after reconciliation proves it absent', async () => {
  await db.pendingSync.add(pending({ status: 'SYNCING', lastAttemptAt: '2026-11-11T00:00:00Z' }))
  const calls = []
  await engine({ reconcileOperation: async args => { calls.push(['reconcile', args.event.operationId]); return { status: 'not_found' } }, uploadSale: async args => { calls.push(['upload', args.event.operationId]); return ack } }).uploadPending(cashier)
  expect(calls).toEqual([['reconcile', 'e'], ['upload', 'e']])
  expect((await db.pendingSync.get('e')).payload).toEqual(pending().payload)
})

it('does not resubmit when reconciliation still reports an unknown outcome', async () => {
  await db.pendingSync.add(pending({ status: 'SYNCING', lastAttemptAt: '2026-11-11T00:00:00Z' }))
  const uploadSale = vi.fn()
  await engine({ reconcileOperation: async () => ({ status: 'unknown' }), uploadSale }).uploadPending(cashier)
  expect(uploadSale).not.toHaveBeenCalled()
  expect((await db.pendingSync.get('e')).status).toBe('RETRY_PENDING')
})

it('persists a missing device as review-required without sending an upload', async () => {
  await db.pendingSync.add(pending({ deviceId: null }))
  const uploadSale = vi.fn()
  await engine({ uploadSale }).uploadPending(cashier)
  expect(uploadSale).not.toHaveBeenCalled()
  expect(await db.pendingSync.get('e')).toMatchObject({ status: 'FAILED_REVIEW', lastErrorCode: 'DEVICE_UNKNOWN', payload: pending().payload })
})

it('requires stock inclusion proof even after a durable acknowledgement', async () => {
  await db.pendingSync.add(pending({ status: 'SYNCED', acknowledgement: { serverSaleId: 'server-sale' } }))
  const transport = { uploadSale: vi.fn(), downloadStoreUpdates: vi.fn().mockResolvedValue({ products: [{ id: 'p', storeId: 's', stockBase: 5, stockVersion: 2 }] }) }
  await engine(transport).downloadStoreUpdates(owner)
  expect((await db.storeProducts.get(['s', 'p'])).stockBase).toBe(4)
  transport.downloadStoreUpdates.mockResolvedValue({ appliedOperationIds: ['e'], products: [{ id: 'p', storeId: 's', stockBase: 4, stockVersion: 3 }] })
  await engine(transport).downloadStoreUpdates(owner)
  expect((await db.storeProducts.get(['s', 'p'])).pendingDeductionMilli).toBe(0)
})

it('rejects conflicting content at the same stock version atomically', async () => {
  await db.storeProducts.put({ id: 'p', storeId: 's', stockBase: 5, authoritativeStockBase: 5, stockVersion: 2 })
  await expect(engine({ uploadSale: vi.fn(), downloadStoreUpdates: async () => ({ products: [{ id: 'new', storeId: 's', stockBase: 1, stockVersion: 1 }, { id: 'p', storeId: 's', stockBase: 10, stockVersion: 2 }] }) }).downloadStoreUpdates(owner)).rejects.toMatchObject({ code: 'SNAPSHOT_CONTENT_CONFLICT' })
  expect(await db.storeProducts.get(['s', 'new'])).toBeUndefined()
  expect((await db.storeProducts.get(['s', 'p'])).stockBase).toBe(5)
})
