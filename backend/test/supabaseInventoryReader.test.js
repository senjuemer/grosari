import test, { beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createSupabaseInventoryReader, createUserScopedSupabaseClientFactory, SUPABASE_INVENTORY_FIELDS } from '../src/supabaseInventoryReader.js'

const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
const tokenA = 'token-a'
const tokenB = 'token-b'

const state = {}

function reset() {
  Object.assign(state, {
    calls: [],
    failure: null,
    datasets: {
      products: [{ id: 'product-1', store_id: storeId, category_id: 'category-1', name: 'Rice', description: 'Good rice', image_path: null, updated_at: '2026-01-01', archived_at: null }],
      product_variants: [{ id: 'variant-1', store_id: storeId, product_id: 'product-1', base_unit_id: 'unit-1', sku: 'RICE-1', name: 'Default', reorder_level: 2, archived_at: null }],
      units_of_measure: [{ id: 'unit-1', store_id: storeId, code: 'kg', name: 'Kilogram', fractional: false }],
      product_units: [{ id: 'product-unit-1', store_id: storeId, variant_id: 'variant-1', unit_id: 'unit-1', factor: 1, selling_price: 55, archived_at: null }],
      product_barcodes: [{ store_id: storeId, product_unit_id: 'product-unit-1', barcode: '123' }],
      inventory_balances: [{ store_id: storeId, variant_id: 'variant-1', quantity: 8, version: 3 }],
      product_costs: [{ store_id: storeId, variant_id: 'variant-1', purchase_cost: 40 }],
    },
  })
}

