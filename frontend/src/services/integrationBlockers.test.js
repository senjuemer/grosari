import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import { createHostedSyncAdapter } from './hostedSyncAdapter'
import { createSyncEngine } from './syncEngine'
import { decimalPesos, pesoCentavos, validateSaleMoney } from './syncMoney'

const id = n => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
const user = { id: id(1), storeId: id(2), storeRole: 'cashier' }
const device = id(3), variant = id(4), unit = id(5), operation = id(6), sale = id(7)
const payload = () => ({ id: id(8), userId: user.id, storeId: user.storeId, createdAt: '2026-11-01T00:00:00Z', paymentMethod: 'cash', subtotalCentavos: 1000, discountCentavos: 0, totalCentavos: 1000, amountReceivedCentavos: 2000, changeCentavos: 1000, items: [{ productId: variant, unitId: unit, quantity: 1, conversionFactor: 1, unitPriceCentavos: 1000, subtotalCentavos: 1000 }] })
const event = () => ({ id: operation, eventId: operation, operationId: operation, saleId: id(8), deviceId: device, storeId: user.storeId, userId: user.id, scopeKey: `${user.storeId}:${user.id}`, payload: payload(), status: 'READY_FOR_SYNC', attempts: 0 })
function setup(result = { status: 'applied', sale_id: sale, receipt_number: `R-${sale}`, total: '10.00' }) {
  let active = user
  const rpc = vi.fn(async name => {
    if (name === 'assert_store_device') return { data: { store_id: user.storeId, user_id: user.id, device_id: device, role: user.storeRole, status: 'active' } }
    if (name === 'get_store_operation_result') return { data: { status: 'applied', applied_at: '2026-11-01T01:00:00Z', result } }
    return { data: result }
  })
  const adapter = createHostedSyncAdapter({ enabled: true, getActiveUser: () => active, getSession: async () => ({ userId: user.id, accessToken: 'mock-only' }), clientFactory: async () => ({ auth: { getUser: async () => ({ data: { user: { id: user.id } } }) }, rpc }) })
  return { rpc, adapter, setActive: next => { active = next } }
}
beforeEach(async () => {
  await db.delete(); await db.open()
  await db.pendingSync.put(event())
  await db.storeProducts.put({ id: variant, serverVariantId: variant, storeId: user.storeId, units: [{ id: unit, serverUnitId: unit, serverVariantId: variant, factor: 1, priceCentavos: 1000 }] })
})
afterEach(async () => { await db.delete() })

it('rejects a UUID unit whose authoritative variant or conversion does not match the offline sale', async () => {
  await db.storeProducts.update([user.storeId, variant], { units: [{ id: unit, serverUnitId: unit, serverVariantId: id(99), factor: 12, priceCentavos: 1000 }] })
  const { adapter, rpc } = setup()
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'UNMAPPED_PRODUCT_UNIT' })
  expect(rpc.mock.calls.some(([name]) => name === 'complete_sale')).toBe(false)
})
it.each([undefined, '9.99', 'NaN', '10.001'])('never marks malformed or contradictory total %s SYNCED', async total => {
  const { adapter } = setup({ status: 'applied', sale_id: sale, receipt_number: `R-${sale}`, total })
  await createSyncEngine({ transport: adapter }).uploadPending(user)
  expect((await db.pendingSync.get(operation)).status).not.toBe('SYNCED')
  expect((await db.pendingSync.get(operation)).payload).toEqual(payload())
})
it('reconciles after switching stores following server commit without a new operation or payload', async () => {
  const { adapter, rpc, setActive } = setup()
  const original = rpc.getMockImplementation()
  rpc.mockImplementation(async (name, args) => {
    const result = await original(name, args)
    if (name === 'complete_sale') setActive({ ...user, storeId: id(90) })
    return result
  })
  let now = new Date('2026-11-01T00:00:00Z')
  const engine = createSyncEngine({ transport: adapter, clock: () => now })
  await engine.uploadPending(user)
  expect((await db.pendingSync.get(operation)).status).toBe('RETRY_PENDING')
  setActive(user); now = new Date('2026-11-01T00:01:00Z')
  await engine.uploadPending(user)
  expect((await db.pendingSync.get(operation)).status).toBe('SYNCED')
  expect(rpc.mock.calls.filter(([name]) => name === 'complete_sale')).toHaveLength(1)
  const calls = rpc.mock.calls.filter(([name]) => ['complete_sale', 'get_store_operation_result'].includes(name))
  expect(calls[0][1]).toEqual(calls[1][1])
})

