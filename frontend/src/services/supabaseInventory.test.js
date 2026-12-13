import { describe, expect, it } from 'vitest'
import {
  adjustSupabaseStock,
  archiveSupabaseProduct,
  createSupabaseProduct,
  loadSupabaseInventory,
  loadSupabaseStockMovements,
  updateSupabaseProduct,
} from './supabaseInventory'

const user = { storeId: 10, storeRole: 'owner' }

function createClient({ data = {}, failingTable } = {}) {
  const calls = []
  const writes = []
  return {
    calls,
    writes,
    from(table) {
      let currentOp = 'select'
      let writePayload = null
      let filters = []
      const builder = {
        select(columns) {
          calls.push({ table, columns, op: currentOp, filters })
          return builder
        },
        insert(row) {
          currentOp = 'insert'
          writePayload = row
          writes.push({ table, op: 'insert', payload: row })
          return builder
        },
        update(row) {
          currentOp = 'update'
          writePayload = row
          writes.push({ table, op: 'update', payload: row })
          return builder
        },
        delete() {
          currentOp = 'delete'
          writes.push({ table, op: 'delete' })
          return builder
        },
        eq(column, value) {
          filters.push([column, value])
          if (calls.length > 0 && calls[calls.length - 1].table === table) {
            calls[calls.length - 1].filters = [...filters]
          }
          return builder
        },
        order(column, options) {
          if (calls.length > 0) calls[calls.length - 1].order = [column, options]
          return builder
        },
        limit(value) {
          if (calls.length > 0) calls[calls.length - 1].limit = value
          return builder
        },
        maybeSingle: async () => {
          if (failingTable === table) return { data: null, error: { message: 'permission denied' } }
          const rows = data[table] || []
          const matched = rows.find((row) => filters.every(([col, val]) => row[col] === val)) || null
          return { data: matched, error: null }
        },
        single: async () => {
          if (failingTable === table) return { data: null, error: { message: 'permission denied' } }
          if (currentOp === 'insert') {
            return { data: { product_id: 501, inventory_id: 601, ...writePayload }, error: null }
          }
          if (currentOp === 'update') {
            return { data: { product_id: 501, inventory_id: 601, quantity: writePayload?.quantity ?? 12, ...writePayload }, error: null }
          }
          const rows = data[table] || []
          return { data: rows[0] || null, error: null }
        },
        then(resolve, reject) {
          if (failingTable === table) {
            return Promise.resolve({ data: null, error: { message: 'permission denied' } }).then(resolve, reject)
          }
          return Promise.resolve({ data: data[table] || [], error: null }).then(resolve, reject)
        },
        catch: () => Promise.resolve({ data: null, error: null }),
      }
      return builder
    },
  }
}

