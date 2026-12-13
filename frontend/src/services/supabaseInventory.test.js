import { describe, expect, it } from 'vitest'
import {
  adjustSupabaseStock,
  archiveSupabaseProduct,
  createSupabaseProduct,
  loadSupabaseInventory,
  loadSupabaseStockMovements,
  updateSupabaseProduct,
} from './supabaseInventory'

const user = { storeId: 'store-a', storeRole: 'owner' }

function createClient({ data = {}, failingTable } = {}) {
  const calls = []
  const rpcCalls = []
  return {
    calls,
    rpcCalls,
    rpc(name, args) {
      rpcCalls.push({ name, args })
      return Promise.resolve(
        failingTable === name
          ? { data: null, error: { message: 'permission denied' } }
          : { data: { status: 'ok' }, error: null }
      )
    },
    from(table) {
      const query = {
        select(columns) {
          calls.push({ table, columns })
          return query
        },
        eq(column, value) {
          calls[calls.length - 1].filters = [...(calls[calls.length - 1].filters || []), [column, value]]
          return query
        },
        is(column, value) {
          calls[calls.length - 1].filters = [...(calls[calls.length - 1].filters || []), [column, value]]
          return query
        },
        then(resolve) {
          return Promise.resolve(
            failingTable === table
              ? { data: null, error: { message: 'permission denied' } }
              : { data: data[table] || [], error: null }
          ).then(resolve)
        },
      }
      return query
    },
  }
}

