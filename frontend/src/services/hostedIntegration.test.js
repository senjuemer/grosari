import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db, getStoreSales } from '../database/localDb'
import { createHostedSyncAdapter } from './hostedSyncAdapter'
import { createSyncEngine } from './syncEngine'
import { assertDevice, registerDevice, revokeDevice } from './deviceAuthorization'
import { cachedDevice, deviceKey } from '../database/deviceIdentity'

const id = n => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
const user = { id: id(1), storeId: id(2), storeRole: 'owner' }
const deviceId = id(3), unitId = id(4), productId = id(5), operationId = id(6), serverSaleId = id(7), snapshotId = id(8)
const original = () => ({ id: id(9), storeId: user.storeId, userId: user.id, createdAt: '2026-01-01T09:00:00Z', receiptNumber: 'LOCAL-1', paymentMethod: 'cash', subtotalCentavos: 1000, discountCentavos: 0, totalCentavos: 1000, amountReceivedCentavos: 2000, changeCentavos: 1000, items: [{ key: 'original', productId, unitId: 'base', name: 'Rice', quantity: 1, conversionFactor: 1, unitPriceCentavos: 1000, subtotalCentavos: 1000 }] })
const event = () => ({ id: operationId, eventId: operationId, operationId, saleId: id(9), clientSaleId: id(9), storeId: user.storeId, userId: user.id, scopeKey: `${user.storeId}:${user.id}`, deviceId, payload: original(), createdAt: original().createdAt, status: 'READY_FOR_SYNC', attempts: 0 })
function setup() {
  let active = user
  const client = { auth: { getUser: vi.fn(async () => ({ data: { user: { id: user.id, email_confirmed_at: '2026-01-01' } }, error: null })) }, rpc: vi.fn(async name => {
    if (name === 'assert_store_device') return { data: { store_id: user.storeId, user_id: user.id, device_id: deviceId, role: user.storeRole, status: 'active' } }
    if (name === 'complete_sale') return { data: { status: 'applied', sale_id: serverSaleId, receipt_number: `R-${serverSaleId}`, total: '10.00' } }
    if (name === 'register_store_device') return { data: deviceId }
    if (name === 'revoke_store_device') return { data: true }
    throw new Error('Unexpected mock RPC')
  }) }
  const adapter = createHostedSyncAdapter({ enabled: true, clientFactory: async () => client, getSession: async () => ({ userId: user.id, accessToken: 'local-test-session' }), getActiveUser: () => active, pageSize: 1 })
  return { client, adapter, setActive: next => { active = next } }
}
beforeEach(async () => { localStorage.clear(); sessionStorage.clear(); await db.delete(); await db.open(); await db.pendingSync.put(event()); await db.storeProducts.put({ id: productId, serverVariantId: productId, storeId: user.storeId, stockBase: 5, units: [{ id: 'base', serverUnitId: unitId, serverVariantId: productId, factor: 1, priceCentavos: 1000 }] }) })
afterEach(async () => { await db.delete(); localStorage.clear() })

