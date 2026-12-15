import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { fromDbPhMobile, sanitizePhMobileInput, toDbPhMobile, validatePhMobileInput } from '../src/utils/phMobile.js'
import { isValidServiceRoleKey, normalizeSupabaseSecretKey } from '../src/supabaseClient.js'
import {
  ensureStorageBucket,
  executePosCheckout,
  hashPasswordScrypt,
  normalizeProductUnit,
  resolveManilaDateBounds,
  sanitizeProductRow,
  sanitizeSaleRow,
  sanitizeUserRow,
  uploadToStorageBucket,
  verifyPasswordScrypt,
} from '../src/supabase10TableService.js'
import { createApp } from '../src/app.js'
import { createCatalogWrites } from '../src/routes/catalogWrites.js'
import { createStoreReads } from '../src/routes/storeReads.js'
import { createOtpAuthRouter } from '../src/routes/otpAuthRouter.js'
import { createSyncRouter } from '../src/routes/syncRouter.js'

test('validates and converts Philippine mobile numbers to VARCHAR(13) strings with 09 (max 12) and 63 (max 13) rules', () => {
  assert.equal(toDbPhMobile('+639171234567'), '639171234567')
  assert.equal(toDbPhMobile('09171234567'), '09171234567')
  assert.equal(toDbPhMobile('091712345678'), '091712345678')
  assert.equal(toDbPhMobile('6391712345678'), '6391712345678')
  assert.equal(toDbPhMobile('0917123456789'), null)
  assert.equal(toDbPhMobile('63917123456789'), null)
  assert.equal(toDbPhMobile(639171234567), '639171234567')
  assert.equal(fromDbPhMobile(639171234567), '639171234567')
  assert.equal(fromDbPhMobile('09171234567'), '09171234567')
  assert.equal(fromDbPhMobile('9171234567'), '09171234567')
  assert.equal(toDbPhMobile('invalid'), null)
  assert.equal(fromDbPhMobile(null), null)

  assert.equal(sanitizePhMobileInput('0917123456789').value, '091712345678')
  assert.equal(sanitizePhMobileInput('0917123456789').maxLength, 12)
  assert.match(sanitizePhMobileInput('0917123456789').error, /09.*12/)
  assert.equal(sanitizePhMobileInput('63917123456789').value, '6391712345678')
  assert.equal(sanitizePhMobileInput('63917123456789').maxLength, 13)
  assert.match(sanitizePhMobileInput('63917123456789').error, /63.*13/)
  assert.equal(validatePhMobileInput('08171234567').valid, false)
})

test('normalizes concatenated placeholder sb_secret_ keys and validates legacy service_role JWTs', () => {
  const realPart = ['sb', 'secret', 'fixtureKeyValue0001'].join('_')
  const mixed = `${['sb', 'secret', 'YOUR_SECRET_KEY'].join('_')}${realPart}`
  assert.equal(normalizeSupabaseSecretKey(mixed), realPart)
  assert.equal(isValidServiceRoleKey(mixed), true)
  const legacyPayload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')
  assert.equal(isValidServiceRoleKey(`header.${legacyPayload}.sig`), true)
  assert.equal(isValidServiceRoleKey('sb_publishable_123'), false)
})

