// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, putStoreCatalogRecord } from '../database/localDb'
import { enqueueInventoryOperation, flushPendingInventoryOps, pendingInventoryOpCount } from './inventoryOutbox'

const ownerUser = { id: 'owner-inv-1', storeId: '11111111-1111-4111-8111-111111111111', storeRole: 'owner', role: 'admin' }
const prodId = '33333333-3333-4333-8333-333333333333'
const varId = '44444444-4444-4444-8444-444444444444'
const pUnitId = '55555555-5555-4555-8555-555555555555'

beforeEach(async () => {
  await db.open()
})

afterEach(async () => {
  await db.delete()
})

describe('inventoryOutbox offline CRUD with operation_id', () => {
  it('enqueues offline create and update (coalesced with same operationId) and flushes cleanly', async () => {
    const localId = 'coffee-local-1'
    await putStoreCatalogRecord({
      id: localId,
      storeId: ownerUser.storeId,
      name: 'Kopiko',
      sku: '480111',
      barcode: '480111',
      stockBase: 10,
      baseUnit: 'pc',
      units: [{ id: 'base', label: 'pc', factor: 1, priceCentavos: 1500, allowFraction: false }],
    }, ownerUser)

    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'create',
      operationId: '66666666-6666-4666-8666-666666666666',
      localProductId: localId,
      payload: {
        baseUnit: 'pc',
        rpcPayload: { name: 'Kopiko', sku: '480111', barcode: '480111', selling_price: 15, purchase_cost: 12, reorder_level: 3, initial_quantity: 10 },
      },
    })

    // Offline edit of the still-unsynced product updates the pending create payload with the same operationId
    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'update',
      operationId: '77777777-7777-4777-8777-777777777777',
      localProductId: localId,
      payload: {
        baseUnit: 'pc',
        rpcPayload: { name: 'Kopiko Blanca', selling_price: 16 },
      },
    })

    expect(await pendingInventoryOpCount(ownerUser)).toBe(1)

    const writes = []
    const client = {
      from: vi.fn((table) => {
        let op = 'select'
        let payload = null
        const chain = {
          select: () => chain,
          insert: (row) => { op = 'insert'; payload = row; writes.push({ table, op, payload: row }); return chain },
          update: (row) => { op = 'update'; payload = row; writes.push({ table, op, payload: row }); return chain },
          eq: () => chain,
          single: async () => ({
            data: table === 'products'
              ? { product_id: prodId, store_id: ownerUser.storeId, ...payload }
              : { inventory_id: pUnitId, product_id: prodId, ...payload },
            error: null,
          }),
          then: (resolve) => Promise.resolve({ data: [], error: null }).then(resolve),
          catch: () => Promise.resolve({ data: null, error: null }),
        }
        return chain
      }),
    }

    const res = await flushPendingInventoryOps({ user: ownerUser, client, allowHosted: true })
    expect(res.synced).toBe(1)
    expect(await pendingInventoryOpCount(ownerUser)).toBe(0)
    expect(writes.find((w) => w.table === 'products' && w.op === 'insert')?.payload?.name).toBe('Kopiko Blanca')
    const migrated = await db.storeProducts.get([ownerUser.storeId, prodId])
    expect(migrated?.catalogProductId).toBe(prodId)
    expect(await db.storeProducts.get([ownerUser.storeId, localId])).toBeUndefined()
  })

  it('cancels a pending create cleanly when deleted offline and flushes synced product edits/archives', async () => {
    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'create',
      operationId: '88888888-8888-4888-8888-888888888888',
      localProductId: 'temp-1',
      payload: { baseUnit: 'pc', rpcPayload: { name: 'Temp' } },
    })
    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'delete',
      operationId: '99999999-9999-4999-8999-999999999999',
      localProductId: 'temp-1',
    })
    expect(await pendingInventoryOpCount(ownerUser)).toBe(0)

    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'update',
      operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      localProductId: varId,
      catalogProductId: prodId,
      serverVariantId: varId,
      payload: { baseUnit: 'pc', rpcPayload: { name: 'Edited', sku: 'SKU-1', selling_price: 20, purchase_cost: 15, reorder_level: 2 } },
    })
    await enqueueInventoryOperation({
      user: ownerUser,
      action: 'delete',
      operationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      localProductId: varId,
      catalogProductId: prodId,
    })

    const writes = []
    const client = {
      from: vi.fn((table) => {
        let op = 'select'
        let payload = null
        const chain = {
          select: () => chain,
          insert: (row) => { op = 'insert'; payload = row; writes.push({ table, op, payload: row }); return chain },
          update: (row) => { op = 'update'; payload = row; writes.push({ table, op, payload: row }); return chain },
          delete: () => { op = 'delete'; writes.push({ table, op }); return chain },
          eq: () => chain,
          single: async () => ({ data: { product_id: prodId, store_id: ownerUser.storeId, ...payload }, error: null }),
          then: (resolve) => Promise.resolve({ data: null, error: null }).then(resolve),
          catch: () => Promise.resolve({ data: null, error: null }),
        }
        return chain
      }),
    }

    const res = await flushPendingInventoryOps({ user: ownerUser, client, allowHosted: true })
    expect(res.synced).toBe(2)
    expect(writes.some((w) => w.table === 'products' && w.op === 'update' && w.payload.name === 'Edited')).toBe(true)
    expect(writes.some((w) => w.table === 'products' && w.op === 'delete')).toBe(true)
  })
})