it('registers a server-authorized device, isolates the cached identity and revokes it', async () => {
  const { client } = setup()
  await registerDevice({ user, label: 'Till 1', client, allowHosted: true })
  expect(cachedDevice(user)?.deviceId).toBe(deviceId)
  expect(cachedDevice({ ...user, storeId: id(40) })).toBeNull()
  await revokeDevice({ user, deviceId, client, allowHosted: true })
  expect(cachedDevice(user)).toBeNull()
  client.rpc.mockResolvedValue({ error: { code: '42501' } })
  await expect(assertDevice({ user, deviceId, client, allowHosted: true })).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
})
it('keeps adapter transport disabled by default without obtaining credentials', async () => {
  const getSession = vi.fn()
  const adapter = createHostedSyncAdapter({ getSession })
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'TRANSPORT_DISABLED' })
  expect(getSession).not.toHaveBeenCalled()
})
it('converts centavos and mapped unit identity once and preserves payload after a lost response', async () => {
  const { client, adapter } = setup()
  const initial = client.rpc.getMockImplementation()
  let first = true
  client.rpc.mockImplementation(async (name, args) => {
    if (name === 'complete_sale' && first) { first = false; throw new Error('lost response') }
    return initial(name, args)
  })
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' })
  await db.storeProducts.update([user.storeId, productId], { units: [{ id: 'base', serverUnitId: id(99) }] })
  const ack = await adapter.uploadSale({ user, event: event() })
  expect(ack).toMatchObject({ serverSaleId, operationId, receiptNumber: `R-${serverSaleId}`, totalCentavos: 1000 })
  const submissions = client.rpc.mock.calls.filter(([name]) => name === 'complete_sale')
  expect(submissions[0][1]).toEqual(submissions[1][1])
  expect(submissions[0][1].payload).toMatchObject({ occurred_at: original().createdAt, tendered: '20.00', items: [{ unit_id: unitId, expected_variant_id: productId, expected_factor: '1', quantity: 1, expected_price: '10.00' }] })
  expect((await db.pendingSync.get(operationId)).payload).toEqual(original())
})
it('persists converted request and server receipt identity through engine acknowledgement', async () => {
  const { adapter } = setup()
  await db.storeTransactions.put({ ...original(), actorId: user.id })
  await createSyncEngine({ transport: adapter }).uploadPending(user)
  expect(await db.pendingSync.get(operationId)).toMatchObject({ status: 'SYNCED', hostedRequest: { operationId } })
  expect((await getStoreSales(user))[0]).toMatchObject({ id: id(9), serverSaleId, receiptNumber: 'LOCAL-1', serverReceiptNumber: `R-${serverSaleId}` })
})
it('maps SQL stock conflicts and rejects a changed store before upload', async () => {
  const { client, adapter, setActive } = setup()
  const initial = client.rpc.getMockImplementation()
  client.rpc.mockImplementation(async (name, args) => name === 'complete_sale' ? { error: { code: 'P0001', message: 'STOCK_CONFLICT' } } : initial(name, args))
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'STOCK_CONFLICT' })
  setActive({ ...user, storeId: id(40) })
  await expect(adapter.uploadSale({ user, event: event() })).rejects.toMatchObject({ code: 'STORE_SCOPE_MISMATCH' })
})
it('downloads a complete versioned snapshot and reconciles one server/local sale', async () => {
  const { client, adapter } = setup()
  await adapter.uploadSale({ user, event: event() })
  localStorage.setItem(deviceKey(user), JSON.stringify({ userId: user.id, storeId: user.storeId, deviceId, status: 'active' }))
  await db.storeTransactions.put({ ...original(), actorId: user.id, eventId: operationId })
  const sections = {
    products: [{ id: productId, storeId: user.storeId, stockBase: 4, stockVersion: 2, units: [{ id: unitId, factor: 1, priceCentavos: 1000 }] }],
    transactions: [{ ...original(), id: serverSaleId, operationId, actorId: user.id, receiptNumber: 'SERVER-1', items: [{ ...original().items[0], unitId }] }],
    appliedOperationIds: [operationId],
  }
  const initial = client.rpc.getMockImplementation()
  client.rpc.mockImplementation(async (name, args) => {
    if (name === 'begin_store_sync_snapshot') return { data: snapshotId }
    if (name === 'read_store_sync_snapshot') return { data: { snapshotId, storeId: user.storeId, section: args.section, offset: args.page_offset, rows: sections[args.section], nextOffset: null } }
    return initial(name, args)
  })
  await createSyncEngine({ transport: adapter }).downloadStoreUpdates(user)
  expect(await getStoreSales(user)).toHaveLength(1)
  expect((await db.storeProducts.get([user.storeId, productId])).stockBase).toBe(4)
  expect((await db.storeProducts.get([user.storeId, productId])).units[0].id).toBe('base')
})

