import { expect, it, vi } from 'vitest'
import { createBackendSync, createBackendRequest } from './backendSync'
import { db } from '../database/localDb'
import express from '../../../backend/node_modules/express/index.js'
import { createSyncRouter } from '../../../backend/src/routes/syncRouter.js'
import { requireSupabaseAuth } from '../../../backend/src/requireSupabaseAuth.js'
import { requireStorePermission } from '../../../backend/src/storeAuthorization.js'
import { once } from 'node:events'

it('keeps backend composition disabled by default and stops future scheduler ticks', async () => {
  const request = vi.fn()
  const runtime = createBackendSync({ request, verifyUser: vi.fn() })
  await expect(runtime.downloadStoreUpdates({ id: 'actor', storeId: 'store', storeRole: 'owner' })).rejects.toMatchObject({ code: 'TRANSPORT_DISABLED' })
  expect(request).not.toHaveBeenCalled()
  await runtime.stop()
  await expect(runtime.run({})).rejects.toThrow('stopped')
})

it('recovers a lost HTTP sale response through the original operation and durable IndexedDB sidecar', async () => {
  const id = n => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
  const user = { id: id(1), storeId: id(2), storeRole: 'cashier' }
  let now = new Date('2026-11-01T00:00:00Z'), commits = 0, loseResponse = true
  const ledger = new Map()
  const authStack = {
    requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken: async token => token === 'local-fixture' ? { userId: user.id, role: 'authenticated' } : null }),
    requireStorePermission: (storeIdSource, permission) => requireStorePermission({ storeIdSource, permission, authorizationService: { getStoreAccess: async ({ storeId }) => ({ membership: { status: storeId === user.storeId ? 'active' : 'disabled', role: 'cashier' }, store: { status: 'active' }, permissions: ['sales.create', 'catalog.read'] }) } }),
  }
  const app = express(); app.use(express.json())
  app.use('/api', createSyncRouter({
    authStack,
    clientFactory: async () => ({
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
            if (table === 'users') return Promise.resolve({ data: { user_id: user.id, store_id: user.storeId, role: 'cashier', status: 'active' }, error: null })
            if (table === 'store') return Promise.resolve({ data: { store_id: user.storeId }, error: null })
            if (table === 'pos') return Promise.resolve({ data: { pos_id: 10 }, error: null })
            if (table === 'sales') {
              const receipt = filters.find(([c]) => c === 'receipt_number')?.[1]
              const match = ledger.get(receipt) || null
              return Promise.resolve({ data: match, error: null })
            }
            if (table === 'inventory') return Promise.resolve({ data: { inventory_id: 20, product_id: id(4), quantity: 50 }, error: null })
            return Promise.resolve({ data: null, error: null })
          },
          single() {
            if (table === 'sales' && op === 'insert') {
              commits += 1
              const row = { sale_id: id(9), receipt_number: `R-${id(9)}`, total_amount: 10, created_at: now.toISOString() }
              ledger.set(payload.receipt_number, row)
              return Promise.resolve({ data: row, error: null })
            }
            if (table === 'pos' && op === 'insert') return Promise.resolve({ data: { pos_id: 10, ...payload }, error: null })
            return Promise.resolve({ data: { id: 1, ...payload }, error: null })
          },
          then(resolve, reject) {
            if (table === 'products') {
              return Promise.resolve({
                data: [{ product_id: id(4), store_id: user.storeId, name: 'Test Item', unit_label: 'pc', conversion_factor: 1, selling_price: 10 }],
                error: null,
              }).then(resolve, reject)
            }
            if (table === 'inventory') {
              return Promise.resolve({
                data: [{ inventory_id: 20, product_id: id(4), store_id: user.storeId, quantity: 50, reorder_level: 1 }],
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
  await db.delete(); await db.open()
  const payload = { id: id(8), userId: user.id, storeId: user.storeId, createdAt: now.toISOString(), paymentMethod: 'cash', subtotalCentavos: 1000, discountCentavos: 0, totalCentavos: 1000, amountReceivedCentavos: 1000, changeCentavos: 0, items: [{ productId: id(4), unitId: id(5), conversionFactor: 1, quantity: 1, unitPriceCentavos: 1000, subtotalCentavos: 1000 }] }
  await db.storeProducts.put({ id: id(4), serverVariantId: id(4), storeId: user.storeId, units: [{ id: id(5), serverUnitId: id(5), serverVariantId: id(4), factor: 1 }] })
  await db.pendingSync.put({ id: id(6), eventId: id(6), operationId: id(6), saleId: id(8), deviceId: id(3), storeId: user.storeId, userId: user.id, scopeKey: `${user.storeId}:${user.id}`, payload, status: 'READY_FOR_SYNC', attempts: 0 })
  const request = createBackendRequest({ origin: `http://127.0.0.1:${server.address().port}`, fetchImpl: async (url, options) => {
    const response = await fetch(url, options)
    if (url.endsWith('/complete_sale') && loseResponse) { loseResponse = false; await response.text(); throw new Error('Simulated lost response') }
    return response
  } })
  const runtime = () => createBackendSync({ enabled: true, clock: () => now, getActiveUser: () => user, getSession: async () => ({ userId: user.id, accessToken: 'local-fixture' }), verifyUser: async () => ({ data: { user: { id: user.id } } }), request })
  try {
    const first = runtime()
    await Promise.all([first.uploadPending(user), first.uploadPending(user)])
    expect((await db.pendingSync.get(id(6))).status).toBe('RETRY_PENDING')
    db.close(); await db.open(); now = new Date('2026-11-01T00:05:00Z')
    await runtime().uploadPending(user)
    const saved = await db.pendingSync.get(id(6))
    expect(saved.status).toBe('SYNCED'); expect(saved.payload).toEqual(payload); expect(saved.acknowledgement.totalCentavos).toBe(1000)
    expect(commits).toBe(1)
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await db.delete() }
})
