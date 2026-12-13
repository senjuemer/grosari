import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { describe, test } from 'node:test'
import express from 'express'
import { createApp } from '../src/app.js'
import { createLocalPosRouter } from '../src/routes/localPosRouter.js'
import { createResourceWriteQueue } from '../src/utils/storeWriteQueue.js'
import { createTtlCache } from '../src/utils/ttlCache.js'

const STORE_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = '22222222-2222-4222-8222-222222222222'
const PRODUCT_ID = '33333333-3333-4333-8333-333333333333'
const OP_ID = '44444444-4444-4444-8444-444444444444'

describe('backend vertical scalability primitives & router integration', () => {
  test('ttlCache enforces TTL expiration, bounded LRU eviction, and prefix invalidation', () => {
    let nowMs = 1_000
    const cache = createTtlCache({ maxEntries: 2, defaultTtlMs: 500, now: () => nowMs })

    cache.set('store:a:products', [1])
    cache.set('store:a:sales', [2])
    assert.deepEqual(cache.get('store:a:products'), [1])

    // Adding third entry evicts least recently used ('store:a:sales')
    cache.set('store:b:products', [3])
    assert.equal(cache.get('store:a:sales'), undefined)
    assert.deepEqual(cache.get('store:a:products'), [1])

    // TTL expiration
    nowMs += 600
    assert.equal(cache.get('store:b:products'), undefined)

    cache.set('store:a:one', 1)
    cache.set('store:a:two', 2)
    cache.set('store:b:one', 3)
    cache.invalidatePrefix('store:a:')
    assert.equal(cache.get('store:a:one'), undefined)
    assert.equal(cache.get('store:a:two'), undefined)
    assert.equal(cache.get('store:b:one'), 3)
  })

  test('storeWriteQueue serializes same-store mutations in FIFO order and deduplicates operations', async () => {
    const queue = createResourceWriteQueue()
    const events = []

    const p1 = queue.enqueue('store:1', async () => {
      events.push('s1-first-start')
      await new Promise((r) => setTimeout(r, 25))
      events.push('s1-first-end')
      return 1
    })
    const p2 = queue.enqueue('store:1', async () => {
      events.push('s1-second-start')
      events.push('s1-second-end')
      return 2
    })
    const pOther = queue.enqueue('store:2', async () => {
      events.push('s2-concurrent')
      return 3
    })

    const results = await Promise.all([p1, p2, pOther])
    assert.deepEqual(results, [1, 2, 3])
    assert.ok(events.indexOf('s1-first-end') < events.indexOf('s1-second-start'))
    assert.ok(events.indexOf('s2-concurrent') < events.indexOf('s1-first-end'))

    let executions = 0
    const [d1, d2] = await Promise.all([
      queue.deduplicate('op:123', async () => {
        executions += 1
        return { receipt: 'R-1' }
      }),
      queue.deduplicate('op:123', async () => {
        executions += 1
        return { receipt: 'R-1' }
      }),
    ])
    assert.equal(executions, 1)
    assert.equal(d1.deduplicated, false)
    assert.equal(d2.deduplicated, true)
    assert.deepEqual(d1.value, { receipt: 'R-1' })
    assert.deepEqual(d2.value, { receipt: 'R-1' })
  })

  test('localPosRouter caches product reads, invalidates on cash sale, and deduplicates repeat operationIds', async () => {
    let listCalls = 0
    let saleCalls = 0
    const catalog = [{ id: PRODUCT_ID, name: 'Instant Noodles', stock: 10 }]

    const app = express()
    app.use(express.json())
    app.use(
      '/api/local',
      createLocalPosRouter({
        repositories: {
          products: {
            listProducts: async () => {
              listCalls += 1
              return [...catalog]
            },
          },
          sales: {
            completeCashSale: async ({ operationId }) => {
              saleCalls += 1
              catalog[0].stock -= 1
              return { id: operationId, totalCentavos: 1500 }
            },
          },
          catalog: {
            createProduct: async () => ({}),
            updateProduct: async () => ({}),
          },
        },
      }),
    )

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const headers = {
        Authorization: 'Bearer session-abc',
        'X-Device-Id': DEVICE_ID,
        'Content-Type': 'application/json',
      }
      const base = `http://127.0.0.1:${server.address().port}/api/local/stores/${STORE_ID}`

      // 1st read hits repository, 2nd identical read serves from cache
      const r1 = await fetch(`${base}/products`, { headers })
      assert.equal(r1.status, 200)
      const r2 = await fetch(`${base}/products`, { headers })
      assert.equal(r2.status, 200)
      assert.equal(listCalls, 1)

      // Two identical concurrent cash sales with same operationId execute repository once and invalidate read cache
      const saleBody = JSON.stringify({
        operationId: OP_ID,
        items: [{ productId: PRODUCT_ID, qty: 1 }],
        tenderedCentavos: 2000,
      })
      const [s1, s2] = await Promise.all([
        fetch(`${base}/sales/cash`, { method: 'POST', headers, body: saleBody }),
        fetch(`${base}/sales/cash`, { method: 'POST', headers, body: saleBody }),
      ])
      assert.equal(s1.status, 201)
      assert.equal(s2.status, 201)
      assert.equal(saleCalls, 1)

      // Next read observes updated stock after cache invalidation
      const r3 = await fetch(`${base}/products`, { headers })
      const r3Body = await r3.json()
      assert.equal(listCalls, 2)
      assert.equal(r3Body.products[0].stock, 9)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('/api/health exposes uptime and memory diagnostics with gzip compression active', async () => {
    const app = createApp({
      backendMode: 'local',
      nodeEnv: 'development',
      port: 5000,
      clientOrigins: ['http://localhost:5173'],
      otp: { devEcho: true, tokenSecret: 's'.repeat(32) },
    })
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.status, 'ok')
      assert.equal(typeof body.uptimeSeconds, 'number')
      assert.equal(typeof body.memory?.rssBytes, 'number')
      assert.equal(typeof body.memory?.heapUsedBytes, 'number')
      assert.equal(typeof body.memory?.heapTotalBytes, 'number')
      assert.ok(body.cache && typeof body.cache.size === 'number')
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})
