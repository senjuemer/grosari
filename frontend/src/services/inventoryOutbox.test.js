// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, putStoreCatalogRecord } from '../database/localDb'
import { enqueueInventoryOperation, flushPendingInventoryOps, pendingInventoryOpCount } from './inventoryOutbox'

const ownerUser = { id: 'owner-inv-1', storeId: '11111111-1111-4111-8111-111111111111', storeRole: 'owner', role: 'admin' }
const unitId = '22222222-2222-4222-8222-222222222222'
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

    const createOp = await enqueueInventoryOperation({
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

    const rpc = vi.fn(async (name, args) => {
      if (name === 'create_product') {
        expect(args.payload.operation_id).toBe(createOp.operationId)
        expect(args.payload.name).toBe('Kopiko Blanca')
        return { data: { product_id: prodId, variant_id: varId, product_unit_id: pUnitId, status: 'created' }, error: null }
      }
      return { data: null, error: null }
    })
    const client = {
      rpc,
      from: vi.fn(() => {
        const chain = {
          select: () => chain,
          eq: async () => ({ data: [{ id: unitId, code: 'pc', name: 'Piece' }], error: null }),
        }
        return chain
      }),
    }

    const res = await flushPendingInventoryOps({ user: ownerUser, client, allowHosted: true })
    expect(res.synced).toBe(1)
    expect(await pendingInventoryOpCount(ownerUser)).toBe(0)
    const migrated = await db.storeProducts.get([ownerUser.storeId, varId])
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

    const rpc = vi.fn(async () => ({ data: { status: 'ok' }, error: null }))
    const client = {
      rpc,
      from: vi.fn(() => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          single: async () => ({ data: { base_unit_id: unitId }, error: null }),
        }
        return chain
      }),
    }

    const res = await flushPendingInventoryOps({ user: ownerUser, client, allowHosted: true })
    expect(res.synced).toBe(2)
    expect(rpc).toHaveBeenCalledWith('update_product', expect.objectContaining({
      target_store: ownerUser.storeId,
      product: prodId,
      payload: expect.objectContaining({ operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
    }))
    expect(rpc).toHaveBeenCalledWith('archive_product', { target_store: ownerUser.storeId, product: prodId })
  })
})
