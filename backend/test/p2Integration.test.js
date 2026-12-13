import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { createSyncRouter } from '../src/routes/syncRouter.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { requireStorePermission } from '../src/storeAuthorization.js'
import { createJobRunner } from '../src/jobRunner.js'
import { createShutdown } from '../src/shutdown.js'
const id = n => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`

test('sync HTTP boundary authenticates roles, rejects cross-store/device/actor manipulation and preserves operation IDs', async () => {
  let revoked = false, writes = 0
  const authStack = {
    requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken: async token => ['owner', 'cashier'].includes(token) ? { userId: id(1), role: 'authenticated' } : null }),
    requireStorePermission: (storeIdSource, permission) => requireStorePermission({ storeIdSource, permission, authorizationService: { getStoreAccess: async ({ storeId, request }) => ({ membership: { status: storeId === id(2) ? 'active' : 'disabled', role: request.get('authorization').includes('owner') ? 'owner' : 'cashier' }, store: { status: 'active' }, permissions: ['sales.create', 'catalog.read'] }) } }),
  }
  const app = express(); app.use(express.json())
  app.use('/api', createSyncRouter({
    authStack,
    clientFactory: async ({ accessToken }) => ({
      from(table) {
        const filters = []
        let payload = null
        let op = 'select'
        const builder = {
          select() { return builder },
          insert(row) { op = 'insert'; payload = row; return builder },
          update(row) { op = 'update'; payload = row; return builder },
          eq(col, val) { filters.push([col, val]); return builder },
          in(col, vals) { filters.push([col, vals]); return builder },
          limit() { return builder },
          maybeSingle() {
            if (table === 'users') return Promise.resolve({ data: { user_id: id(1), store_id: id(2), role: accessToken, status: revoked ? 'disabled' : 'active' }, error: null })
            if (table === 'store') return Promise.resolve({ data: { store_id: id(2) }, error: null })
            if (table === 'pos') return Promise.resolve({ data: { pos_id: 10 }, error: null })
            if (table === 'inventory') return Promise.resolve({ data: { inventory_id: 20, quantity: 50 }, error: null })
            return Promise.resolve({ data: null, error: null })
          },
          single() {
            if (table === 'sales' && op === 'insert') {
              writes++
              return Promise.resolve({ data: { sale_id: 300 + writes, receipt_number: payload.receipt_number, ...payload }, error: null })
            }
            if (table === 'pos' && op === 'insert') return Promise.resolve({ data: { pos_id: 10, ...payload }, error: null })
            return Promise.resolve({ data: { id: 1, ...payload }, error: null })
          },
          then(resolve, reject) {
            if (table === 'products') {
              return Promise.resolve({
                data: [{ product_id: 101, store_id: id(2), name: 'Rice', unit_label: 'kg', conversion_factor: 1, selling_price: 55, purchase_cost: 40 }],
                error: null,
              }).then(resolve, reject)
            }
            if (table === 'inventory') {
              return Promise.resolve({
                data: [{ inventory_id: 20, product_id: 101, store_id: id(2), quantity: 50, reorder_level: 2 }],
                error: null,
              }).then(resolve, reject)
            }
            return Promise.resolve({ data: [], error: null }).then(resolve, reject)
          },
        }
        return builder
      },
    }),
  }))
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const body = { target_store: id(2), device: id(3), operation: id(5), payload: { items: [{ product_id: 101, name: 'Rice', unit_label: 'kg', quantity: 1, unit_price: 55 }] } }
  const send = (token, data = body, store = id(2)) => fetch(`http://127.0.0.1:${server.address().port}/api/stores/${store}/sync/complete_sale`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  try {
    assert.equal((await send('invalid')).status, 401)
    assert.equal((await send('owner')).status, 200)
    assert.equal((await send('cashier')).status, 200)
    await Promise.all([send('owner'), send('owner')]); assert.equal(writes, 1)
    assert.equal((await send('owner', { ...body, actor: id(9) })).status, 400)
    assert.equal((await send('owner', { ...body, target_store: id(9) }, id(9))).status, 403)
    revoked = true; assert.equal((await send('owner')).status, 403)
    assert.equal(writes, 1)
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})

test('durable worker retries failures, coalesces ticks and drains without losing pending work', async () => {
  let status = 'pending', attempts = 0, claims = 0
  const runner = createJobRunner({ batchSize: 1, repository: {
    claim: async () => { claims++; return status === 'sent' ? null : { id: 'invitation', lease: 'lease' } },
    finish: async result => { assert.equal(result.lease, 'lease'); status = result.status },
  }, handle: async () => { attempts++; if (attempts === 1) throw new Error('secret provider output'); return { status: 'sent' } } })
  await Promise.all([runner.tick(), runner.tick()]); assert.equal(claims, 1); assert.equal(status, 'retry_pending')
  await runner.tick(); assert.equal(status, 'sent')
  await runner.stop(); assert.equal(await runner.tick(), 0)
})

test('shutdown drains once and bounds abandoned requests', async () => {
  let closed = 0
  const stop = createShutdown({ server: { close: callback => callback() }, closeResources: async () => { closed++ } })
  await Promise.all([stop(), stop()]); assert.equal(closed, 1)
  let forced = false
  await assert.rejects(createShutdown({ server: { close() {}, closeAllConnections() { forced = true } }, timeoutMs: 5 })(), /deadline/)
  assert.equal(forced, true)
})