function clientFor(token) {
  return {
    from(table) {
      const filters = []
      const builder = {
        select(columns) { state.calls.push({ token, table, columns, filters }); return builder },
        eq(column, value) { filters.push([column, value]); return builder },
        is(column, value) { filters.push([column, value]); return builder },
        then(resolve, reject) {
          if (state.failure) return Promise.resolve({ data: null, error: state.failure }).then(resolve, reject)
          const rows = state.datasets[table] || []
          const data = rows.filter((row) => filters.every(([column, value]) => row[column] === value))
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

describe('user-scoped Supabase inventory reader', () => {
  beforeEach(reset)

  test('reads Owner inventory with an isolated client and explicit store filters', async () => {
    const clients = []
    const reader = createSupabaseInventoryReader({ clientFactory: async ({ accessToken }) => { const client = clientFor(accessToken); clients.push({ accessToken, client }); return client } })
    const result = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.equal(result.canReadCost, true)
    assert.equal(result.products[0].costCentavos, 4000)
    assert.equal(clients.length, 1)
    assert.ok(state.calls.every((call) => call.token === tokenA))
    assert.deepEqual(state.calls.map((call) => call.table).sort(), ['inventory_balances', 'product_barcodes', 'product_costs', 'product_units', 'product_variants', 'products', 'units_of_measure'])
    const fieldByTable = {
      products: SUPABASE_INVENTORY_FIELDS.products,
      product_variants: SUPABASE_INVENTORY_FIELDS.variants,
      units_of_measure: SUPABASE_INVENTORY_FIELDS.units,
      product_units: SUPABASE_INVENTORY_FIELDS.productUnits,
      product_barcodes: SUPABASE_INVENTORY_FIELDS.barcodes,
      inventory_balances: SUPABASE_INVENTORY_FIELDS.balances,
      product_costs: SUPABASE_INVENTORY_FIELDS.costs,
    }
    assert.ok(state.calls.every((call) => call.columns === fieldByTable[call.table]))
  })

  test('Cashier never queries costs and receives no cost field', async () => {
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenB) })
    const result = await reader({ storeId, role: 'cashier', accessToken: tokenB })
    assert.equal(result.canReadCost, false)
    assert.equal(result.products[0].costCentavos, undefined)
    assert.equal(state.calls.some((call) => call.table === 'product_costs'), false)
  })

  test('requires UUID, role, access token, and a non-elevated client', async () => {
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    await assert.rejects(() => reader({ storeId: 'bad', role: 'owner', accessToken: tokenA }), /storeId.*UUID/)
    await assert.rejects(() => reader({ storeId, role: 'manager', accessToken: tokenA }), /valid store role/)
    await assert.rejects(() => reader({ storeId, role: 'owner' }), /access token/)
    const elevated = createSupabaseInventoryReader({ clientFactory: async () => ({ serviceRole: true, from() {} }) })
    await assert.rejects(() => elevated({ storeId, role: 'owner', accessToken: tokenA }), /user-scoped/)
  })

  test('returns empty products when the RLS-scoped result is empty', async () => {
    state.datasets.products = []; state.datasets.product_variants = []
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    const result = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.deepEqual(result, { products: [], categories: [], canReadCost: true })
  })

  test('excludes archived products and variants through query filters', async () => {
    state.datasets.products.push({ ...state.datasets.products[0], id: 'archived-product', archived_at: '2026-01-02' })
    state.datasets.product_variants.push({ ...state.datasets.product_variants[0], id: 'archived-variant', product_id: 'archived-product', archived_at: '2026-01-02' })
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    const result = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.equal(result.products.length, 1)
    assert.ok(state.calls.filter((call) => ['products', 'product_variants'].includes(call.table)).length === 2)
  })

  test('fails closed on missing relations, duplicates, cross-store rows, and query errors', async () => {
    state.datasets.product_units = []
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    await assert.rejects(() => reader({ storeId, role: 'owner', accessToken: tokenA }), /no selling unit/)

    reset(); state.datasets.inventory_balances.push({ store_id: storeId, variant_id: 'variant-1', quantity: 9, version: 4 })
    await assert.rejects(() => reader({ storeId, role: 'owner', accessToken: tokenA }), /duplicate or invalid balance/)

    reset(); state.datasets.products.push({ ...state.datasets.products[0], id: 'other-product', store_id: otherStoreId })
    const isolated = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.equal(isolated.products.some((product) => product.catalogProductId === 'other-product'), false)
    assert.ok(state.calls.filter((call) => call.table !== 'product_costs').every((call) => call.filters.some(([column, value]) => column === 'store_id' && value === storeId)))

    reset(); state.failure = new Error('query failed')
    await assert.rejects(() => reader({ storeId, role: 'owner', accessToken: tokenA }), /Could not load inventory/)
  })

  test('does not share clients or tokens across concurrent requests', async () => {
    const seen = []
    const reader = createSupabaseInventoryReader({ clientFactory: async ({ accessToken }) => {
      seen.push(accessToken)
      await new Promise((resolve) => setTimeout(resolve, accessToken === tokenA ? 5 : 1))
      return clientFor(accessToken)
    } })
    await Promise.all([
      reader({ storeId, role: 'owner', accessToken: tokenA }),
      reader({ storeId, role: 'cashier', accessToken: tokenB }),
    ])
    assert.deepEqual(seen.sort(), [tokenA, tokenB].sort())
    assert.ok(state.calls.some((call) => call.token === tokenA))
    assert.ok(state.calls.some((call) => call.token === tokenB))
  })

  test('creates each user-scoped client with the publishable key and bearer token', () => {
    const calls = []
    const factory = createUserScopedSupabaseClientFactory({
      projectUrl: 'https://example.supabase.co',
      publishableKey: 'sb_publishable_test',
      createClient: (...args) => { calls.push(args); return clientFor(tokenA) },
    })
    factory({ accessToken: tokenA })
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'https://example.supabase.co')
    assert.equal(calls[0][1], 'sb_publishable_test')
    assert.equal(calls[0][2].auth.persistSession, false)
    assert.equal(calls[0][2].global.headers.Authorization, `Bearer ${tokenA}`)
    assert.throws(() => createUserScopedSupabaseClientFactory({ projectUrl: 'https://example.supabase.co', publishableKey: 'service_role_secret', createClient() {} }), /publishable key/)
  })
})