describe('Supabase inventory read adapter', () => {
  it('requires an active Owner or Cashier membership before querying', async () => {
    const client = createClient()

    await expect(loadSupabaseInventory({ user: null, client })).rejects.toThrow('active Owner or Cashier')
    await expect(loadSupabaseInventory({ user: { ...user, storeRole: 'staff' }, client })).rejects.toThrow('active Owner or Cashier')
    expect(client.calls).toHaveLength(0)
  })

  it('loads store-scoped records and maps variants, units, prices, stock, and barcodes', async () => {
    const client = createClient({
      data: {
        product_categories: [{ id: 'category-a', store_id: user.storeId, name: 'Rice', archived_at: null }],
        products: [{
          id: 'product-a', store_id: user.storeId, category_id: 'category-a',
          name: 'Rice', description: 'Premium', image_path: 'store-a/product-a/rice.webp',
          updated_at: '2026-11-10T00:00:00Z', archived_at: null,
        }],
        product_variants: [{
          id: 'variant-a', store_id: user.storeId, product_id: 'product-a', base_unit_id: 'unit-kg',
          sku: 'RICE-1', name: 'Default', reorder_level: 5, archived_at: null,
        }],
        units_of_measure: [
          { id: 'unit-kg', store_id: user.storeId, code: 'kg', name: 'Kilogram', fractional: true },
          { id: 'unit-sack', store_id: user.storeId, code: 'sack', name: 'Sack', fractional: false },
        ],
        product_units: [
          { id: 'selling-kg', store_id: user.storeId, variant_id: 'variant-a', unit_id: 'unit-kg', factor: 1, selling_price: 70.5, archived_at: null },
          { id: 'selling-sack', store_id: user.storeId, variant_id: 'variant-a', unit_id: 'unit-sack', factor: 25, selling_price: 1650, archived_at: null },
        ],
        product_barcodes: [{ store_id: user.storeId, product_unit_id: 'selling-kg', barcode: '4801234567890' }],
        product_costs: [{ store_id: user.storeId, variant_id: 'variant-a', purchase_cost: 55.25 }],
        inventory_balances: [{ store_id: user.storeId, variant_id: 'variant-a', quantity: 18.5, version: 3 }],
      },
    })

    const result = await loadSupabaseInventory({ user, client })
    expect(result.categories).toEqual(['Rice'])
    expect(result.products).toHaveLength(1)
    expect(result.products[0]).toMatchObject({
      id: 'variant-a',
      catalogProductId: 'product-a',
      storeId: user.storeId,
      name: 'Rice',
      category: 'Rice',
      sku: 'RICE-1',
      barcode: '4801234567890',
      costCentavos: 5525,
      stockBase: 18.5,
      stockVersion: 3,
      baseUnit: 'Kilogram',
      imagePath: 'store-a/product-a/rice.webp',
      units: [
        { id: 'selling-kg', priceCentavos: 7050, allowFraction: true },
        { id: 'selling-sack', priceCentavos: 165000, allowFraction: false },
      ],
    })
    expect(client.calls).toHaveLength(8)
    expect(client.calls.every((call) => call.filters.some(
      ([column, value]) => column === 'store_id' && value === user.storeId
    ))).toBe(true)
    expect(client.calls.find((call) => call.table === 'products').filters).toContainEqual(['archived_at', null])
  })

  it('surfaces database errors instead of showing an empty catalog', async () => {
    const client = createClient({ failingTable: 'products' })

    await expect(loadSupabaseInventory({ user, client })).rejects.toThrow(
      'Could not load inventory products: permission denied'
    )
  })

  it('does not request Owner-only product costs for a Cashier', async () => {
    const client = createClient()
    const result = await loadSupabaseInventory({
      user: { ...user, storeRole: 'cashier' },
      client,
    })

    expect(result.canReadCost).toBe(false)
    expect(client.calls.map((call) => call.table)).not.toContain('product_costs')
  })

  it('rejects rows returned from a different store', async () => {
    const client = createClient({
      data: { product_categories: [{ id: 'other', store_id: 'store-b', name: 'Other' }] },
    })

    await expect(loadSupabaseInventory({ user, client })).rejects.toThrow(
      'outside the active store'
    )
  })

  it('routes product create, update, and archive through store-scoped RPCs', async () => {
    const client = createClient()
    const product = { name: 'Rice', sku: 'RICE', selling_price: 10, variant_id: 'variant-a' }

    await createSupabaseProduct({ user, product, client })
    await updateSupabaseProduct({ user, productId: 'product-a', product, client })
    await archiveSupabaseProduct({ user, productId: 'product-a', client })

    expect(client.rpcCalls).toEqual([
      { name: 'create_product', args: { target_store: user.storeId, payload: product } },
      { name: 'update_product', args: { target_store: user.storeId, product: 'product-a', payload: product } },
      { name: 'archive_product', args: { target_store: user.storeId, product: 'product-a' } },
    ])
  })

  it('requires an explicit update variant before calling the database', async () => {
    const client = createClient()
    await expect(updateSupabaseProduct({ user, productId: 'product-a', product: {}, client }))
      .rejects.toThrow('variant_id')
    expect(client.rpcCalls).toHaveLength(0)
  })

  it('rejects Cashier inventory writes before any database call', async () => {
    const client = createClient()
    const cashier = { ...user, storeRole: 'cashier' }

    await expect(createSupabaseProduct({ user: cashier, product: {}, client })).rejects.toThrow('Owner')
    await expect(updateSupabaseProduct({ user: cashier, productId: 'product-a', product: {}, client })).rejects.toThrow('Owner')
    await expect(archiveSupabaseProduct({ user: cashier, productId: 'product-a', client })).rejects.toThrow('Owner')
    await expect(adjustSupabaseStock({
      user: cashier, deviceId: 'device', operationId: 'operation',
      variantId: 'variant', quantityDelta: 1, expectedVersion: 0, reason: 'Delivery', client,
    })).rejects.toThrow('Owner')
    expect(client.rpcCalls).toHaveLength(0)
  })

  it('passes stock version and operation identity to atomic stock adjustment RPC', async () => {
    const client = createClient()

    await adjustSupabaseStock({
      user,
      deviceId: 'device-a',
      operationId: 'operation-a',
      variantId: 'variant-a',
      quantityDelta: 2.5,
      expectedVersion: 4,
      reason: 'Supplier delivery',
      client,
    })

    expect(client.rpcCalls[0]).toEqual({
      name: 'adjust_stock',
      args: {
        target_store: user.storeId,
        device: 'device-a',
        operation: 'operation-a',
        payload: {
          variant_id: 'variant-a',
          quantity_delta: 2.5,
          expected_version: 4,
          reason: 'Supplier delivery',
        },
      },
    })
  })

  it('loads only the active store stock history and surfaces query failures', async () => {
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
              : { data: [{ id: 'movement', store_id: user.storeId, variant_id: 'variant-a' }], error: null }
            ).then(resolve)
          },
        }
        return query
      },
    }

    await expect(loadSupabaseStockMovements({ user, variantId: 'variant-a', client })).resolves.toHaveLength(1)
    expect(calls[0]).toMatchObject({
      table: 'stock',
      store_id: user.storeId,
      variant_id: 'variant-a',
      limit: 100,
    })
    fail = true
    await expect(loadSupabaseStockMovements({ user, variantId: 'variant-a', client })).rejects.toThrow('read denied')
    expect(calls.some((c) => c.table === 'stock_movements')).toBe(true)
  })
})