describe('Supabase 10-table inventory read & write adapter', () => {
  it('requires an active Owner or Cashier membership before querying', async () => {
    const client = createClient()

    await expect(loadSupabaseInventory({ user: null, client })).rejects.toThrow('active Owner or Cashier')
    await expect(loadSupabaseInventory({ user: { ...user, storeRole: 'staff' }, client })).rejects.toThrow('active Owner or Cashier')
    expect(client.calls).toHaveLength(0)
  })

  it('loads store-scoped 10-table products + inventory and maps unit, prices, stock, and barcode', async () => {
    const client = createClient({
      data: {
        products: [{
          product_id: 101,
          store_id: 10,
          category: 'Rice',
          sku: 'RICE-1',
          name: 'Rice',
          description: 'Premium',
          unit_code: 'kg',
          unit_label: 'Kilogram',
          conversion_factor: 1,
          purchase_cost: 55.25,
          selling_price: 70.5,
          barcode: '4801234567890',
          is_default: true,
          image_path: '10/product-a/rice.webp',
          updated_at: '2026-11-10T00:00:00Z',
        }],
        inventory: [{ inventory_id: 201, product_id: 101, store_id: 10, quantity: 18.5, reorder_level: 5 }],
      },
    })

    const result = await loadSupabaseInventory({ user, client })
    expect(result.categories).toEqual(['Rice'])
    expect(result.products).toHaveLength(1)
    expect(result.products[0]).toMatchObject({
      id: '101',
      catalogProductId: 101,
      storeId: '10',
      name: 'Rice',
      category: 'Rice',
      sku: 'RICE-1',
      barcode: '4801234567890',
      costCentavos: 5525,
      stockBase: 18.5,
      reorderLevel: 5,
      baseUnit: 'Kilogram',
      imagePath: '10/product-a/rice.webp',
      units: [{ id: '101', label: 'Kilogram', factor: 1, priceCentavos: 7050, allowFraction: true }],
    })
    expect(client.calls.map((c) => c.table).sort()).toEqual(['inventory', 'products'])
    expect(client.calls.every((call) => call.filters.some(([column, value]) => column === 'store_id' && value === 10))).toBe(true)
  })

  it('surfaces database errors instead of showing an empty catalog', async () => {
    const client = createClient({ failingTable: 'products' })

    await expect(loadSupabaseInventory({ user, client })).rejects.toThrow(
      'Could not load inventory products: permission denied'
    )
  })

  it('does not request Owner-only purchase_cost for a Cashier', async () => {
    const client = createClient()
    const result = await loadSupabaseInventory({
      user: { ...user, storeRole: 'cashier' },
      client,
    })

    expect(result.canReadCost).toBe(false)
    expect(client.calls.find((c) => c.table === 'products').columns).not.toContain('purchase_cost')
  })

  it('rejects rows returned from a different store', async () => {
    const client = createClient({
      data: { products: [{ product_id: 99, store_id: 999, name: 'Other', category: 'Other', selling_price: 10 }] },
    })

    await expect(loadSupabaseInventory({ user, client })).rejects.toThrow(
      'outside the active store'
    )
  })

  it('routes product create, update, and archive directly to products, inventory, and sync', async () => {
    const client = createClient({
      data: {
        products: [{ product_id: 501, store_id: 10, name: 'Rice', selling_price: 10 }],
        inventory: [{ inventory_id: 601, product_id: 501, store_id: 10, quantity: 5, reorder_level: 1 }],
      },
    })

    await createSupabaseProduct({ user, product: { name: 'Rice', sku: 'RICE', selling_price: 10, initial_quantity: 5 }, client })
    await updateSupabaseProduct({ user, productId: 501, product: { name: 'Rice Updated', selling_price: 12 }, client })
    await archiveSupabaseProduct({ user, productId: 501, client })

    expect(client.writes.map((w) => `${w.table}:${w.op}`)).toEqual([
      'products:insert',
      'inventory:insert',
      'sync:insert',
      'products:update',
      'inventory:delete',
      'products:delete',
    ])
  })

  it('requires an explicit productId before updating', async () => {
    const client = createClient()
    await expect(updateSupabaseProduct({ user, product: {}, client }))
      .rejects.toThrow('product ID is required')
    expect(client.writes).toHaveLength(0)
  })

  it('rejects Cashier inventory writes before any database call', async () => {
    const client = createClient()
    const cashier = { ...user, storeRole: 'cashier' }

    await expect(createSupabaseProduct({ user: cashier, product: {}, client })).rejects.toThrow('Owner')
    await expect(updateSupabaseProduct({ user: cashier, productId: 501, product: {}, client })).rejects.toThrow('Owner')
    await expect(archiveSupabaseProduct({ user: cashier, productId: 501, client })).rejects.toThrow('Owner')
    await expect(adjustSupabaseStock({
      user: cashier, productId: 501, quantityDelta: 1, client,
    })).rejects.toThrow('Owner')
    expect(client.writes).toHaveLength(0)
  })

  it('updates inventory quantity and records sync on stock adjustment', async () => {
    const client = createClient({
      data: {
        inventory: [{ inventory_id: 601, product_id: 501, store_id: 10, quantity: 10, reorder_level: 2 }],
      },
    })

    const updated = await adjustSupabaseStock({
      user,
      productId: 501,
      quantityDelta: 2.5,
      client,
    })

    expect(updated.quantity).toBe(12.5)
    expect(client.writes).toEqual([
      { table: 'inventory', op: 'update', payload: expect.objectContaining({ quantity: 12.5 }) },
      { table: 'sync', op: 'insert', payload: expect.objectContaining({ store_id: 10, entity_type: 'inventory', status: 'synced' }) },
    ])
  })

  it('loads only the active store sync history and surfaces query failures', async () => {
    const calls = []
    let fail = false
    const client = {
      from(table) {
        const query = {
          select(columns) { calls.push({ table, columns }); return query },
          eq(column, value) { calls[calls.length - 1][column] = value; return query },
          order(column, options) { calls[calls.length - 1].order = [column, options]; return query },
          limit(value) { calls[calls.length - 1].limit = value; return query },
          then(resolve) {
            return Promise.resolve(fail
              ? { data: null, error: { message: 'read denied' } }
              : { data: [{ sync_id: 1, store_id: 10, entity_type: 'sale', status: 'synced' }], error: null }
            ).then(resolve)
          },
        }
        return query
      },
    }

    await expect(loadSupabaseStockMovements({ user, client })).resolves.toHaveLength(1)
    expect(calls[0]).toMatchObject({
      table: 'sync',
      store_id: 10,
      limit: 100,
    })
    fail = true
    await expect(loadSupabaseStockMovements({ user, client })).rejects.toThrow('read denied')
  })
})
