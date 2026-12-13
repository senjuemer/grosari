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
      products: [{
        product_id: 101,
        store_id: storeId,
        category: 'Grains',
        sku: 'RICE-1',
        name: 'Rice',
        description: 'Good rice',
        unit_code: 'kg',
        unit_label: 'Kilogram',
        conversion_factor: 1,
        purchase_cost: 40,
        selling_price: 55,
        barcode: '123',
        is_default: true,
        image_path: null,
        supplier: 'Local Mill',
        expiration_date: null,
        created_at: '2026-01-01',
        updated_at: '2026-01-01',
      }],
      inventory: [{
        inventory_id: 201,
        product_id: 101,
        store_id: storeId,
        quantity: 8,
        reorder_level: 2,
        updated_at: '2026-01-01',
      }],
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
    assert.deepEqual(state.calls.map((call) => call.table).sort(), ['inventory', 'products'])
    assert.equal(state.calls.find((c) => c.table === 'products').columns, SUPABASE_INVENTORY_FIELDS.productsOwner)
    assert.equal(state.calls.find((c) => c.table === 'inventory').columns, SUPABASE_INVENTORY_FIELDS.inventory)
  })

  test('Cashier never queries purchase_cost and receives no cost field', async () => {
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenB) })
    const result = await reader({ storeId, role: 'cashier', accessToken: tokenB })
    assert.equal(result.canReadCost, false)
    assert.equal(result.products[0].costCentavos, undefined)
    assert.equal(state.calls.find((c) => c.table === 'products').columns.includes('purchase_cost'), false)
  })

  test('requires valid ID (UUID or BIGINT), role, access token, and a non-elevated client', async () => {
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    await assert.rejects(() => reader({ storeId: 'bad', role: 'owner', accessToken: tokenA }), /storeId must be a valid ID/)
    await assert.rejects(() => reader({ storeId, role: 'manager', accessToken: tokenA }), /valid store role/)
    await assert.rejects(() => reader({ storeId, role: 'owner' }), /access token/)
    const elevated = createSupabaseInventoryReader({ clientFactory: async () => ({ serviceRole: true, from() {} }) })
    await assert.rejects(() => elevated({ storeId, role: 'owner', accessToken: tokenA }), /user-scoped/)
  })

  test('returns empty products when the RLS-scoped result is empty', async () => {
    state.datasets.products = []; state.datasets.inventory = []
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    const result = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.deepEqual(result, { products: [], categories: [], canReadCost: true })
  })

  test('supports BIGINT store and product IDs and filters cleanly by store', async () => {
    state.datasets.products[0].store_id = 55
    state.datasets.inventory[0].store_id = 55
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    const result = await reader({ storeId: '55', role: 'owner', accessToken: tokenA })
    assert.equal(result.products.length, 1)
    assert.equal(result.products[0].id, '101')
    assert.equal(result.products[0].stockBase, 8)
  })

  test('fails closed on duplicates, cross-store rows, and query errors', async () => {
    state.datasets.inventory.push({ ...state.datasets.inventory[0], inventory_id: 202 })
    const reader = createSupabaseInventoryReader({ clientFactory: async () => clientFor(tokenA) })
    await assert.rejects(() => reader({ storeId, role: 'owner', accessToken: tokenA }), /duplicate or invalid inventory/)

    reset(); state.datasets.products.push({ ...state.datasets.products[0], product_id: 102, store_id: otherStoreId })
    const isolated = await reader({ storeId, role: 'owner', accessToken: tokenA })
    assert.equal(isolated.products.some((product) => product.catalogProductId === 102), false)
    assert.ok(state.calls.every((call) => call.filters.some(([column, value]) => column === 'store_id' && value === storeId)))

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
