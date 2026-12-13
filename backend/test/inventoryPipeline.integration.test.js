import test, { after, before, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createSupabaseAuthStack } from '../src/supabaseAuthStack.js'
import { createSupabaseInventoryReader } from '../src/supabaseInventoryReader.js'
import { createInventoryReadRouter } from '../src/routes/inventoryReadRouter.js'
import { getSupabaseRequestContext } from '../src/supabaseRequestContext.js'

const issuer = 'https://example.supabase.co/auth/v1'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'

const state = {}

function resetState() {
  Object.assign(state, {
    failure: null,
    hiddenMemberships: new Set(),
    hiddenPermissions: new Set(),
    memberships: new Map([
      [`${ownerId}:${storeId}`, { role: 'owner', status: 'active' }],
      [`${cashierId}:${storeId}`, { role: 'cashier', status: 'active' }],
    ]),
    stores: new Map([[storeId, { status: 'active' }]]),
    permissions: { owner: ['catalog.read'], cashier: ['catalog.read'] },
    products: [{ id: 'product-1', store_id: storeId, category_id: 'cat', name: 'Rice', description: '', image_path: null, updated_at: '2026-01-01', archived_at: null }],
    variants: [{ id: 'variant-1', store_id: storeId, product_id: 'product-1', base_unit_id: 'unit-1', sku: 'RICE', name: 'Default', reorder_level: 1, archived_at: null }],
    units: [{ id: 'unit-1', store_id: storeId, code: 'kg', name: 'Kilogram', fractional: false }],
    productUnits: [{ id: 'pu-1', store_id: storeId, variant_id: 'variant-1', unit_id: 'unit-1', factor: 1, selling_price: 50, archived_at: null }],
    barcodes: [{ store_id: storeId, product_unit_id: 'pu-1', barcode: '123' }],
    balances: [{ store_id: storeId, variant_id: 'variant-1', quantity: 10, version: 1 }],
    costs: [{ store_id: storeId, variant_id: 'variant-1', purchase_cost: 40 }],
    readerCalls: [],
    requests: [],
  })
}

function tableRows(table) {
  return {
    store_memberships: state.memberships,
    stores: state.stores,
    products: state.products,
    product_variants: state.variants,
    units_of_measure: state.units,
    product_units: state.productUnits,
    product_barcodes: state.barcodes,
    inventory_balances: state.balances,
    product_costs: state.costs,
  }[table]
}

