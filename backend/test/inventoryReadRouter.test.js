import test, { after, before, beforeEach, describe } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createInventoryReadRouter } from '../src/routes/inventoryReadRouter.js'
import { createSupabaseAuthStack } from '../src/supabaseAuthStack.js'

const issuer = 'https://example.supabase.co/auth/v1'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'

const state = {
  memberships: new Map(),
  stores: new Map(),
  permissions: { owner: ['catalog.read'], cashier: ['catalog.read'] },
  hiddenMemberships: new Set(),
  hiddenPermissions: new Set(),
  readerCalls: [],
  readerResult: { products: [], categories: [], canReadCost: false },
  readerError: null,
}

function queryClient() {
  return {
    from(table) {
      const filters = []
      const builder = {
        select() { return builder },
        eq(column, value) { filters.push([column, value]); return builder },
        maybeSingle() {
          const get = (name) => filters.find(([column]) => column === name)?.[1]
          if (table === 'store_memberships') {
            const key = `${get('user_id')}:${get('store_id')}`
            return Promise.resolve({ data: state.hiddenMemberships.has(key) ? null : state.memberships.get(key) || null, error: null })
          }
          if (table === 'stores') return Promise.resolve({ data: state.stores.get(get('id')) || null, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          const role = filters.find(([column]) => column === 'roles.code')?.[1]
          const data = state.hiddenPermissions.has(role)
            ? []
            : (state.permissions[role] || []).map((code) => ({ roles: { code: role }, permissions: { code } }))
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

function resetState() {
  state.memberships = new Map([
    [`${ownerId}:${storeId}`, { role: 'owner', status: 'active' }],
    [`${cashierId}:${storeId}`, { role: 'cashier', status: 'active' }],
  ])
  state.stores = new Map([[storeId, { status: 'active' }]])
  state.permissions = { owner: ['catalog.read'], cashier: ['catalog.read'] }
  state.hiddenMemberships.clear(); state.hiddenPermissions.clear(); state.readerCalls = []
  state.readerResult = {
    products: [{ id: 'variant-1', name: 'Rice', costCentavos: 1250, purchase_cost: 12.5 }],
    categories: ['Grains'],
    canReadCost: true,
  }
  state.readerError = null
}

async function makeToken(privateKey, subject) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'ES256', kid: 'inventory-test-key' })
    .setIssuer(issuer).setAudience('authenticated').setSubject(subject)
    .setIssuedAt().setExpirationTime('1h').sign(privateKey)
}

function json(response) {
  return response.text().then((text) => ({ status: response.status, body: text ? JSON.parse(text) : null }))
}

describe('detached inventory read router', () => {
  let privateKey
  let publicJwk
  let baseUrl
  let server

  before(async () => {
    const pair = await generateKeyPair('ES256')
    privateKey = pair.privateKey
    publicJwk = await exportJWK(pair.publicKey)
    publicJwk.alg = 'ES256'; publicJwk.kid = 'inventory-test-key'; publicJwk.use = 'sig'
    const authStack = createSupabaseAuthStack({
      runtimeConfig: { backendMode: 'supabase', supabase: { url: 'https://example.supabase.co', issuer, audience: 'authenticated', jwksUrl: 'https://example.supabase.co/auth/v1/.well-known/jwks.json' } },
      keyResolver: async () => publicJwk,
      queryClientFactory: async () => queryClient(),
    })
    const app = express()
    app.use(createInventoryReadRouter({
      authStack,
      inventoryReader: async (context) => {
        state.readerCalls.push(context)
        if (state.readerError) throw state.readerError
        return state.readerResult
      },
    }))
    app.use((_error, _request, response, _next) => response.status(500).json({ message: 'Inventory service unavailable.' }))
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

  test('returns owner inventory with cost fields and stable empty/list shape', async () => {
    const result = await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, {
      storeId,
      products: [{ id: 'variant-1', name: 'Rice', costCentavos: 1250 }],
      categories: ['Grains'],
      canReadCost: true,
    })
    assert.equal(state.readerCalls[0].storeId, storeId)
    assert.equal(state.readerCalls[0].userId, ownerId)
    assert.equal(state.readerCalls[0].role, 'owner')
    assert.equal(typeof state.readerCalls[0].accessToken, 'string')
    assert.match(state.readerCalls[0].accessToken, /^ey/)
  })

  test('returns cashier inventory without owner-only cost fields', async () => {
    const result = await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, cashierId)}` } }))
    assert.equal(result.status, 200)
    assert.equal(result.body.canReadCost, false)
    assert.equal(result.body.products[0].costCentavos, undefined)
    assert.equal(result.body.products[0].purchase_cost, undefined)
  })

  test('uses an explicit response allowlist and never forwards unexpected fields', async () => {
    state.readerResult = {
      products: [{
        id: 'variant-1', name: 'Rice', costCentavos: 1250, purchase_cost: 12.5,
        auditLog: 'must-not-leak', customerEmail: 'must-not-leak',
        units: [{ id: 'unit-1', label: 'piece', factor: 1, priceCentavos: 100, secret: 'must-not-leak' }],
      }],
      categories: ['Grains'], canReadCost: true,
    }
    const result = await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))
    assert.equal(result.status, 200)
    assert.deepEqual(result.body.products[0], {
      id: 'variant-1', name: 'Rice', costCentavos: 1250,
      units: [{ id: 'unit-1', label: 'piece', factor: 1, priceCentavos: 100 }],
    })
    assert.doesNotMatch(JSON.stringify(result.body), /auditLog|customerEmail|purchase_cost|must-not-leak/)
  })

  test('rejects missing or invalid authentication before the protected reader', async () => {
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`))).status, 401)
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: 'Bearer invalid.token' } }))).status, 401)
    assert.equal(state.readerCalls.length, 0)
  })

  test('denies wrong store, inactive membership/store, missing permission, and RLS-hidden rows', async () => {
    assert.equal((await json(await fetch(`${baseUrl}/stores/${otherStoreId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))).status, 403)
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'disabled' })
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))).status, 403)
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'active' }); state.stores.set(storeId, { status: 'disabled' })
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))).status, 403)
    state.stores.set(storeId, { status: 'active' }); state.permissions.owner = []
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))).status, 403)
    state.permissions.owner = ['catalog.read']; state.hiddenMemberships.add(`${ownerId}:${storeId}`)
    assert.equal((await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))).status, 403)
    assert.equal(state.readerCalls.length, 0)
  })

  test('returns an empty inventory without changing the response contract', async () => {
    state.readerResult = { products: [], categories: [], canReadCost: false }
    const result = await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, cashierId)}` } }))
    assert.deepEqual(result, { status: 200, body: { storeId, products: [], categories: [], canReadCost: false } })
  })

  test('returns a safe server error for reader failures and does not retry', async () => {
    state.readerError = new Error('database details must not leak')
    const result = await json(await fetch(`${baseUrl}/stores/${storeId}/inventory`, { headers: { Authorization: `Bearer ${await makeToken(privateKey, ownerId)}` } }))
    assert.deepEqual(result, { status: 500, body: { message: 'Inventory service unavailable.' } })
    assert.equal(state.readerCalls.length, 1)
    assert.doesNotMatch(JSON.stringify(result.body), /database details/i)
  })
})
