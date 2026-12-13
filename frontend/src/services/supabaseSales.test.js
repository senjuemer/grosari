import { describe, expect, it } from 'vitest'
import { completeSupabaseSale } from './supabaseSales'

const user = { storeId: 'store-a', storeRole: 'owner' }
const deviceId = 'c2a52694-efbd-4bdb-b9cd-599337f0579b'
const operationId = '49076ae8-1a73-428f-9f2d-cd27042a33d2'
const productUnitId = '4a42c593-4486-48c4-86a6-89cfbf034022'
const cart = {
  discount: { type: 'fixed', value: 1 },
  items: [{
    unitId: productUnitId,
    quantity: 2,
    unitPriceCentavos: 2500,
    conversionFactor: 1,
  }],
}

function createClient(result = { sale_id: 'sale-id', receipt_number: 'R-sale-id', total: 49, status: 'applied' }, error = null) {
  const calls = []
  return {
    calls,
    async rpc(name, args) {
      calls.push({ name, args })
      return { data: result, error }
    },
  }
}

describe('Supabase checkout RPC adapter (not activated by the POS)', () => {
  it('sends a store-scoped idempotent request with expected prices for server validation', async () => {
    const client = createClient()
    const result = await completeSupabaseSale({
      user, deviceId, operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 },
      client,
    })

    expect(result.status).toBe('applied')
    expect(client.calls[0]).toMatchObject({
      name: 'complete_sale',
      args: {
        target_store: user.storeId,
        device: deviceId,
        operation: operationId,
        payload: {
          items: [{ unit_id: productUnitId, quantity: 2, expected_price: '25.00' }],
          payment_method: 'cash',
          discount: '1.00',
          tendered: '60.00',
        },
      },
    })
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
    })).rejects.toThrow('device UUID')
    await expect(completeSupabaseSale({
      user, deviceId, operationId, cart: { ...cart, items: [] },
      payment: { method: 'cash', amountReceivedCentavos: 6000 }, client,
    })).rejects.toThrow('between 1 and 200')
    expect(client.calls).toHaveLength(0)
  })

  it('surfaces transaction failures and rejects success-shaped invalid responses', async () => {
    await expect(completeSupabaseSale({
      user, deviceId, operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 },
      client: createClient(null, { message: 'STOCK_CONFLICT' }),
    })).rejects.toThrow('Supabase checkout failed: STOCK_CONFLICT')

    await expect(completeSupabaseSale({
      user, deviceId, operationId, cart,
      payment: { method: 'cash', amountReceivedCentavos: 6000 },
      client: createClient({ status: 'pending' }),
    })).rejects.toThrow('invalid transaction result')
  })
})