test('executePosCheckout writes pos, sales, decrements inventory, records sync, and strips cashier costs', async () => {
  const state = {
    products: [{ product_id: 101, store_id: 10, name: 'Pancit Canton', unit_label: 'Pack', conversion_factor: 1, purchase_cost: 11, selling_price: 15 }],
    pos: [],
    sales: [],
    inventory: [{ inventory_id: 1, product_id: 101, store_id: 10, quantity: 12, reorder_level: 2 }],
    sync: [],
    utang: [],
  }
  const client = {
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
          if (table === 'pos') {
            const match = state.pos.find((r) => filters.every(([c, v]) => r[c] === v)) || null
            return Promise.resolve({ data: match, error: null })
          }
          if (table === 'inventory') {
            const match = state.inventory.find((r) => filters.every(([c, v]) => r[c] === v)) || null
            return Promise.resolve({ data: match, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        single() {
          if (op === 'insert') {
            if (table === 'pos') {
              const row = { pos_id: state.pos.length + 1, ...payload }
              state.pos.push(row)
              return Promise.resolve({ data: row, error: null })
            }
            if (table === 'sales') {
              const row = { sale_id: state.sales.length + 1, ...payload }
              state.sales.push(row)
              return Promise.resolve({ data: row, error: null })
            }
            if (table === 'utang') {
              const row = { utang_id: state.utang.length + 1, ...payload }
              state.utang.push(row)
              return Promise.resolve({ data: row, error: null })
            }
            if (table === 'sync') {
              const row = { sync_id: state.sync.length + 1, ...payload }
              state.sync.push(row)
              return Promise.resolve({ data: row, error: null })
            }
          }
          if (op === 'update' && table === 'inventory') {
            const idx = state.inventory.findIndex((r) => filters.every(([c, v]) => r[c] === v))
            if (idx >= 0) Object.assign(state.inventory[idx], payload)
            return Promise.resolve({ data: state.inventory[idx] || null, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (op === 'insert' && table === 'sync') {
            state.sync.push({ sync_id: state.sync.length + 1, ...payload })
            return Promise.resolve({ data: null, error: null }).then(resolve, reject)
          }
          if (op === 'update' && table === 'inventory') {
            const idx = state.inventory.findIndex((r) => filters.every(([c, v]) => r[c] === v))
            if (idx >= 0) Object.assign(state.inventory[idx], payload)
            return Promise.resolve({ data: state.inventory[idx] ? [state.inventory[idx]] : [], error: null }).then(resolve, reject)
          }
          if (table === 'products') {
            return Promise.resolve({ data: state.products, error: null }).then(resolve, reject)
          }
          if (table === 'inventory') {
            return Promise.resolve({ data: state.inventory, error: null }).then(resolve, reject)
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }

  const outcome = await executePosCheckout(client, {
    storeId: '10',
    userId: '5',
    role: 'cashier',
    items: [{
      product_id: 101,
      name: 'Pancit Canton',
      unit_label: 'Pack',
      quantity: 2,
      conversion_factor: 1,
      unit_price: 15,
      base_unit_cost: 11,
    }],
    paymentMethod: 'cash',
    amountTendered: 50,
  })

  assert.equal(outcome.status, 'applied')
  assert.equal(state.pos.length, 1)
  assert.deepEqual(state.pos[0], { pos_id: 1, store_id: 10, user_id: 5, product_id: 101 })
  assert.equal(state.sales.length, 1)
  assert.equal(state.sales[0].pos_id, 1)
  assert.equal(state.sales[0].status, 'completed')
  assert.equal(state.inventory[0].quantity, 10)
  assert.equal(state.sync.length, 1)
  assert.equal(state.sync[0].entity_type, 'sale')
  assert.equal(state.sync[0].status, 'synced')

  const cashierProd = sanitizeProductRow({ product_id: 101, store_id: 10, name: 'Test', purchase_cost: 11, selling_price: 15 }, 'cashier')
  assert.equal(cashierProd.purchase_cost, undefined)
  const cashierSale = sanitizeSaleRow(state.sales[0], 'cashier')
  assert.equal(cashierSale.base_unit_cost_snapshot, undefined)
  const ownerSale = sanitizeSaleRow(state.sales[0], 'owner')
  assert.equal(ownerSale.base_unit_cost_snapshot, 11)
})

test('Dashboard and Reports KPIs filter completed sales in Asia/Manila and strip cashier cost fields', async () => {
  const bounds = resolveManilaDateBounds({ preset: 'today', now: new Date('2026-03-10T16:30:00.000Z') })
  assert.equal(bounds.startKey, '2026-03-11')
  assert.equal(bounds.endKey, '2026-03-11')

  const rolesByToken = { owner: 'owner', cashier: 'cashier' }
  const authStack = {
    requireSupabaseAuth: (req, _res, next) => {
      const token = req.get('authorization')?.replace('Bearer ', '')
      req.supabaseAuth = { userId: token === 'owner' ? '1' : '2', role: 'authenticated' }
      next()
    },
    requireStoreMembership: (_src) => (_req, _res, next) => next(),
    requireStorePermission: (_src, _perm) => (req, _res, next) => {
      const token = req.get('authorization')?.replace('Bearer ', '')
      req.storeAuthorization = { storeId: '10', role: rolesByToken[token] || 'cashier', status: 'active' }
      next()
    },
  }
  const rowsByTable = {
    sales: [
      { sale_id: 1, pos_id: 1, receipt_number: 'R-1', total_amount: 100, base_unit_cost_snapshot: 60, base_quantity: 1, status: 'completed', pos: { store_id: 10, user_id: 1, product_id: 101 } },
      { sale_id: 2, pos_id: 1, receipt_number: 'R-2', total_amount: 500, base_unit_cost_snapshot: 300, base_quantity: 1, status: 'voided', pos: { store_id: 10, user_id: 1, product_id: 101 } },
    ],
    products: [{ product_id: 101, store_id: 10, name: 'Rice', purchase_cost: 60, selling_price: 100 }],
    inventory: [{ inventory_id: 1, product_id: 101, store_id: 10, quantity: 3, reorder_level: 5 }],
  }
  const clientFactory = async () => ({
    from(table) {
      const filters = []
      const builder = {
        select() { return builder },
        eq(c, v) { filters.push([c, v]); return builder },
        gte() { return builder },
        lte() { return builder },
        then(resolve, reject) {
          let rows = rowsByTable[table] || []
          if (table === 'sales') {
            rows = rows.filter((r) => !filters.some(([c, v]) => c === 'status' && r.status !== v))
          }
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  })

  const app = express()
  app.use('/api', createStoreReads({ authStack, clientFactory }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const ownerRes = await fetch(`${baseUrl}/api/stores/10/reports/kpis?preset=today`, { headers: { Authorization: 'Bearer owner' } })
    const ownerJson = await ownerRes.json()
    assert.equal(ownerJson.timezone, 'Asia/Manila')
    assert.equal(ownerJson.kpis.totalSales, 100)
    assert.equal(ownerJson.kpis.grossProfit, 40)
    assert.equal(ownerJson.kpis.lowStockCount, 1)

    const cashierRes = await fetch(`${baseUrl}/api/stores/10/reports/kpis?preset=today`, { headers: { Authorization: 'Bearer cashier' } })
    const cashierJson = await cashierRes.json()
    assert.equal(cashierJson.kpis.totalSales, 100)
    assert.equal(cashierJson.kpis.grossProfit, undefined)
    assert.equal(cashierJson.sales[0].base_unit_cost_snapshot, undefined)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('otpAuthRouter enforces 5-attempt 03:00 lockout against users table and strips secret hashes', async () => {
  let now = 1_700_000_000_000
  const pwHash = hashPasswordScrypt('SariPass12')
  assert.equal(verifyPasswordScrypt('SariPass12', pwHash), true)
  const sanitized = sanitizeUserRow({
    user_id: 42,
    store_id: 10,
    username: 'MariaStore',
    mobile_number: null,
    role: 'owner',
    status: 'active',
    password_hash: pwHash,
    security_question: 'What was the name of your first pet?',
    security_answer_hash: 'scrypt$' + '0'.repeat(32) + '$' + '0'.repeat(128),
  })
  assert.equal(sanitized.password_hash, undefined)
  assert.equal(sanitized.security_answer_hash, undefined)
  assert.equal(sanitized.email, undefined)
  assert.equal(sanitized.username, 'mariastore')
  assert.equal(sanitized.security_question, 'What was the name of your first pet?')
  assert.equal(sanitized.mobile_number, null)

  const dbClient = {
    from(table) {
      const builder = {
        select() { return builder },
        eq() { return builder },
        maybeSingle() {
          if (table === 'users') {
            return Promise.resolve({
              data: { user_id: 42, store_id: 10, username: 'mariastore', mobile_number: null, first_name: 'Maria', last_name: 'Santos', role: 'owner', status: 'active', password_hash: pwHash },
              error: null,
            })
          }
          if (table === 'store') {
            return Promise.resolve({ data: { store_id: 10, store_name: 'Aling Nena Store', contact_number: 639171234567 }, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
      }
      return builder
    },
  }

  const app = express()
  app.use('/api', express.json(), createOtpAuthRouter({
    backendMode: 'supabase',
    otp: { tokenSecret: 'test-signing-secret-0123456789abcdef' },
    supabase: { issuer: 'https://grosari.local', audience: 'authenticated' },
  }, {
    supabaseClient: dbClient,
    clock: () => now,
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    for (let i = 1; i <= 4; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'MariaStore', password: 'WrongPass9', deviceId: 'dev-1' }),
      })
      assert.equal(res.status, 401)
    }
    const lockRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'MariaStore', password: 'WrongPass9', deviceId: 'dev-1' }),
    })
    assert.equal(lockRes.status, 429)
    const lockBody = await lockRes.json()
    assert.equal(lockBody.formattedCountdown, '03:00')

    now += 180_000
    const okRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'MariaStore', password: 'SariPass12', deviceId: 'dev-1' }),
    })
    assert.equal(okRes.status, 200)
    const okBody = await okRes.json()
    assert.equal(okBody.verified, true)
    assert.equal(okBody.user.username, 'mariastore')
    assert.equal(okBody.user.mobile_number, null)
    assert.equal(okBody.user.password_hash, undefined)
    assert.ok(typeof okBody.token === 'string' && okBody.token.split('.').length === 3)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('catalogWrites staff endpoints create and update cashiers with username + scrypt password_hash', async () => {
  const users = []
  let nextUid = 100
  const dbClient = {
    from(table) {
      const state = { op: 'select', filters: [], row: null, patch: null }
      const exec = async () => {
        if (table !== 'users') return { data: null, error: null }
        if (state.op === 'insert') {
          const created = { user_id: nextUid++, ...state.row }
          users.push(created)
          return { data: created, error: null }
        }
        if (state.op === 'update') {
          const matched = users.filter((u) => state.filters.every((f) => String(u[f.col]) === String(f.val)))
          matched.forEach((u) => Object.assign(u, state.patch))
          return { data: matched[0] || null, error: null }
        }
        const matched = users.filter((u) => state.filters.every((f) => String(u[f.col]) === String(f.val)))
        return { data: state.maybeSingle ? (matched[0] || null) : matched, error: null }
      }
      const b = {
        select() { return b },
        insert(row) { state.op = 'insert'; state.row = row; return b },
        update(patch) { state.op = 'update'; state.patch = patch; return b },
        eq(col, val) { state.filters.push({ col, val }); return b },
        single() { return exec() },
        maybeSingle() { state.maybeSingle = true; return exec() },
      }
      return b
    },
  }
  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: '1', role: 'owner' }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: 'owner' }; next() }
    },
  }
  const app = express()
  app.use('/api', express.json(), createCatalogWrites({ authStack, clientFactory: () => dbClient }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const bad = await fetch(`${baseUrl}/api/stores/10/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Ana', lastName: 'Cruz', username: 'ana', password: 'onlyletters' }),
    })
    assert.equal(bad.status, 400)

    const createRes = await fetch(`${baseUrl}/api/stores/10/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Ana', lastName: 'Cruz', username: 'Cashier01', password: 'CashPass1' }),
    })
    assert.equal(createRes.status, 201)
    const createdBody = await createRes.json()
    assert.equal(createdBody.data.username, 'cashier01')
    assert.equal(createdBody.data.mobile_number, null)
    assert.equal(createdBody.data.password_hash, undefined)
    assert.equal(verifyPasswordScrypt('CashPass1', users[0].password_hash), true)

    const patchRes = await fetch(`${baseUrl}/api/stores/10/staff/${users[0].user_id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'NewCash2' }),
    })
    assert.equal(patchRes.status, 200)
    assert.equal(verifyPasswordScrypt('NewCash2', users[0].password_hash), true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('syncRouter manages MySQL mirror sync clients without Supabase RPC and catalogWrites uploads product images via service_role', async () => {
  const syncInserts = []
  const updatedProducts = []
  const uploadedObjects = []
  const dbClient = {
    storage: {
      from(bucket) {
        return {
          upload: async (path, _buf, opts) => {
            uploadedObjects.push({ bucket, path, contentType: opts.contentType })
            return { error: null }
          },
        }
      },
    },
    from(table) {
      let op = 'select'
      let payload = null
      const b = {
        select() { return b },
        insert(row) { op = 'insert'; payload = row; return b },
        update(row) { op = 'update'; payload = row; return b },
        eq() { return b },
        single() {
          if (op === 'update' && table === 'products') {
            updatedProducts.push(payload)
            return Promise.resolve({ data: { product_id: 501, store_id: 10, name: 'Coffee', image_path: payload.image_path }, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then(res, rej) {
          if (op === 'insert' && table === 'sync') {
            syncInserts.push(payload)
          }
          return Promise.resolve({ data: null, error: null }).then(res, rej)
        },
      }
      return b
    },
  }
  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: '1', role: 'owner' }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: 'owner' }; next() }
    },
  }
  const app = express()
  app.use(express.json({ limit: '6mb' }))
  app.use('/api', createCatalogWrites({ authStack, clientFactory: () => dbClient }))
  app.use('/api', createSyncRouter({ authStack, clientFactory: () => dbClient }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const imgRes = await fetch(`${baseUrl}/api/stores/10/products/501/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl: `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}` }),
    })
    assert.equal(imgRes.status, 200)
    const imgJson = await imgRes.json()
    assert.equal(imgJson.imagePath, '10/501/product.jpg')
    assert.equal(uploadedObjects[0].bucket, 'product-images')

    const issueRes = await fetch(`${baseUrl}/api/stores/10/sync/clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Desktop MySQL Bridge', ttlDays: 90 }),
    })
    assert.equal(issueRes.status, 201)
    const issued = await issueRes.json()
    assert.match(issued.token, /^grosari_sync_/)
    assert.equal(issued.client.label, 'Desktop MySQL Bridge')
    assert.ok(issued.config.viteApiBaseUrl)
    assert.equal(syncInserts.some((s) => s.entity_type === 'sync_client'), true)

    const listRes = await fetch(`${baseUrl}/api/stores/10/sync/clients`)
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.equal(listBody.clients.length, 1)

    const delRes = await fetch(`${baseUrl}/api/stores/10/sync/clients/${issued.id}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    const delBody = await delRes.json()
    assert.equal(delBody.revoked, true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('ensureStorageBucket creates missing public bucket before upload and createApp derives deterministic session secret across restarts', async () => {
  const bucketCalls = []
  const fakeClient = {
    storage: {
      async getBucket(name) {
        bucketCalls.push(['getBucket', name])
        return { data: null, error: { statusCode: 404, message: 'Bucket not found' } }
      },
      async createBucket(name, opts) {
        bucketCalls.push(['createBucket', name, opts])
        return { data: { name }, error: null }
      },
      from(name) {
        return {
          async upload(path, _buf, _opts) {
            bucketCalls.push(['upload', name, path])
            return { error: null }
          },
        }
      },
    },
  }

  await ensureStorageBucket(fakeClient, 'product-images')
  const saved = await uploadToStorageBucket(fakeClient, {
    bucket: 'product-images',
    path: '10/501/product.jpg',
    buffer: Buffer.from('jpg'),
    contentType: 'image/jpeg',
  })
  assert.equal(saved, '10/501/product.jpg')
  assert.deepEqual(bucketCalls[0], ['getBucket', 'product-images'])
  assert.deepEqual(bucketCalls[1], ['createBucket', 'product-images', { public: true }])

  // Two independent app instances with same service role key share Express JWT session secret cleanly
  const pwHash = hashPasswordScrypt('OwnerPass1')
  const fakeDb = {
    from(table) {
      const builder = {
        select() { return builder },
        eq() { return builder },
        update() { return builder },
        maybeSingle() {
          if (table === 'users') {
            return Promise.resolve({
              data: {
                user_id: 7,
                store_id: 10,
                username: 'owner7',
                mobile_number: null,
                first_name: 'Owner',
                last_name: 'Seven',
                profile_picture: null,
                role: 'owner',
                status: 'active',
                password_hash: pwHash,
                security_question: 'Pet?',
              },
              error: null,
            })
          }
          if (table === 'store') {
            return Promise.resolve({ data: { store_id: 10, store_name: 'Store Seven', contact_number: null }, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        single() { return this.maybeSingle() },
      }
      return builder
    },
  }

  const sharedRuntime = {
    nodeEnv: 'test',
    backendMode: 'supabase',
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_12345678901234567890',
    supabaseServiceRoleKey: 'sb_secret_shared_deterministic_service_key_1234',
    clientOrigins: [],
    supabaseAuthClient: fakeDb,
    otp: { tokenSecret: '' },
    rateLimit: { windowMs: 60_000, max: 100 },
  }
  const app1 = createApp(sharedRuntime)
  const app2 = createApp(sharedRuntime)
  const s1 = app1.listen(0, '127.0.0.1')
  const s2 = app2.listen(0, '127.0.0.1')
  await Promise.all([once(s1, 'listening'), once(s2, 'listening')])
  try {
    const loginRes = await fetch(`http://127.0.0.1:${s1.address().port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner7', password: 'OwnerPass1' }),
    })
    assert.equal(loginRes.status, 200)
    const { token } = await loginRes.json()
    assert.ok(token)

    // Verify token created on s1 is accepted on freshly constructed s2 (simulating Render wakeup)
    const profileRes = await fetch(`http://127.0.0.1:${s2.address().port}/api/auth/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(profileRes.status, 200)
    const profileJson = await profileRes.json()
    assert.equal(profileJson.user.username, 'owner7')
  } finally {
    await Promise.all([
      new Promise((resolve) => s1.close(resolve)),
      new Promise((resolve) => s2.close(resolve)),
    ])
  }
})

test('normalizeProductUnit handles abbreviations, custom units, and missing fallbacks without rejecting units', () => {
  assert.equal(normalizeProductUnit('pc'), 'piece')
  assert.equal(normalizeProductUnit('PCS'), 'piece')
  assert.equal(normalizeProductUnit('Piece'), 'piece')
  assert.equal(normalizeProductUnit('bottles'), 'bottle')
  assert.equal(normalizeProductUnit('Sachet'), 'sachet')
  assert.equal(normalizeProductUnit('roll'), 'roll')
  assert.equal(normalizeProductUnit('', 'bottle'), 'bottle')
  assert.equal(normalizeProductUnit(null), 'piece')
})

test('executePosCheckout and POST /sales handle duplicate receipt retries idempotently (200 OK) and resolve product by barcode', async () => {
  let salesRows = []
  let inventoryQty = 10
  const dbClient = {
    from(table) {
      let op = 'select'
      let row = null
      const filters = []
      const b = {
        select() { return b },
        insert(r) { op = 'insert'; row = r; return b },
        update(r) { op = 'update'; row = r; return b },
        eq(c, v) { filters.push([c, v]); return b },
        in() { return b },
        is() { return b },
        limit() { return b },
        maybeSingle() {
          if (table === 'sales') {
            const receipt = filters.find(([c]) => c === 'receipt_number')?.[1]
            const match = salesRows.find((s) => s.receipt_number === receipt) || null
            return Promise.resolve({ data: match, error: null })
          }
          if (table === 'pos') return Promise.resolve({ data: { pos_id: 55, store_id: 10, user_id: 1, product_id: 202 }, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        single() {
          if (table === 'sales' && op === 'insert') {
            const inserted = { sale_id: 700 + salesRows.length + 1, ...row }
            salesRows.push(inserted)
            return Promise.resolve({ data: inserted, error: null })
          }
          if (table === 'sync' && op === 'insert') {
            return Promise.resolve({ data: { sync_id: 1, ...row }, error: null })
          }
          return Promise.resolve({ data: { id: 1, ...row }, error: null })
        },
        then(res, rej) {
          if (table === 'products') {
            return Promise.resolve({
              data: [{ product_id: 202, store_id: 10, sku: 'SKU-202', barcode: '4800000202', name: 'Coke Mismo', unit_code: 'bottle', unit_label: 'Bottle', conversion_factor: 1, selling_price: 20, purchase_cost: 15 }],
              error: null,
            }).then(res, rej)
          }
          if (table === 'inventory') {
            if (op === 'update' && row?.quantity != null) {
              inventoryQty = row.quantity
            }
            return Promise.resolve({
              data: [{ inventory_id: 302, product_id: 202, store_id: 10, quantity: inventoryQty, reorder_level: 2 }],
              error: null,
            }).then(res, rej)
          }
          return Promise.resolve({ data: [], error: null }).then(res, rej)
        },
      }
      return b
    },
  }

  const first = await executePosCheckout(dbClient, {
    storeId: '10',
    userId: '1',
    role: 'owner',
    receiptNumber: 'R-20261214-DUP1',
    items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
  })
  assert.equal(first.status, 'applied')
  assert.equal(first.receipt_number, 'R-20261214-DUP1')
  assert.equal(inventoryQty, 8)
  assert.equal(salesRows.length, 1)

  const duplicate = await executePosCheckout(dbClient, {
    storeId: '10',
    userId: '1',
    role: 'owner',
    receiptNumber: 'R-20261214-DUP1',
    items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
  })
  assert.equal(duplicate.status, 'applied')
  assert.equal(duplicate.deduplicated, true)
  assert.equal(inventoryQty, 8)
  assert.equal(salesRows.length, 1)

  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: '1', role: 'owner' }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: 'owner' }; next() }
    },
  }
  const app = express()
  app.use('/api', express.json(), createSyncRouter({ authStack, clientFactory: () => dbClient }))
  const srv = app.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/stores/10/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation_id: 'op-dup-1',
        receipt_number: 'R-20261214-DUP1',
        items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
      }),
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.data.deduplicated, true)
    assert.equal(salesRows.length, 1)
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
})

test('GET /api/stores/:storeId/bootstrap returns complete 10-table snapshot with role-based field scoping', async () => {
  const bootstrapDb = {
    storage: {
      from(bucket) {
        return {
          createSignedUrl: async (path) => ({ data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null }),
        }
      },
    },
    from(table) {
      const filters = []
      const builder = {
        select() { return builder },
        eq(col, val) { filters.push([col, val]); return builder },
        order() { return builder },
        limit() { return builder },
        maybeSingle() {
          if (table === 'store') {
            return Promise.resolve({
              data: { store_id: 10, user_id: 1, store_name: 'Grosari Hub', owner_name: 'Maria', gcash_qr_path: '10/qr.png', contact_number: 639171234567 },
              error: null,
            })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then(res, rej) {
          let data = []
          if (table === 'users') {
            data = [{ user_id: 1, store_id: 10, username: 'owner1', first_name: 'Maria', last_name: 'Santos', role: 'owner', status: 'active' }]
          } else if (table === 'products') {
            data = [{ product_id: 50, store_id: 10, name: 'Milo', purchase_cost: 6, selling_price: 8, image_path: '10/50/product.jpg' }]
          } else if (table === 'inventory') {
            data = [{ inventory_id: 5, product_id: 50, store_id: 10, quantity: 15, reorder_level: 3 }]
          } else if (table === 'pos') {
            data = [{ pos_id: 80, store_id: 10, user_id: 1, product_id: 50 }]
          } else if (table === 'sales') {
            const allSales = [
              { sale_id: 100, pos_id: 80, receipt_number: 'R-100', total_amount: 16, base_unit_cost_snapshot: 6, status: 'completed', pos: { pos_id: 80, store_id: 10, user_id: 1, product_id: 50 } },
              { sale_id: 101, pos_id: 81, receipt_number: 'R-101', total_amount: 24, base_unit_cost_snapshot: 6, status: 'completed', pos: { pos_id: 81, store_id: 10, user_id: 2, product_id: 50 } },
            ]
            const uidFilter = filters.find(([c]) => c === 'pos.user_id')?.[1]
            data = uidFilter != null ? allSales.filter((s) => String(s.pos.user_id) === String(uidFilter)) : allSales
          } else if (table === 'utang') {
            data = [{ utang_id: 20, sale_id: 100, customer_name: 'Juan', principal_amount: 16, paid_amount: 0, status: 'unpaid', sales: { sale_id: 100, pos: { store_id: 10, user_id: 1 } } }]
          } else if (table === 'gcash') {
            data = [{ gcash_id: 30, option: 'cash_in', customer_name: 'Ana', principal_amount: 100, service_fee: 5, reference_number: 'GC123' }]
          } else if (table === 'eload') {
            data = [{ eload_id: 40, network: 'Globe', mobile_number: 639171234567, load_amount: 50, cost: 48, service_fee: 2 }]
          } else if (table === 'sync') {
            data = [{ sync_id: 70, store_id: 10, entity_type: 'sale', status: 'synced' }]
          }
          return Promise.resolve({ data, error: null }).then(res, rej)
        },
      }
      return builder
    },
  }

  let activeRole = 'owner'
  let activeUid = '1'
  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: activeUid, role: activeRole }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: activeRole }; next() }
    },
  }
  const app = express()
  app.use('/api', createStoreReads({ authStack, clientFactory: () => bootstrapDb }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const ownerRes = await fetch(`${baseUrl}/api/stores/10/bootstrap`)
    assert.equal(ownerRes.status, 200)
    const ownerBody = await ownerRes.json()
    assert.equal(ownerBody.store.store_name, 'Grosari Hub')
    assert.equal(ownerBody.products[0].purchase_cost, 6)
    assert.equal(ownerBody.products[0].quantity, 15)
    assert.equal(ownerBody.products[0].imageUrl, 'https://signed.example/product-images/10/50/product.jpg')
    assert.equal(ownerBody.products[0].image_url, 'https://signed.example/product-images/10/50/product.jpg')
    assert.equal(ownerBody.sales.length, 2)
    assert.equal(ownerBody.sales[0].base_unit_cost_snapshot, 6)
    assert.equal(ownerBody.utang.length, 1)
    assert.equal(ownerBody.gcash.length, 1)
    assert.equal(ownerBody.eload.length, 1)
    assert.equal(ownerBody.pos.length, 1)
    assert.equal(ownerBody.sync.length, 1)

    activeRole = 'cashier'
    activeUid = '2'
    const cashierRes = await fetch(`${baseUrl}/api/stores/10/bootstrap`)
    assert.equal(cashierRes.status, 200)
    const cashierBody = await cashierRes.json()
    assert.equal('purchase_cost' in cashierBody.products[0], false)
    assert.equal(cashierBody.sales.length, 1)
    assert.equal(cashierBody.sales[0].sale_id, 101)
    assert.equal('base_unit_cost_snapshot' in cashierBody.sales[0], false)
    assert.equal(cashierBody.products[0].imageUrl, 'https://signed.example/product-images/10/50/product.jpg')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('syncRouter validates configurable sync schedule (10m-24h) and createApp gates isLocalDesktopMysqlEnv by host', async () => {
  const syncInserts = []
  const dbClient = {
    from(table) {
      let op = 'select'
      let row = null
      const b = {
        select() { return b },
        insert(r) { op = 'insert'; row = r; return b },
        eq() { return b },
        order() { return b },
        limit() { return b },
        then(res, rej) {
          if (op === 'insert' && table === 'sync') syncInserts.push(row)
          return Promise.resolve({ data: [], error: null }).then(res, rej)
        },
      }
      return b
    },
  }
  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: '1', role: 'owner' }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: 'owner' }; next() }
    },
  }
  const app = express()
  app.use('/api', express.json(), createSyncRouter({ authStack, clientFactory: () => dbClient }))
  const hostedApp = createApp({
    nodeEnv: 'test',
    backendMode: 'supabase',
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_12345678901234567890',
    supabaseServiceRoleKey: 'sb_secret_test_key_1234567890',
    clientOrigins: [],
    database: { host: '127.0.0.1', database: 'grosari_local' },
    rateLimit: { windowMs: 60_000, max: 100 },
  })
  const s1 = app.listen(0, '127.0.0.1')
  const s2 = hostedApp.listen(0, '127.0.0.1')
  await Promise.all([once(s1, 'listening'), once(s2, 'listening')])
  try {
    const base = `http://127.0.0.1:${s1.address().port}`
    const badLow = await fetch(`${base}/api/stores/10/sync/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, intervalMinutes: 5 }),
    })
    assert.equal(badLow.status, 400)

    const badHigh = await fetch(`${base}/api/stores/10/sync/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, intervalMinutes: 1441 }),
    })
    assert.equal(badHigh.status, 400)

    const okSave = await fetch(`${base}/api/stores/10/sync/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, intervalMinutes: 360 }),
    })
    assert.equal(okSave.status, 200)
    const savedBody = await okSave.json()
    assert.equal(savedBody.intervalMinutes, 360)
    assert.equal(syncInserts[0].entity_type, 'sync_schedule:1:360')

    const readBack = await (await fetch(`${base}/api/stores/10/sync/schedule`)).json()
    assert.equal(readBack.intervalMinutes, 360)

    // Localhost vs non-local host detection on /api/sync/status
    const localStat = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/sync/status`)).json()
    assert.equal(localStat.isLocalDesktopMysqlEnv, true)

    const remoteStat = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: s2.address().port,
        path: '/api/sync/status',
        method: 'GET',
        headers: { Host: 'grosari-backend.onrender.com' },
      }, (res) => {
        let data = ''
        res.on('data', (chunk) => { data += chunk })
        res.on('end', () => {
          try { resolve(JSON.parse(data)) } catch (err) { reject(err) }
        })
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(remoteStat.isLocalDesktopMysqlEnv, false)
  } finally {
    await Promise.all([
      new Promise((resolve) => s1.close(resolve)),
      new Promise((resolve) => s2.close(resolve)),
    ])
  }
})

test('normalizeProductUnit handles abbreviations, custom units, and missing fallbacks without rejecting units', () => {
  assert.equal(normalizeProductUnit('pc'), 'piece')
  assert.equal(normalizeProductUnit('PCS'), 'piece')
  assert.equal(normalizeProductUnit('Piece'), 'piece')
  assert.equal(normalizeProductUnit('bottles'), 'bottle')
  assert.equal(normalizeProductUnit('Sachet'), 'sachet')
  assert.equal(normalizeProductUnit('roll'), 'roll')
  assert.equal(normalizeProductUnit('', 'bottle'), 'bottle')
  assert.equal(normalizeProductUnit(null), 'piece')
})

test('executePosCheckout and POST /sales handle duplicate receipt retries idempotently (200 OK) and resolve product by barcode', async () => {
  let salesRows = []
  let inventoryQty = 10
  const dbClient = {
    from(table) {
      let op = 'select'
      let row = null
      const filters = []
      const b = {
        select() { return b },
        insert(r) { op = 'insert'; row = r; return b },
        update(r) { op = 'update'; row = r; return b },
        eq(c, v) { filters.push([c, v]); return b },
        in() { return b },
        is() { return b },
        limit() { return b },
        maybeSingle() {
          if (table === 'sales') {
            const receipt = filters.find(([c]) => c === 'receipt_number')?.[1]
            const match = salesRows.find((s) => s.receipt_number === receipt) || null
            return Promise.resolve({ data: match, error: null })
          }
          if (table === 'pos') return Promise.resolve({ data: { pos_id: 55, store_id: 10, user_id: 1, product_id: 202 }, error: null })
          return Promise.resolve({ data: null, error: null })
        },
        single() {
          if (table === 'sales' && op === 'insert') {
            const inserted = { sale_id: 700 + salesRows.length + 1, ...row }
            salesRows.push(inserted)
            return Promise.resolve({ data: inserted, error: null })
          }
          if (table === 'sync' && op === 'insert') {
            return Promise.resolve({ data: { sync_id: 1, ...row }, error: null })
          }
          return Promise.resolve({ data: { id: 1, ...row }, error: null })
        },
        then(res, rej) {
          if (table === 'products') {
            return Promise.resolve({
              data: [{ product_id: 202, store_id: 10, sku: 'SKU-202', barcode: '4800000202', name: 'Coke Mismo', unit_code: 'bottle', unit_label: 'Bottle', conversion_factor: 1, selling_price: 20, purchase_cost: 15 }],
              error: null,
            }).then(res, rej)
          }
          if (table === 'inventory') {
            if (op === 'update' && row?.quantity != null) {
              inventoryQty = row.quantity
            }
            return Promise.resolve({
              data: [{ inventory_id: 302, product_id: 202, store_id: 10, quantity: inventoryQty, reorder_level: 2 }],
              error: null,
            }).then(res, rej)
          }
          return Promise.resolve({ data: [], error: null }).then(res, rej)
        },
      }
      return b
    },
  }

  const first = await executePosCheckout(dbClient, {
    storeId: '10',
    userId: '1',
    role: 'owner',
    receiptNumber: 'R-20261214-DUP1',
    items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
  })
  assert.equal(first.status, 'applied')
  assert.equal(first.receipt_number, 'R-20261214-DUP1')
  assert.equal(inventoryQty, 8)
  assert.equal(salesRows.length, 1)

  const duplicate = await executePosCheckout(dbClient, {
    storeId: '10',
    userId: '1',
    role: 'owner',
    receiptNumber: 'R-20261214-DUP1',
    items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
  })
  assert.equal(duplicate.status, 'applied')
  assert.equal(duplicate.deduplicated, true)
  assert.equal(inventoryQty, 8)
  assert.equal(salesRows.length, 1)

  const authStack = {
    requireSupabaseAuth(req, _res, next) { req.supabaseAuth = { userId: '1', role: 'owner' }; next() },
    requireStoreMembership() { return (_req, _res, next) => next() },
    requireStorePermission() {
      return (req, _res, next) => { req.storeAuthorization = { storeId: '10', role: 'owner' }; next() }
    },
  }
  const app = express()
  app.use('/api', express.json(), createSyncRouter({ authStack, clientFactory: () => dbClient }))
  const srv = app.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/stores/10/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation_id: 'op-dup-1',
        receipt_number: 'R-20261214-DUP1',
        items: [{ productId: 'offline-temp-uuid', barcode: '4800000202', quantity: 2, unit: 'bottles', unitPrice: 20 }],
      }),
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.data.deduplicated, true)
    assert.equal(salesRows.length, 1)
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
})