it.each([
  { sale_id: 'invalid' }, { receipt_number: 'arbitrary' }, { receipt_number: 12 }, { status: 'ok' }, { total: null },
])('rejects incomplete or malformed SQL acknowledgements %j', async change => {
  const result = { status: 'applied', sale_id: sale, receipt_number: `R-${sale}`, total: 10, ...change }
  const { adapter } = setup(result)
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'INVALID_ACKNOWLEDGEMENT' })
})
it('converts exact cents and rejects line arithmetic differing from SQL duplicate-unit rounding', () => {
  expect(decimalPesos(1001)).toBe('10.01')
  expect(pesoCentavos('10.01')).toBe(1001)
  const evidence = payload()
  evidence.items = [1, 2].map(() => ({ unitId: unit, quantity: 0.5, unitPriceCentavos: 1 }))
  Object.assign(evidence, { subtotalCentavos: 2, totalCentavos: 2, amountReceivedCentavos: 2, changeCentavos: 0 })
  expect(() => validateSaleMoney(evidence)).toThrow()
  Object.assign(evidence, { subtotalCentavos: 1, totalCentavos: 1, amountReceivedCentavos: 1 })
  expect(() => validateSaleMoney(evidence)).not.toThrow()
})
it('rejects missing/ambiguous mappings even for direct UUID IDs before any sale upload', async () => {
  const { adapter, rpc } = setup()
  await db.storeProducts.clear()
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'UNMAPPED_PRODUCT_UNIT' })
  expect(rpc.mock.calls.some(([name]) => name === 'complete_sale')).toBe(false)
})
it('recovers legacy terminal scope failures only within the original scope and reauthorizes', async () => {
  await db.pendingSync.update(operation, { status: 'FAILED_REVIEW', lastErrorCode: 'STORE_SCOPE_MISMATCH' })
  const { adapter, rpc } = setup()
  const engine = createSyncEngine({ transport: adapter })
  expect(await engine.resumePending({ ...user, storeId: id(99) })).toBe(0)
  expect(await engine.resumePending(user)).toBe(1)
  await engine.uploadPending(user)
  expect(rpc.mock.calls.some(([name]) => name === 'get_store_operation_result')).toBe(true)
  expect((await db.pendingSync.get(operation)).payload).toEqual(payload())
  expect((await db.pendingSync.get(operation)).acknowledgement.totalCentavos).toBe(1000)
})
it('claims atomically, recovers a stale lease by reconciliation and fences an abandoned worker', async () => {
  const { adapter, rpc } = setup()
  let release, entered
  const waiting = new Promise(resolve => { entered = resolve })
  const initial = rpc.getMockImplementation()
  rpc.mockImplementation(async (name, args) => {
    if (name === 'complete_sale') { entered(); await new Promise(resolve => { release = resolve }) }
    return initial(name, args)
  })
  let now = new Date('2026-11-01T00:00:00Z')
  const engine = createSyncEngine({ transport: adapter, clock: () => now, leaseMs: 1000 })
  const abandoned = engine.uploadPending(user)
  await waiting
  expect(await engine.uploadPending(user)).toEqual([])
  now = new Date('2026-11-01T00:00:02Z')
  await engine.uploadPending(user)
  release(); await abandoned
  const saved = await db.pendingSync.get(operation)
  expect(saved.status).toBe('SYNCED')
  expect(saved.operationId).toBe(operation)
  expect(saved.payload).toEqual(payload())
  expect(rpc.mock.calls.filter(([name]) => name === 'complete_sale')).toHaveLength(1)
})
it('recovers a restart before upload by checking absence and reusing the original operation', async () => {
  await db.pendingSync.update(operation, { status: 'SYNCING', leaseToken: 'abandoned', leaseExpiresAt: '2026-01-01T00:00:00Z' })
  db.close(); await db.open()
  const { adapter, rpc } = setup()
  const initial = rpc.getMockImplementation()
  rpc.mockImplementation(async (name, args) => name === 'get_store_operation_result' ? { data: { status: 'not_found' } } : initial(name, args))
  await createSyncEngine({ transport: adapter }).uploadPending(user)
  const calls = rpc.mock.calls.filter(([name]) => ['get_store_operation_result', 'complete_sale'].includes(name))
  expect(calls.map(([name]) => name)).toEqual(['get_store_operation_result', 'complete_sale'])
  expect(calls[0][1]).toEqual(calls[1][1])
  expect((await db.pendingSync.get(operation)).payload).toEqual(payload())
})
it('rejects changed retry sidecars instead of rewriting the submitted operation', async () => {
  const { adapter } = setup()
  await adapter.uploadSale({ user, event: event() })
  const stored = await db.pendingSync.get(operation)
  stored.hostedRequest.payload.items[0].expected_variant_id = id(80)
  await db.pendingSync.put(stored)
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'OPERATION_PAYLOAD_CONFLICT' })
})
it('rejects incomplete reconciliation envelopes rather than inventing a server timestamp', async () => {
  const { adapter, rpc } = setup()
  const initial = rpc.getMockImplementation()
  rpc.mockImplementation(async (name, args) => name === 'get_store_operation_result' ? { data: { status: 'applied', result: { status: 'applied', sale_id: sale, receipt_number: `R-${sale}`, total: 10 } } } : initial(name, args))
  await expect(adapter.reconcileOperation({ user, event: event() })).rejects.toMatchObject({ code: 'INVALID_ACKNOWLEDGEMENT' })
})
