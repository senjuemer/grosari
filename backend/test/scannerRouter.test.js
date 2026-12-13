import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { createScannerRouter } from '../src/routes/scannerRouter.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { requireStorePermission } from '../src/storeAuthorization.js'

const id = (n) => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0')
const storeA = id(1)
const storeB = id(2)
const userA = id(10)
const userB = id(11)

const tokens = new Map([
  ['token-store-a', { userId: userA, storeId: storeA, role: 'cashier' }],
  ['token-store-b', { userId: userB, storeId: storeB, role: 'owner' }],
])

const grants = ['catalog.read', 'sales.create']
const authorizationService = {
  async getStoreAccess({ request, storeId: target }) {
    const actor = [...tokens.values()].find((v) => v.userId === request.supabaseAuth.userId)
    const active = actor && actor.storeId === target
    return {
      membership: { role: actor?.role || 'cashier', status: active ? 'active' : 'disabled' },
      store: { status: 'active' },
      permissions: active ? grants : [],
    }
  },
}

const authStack = {
  requireSupabaseAuth: requireSupabaseAuth({
    verifyAccessToken: async (token) => {
      const entry = tokens.get(token)
      return entry ? { role: 'authenticated', userId: entry.userId } : null
    },
  }),
  requireStorePermission: (storeIdSource, permission) =>
    requireStorePermission({ storeIdSource, permission, authorizationService }),
}

const queryCalls = []
function clientFactory({ accessToken }) {
  return createClient('https://fixture.invalid', 'sb_publishable_fixture', {
    accessToken: async () => accessToken,
    global: {
      fetch: async (input) => {
        const url = new URL(input)
        queryCalls.push(url)
        if (url.pathname.endsWith('/products')) {
          const barcode = url.searchParams.get('barcode')
          if (barcode === 'eq.480001') {
            return Response.json([
              {
                product_id: 21,
                store_id: storeA,
                sku: 'COF-1',
                name: 'Kopiko Blanca',
                unit_code: 'pc',
                unit_label: 'Piece',
                selling_price: 15,
                barcode: '480001',
              },
            ])
          }
          return Response.json([])
        }
        if (url.pathname.endsWith('/inventory')) {
          return Response.json([{ inventory_id: 31, product_id: 21, store_id: storeA, quantity: 15, reorder_level: 2 }])
        }
        return Response.json([])
      },
    },
  })
}

let server
let origin

before(async () => {
  const app = express()
  app.use(express.json(), createScannerRouter({ authStack, clientFactory }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(() => new Promise((resolve) => server.close(resolve)))

function api(path, token, method = 'GET', body) {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

test('rejects unauthenticated and cross-store scanner requests', async () => {
  assert.equal((await api(`/stores/${storeA}/scanner/info`, null)).status, 401)
  assert.equal((await api(`/stores/${storeA}/scanner/pending`, null)).status, 401)
  assert.equal((await api(`/stores/${storeA}/scanner/scan`, null, 'POST', { barcode: '480001' })).status, 401)

  // Store B user cannot access Store A scanner relay or catalog
  assert.equal((await api(`/stores/${storeA}/scanner/info`, 'token-store-b')).status, 403)
  assert.equal((await api(`/stores/${storeA}/scanner/scan`, 'token-store-b', 'POST', { barcode: '480001' })).status, 403)
})

test('posts store-scoped scan, stamps server timestamp, queries indexed store barcode, deduplicates scanId, and isolates stores', async () => {
  const clientSuppliedOldTime = '1999-01-01T00:00:00.000Z'
  const res = await api(`/stores/${storeA}/scanner/scan`, 'token-store-a', 'POST', {
    scanId: 'scan-a-1',
    barcode: ' 480001 ',
    timestamp: clientSuppliedOldTime,
  })
  assert.equal(res.status, 201)
  const payload = await res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.event.barcode, '480001')
  assert.equal(payload.event.storeId, storeA)
  assert.notEqual(payload.event.createdAt, clientSuppliedOldTime)
  assert.equal(payload.matchedProduct?.name, 'Kopiko Blanca')

  // Verify indexed store-scoped query filters on `products`
  const barcodeQuery = queryCalls.find((u) => u.pathname.endsWith('/products') && u.searchParams.get('barcode'))
  assert.equal(barcodeQuery.searchParams.get('store_id'), `eq.${storeA}`)
  assert.equal(barcodeQuery.searchParams.get('barcode'), 'eq.480001')

  // Duplicate scanId returns 200 duplicate=true without adding another scan
  const dupRes = await api(`/stores/${storeA}/scanner/scan`, 'token-store-a', 'POST', {
    scanId: 'scan-a-1',
    barcode: '480001',
  })
  assert.equal(dupRes.status, 200)
  assert.equal((await dupRes.json()).duplicate, true)

  // Store A pending returns the scan; Store B pending is isolated and empty
  const pendingA = await (await api(`/stores/${storeA}/scanner/pending`, 'token-store-a')).json()
  const pendingB = await (await api(`/stores/${storeB}/scanner/pending`, 'token-store-b')).json()
  assert.equal(pendingA.scans.length, 1)
  assert.equal(pendingB.scans.length, 0)
})
