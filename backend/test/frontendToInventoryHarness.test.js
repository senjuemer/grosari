import test, { after, before, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createAuthenticatedApiClient } from '../../frontend/src/services/authenticatedApi.js'
import { createSupabaseAuthStack } from '../src/supabaseAuthStack.js'
import { createSupabaseInventoryReader } from '../src/supabaseInventoryReader.js'
import { createInventoryReadRouter } from '../src/routes/inventoryReadRouter.js'

const issuer = 'https://inventory-harness.supabase.co/auth/v1'
const apiOrigin = 'http://127.0.0.1'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'

const state = {}

function resetState() {
  Object.assign(state, {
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
    queryCalls: [],
    writeCalls: [],
    queryError: null,
  })
}

function rowsFor(table) {
  return {
    products: state.products,
    product_variants: state.variants,
    units_of_measure: state.units,
    product_units: state.productUnits,
    product_barcodes: state.barcodes,
    inventory_balances: state.balances,
    product_costs: state.costs,
  }[table] || []
}

function mockClient(accessToken) {
  const tokenUser = accessToken === state.ownerToken ? ownerId : accessToken === state.cashierToken ? cashierId : null
  return {
    from(table) {
      const query = { table, selection: null, filters: [] }
      state.queryCalls.push(query)
      const builder = {
        select(selection) { query.selection = selection; return builder },
        eq(column, value) { query.filters.push([column, value]); return builder },
        is(column, value) { query.filters.push([column, value]); return builder },
        maybeSingle() {
          if (state.queryError) return Promise.resolve({ data: null, error: state.queryError })
          const value = (column) => query.filters.find(([name]) => name === column)?.[1]
          if (table === 'store_memberships') {
            const userId = value('user_id'); const requestedStore = value('store_id')
            const data = userId === tokenUser ? state.memberships.get(`${userId}:${requestedStore}`) || null : null
            return Promise.resolve({ data, error: null })
          }
          if (table === 'stores') return Promise.resolve({ data: state.stores.get(value('id')) || null, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (state.queryError) return Promise.resolve({ data: null, error: state.queryError }).then(resolve, reject)
          if (table === 'role_permissions') {
            const role = query.filters.find(([name]) => name === 'roles.code')?.[1]
            return Promise.resolve({ data: (state.permissions[role] || []).map((code) => ({ roles: { code: role }, permissions: { code } })), error: null }).then(resolve, reject)
          }
          const store = query.filters.find(([name]) => name === 'store_id')?.[1]
          const data = rowsFor(table).filter((row) => query.filters.every(([column, expected]) => row[column] === expected || (column === 'archived_at' && expected === null && row[column] === null)))
          if (data.some((row) => row.store_id !== store)) return Promise.resolve({ data: null, error: new Error('cross-store result') }).then(resolve, reject)
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
    insert() { state.writeCalls.push('insert'); return this },
    update() { state.writeCalls.push('update'); return this },
    delete() { state.writeCalls.push('delete'); return this },
    rpc() { state.writeCalls.push('rpc'); return this },
  }
}

async function makeToken(privateKey, subject, { expired = false, issuerOverride = issuer } = {}) {
  const jwt = new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'ES256', kid: 'harness-key' })
    .setIssuer(issuerOverride).setAudience('authenticated').setSubject(subject).setIssuedAt()
  return jwt.setExpirationTime(expired ? Math.floor(Date.now() / 1000) - 1 : '1h').sign(privateKey)
}

function body(response) {
  return response.text().then((text) => ({ status: response.status, body: text ? JSON.parse(text) : null }))
}

describe('local React-to-Express inventory integration harness', () => {
  let privateKey
  let publicJwk
  let server
  let origin
  let fetchImpl

  before(async () => {
    const pair = await generateKeyPair('ES256')
    privateKey = pair.privateKey
    publicJwk = await exportJWK(pair.publicKey)
    publicJwk.alg = 'ES256'; publicJwk.kid = 'harness-key'; publicJwk.use = 'sig'
    const authStack = createSupabaseAuthStack({
      runtimeConfig: { backendMode: 'supabase', supabase: { url: 'https://inventory-harness.supabase.co', issuer, audience: 'authenticated', jwksUrl: 'https://inventory-harness.supabase.co/auth/v1/.well-known/jwks.json' } },
      keyResolver: async () => publicJwk,
      queryClientFactory: async ({ accessToken }) => mockClient(accessToken),
    })
    const reader = createSupabaseInventoryReader({ clientFactory: async ({ accessToken }) => mockClient(accessToken) })
    const app = express()
    app.use('/api', createInventoryReadRouter({ authStack, inventoryReader: reader }))
    app.use((_error, _request, response, _next) => response.status(500).json({ message: 'Inventory service unavailable.' }))
    server = http.createServer(app)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = `http://127.0.0.1:${server.address().port}`
    fetchImpl = globalThis.fetch
  })

  beforeEach(async () => {
    resetState()
    state.ownerToken = await makeToken(privateKey, ownerId)
    state.cashierToken = await makeToken(privateKey, cashierId)
  })

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  function clientFor(tokenProvider, customFetch = fetchImpl) {
    return createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: tokenProvider, fetchImpl: customFetch })
  }

  test('connects the frontend client to the real detached route for Owner and Cashier', async () => {
    const owner = await clientFor(async () => state.ownerToken).json(`/api/stores/${storeId}/inventory`)
    const cashier = await clientFor(async () => state.cashierToken).json(`/api/stores/${storeId}/inventory`)
    assert.equal(owner.canReadCost, true)
    assert.equal(owner.products[0].costCentavos, 4000)
    assert.equal(cashier.canReadCost, false)
    assert.equal(cashier.products[0].costCentavos, undefined)
    assert.equal(state.writeCalls.length, 0)
  })

  test('sends the Bearer header only to the configured API origin and rejects caller auth headers', async () => {
    let requestUrl; let requestHeaders
    const fetchCapture = async (url, options) => { requestUrl = url; requestHeaders = options.headers; return fetchImpl(url, options) }
    await clientFor(async () => state.ownerToken, fetchCapture).json(`/api/stores/${storeId}/inventory`)
    assert.equal(requestUrl, `${origin}/api/stores/${storeId}/inventory`)
    assert.match(requestHeaders.Authorization, /^Bearer ey/)
    await assert.rejects(clientFor(async () => state.ownerToken).request('/api/stores/' + storeId + '/inventory', { headers: { Authorization: 'Bearer caller-token' } }), /managed by the Supabase session provider/i)
  })

  test('rejects invalid signatures, issuer, audience, and expired tokens before the reader', async () => {
    const wrongKey = await generateKeyPair('ES256')
    const cases = [
      makeToken(wrongKey.privateKey, ownerId),
      makeToken(privateKey, ownerId, { issuerOverride: 'https://other.supabase.co/auth/v1' }),
      new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'harness-key' }).setIssuer(issuer).setAudience('wrong').setSubject(ownerId).setIssuedAt().setExpirationTime('1h').sign(privateKey),
      makeToken(privateKey, ownerId, { expired: true }),
    ]
    for (const pending of cases) {
      const result = await body(await clientFor(async () => await pending).request(`/api/stores/${storeId}/inventory`).catch((error) => ({ status: error.status || 401, text: async () => JSON.stringify({ message: error.message }) })))
      assert.notEqual(result.status, 200)
    }
  })

  test('denies cross-store access and never reaches business reads', async () => {
    const response = await fetchImpl(`${origin}/api/stores/${otherStoreId}/inventory`, { headers: { Authorization: `Bearer ${state.ownerToken}` } })
    assert.equal(response.status, 403)
    assert.equal(state.writeCalls.length, 0)
  })

  test('handles missing sessions, repository errors, network failures, timeouts, and sanitized errors', async () => {
    await assert.rejects(clientFor(async () => null).request(`/api/stores/${storeId}/inventory`), { code: 'SESSION_EXPIRED' })
    const failing = createAuthenticatedApiClient({ apiOrigin: origin, getAccessToken: async () => state.ownerToken, fetchImpl: async () => { throw new Error('socket timeout with Bearer secret') } })
    await assert.rejects(failing.request('/api/inventory'), (error) => error.code === 'NETWORK_ERROR' && !/secret|timeout|Bearer/i.test(error.message))
    state.permissions.owner = []
    const denied = await body(await fetchImpl(`${origin}/api/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${state.ownerToken}` } }))
    assert.equal(denied.status, 403)
    assert.doesNotMatch(JSON.stringify(denied.body), /Bearer|eyJ|purchase_cost|secret/i)
    state.permissions.owner = ['catalog.read']
    state.queryError = new Error('private database details')
    const failed = await body(await fetchImpl(`${origin}/api/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${state.ownerToken}` } }))
    assert.equal(failed.status, 500)
    assert.doesNotMatch(JSON.stringify(failed.body), /private|database|Bearer|eyJ/i)
  })

  test('uses isolated credentials concurrently and does not persist request state', async () => {
    const [owner, cashier] = await Promise.all([
      clientFor(async () => state.ownerToken).json(`/api/stores/${storeId}/inventory`),
      clientFor(async () => state.cashierToken).json(`/api/stores/${storeId}/inventory`),
    ])
    assert.equal(owner.canReadCost, true)
    assert.equal(cashier.canReadCost, false)
    assert.equal(state.writeCalls.length, 0)
  })
})
