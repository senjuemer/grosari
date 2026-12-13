import { describe, expect, it } from 'vitest'
import { completeSupabaseSale } from './supabaseSales'

const user = { id: 7, storeId: 10, storeRole: 'owner' }
const deviceId = 'c2a52694-efbd-4bdb-b9cd-599337f0579b'
const operationId = '49076ae8-1a73-428f-9f2d-cd27042a33d2'
const cart = {
  discount: { type: 'fixed', value: 1 },
  items: [{
    productId: 101,
    unitId: 101,
    name: 'Rice',
    unitLabel: 'kg',
    quantity: 2,
    unitPriceCentavos: 2500,
    conversionFactor: 1,
  }],
}

function createClient({ inventoryQty = 10, saleError = null } = {}) {
  const inserted = { pos: [], sales: [], sync: [], inventoryUpdates: [] }
  const client = {
    inserted,
    from(table) {
      let op = 'select'
      let payload = null
      const builder = {
        select: () => builder,
        insert: (row) => {
          op = 'insert'
          payload = row
          if (table === 'sync') inserted.sync.push(row)
          return builder
        },
        update: (row) => { op = 'update'; payload = row; inserted.inventoryUpdates.push(row); return builder },
        eq: () => builder,
        limit: () => builder,
        maybeSingle: async () => {
          if (table === 'pos') return { data: null, error: null }
          if (table === 'inventory') return { data: { inventory_id: 21, quantity: inventoryQty }, error: null }
          return { data: null, error: null }
        },
        single: async () => {
          if (table === 'pos' && op === 'insert') {
            const row = { pos_id: inserted.pos.length + 1, ...payload }
            inserted.pos.push(row)
            return { data: row, error: null }
          }
          if (table === 'sales' && op === 'insert') {
            if (saleError) return { data: null, error: saleError }
            const row = { sale_id: inserted.sales.length + 1, ...payload }
            inserted.sales.push(row)
            return { data: row, error: null }
          }
          return { data: null, error: null }
        },
        then: (resolve, reject) => {
          if (table === 'sync' && op === 'insert') {
            inserted.sync.push(payload)
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject)
        },
        catch: () => Promise.resolve({ data: null, error: null }),
      }
      return builder
    },
  }
  return client
}

describe('Supabase 10-table checkout adapter', () => {
  it('writes pos, sales, decrements inventory, and records sync using BIGINT IDs', async () => {
    const client = createClient({ inventoryQty: 10 })
    const result = await completeSupabaseSale({
      user,
      deviceId,
      operationId,
      cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 },
      client,
    })

    expect(result.status).toBe('applied')
    expect(result.total).toBe('49.00')
    expect(client.inserted.pos[0]).toMatchObject({ store_id: 10, user_id: 7, product_id: 101 })
    expect(client.inserted.sales).toHaveLength(1)
    expect(client.inserted.sales[0]).toMatchObject({
      pos_id: 1,
      quantity: 2,
      unit_price: 25,
      line_total: 50,
      discount_amount: 1,
      total_amount: 49,
      amount_tendered: 60,
      change_amount: 11,
      payment_method: 'cash',
      status: 'completed',
    })
    expect(client.inserted.inventoryUpdates[0].quantity).toBe(8)
    expect(client.inserted.sync[0]).toMatchObject({ store_id: 10, pos_id: 1, entity_type: 'sale', status: 'synced' })
  })

  it('rejects invalid roles, checkout IDs, and empty carts before contacting Supabase', async () => {
    const client = createClient()
    await expect(completeSupabaseSale({
      user: { ...user, storeRole: 'staff' }, deviceId, operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 }, client,
    })).rejects.toThrow('active Owner or Cashier')
    await expect(completeSupabaseSale({
      user, deviceId: 'invalid', operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 }, client,
    })).rejects.toThrow('valid device ID')
    await expect(completeSupabaseSale({
      user, deviceId, operationId, cart: { ...cart, items: [] },
      payment: { method: 'cash', amountReceivedCentavos: 6000 }, client,
    })).rejects.toThrow('between 1 and 200')
    expect(client.inserted.pos).toHaveLength(0)
  })

  it('surfaces sale insert errors without recording fake sync success', async () => {
    const client = createClient({ saleError: { message: 'STOCK_CONFLICT' } })
    await expect(completeSupabaseSale({
      user, deviceId, operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 },
      client,
    })).rejects.toThrow('Supabase checkout failed: STOCK_CONFLICT')
    expect(client.inserted.sync).toHaveLength(0)
  })
})
