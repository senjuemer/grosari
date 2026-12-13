import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { createStoreReads } from '../src/routes/storeReads.js'
import { createCatalogWrites } from '../src/routes/catalogWrites.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { requireStoreMembership, requireStorePermission } from '../src/storeAuthorization.js'
import { createSupabaseReadiness } from '../src/supabaseReadiness.js'

const id = n => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0')
const storeId = id(1)
const roles = new Map([['fixture-owner', 'owner'], ['fixture-cashier', 'cashier']])
const grants = ['catalog.read', 'catalog.write', 'inventory.adjust', 'reports.read', 'sales.read_own']
const authorizationService = {
  async getStoreAccess({ request, storeId: target }) {
    const role = request.supabaseAuth.userId === id(2) ? 'owner' : 'cashier'
    return { membership: { role, status: target === storeId ? 'active' : 'disabled' }, store: { status: 'active' }, permissions: grants }
  },
}
const authStack = {
  requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken: async token => roles.has(token)
    ? { role: 'authenticated', userId: id(roles.get(token) === 'owner' ? 2 : 3) } : null }),
  requireStoreMembership: storeIdSource => requireStoreMembership({ storeIdSource, authorizationService }),
  requireStorePermission: (storeIdSource, permission) => requireStorePermission({ storeIdSource, permission, authorizationService }),
}
const calls = []
let server, origin
function clientFactory({ accessToken }) {
  return createClient('https://fixture.invalid', 'sb_publishable_fixture', {
    accessToken: async () => accessToken,
    global: { fetch: async (input, init) => {
      const url = new URL(input)
      const token = new Headers(init.headers).get('authorization')
      calls.push({ url, token, body: init.body && JSON.parse(init.body) })
      if (url.pathname.includes('/rpc/')) return Response.json({ status: 'applied' })
      assert.equal(url.searchParams.get('store_id'), 'eq.' + storeId)
      assert.equal(url.searchParams.get('order'), 'id.asc')
      const cursor = url.searchParams.get('id')?.slice(3)
      const rows = Array.from({ length: 1500 }, (_, i) => ({ id: id(i + 10), store_id: storeId, cashier_id: id(3) }))
      return Response.json(rows.filter(row => !cursor || row.id > cursor).slice(0, Number(url.searchParams.get('limit'))))
    } },
  })
}
before(async () => {
  const app = express()
  app.use(express.json(), createStoreReads({ authStack, clientFactory }), createCatalogWrites({ authStack, clientFactory }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
})
after(() => new Promise(resolve => server.close(resolve)))
function request(path, role = 'owner', method = 'GET', body, store = storeId) {
  return fetch(origin + '/stores/' + store + '/' + path, {
    method, headers: { Authorization: 'Bearer fixture-' + role, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}
test('bounded catalog pages continue past the provider default size using store-filtered UUID cursors', async () => {
  const ids = new Set()
  let cursor
  do {
    const res = await request('products?limit=100' + (cursor ? '&after=' + cursor : ''))
    assert.equal(res.status, 200)
    const { rows, nextCursor } = await res.json()
    assert.ok(rows.length <= 100)
    for (const row of rows) ids.add(row.id)
    cursor = nextCursor
  } while (cursor)
  assert.equal(ids.size, 1500)
  assert.equal((await request('products?limit=101')).status, 400)
  assert.equal((await request('products?after=invalid')).status, 400)
})
test('concurrent reads isolate credentials, cashier sales and cost fields', async () => {
  const start = calls.length
  const responses = await Promise.all([request('inventory'), request('inventory', 'cashier'), request('sales', 'cashier'), request('reports/sales')])
  assert.ok(responses.every(r => r.status === 200))
  const requests = calls.slice(start)
  assert.ok(requests.some(c => c.token === 'Bearer fixture-owner' && c.url.searchParams.get('select').includes('purchase_cost')))
  assert.ok(requests.filter(c => c.token === 'Bearer fixture-cashier').every(c => !c.url.searchParams.get('select').includes('purchase_cost')))
  assert.ok(requests.some(c => c.url.searchParams.get('cashier_id') === 'eq.' + id(3)))
  assert.deepEqual(await (await request('membership', 'cashier')).json(), { storeId, role: 'cashier' })
  assert.equal((await request('membership', 'unknown')).status, 401)
  assert.equal((await request('membership', 'owner', 'GET', undefined, id(8))).status, 403)
  assert.equal((await request('reports/sales', 'cashier')).status, 403)
})
test('fixture-only product and stock routes enforce role and forward only controlled RPC arguments', async () => {
  const input = { name: 'Fixture', target_store: id(8) }
  for (const [path, method, rpc, body] of [
    ['products', 'POST', 'create_product', input], ['products/' + id(9), 'PATCH', 'update_product', input],
    ['products/' + id(9), 'DELETE', 'archive_product', undefined],
    ['stock-adjustments', 'POST', 'adjust_stock', { device: id(5), operation: id(6), payload: { quantity_delta: 1 } }],
  ]) {
    assert.equal((await request(path, 'cashier', method, body)).status, 403)
    assert.equal((await request(path, 'owner', method, body)).status, 200)
    assert.equal(calls.at(-1).url.pathname, '/rest/v1/rpc/' + rpc)
    assert.equal(calls.at(-1).body.target_store, storeId)
  }
})
test('readiness coalesces failures and rejects a gateway error as proof of database connectivity', async () => {
  let requests = 0
  const probe = createSupabaseReadiness({ supabase: { jwksUrl: 'https://fixture.invalid/keys', url: 'https://fixture.invalid' } }, async () => {
    requests++
    return Response.json({ code: 'INVALID_API_KEY' }, { status: 401 })
  })
  const results = await Promise.all([probe(), probe(), probe()])
  assert.deepEqual(results[0], { jwks: false, database: false })
  await probe()
  assert.equal(requests, 2)
})
test('store reads enforce the request limit even without a valid session', async () => {
  let status
  for (let i = 0; i <= 120 && status !== 429; i++) status = (await request('products', 'unknown')).status
  assert.equal(status, 429)
})
