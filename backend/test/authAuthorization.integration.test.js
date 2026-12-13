import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { describe, test, before, after } from 'node:test'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { createSupabaseTokenVerifier } from '../src/supabaseTokenVerifier.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { requireStoreMembership, requireStorePermission, storeIdSourceFromPaths } from '../src/storeAuthorization.js'
import { createSupabaseAuthorizationRepository } from '../src/supabaseAuthorizationRepository.js'
import { createSupabaseAuthorizationQueries } from '../src/supabaseAuthorizationQueries.js'

const issuer = 'https://example.supabase.co/auth/v1'
const audience = 'authenticated'
const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
let privateKey
let publicJwk
let server
let baseUrl

const state = {
  memberships: new Map([
    [`${ownerId}:${storeId}`, { role: 'owner', status: 'active' }],
    [`${cashierId}:${storeId}`, { role: 'cashier', status: 'active' }],
  ]),
  stores: new Map([[storeId, { status: 'active' }]]),
  permissions: {
    owner: ['catalog.read', 'catalog.write', 'staff.manage'],
    cashier: ['catalog.read'],
  },
  hiddenMemberships: new Set(),
  hiddenPermissions: new Set(),
  incompletePermissions: false,
  failure: null,
}

function mockSupabaseClient() {
  return {
    from(table) {
      const filters = []
      const builder = {
        select() { return builder },
        eq(column, value) { filters.push([column, value]); return builder },
        maybeSingle() {
          if (state.failure) return Promise.resolve({ data: null, error: state.failure })
          const get = (column) => filters.find(([name]) => name === column)?.[1]
          if (table === 'store_memberships') {
            const userId = get('user_id'); const targetStore = get('store_id')
            if (state.hiddenMemberships.has(`${userId}:${targetStore}`)) return Promise.resolve({ data: null, error: null })
            return Promise.resolve({ data: state.memberships.get(`${userId}:${targetStore}`) || null, error: null })
          }
          if (table === 'stores') return Promise.resolve({ data: state.stores.get(get('id')) || null, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (state.failure) return Promise.resolve({ data: null, error: state.failure }).then(resolve, reject)
          const role = filters.find(([column]) => column === 'roles.code')?.[1]
          if (state.hiddenPermissions.has(role)) return Promise.resolve({ data: [], error: null }).then(resolve, reject)
          if (state.incompletePermissions) return Promise.resolve({ data: [{ roles: { code: role }, permissions: null }], error: null }).then(resolve, reject)
          const rows = (state.permissions[role] || []).map((code) => ({ roles: { code: role }, permissions: { code } }))
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

function responseJson(response) {
  return response.json().then((body) => ({ status: response.status, body }))
}

async function makeToken(subject, overrides = {}) {
  const { role = 'authenticated', ...claims } = overrides
  return new SignJWT({ role, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'integration-key', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey)
}

function buildHarness() {
  const verifier = createSupabaseTokenVerifier({
    issuer,
    audience,
    keyResolver: async () => publicJwk,
  })
  const queries = createSupabaseAuthorizationQueries({ client: mockSupabaseClient() })
  const repository = createSupabaseAuthorizationRepository({ queries })
  const source = storeIdSourceFromPaths('params.storeId', 'query.store_id')
  const auth = requireSupabaseAuth({ verifyAccessToken: verifier })
  const member = requireStoreMembership({ authorizationService: repository, storeIdSource: source })
  const catalogRead = requireStorePermission({ authorizationService: repository, storeIdSource: source, permission: 'catalog.read' })
  const staffManage = requireStorePermission({ authorizationService: repository, storeIdSource: source, permission: 'staff.manage' })
  const app = express()
  app.get('/stores/:storeId/catalog', auth, member, catalogRead, (req, res) => res.json({ ok: true, userId: req.supabaseAuth.userId, role: req.storeAuthorization.role }))
  app.post('/stores/:storeId/staff', auth, member, staffManage, (req, res) => res.json({ ok: true }))
  app.get('/stores/:storeId/ambiguous', auth, member, catalogRead, (req, res) => res.json({ ok: true }))
  app.use((error, _req, res, _next) => res.status(500).json({ message: 'Internal authorization failure.' }))
  return app
}

describe('local Supabase auth and authorization integration harness', () => {
  before(async () => {
    const pair = await generateKeyPair('ES256')
    privateKey = pair.privateKey
    publicJwk = await exportJWK(pair.publicKey)
    publicJwk.alg = 'ES256'; publicJwk.kid = 'integration-key'; publicJwk.use = 'sig'
    server = http.createServer(buildHarness())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    baseUrl = `http://127.0.0.1:${server.address().port}`
  })

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  before(() => {
    state.failure = null
    state.hiddenMemberships.clear()
    state.hiddenPermissions.clear()
    state.incompletePermissions = false
  })

  test('allows authenticated Owner catalog read', async () => {
    const result = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    assert.deepEqual(result, { status: 200, body: { ok: true, userId: ownerId, role: 'owner' } })
  })

  test('allows authenticated Cashier catalog read', async () => {
    const result = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(cashierId)}` } }))
    assert.equal(result.status, 200); assert.equal(result.body.role, 'cashier')
  })

  test('denies Cashier Owner-only staff permission', async () => {
    const result = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/staff`, { method: 'POST', headers: { Authorization: `Bearer ${await makeToken(cashierId)}` } }))
    assert.equal(result.status, 403)
  })

  test('rejects missing and invalid bearer tokens without entering handlers', async () => {
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`))).status, 401)
    const invalid = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: 'Bearer invalid.token.value' } }))
    assert.equal(invalid.status, 401); assert.doesNotMatch(JSON.stringify(invalid.body), /JWKS|signature|token detail/i)
  })

  test('denies wrong store and missing membership', async () => {
    const wrong = await responseJson(await fetch(`${baseUrl}/stores/${otherStoreId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    assert.equal(wrong.status, 403)
    state.memberships.delete(`${cashierId}:${storeId}`)
    const missing = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(cashierId)}` } }))
    assert.equal(missing.status, 403)
    state.memberships.set(`${cashierId}:${storeId}`, { role: 'cashier', status: 'active' })
  })

  test('denies inactive membership and inactive store', async () => {
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'disabled' })
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))).status, 403)
    state.memberships.set(`${ownerId}:${storeId}`, { role: 'owner', status: 'active' })
    state.stores.set(storeId, { status: 'disabled' })
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))).status, 403)
    state.stores.set(storeId, { status: 'active' })
  })

  test('treats RLS-hidden membership and permission rows as denial', async () => {
    state.hiddenMemberships.add(`${ownerId}:${storeId}`)
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))).status, 403)
    state.hiddenMemberships.clear()
    state.hiddenPermissions.add('owner')
    assert.equal((await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))).status, 403)
    state.hiddenPermissions.clear()
  })

  test('rejects ambiguous store identifiers', async () => {
    const result = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/ambiguous?store_id=${otherStoreId}`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    assert.equal(result.status, 400)
  })

  test('returns 500 safely for incomplete query data and unexpected query failures', async () => {
    state.incompletePermissions = true
    const incomplete = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    assert.equal(incomplete.status, 500); assert.deepEqual(incomplete.body, { message: 'Internal authorization failure.' })
    state.incompletePermissions = false
    state.failure = { code: 'XX000', message: 'internal test failure' }
    const failed = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    assert.equal(failed.status, 500); assert.doesNotMatch(JSON.stringify(failed.body), /internal test failure|XX000/i)
    state.failure = null
  })

  test('keeps requests isolated and uses JWT subject, not supplied user IDs', async () => {
    const owner = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog?user_id=${cashierId}`, { headers: { Authorization: `Bearer ${await makeToken(ownerId)}` } }))
    const cashier = await responseJson(await fetch(`${baseUrl}/stores/${storeId}/catalog?user_id=${ownerId}`, { headers: { Authorization: `Bearer ${await makeToken(cashierId)}` } }))
    assert.equal(owner.body.userId, ownerId)
    assert.equal(cashier.body.userId, cashierId)
  })
})