it('reconciles products sharing a local unit name using both product and unit identity', async () => {
  const { client, adapter } = setup()
  const secondProduct = id(20), secondUnit = id(21)
  const pending = event()
  pending.payload.items.push({ ...pending.payload.items[0], key: 'second', productId: secondProduct })
  pending.payload.subtotalCentavos = 2000
  pending.payload.totalCentavos = 2000
  pending.payload.changeCentavos = 0
  await db.pendingSync.put(pending)
  await db.storeProducts.put({ id: secondProduct, serverVariantId: secondProduct, storeId: user.storeId, stockBase: 5, units: [{ id: 'base', serverUnitId: secondUnit, serverVariantId: secondProduct, factor: 1, priceCentavos: 1000 }] })
  const initial = client.rpc.getMockImplementation()
  client.rpc.mockImplementation(async (name, args) => name === 'complete_sale'
    ? { data: { status: 'applied', sale_id: serverSaleId, receipt_number: `R-${serverSaleId}`, total: '20.00' } }
    : initial(name, args))
  await adapter.uploadSale({ user, event: pending })
  localStorage.setItem(deviceKey(user), JSON.stringify({ userId: user.id, storeId: user.storeId, deviceId, status: 'active' }))
  const sale = { ...pending.payload, id: serverSaleId, operationId, actorId: user.id,
    items: pending.payload.items.map((item, index) => ({ ...item, unitId: index ? secondUnit : unitId })) }
  client.rpc.mockImplementation(async (name, args) => {
    if (name === 'begin_store_sync_snapshot') return { data: snapshotId }
    if (name === 'read_store_sync_snapshot') return { data: { snapshotId, storeId: user.storeId, section: args.section, offset: 0, rows: args.section === 'transactions' ? [sale] : [], nextOffset: null } }
    return initial(name, args)
  })
  const result = await adapter.downloadStoreUpdates({ user })
  expect(result.transactions[0].items).toEqual(pending.payload.items)
})

it('follows increasing snapshot offsets and refuses a response after a store switch', async () => {
  const { client, adapter, setActive } = setup()
  localStorage.setItem(deviceKey(user), JSON.stringify({ userId: user.id, storeId: user.storeId, deviceId, status: 'active' }))
  const initial = client.rpc.getMockImplementation()
  let pause = false, release, entered
  const waiting = new Promise(resolve => { entered = resolve })
  client.rpc.mockImplementation(async (name, args) => {
    if (name === 'begin_store_sync_snapshot') return { data: snapshotId }
    if (name === 'read_store_sync_snapshot') {
      if (pause) { entered(); await new Promise(resolve => { release = resolve }) }
      const rows = args.section === 'products' ? [{ id: args.page_offset === 0 ? productId : id(10), storeId: user.storeId, stockBase: 3, stockVersion: 1, units: [] }] : []
      return { data: { snapshotId, storeId: user.storeId, section: args.section, offset: args.page_offset, rows, nextOffset: args.section === 'products' && args.page_offset === 0 ? 1 : null } }
    }
    return initial(name, args)
  })
  expect((await adapter.downloadStoreUpdates({ user })).products).toHaveLength(2)
  expect(client.rpc.mock.calls.filter(([name, args]) => name === 'read_store_sync_snapshot' && args.section === 'products').map(([, args]) => args.page_offset)).toEqual([0, 1])
  pause = true
  const request = adapter.downloadStoreUpdates({ user })
  const rejection = expect(request).rejects.toMatchObject({ code: 'STORE_SCOPE_MISMATCH' })
  await waiting
  setActive({ ...user, storeId: id(40) })
  release()
  await rejection
  expect((await db.storeProducts.get([user.storeId, productId])).stockBase).toBe(5)
})

it('reconciles an applied operation using the exact saved SQL payload', async () => {
  const { client, adapter } = setup()
  const initial = client.rpc.getMockImplementation()
  client.rpc.mockImplementation(async (name, args) => name === 'get_store_operation_result' ? { data: { status: 'applied', applied_at: '2026-01-02T00:00:00Z', result: { status: 'applied', sale_id: serverSaleId, receipt_number: `R-${serverSaleId}`, total: 10 } } } : initial(name, args))
  const result = await adapter.reconcileOperation({ user, event: event() })
  expect(result).toMatchObject({ operationId, serverSaleId, acknowledgedAt: '2026-01-02T00:00:00Z' })
  const prepared = (await db.pendingSync.get(operationId)).hostedRequest.payload
  expect(client.rpc.mock.calls.find(([name]) => name === 'get_store_operation_result')[1].payload).toEqual(prepared)
})
