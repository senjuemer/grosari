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
  requireSupabaseAuth: requireSupabaseAuth({
    verifyAccessToken: async token => roles.has(token)
      ? { role: 'authenticated', userId: id(roles.get(token) === 'owner' ? 2 : 3) } : null
  }),
  requireStoreMembership: storeIdSource => requireStoreMembership({ storeIdSource, authorizationService }),
  requireStorePermission: (storeIdSource, permission) => requireStorePermission({ storeIdSource, permission, authorizationService }),
}
const calls = []
let server, origin
function clientFactory({ accessToken }) {
  return createClient('https://fixture.invalid', 'sb_publishable_fixture', {
    accessToken: async () => accessToken,
    global: {
      fetch: async (input, init = {}) => {
        const url = new URL(input)
        const headers = new Headers(init.headers)
        const token = headers.get('authorization')
        const accept = headers.get('accept') || ''
        const wantsSingle = accept.includes('vnd.pgrst.object+json')
        const body = init.body ? JSON.parse(init.body) : undefined
        calls.push({ url, method: init.method || 'GET', token, body })

        if (url.pathname.endsWith('/products')) {
          if ((init.method || 'GET') === 'POST') {
            const row = { product_id: 9001, store_id: storeId, ...body }
            return Response.json(wantsSingle ? row : [row], { status: 201 })
          }
          if (init.method === 'PATCH') {
            const row = { product_id: 9, store_id: storeId, name: 'Fixture', selling_price: 20, ...body }
            return Response.json(wantsSingle ? row : [row])
          }
          if (init.method === 'DELETE') {
            return Response.json(wantsSingle ? { product_id: 9 } : [])
          }
          assert.equal(url.searchParams.get('store_id'), 'eq.' + storeId)
          assert.equal(url.searchParams.get('order'), 'product_id.asc')
          const cursor = url.searchParams.get('product_id')?.startsWith('gt.') ? Number(url.searchParams.get('product_id').slice(3)) : null
          const rows = Array.from({ length: 1500 }, (_, i) => ({
            product_id: i + 10,
            store_id: storeId,
            name: `Prod ${i}`,
            purchase_cost: 20,
            selling_price: 25,
            conversion_factor: 1,
          }))
          const filtered = rows.filter((row) => cursor === null || row.product_id > cursor).slice(0, Number(url.searchParams.get('limit') || 100))
          return Response.json(wantsSingle ? (filtered[0] || null) : filtered)
        }

        if (url.pathname.endsWith('/inventory')) {
          if ((init.method || 'GET') === 'POST' || init.method === 'PATCH') {
            const row = { inventory_id: 1, product_id: body?.product_id ?? 9, store_id: storeId, quantity: body?.quantity ?? 6, reorder_level: 1 }
            return Response.json(wantsSingle ? row : [row])
          }
          const row = { inventory_id: 1, product_id: 10, store_id: storeId, quantity: 5, reorder_level: 1 }
          return Response.json(wantsSingle ? row : [row])
        }

        if (url.pathname.endsWith('/sales')) {
          const row = {
            sale_id: 1,
            pos_id: 1,
            receipt_number: 'R-1',
            total_amount: 50,
            base_unit_cost_snapshot: 30,
            status: 'completed',
            pos: { pos_id: 1, store_id: storeId, user_id: id(3), product_id: 10 },
          }
          return Response.json(wantsSingle ? row : [row])
        }

        if (url.pathname.endsWith('/sync')) {
          return Response.json(wantsSingle ? { sync_id: 1, store_id: storeId, ...body } : [{ sync_id: 1, store_id: storeId, ...body }], { status: 201 })
        }

        return Response.json([])
      }
    },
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
test('bounded catalog pages continue past the provider default size using store-filtered cursors', async () => {
  const ids = new Set()
  let cursor
  do {
    const res = await request('products?limit=100' + (cursor ? '&after=' + cursor : ''))
    assert.equal(res.status, 200)
    const { rows, nextCursor } = await res.json()
    assert.ok(rows.length <= 100)
    for (const row of rows) ids.add(String(row.product_id ?? row.id))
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
  assert.ok(requests.some(c => c.token === 'Bearer fixture-owner' && c.url.pathname.endsWith('/products') && c.url.searchParams.get('select').includes('purchase_cost')))
  assert.ok(requests.filter(c => c.token === 'Bearer fixture-cashier').every(c => !String(c.url.searchParams.get('select') || '').includes('purchase_cost')))
  assert.ok(requests.some(c => c.url.pathname.endsWith('/sales') && c.url.searchParams.get('pos.user_id') === 'eq.' + id(3)))
  assert.deepEqual(await (await request('membership', 'cashier')).json(), { storeId, role: 'cashier' })
  assert.equal((await request('membership', 'unknown')).status, 401)
  assert.equal((await request('membership', 'owner', 'GET', undefined, id(8))).status, 403)
  assert.equal((await request('reports/sales', 'cashier')).status, 403)
})
test('10-table product and stock routes enforce role and write directly to products, inventory, and sync', async () => {
  const input = { name: 'Fixture', selling_price: 20, purchase_cost: 10, target_store: id(8) }
  for (const [path, method, table, body] of [
    ['products', 'POST', '/sync', input],
    ['products/9', 'PATCH', '/products', input],
    ['products/9', 'DELETE', '/products', undefined],
    ['stock-adjustments', 'POST', '/sync', { device: id(5), operation: id(6), payload: { product_id: 9, quantity_delta: 1 } }],
  ]) {
    assert.equal((await request(path, 'cashier', method, body)).status, 403)
    assert.equal((await request(path, 'owner', method, body)).status, 200)
    assert.ok(calls.at(-1).url.pathname.endsWith(table))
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