function createMockClient(accessToken) {
  let tokenUser = null
  try {
    tokenUser = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()).sub
  } catch {
    tokenUser = accessToken === 'owner-token' ? ownerId : accessToken === 'cashier-token' ? cashierId : null
  }
  return {
    from(table) {
      const filters = []
      const builder = {
        select() { return builder },
        eq(column, value) { filters.push([column, value]); return builder },
        is(column, value) { filters.push([column, value]); return builder },
        maybeSingle() {
          if (state.failure) return Promise.resolve({ data: null, error: state.failure })
          const get = (name) => filters.find(([column]) => column === name)?.[1]
          if (table === 'store_memberships') {
            if (tokenUser && get('user_id') !== tokenUser) return Promise.resolve({ data: null, error: null })
            const key = `${get('user_id')}:${get('store_id')}`
            return Promise.resolve({ data: state.hiddenMemberships.has(key) ? null : state.memberships.get(key) || null, error: null })
          }
          if (table === 'stores') return Promise.resolve({ data: state.stores.get(get('id')) || null, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (state.failure) return Promise.resolve({ data: null, error: state.failure }).then(resolve, reject)
          const role = filters.find(([column]) => column === 'roles.code')?.[1]
          const data = state.hiddenPermissions.has(role) ? [] : (state.permissions[role] || []).map((code) => ({ roles: { code: role }, permissions: { code } }))
          if (table === 'role_permissions') return Promise.resolve({ data, error: null }).then(resolve, reject)
          const storeFilter = filters.find(([column]) => column === 'store_id')?.[1]
          const rows = Array.isArray(tableRows(table)) ? tableRows(table) : []
          const filtered = rows.filter((row) => filters.every(([column, value]) => row[column] === value))
          if (storeFilter !== undefined && filtered.some((row) => row.store_id !== storeFilter)) return Promise.resolve({ data: null, error: new Error('store filter violation') }).then(resolve, reject)
          return Promise.resolve({ data: filtered, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

function responseJson(response) {
  return response.text().then((text) => ({ status: response.status, body: text ? JSON.parse(text) : null }))
}

async function token(privateKey, subject, value) {
  return new SignJWT({ role: 'authenticated', marker: value })
    .setProtectedHeader({ alg: 'ES256', kid: 'pipeline-key' })
    .setIssuer(issuer).setAudience('authenticated').setSubject(subject)
    .setIssuedAt().setExpirationTime('1h').sign(privateKey)
}

describe('complete detached Supabase inventory pipeline', () => {
  let privateKey
  let publicJwk
  let baseUrl
  let server

  before(async () => {
    const pair = await generateKeyPair('ES256')
    privateKey = pair.privateKey
    publicJwk = await exportJWK(pair.publicKey)
    publicJwk.alg = 'ES256'; publicJwk.kid = 'pipeline-key'; publicJwk.use = 'sig'
    const authStack = createSupabaseAuthStack({
      runtimeConfig: { backendMode: 'supabase', supabase: { url: 'https://example.supabase.co', issuer, audience: 'authenticated', jwksUrl: 'https://example.supabase.co/auth/v1/.well-known/jwks.json' } },
      keyResolver: async () => publicJwk,
      queryClientFactory: async ({ accessToken }) => createMockClient(accessToken),
    })
    const inventoryReader = createSupabaseInventoryReader({
      clientFactory: async ({ accessToken }) => createMockClient(accessToken),
    })
    const app = express()
    app.use((request, _response, next) => { state.requests.push(request); next() })
    app.use(createInventoryReadRouter({ authStack, inventoryReader: async (context) => {
      state.readerCalls.push(context)
      return inventoryReader(context)
    } }))
    app.use((_error, _request, response, _next) => response.status(500).json({ message: 'Internal inventory failure.' }))
    server = http.createServer(app)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    baseUrl = `http://127.0.0.1:${server.address().port}`
  })

  beforeEach(resetState)

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  test('completes Owner and Cashier requests with isolated credentials and fields', async () => {
    const ownerResult = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))
    const cashierResult = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, cashierId, 'cashier')}` } }))
    assert.equal(ownerResult.status, 200); assert.equal(ownerResult.body.canReadCost, true); assert.equal(ownerResult.body.products[0].costCentavos, 4000)
    assert.equal(cashierResult.status, 200); assert.equal(cashierResult.body.canReadCost, false); assert.equal(cashierResult.body.products[0].costCentavos, undefined)
    assert.notEqual(state.readerCalls[0].accessToken, state.readerCalls[1].accessToken)
    assert.equal(state.readerCalls[0].userId, ownerId); assert.equal(state.readerCalls[1].userId, cashierId)
    assert.equal(getSupabaseRequestContext(state.requests[0]), null); assert.equal(getSupabaseRequestContext(state.requests[1]), null)
    assert.doesNotMatch(JSON.stringify(ownerResult.body), /owner-token|cashier-token|authorization/i)
  })

  test('denies invalid IDs, cross-store access, missing/inactive membership, inactive store, and denied permission', async () => {
    const auth = { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` }
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/not-a-uuid/inventory`, { headers: auth }))).status, 400)
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${otherStoreId}/inventory`, { headers: auth }))).status, 403)
    state.memberships.delete(`${ownerId}:${storeId}`)
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: auth }))).status, 403)
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'disabled' })
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: auth }))).status, 403)
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'active' }); state.stores.set(storeId, { status: 'disabled' })
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: auth }))).status, 403)
    state.stores.set(storeId, { status: 'active' }); state.permissions.owner = []
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: auth }))).status, 403)
    assert.equal(state.readerCalls.length, 0)
  })

  test('denies missing/invalid tokens and RLS-hidden authorization data', async () => {
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`))).status, 401)
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: 'Bearer invalid' } }))).status, 401)
    state.hiddenMemberships.add(`${ownerId}:${storeId}`)
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))).status, 403)
    state.hiddenMemberships.clear(); state.hiddenPermissions.add('owner')
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))).status, 403)
    assert.equal(state.readerCalls.length, 0)
  })

  test('handles empty inventory, malformed records, query failures, and cleans context after errors', async () => {
    state.products = []; state.variants = []; state.productUnits = []; state.barcodes = []; state.balances = []; state.costs = []
    const empty = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))
    assert.deepEqual(empty.body.products, [])
    state.products = [{ id: 'product-1', store_id: storeId, category_id: 'cat', name: 'Rice', archived_at: null }]
    state.variants = [{ id: 'variant-1', store_id: storeId, product_id: 'product-1', base_unit_id: 'unit-1', sku: 'RICE', name: 'Default', reorder_level: 1, archived_at: null }]
    state.productUnits = []
    const malformed = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))
    assert.equal(malformed.status, 500)
    state.failure = new Error('query failure')
    const failed = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }))
    assert.equal(failed.status, 500)
    assert.ok(state.requests.every((request) => getSupabaseRequestContext(request) === null))
  })

  test('never shares mutable authorization state across concurrent requests', async () => {
    const results = await Promise.all([
      fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, ownerId, 'owner')}` } }).then(responseJson),
      fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await token(privateKey, cashierId, 'cashier')}` } }).then(responseJson),
    ])
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 200])
    assert.equal(new Set(state.readerCalls.map((call) => call.userId)).size, 2)
    assert.equal(new Set(state.readerCalls.map((call) => call.accessToken)).size, 2)
  })
})
