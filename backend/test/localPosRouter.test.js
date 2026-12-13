import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { createLocalPosRouter } from '../src/routes/localPosRouter.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const storeId = id(1)
const deviceId = id(2)
const productId = id(3)
const operationId = id(4)

function createTestHarness(overrides = {}) {
  const productsRepo = {
    listProducts: async ({ session, storeId, deviceId }) => {
      if (session === 'unauth') throw Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' })
      if (deviceId === id(99)) throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
      const isOwner = session === 'owner-token' || session === 'owner-session'
      const product = { id: productId, name: 'Sari Soap', priceCentavos: 1250, stockUnits: 10, version: 1 }
      if (isOwner) product.costCentavos = 900
      return [product]
    },
  }

  const salesRepo = {
    completeCashSale: async ({ session, storeId, deviceId, operationId, items, tenderedCentavos }) => {
      if (session === 'unauth') throw Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' })
      if (operationId === id(98)) throw Object.assign(new Error('STOCK_VERSION_CONFLICT'), { code: 'STOCK_VERSION_CONFLICT' })
      return { status: 'local_pending', operationId, localSaleId: operationId, totalCentavos: 1250, changeCentavos: 3750 }
    },
  }

  const catalogRepo = {
    createProduct: async ({ session, storeId, deviceId, product }) => {
      if (session === 'cashier-session') throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
      return { id: product.id, storeId, name: product.name, priceCentavos: product.priceCentavos, stockUnits: product.stockUnits, version: 0, active: true }
    },
    updateProduct: async ({ session, storeId, deviceId, productId, expectedVersion, updates }) => {
      if (session === 'cashier-session') throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
      if (expectedVersion === 99) throw Object.assign(new Error('STOCK_VERSION_CONFLICT'), { code: 'STOCK_VERSION_CONFLICT' })
      return { id: productId, storeId, name: updates.name || 'Updated', priceCentavos: 1500, stockUnits: 10, version: expectedVersion + 1, active: true }
    },
  }

  const repositories = {
    products: overrides.products || productsRepo,
    sales: overrides.sales || salesRepo,
    catalog: overrides.catalog || catalogRepo,
  }

  const router = createLocalPosRouter({ repositories })
  const app = express()
  app.use(express.json())
  app.use('/api', router)
  return { app }
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`
  try {
    return await fn(baseUrl)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

test('GET /stores/:storeId/products requires authentication and device headers', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    // Missing session
    const noAuth = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { 'x-device-id': deviceId },
    })
    assert.equal(noAuth.status, 401)

    // Missing device
    const noDevice = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { authorization: 'Bearer test-token' },
    })
    assert.equal(noDevice.status, 400)

    // Invalid store ID
    const badStore = await fetch(`${baseUrl}/stores/not-uuid/products`, {
      headers: { authorization: 'Bearer test-token', 'x-device-id': deviceId },
    })
    assert.equal(badStore.status, 400)
  })
})

test('GET /stores/:storeId/products allows Cashier and Owner', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    const res = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { authorization: 'Bearer cashier-token', 'x-device-id': deviceId },
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.products.length, 1)
    assert.equal(body.products[0].name, 'Sari Soap')
  })
})

test('GET /stores/:storeId/products preserves cost secrecy for Cashier and grants it to Owner', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    // Cashier
    const cashierRes = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { authorization: 'Bearer cashier-token', 'x-device-id': deviceId },
    })
    assert.equal(cashierRes.status, 200)
    const cashierBody = await cashierRes.json()
    assert.equal(cashierBody.products[0].name, 'Sari Soap')
    assert.equal('costCentavos' in cashierBody.products[0], false)

    // Owner
    const ownerRes = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { authorization: 'Bearer owner-token', 'x-device-id': deviceId },
    })
    assert.equal(ownerRes.status, 200)
    const ownerBody = await ownerRes.json()
    assert.equal(ownerBody.products[0].name, 'Sari Soap')
    assert.equal(ownerBody.products[0].costCentavos, 900)
  })
})

test('GET /stores/:storeId/products forwards q search param to the repository', async () => {
  // Capture the q value forwarded by the router
  let capturedQ = 'NOT_SET'
  const { app } = createTestHarness({
    products: {
      listProducts: async ({ session, storeId, deviceId, q }) => {
        capturedQ = q
        return []
      },
    },
  })
  await withServer(app, async baseUrl => {
    // With q param
    const withQ = await fetch(`${baseUrl}/stores/${storeId}/products?q=Sari`, {
      headers: { authorization: 'Bearer cashier-token', 'x-device-id': deviceId },
    })
    assert.equal(withQ.status, 200)
    assert.equal(capturedQ, 'Sari')

    // Without q param — repo should receive null
    capturedQ = 'NOT_SET'
    const noQ = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      headers: { authorization: 'Bearer cashier-token', 'x-device-id': deviceId },
    })
    assert.equal(noQ.status, 200)
    assert.equal(capturedQ, null)
  })
})

test('POST /stores/:storeId/sales/cash completes cash checkout', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    const res = await fetch(`${baseUrl}/stores/${storeId}/sales/cash`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer cashier-token',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({
        operationId,
        items: [{ productId, quantity: 1, expectedVersion: 1, priceCentavos: 1250 }],
        tenderedCentavos: 5000,
      }),
    })
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.equal(body.sale.status, 'local_pending')
    assert.equal(body.sale.totalCentavos, 1250)
  })
})

test('POST /stores/:storeId/sales/cash propagates concurrency conflict as 409', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    const res = await fetch(`${baseUrl}/stores/${storeId}/sales/cash`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer cashier-token',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({
        operationId: id(98), // triggers STOCK_VERSION_CONFLICT
        items: [{ productId, quantity: 1, expectedVersion: 1, priceCentavos: 1250 }],
        tenderedCentavos: 5000,
      }),
    })
    assert.equal(res.status, 409)
    const body = await res.json()
    assert.equal(body.error.code, 'STOCK_VERSION_CONFLICT')
  })
})

test('POST /stores/:storeId/products allows Owner but denies Cashier (403)', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    // Cashier attempt -> 403 Forbidden
    const cashierRes = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer cashier-session',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({
        product: { id: productId, name: 'New Item', priceCentavos: 500, stockUnits: 10 },
      }),
    })
    assert.equal(cashierRes.status, 403)
    const cashierBody = await cashierRes.json()
    assert.equal(cashierBody.error.code, 'ACCESS_DENIED')

    // Owner attempt -> 201 Created
    const ownerRes = await fetch(`${baseUrl}/stores/${storeId}/products`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer owner-session',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({
        product: { id: productId, name: 'New Item', priceCentavos: 500, stockUnits: 10 },
      }),
    })
    assert.equal(ownerRes.status, 201)
    const ownerBody = await ownerRes.json()
    assert.equal(ownerBody.product.name, 'New Item')
  })
})

test('PATCH /stores/:storeId/products/:productId allows Owner and checks version', async () => {
  const { app } = createTestHarness()
  await withServer(app, async baseUrl => {
    // Cashier attempt -> 403 Forbidden
    const cashierRes = await fetch(`${baseUrl}/stores/${storeId}/products/${productId}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer cashier-session',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ expectedVersion: 1, updates: { name: 'Edited' } }),
    })
    assert.equal(cashierRes.status, 403)

    // Owner with stale version -> 409 Conflict
    const conflictRes = await fetch(`${baseUrl}/stores/${storeId}/products/${productId}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer owner-session',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ expectedVersion: 99, updates: { name: 'Edited' } }),
    })
    assert.equal(conflictRes.status, 409)

    // Owner with matching version -> 200 OK
    const ownerRes = await fetch(`${baseUrl}/stores/${storeId}/products/${productId}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer owner-session',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ expectedVersion: 1, updates: { name: 'Edited' } }),
    })
    assert.equal(ownerRes.status, 200)
    const ownerBody = await ownerRes.json()
    assert.equal(ownerBody.product.version, 2)
  })
})
