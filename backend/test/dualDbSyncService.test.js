import assert from 'node:assert/strict'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import { createApp } from '../src/app.js'
import { readBackendConfig } from '../src/config.js'
import { coerceMysqlColumnValue, createMysql10TableClient, upsertMysqlRows } from '../src/mysql10TableService.js'
import { coerceSupabaseColumnValue, createDualDbSyncService } from '../src/services/dualDbSyncService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../src/supabaseProduction.js'

function createInMemorySupabaseClient(initial = {}) {
  const db = {
    users: [...(initial.users || [])],
    store: [...(initial.store || [])],
    products: [...(initial.products || [])],
    pos: [...(initial.pos || [])],
    inventory: [...(initial.inventory || [])],
    sales: [...(initial.sales || [])],
    utang: [...(initial.utang || [])],
    gcash: [...(initial.gcash || [])],
    eload: [...(initial.eload || [])],
    sync: [...(initial.sync || [])],
  }
  const pks = {
    users: 'user_id',
    store: 'store_id',
    products: 'product_id',
    pos: 'pos_id',
    inventory: 'inventory_id',
    sales: 'sale_id',
    utang: 'utang_id',
    gcash: 'gcash_id',
    eload: 'eload_id',
    sync: 'sync_id',
  }
  let seq = 5000

  return {
    remote: db,
    from(table) {
      const state = {
        op: 'select',
        payload: null,
        filters: [],
        singleMode: null,
        limitCount: null,
      }
      const run = async () => {
        const list = db[table]
        const pk = pks[table]
        const matchFilters = (row) => state.filters.every(([type, k, v]) => {
          if (type === 'eq') return String(row[k]) === String(v)
          if (type === 'is' && v === null) return row[k] == null
          if (type === 'in') return Array.isArray(v) && v.map(String).includes(String(row[k]))
          return true
        })

        if (state.op === 'insert') {
          const item = { ...state.payload }
          if (item[pk] == null) item[pk] = ++seq
          list.push(item)
          return { data: state.singleMode ? item : [item], error: null }
        }
        if (state.op === 'upsert') {
          const item = { ...state.payload }
          const idx = list.findIndex((r) => String(r[pk]) === String(item[pk]))
          if (idx >= 0) list[idx] = { ...list[idx], ...item }
          else list.push(item)
          return { data: state.singleMode ? item : [item], error: null }
        }
        if (state.op === 'update') {
          const updated = []
          for (let i = 0; i < list.length; i += 1) {
            if (matchFilters(list[i])) {
              list[i] = { ...list[i], ...state.payload }
              updated.push(list[i])
            }
          }
          return { data: state.singleMode ? (updated[0] || null) : updated, error: null }
        }

        let matched = list.filter(matchFilters)
        if (state.limitCount != null) matched = matched.slice(0, state.limitCount)
        if (state.singleMode) return { data: matched[0] || null, error: null }
        return { data: matched, count: matched.length, error: null }
      }
      const builder = {
        select() { return builder },
        insert(payload) { state.op = 'insert'; state.payload = payload; return builder },
        upsert(payload) { state.op = 'upsert'; state.payload = payload; return builder },
        update(payload) { state.op = 'update'; state.payload = payload; return builder },
        eq(k, v) { state.filters.push(['eq', k, v]); return builder },
        is(k, v) { state.filters.push(['is', k, v]); return builder },
        in(k, v) { state.filters.push(['in', k, v]); return builder },
        order() { return builder },
        limit(n) { state.limitCount = n; return builder },
        range() { return builder },
        single() { state.singleMode = 'single'; return run() },
        maybeSingle() { state.singleMode = 'maybeSingle'; return run() },
        then(res, rej) { return run().then(res, rej) },
        catch(fn) { return run().catch(fn) },
      }
      return builder
    },
  }
}

function createMockMysqlPool(initial = {}) {
  const db = {
    users: [...(initial.users || [])],
    store: [...(initial.store || [])],
    products: [...(initial.products || [])],
    pos: [...(initial.pos || [])],
    inventory: [...(initial.inventory || [])],
    sales: [...(initial.sales || [])],
    utang: [...(initial.utang || [])],
    gcash: [...(initial.gcash || [])],
    eload: [...(initial.eload || [])],
    sync: [...(initial.sync || [])],
  }
  const pks = {
    users: 'user_id',
    store: 'store_id',
    products: 'product_id',
    pos: 'pos_id',
    inventory: 'inventory_id',
    sales: 'sale_id',
    utang: 'utang_id',
    gcash: 'gcash_id',
    eload: 'eload_id',
    sync: 'sync_id',
  }
  const queries = []
  let seq = 9000

  return {
    db,
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params })
      const clean = sql.replace(/\s+/g, ' ').trim()
      if (/^SELECT 1/i.test(clean)) return [[{ ok: 1 }]]
      if (/FROM `sync` WHERE `status` IN \('pending', 'failed'\)/.test(clean)) {
        const c = db.sync.filter((s) => ['pending', 'failed'].includes(s.status)).length
        return [[{ c }]]
      }
      const countMatch = clean.match(/^SELECT COUNT\(\*\) AS c FROM `(\w+)`$/i)
      if (countMatch) return [[{ c: db[countMatch[1]].length }]]

      const upsertMatch = clean.match(/^INSERT INTO `(\w+)` \(([^)]+)\) VALUES \(([^)]+)\) ON DUPLICATE KEY UPDATE/i)
      if (upsertMatch) {
        const table = upsertMatch[1]
        const cols = upsertMatch[2].split(',').map((c) => c.trim().replaceAll('`', ''))
        const pkCol = pks[table]
        const row = {}
        cols.forEach((c, idx) => { row[c] = params[idx] })
        // Enforce circular FK check on users -> store & store -> users to prove FK-safe ordering
        if (table === 'users' && row.store_id != null && !db.store.some((s) => Number(s.store_id) === Number(row.store_id))) {
          const err = new Error('Cannot add or update a child row: users.store_id FK')
          err.code = 'ER_NO_REFERENCED_ROW_2'
          throw err
        }
        if (table === 'store' && row.user_id != null && !db.users.some((u) => Number(u.user_id) === Number(row.user_id))) {
          const err = new Error('Cannot add or update a child row: store.user_id FK')
          err.code = 'ER_NO_REFERENCED_ROW_2'
          throw err
        }
        const existingIdx = db[table].findIndex((r) => Number(r[pkCol]) === Number(row[pkCol]))
        if (existingIdx >= 0) db[table][existingIdx] = { ...db[table][existingIdx], ...row }
        else db[table].push(row)
        return [{ insertId: row[pkCol] ?? ++seq, affectedRows: 1 }]
      }

      if (/^SELECT \* FROM `sync` WHERE `status` IN/i.test(clean)) {
        const rows = db.sync.filter((s) => params.includes(s.status))
        return [rows]
      }
      if (/^UPDATE `sync` SET `status` = \?, `synced_at` = \? WHERE `sync_id` = \?/i.test(clean)) {
        const [status, syncedAt, id] = params
        const target = db.sync.find((s) => Number(s.sync_id) === Number(id))
        if (target) {
          target.status = status
          target.synced_at = syncedAt
        }
        return [{ affectedRows: target ? 1 : 0 }]
      }
      if (/^SELECT .* FROM `utang` u INNER JOIN `sales`/i.test(clean)) {
        return [[]]
      }
      if (/^SELECT \* FROM `utang` WHERE `sale_id` = \?/i.test(clean)) {
        return [db.utang.filter((u) => Number(u.sale_id) === Number(params[0]))]
      }
      if (/^SELECT \* FROM `gcash`/i.test(clean)) return [db.gcash]
      if (/^SELECT \* FROM `eload`/i.test(clean)) return [db.eload]
      if (/^SELECT .* FROM `(\w+)`/i.test(clean)) {
        const tbl = clean.match(/FROM `(\w+)`/i)[1]
        if (tbl === 'sales' && clean.includes('INNER JOIN')) return [db.sales]
        if (tbl === 'utang' && clean.includes('INNER JOIN')) return [db.utang]
        return [db[tbl] || []]
      }
      return [[]]
    },
  }
}

describe('dualDbSyncService (10-table bidirectional Supabase <-> MySQL sync)', () => {
  test('coerces datatypes consistently across MySQL and Supabase without DDL changes', () => {
    assert.equal(coerceMysqlColumnValue('products', 'barcode', '  '), null)
    assert.equal(coerceMysqlColumnValue('products', 'is_default', true), 1)
    assert.equal(coerceMysqlColumnValue('products', 'is_default', false), 0)
    assert.equal(coerceMysqlColumnValue('sales', 'created_at', '2026-12-14T01:02:03.456Z'), '2026-12-14 01:02:03.456')
    assert.equal(coerceSupabaseColumnValue('products', 'is_default', 1), true)
    assert.equal(coerceSupabaseColumnValue('products', 'barcode', ''), null)
    assert.equal(coerceSupabaseColumnValue('sales', 'unit_price', '12.50'), 12.5)
  })

  test('retries MySQL user upsert with mobile_number = 0 if strict schema rejects null', async () => {
    let calls = 0
    const strictNullPool = {
      async query(_sql, params) {
        calls += 1
        if (calls === 1) {
          const err = new Error("Column 'mobile_number' cannot be null")
          err.code = 'ER_BAD_NULL_ERROR'
          throw err
        }
        assert.equal(params[3], 0)
        return [{ affectedRows: 1 }]
      },
    }
    const res = await upsertMysqlRows(strictNullPool, 'users', [{
      user_id: 1,
      store_id: 10,
      username: 'elena1',
      mobile_number: null,
      first_name: 'Elena',
      last_name: 'Santos',
      security_question: 'What was the name of your first pet?',
      role: 'owner',
      status: 'active',
    }])
    assert.equal(res.upserted, 1)
    assert.equal(res.errors.length, 0)
  })

  test('synchronizes all 10 tables bidirectionally with circular FK safety and offline catch-up', async () => {
    const supa = createInMemorySupabaseClient({
      users: [{
        user_id: 101,
        store_id: 201,
        username: 'owner1',
        mobile_number: null,
        first_name: 'Ana',
        last_name: 'Santos',
        security_question: 'What was the name of your first pet?',
        security_answer_hash: 'scrypt$' + '1'.repeat(32) + '$' + '2'.repeat(128),
        role: 'owner',
        status: 'active',
        created_at: '2026-12-14T01:00:00.000Z',
        updated_at: '2026-12-14T01:00:00.000Z',
      }],
      store: [{
        store_id: 201,
        user_id: 101,
        store_name: 'Ana Sari-Sari',
        owner_name: 'Ana Santos',
        business_type: 'Sari-Sari Store',
        address: 'Manila',
        created_at: '2026-12-14T01:00:00.000Z',
        updated_at: '2026-12-14T01:00:00.000Z',
      }],
      products: [{
        product_id: 301,
        store_id: 201,
        name: 'Lucky Me Pancit Canton',
        category: 'Noodles',
        unit_code: 'pc',
        unit_label: 'Piece',
        conversion_factor: 1,
        selling_price: 15,
        barcode: '',
        is_default: true,
        created_at: '2026-12-14T01:00:00.000Z',
        updated_at: '2026-12-14T01:00:00.000Z',
      }],
      pos: [{ pos_id: 401, store_id: 201, user_id: 101, product_id: 301 }],
      inventory: [{ inventory_id: 501, product_id: 301, store_id: 201, quantity: 20, reorder_level: 5, updated_at: '2026-12-14T01:00:00.000Z' }],
      sales: [],
      utang: [],
      gcash: [],
      eload: [],
      sync: [],
    })

    // Offline MySQL transaction queued locally while internet was down
    const mysqlPool = createMockMysqlPool({
      gcash: [{
        gcash_id: 701,
        option: 'cash_in',
        customer_name: 'Mario Reyes',
        mobile_number: 639171234567,
        principal_amount: '500.00',
        service_fee: '10.00',
        reference_number: 'GC-OFFLINE-701',
        occurred_at: '2026-12-14 02:00:00.000',
        created_at: '2026-12-14 02:00:00.000',
      }],
      eload: [{
        eload_id: 801,
        network: 'Globe',
        mobile_number: 639171234567,
        promo_name: 'Go50',
        load_amount: '50.00',
        cost: '48.00',
        service_fee: '3.00',
        reference_number: 'EL-OFFLINE-801',
        created_at: '2026-12-14 02:05:00.000',
      }],
      sync: [
        { sync_id: 901, store_id: 201, pos_id: null, entity_type: 'gcash', status: 'pending', created_at: '2026-12-14 02:00:00.000', synced_at: null },
        { sync_id: 902, store_id: 201, pos_id: null, entity_type: 'eload', status: 'pending', created_at: '2026-12-14 02:05:00.000', synced_at: null },
      ],
    })

    const dualSync = createDualDbSyncService({
      supabaseClientFactory: async () => supa,
      mysqlPool,
      minProbeCooldownMs: 0,
    })

    const result = await dualSync.syncNow({ reason: 'manual' })
    assert.equal(result.ok, true)
    assert.equal(result.mysqlAvailable, true)
    assert.equal(result.supabaseAvailable, true)

    // Supabase records mirrored into MySQL with matching PKs and FK links
    assert.equal(mysqlPool.db.users.length, 1)
    assert.equal(mysqlPool.db.users[0].store_id, 201)
    assert.equal(mysqlPool.db.store[0].store_id, 201)
    assert.equal(mysqlPool.db.products[0].product_id, 301)
    assert.equal(mysqlPool.db.products[0].barcode, null)
    assert.equal(mysqlPool.db.products[0].is_default, 1)
    assert.equal(mysqlPool.db.inventory[0].quantity, 20)

    // Offline MySQL GCash & ELoad rows flushed to Supabase and marked synced
    assert.equal(supa.remote.gcash.length, 1)
    assert.equal(supa.remote.gcash[0].reference_number, 'GC-OFFLINE-701')
    assert.equal(supa.remote.eload.length, 1)
    assert.equal(mysqlPool.db.sync.every((s) => s.status === 'synced'), true)
  })

  test('fails soft in cloud production when local MySQL is unreachable and serves /api/sync/status cleanly', async () => {
    const unreachablePool = {
      async query() {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:3306')
        err.code = 'ECONNREFUSED'
        throw err
      },
    }
    const app = createApp(readBackendConfig({
      NODE_ENV: 'production',
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://yuztbxqolpzirbgpnyvz.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
    }), {
      // Simulate fail-soft MySQL probe directly via app.locals replacement
    })
    assert.ok(app.locals.dualDbSync)

    const supa = createInMemorySupabaseClient()
    const syncSvc = createDualDbSyncService({
      supabaseClientFactory: async () => supa,
      mysqlPool: unreachablePool,
    })
    const syncOutcome = await syncSvc.syncNow({ reason: 'interval' })
    assert.equal(syncOutcome.ok, false)
    assert.equal(syncOutcome.mysqlAvailable, false)
    assert.equal(syncOutcome.skipped, 'mysql_unreachable')

    const status = await syncSvc.getStatus()
    assert.equal(status.mysqlAvailable, false)
    assert.equal(status.supabaseAvailable, true)

    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const base = `http://127.0.0.1:${server.address().port}`
      const res = await fetch(`${base}/api/sync/status`)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.backendMode, 'supabase')
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('wrapSupabaseClientWithMysqlFallback preserves returned Postgrest filter builders across .select().eq() and falls back to MySQL on unreachable Supabase', async () => {
    const immutableSupa = {
      from(table) {
        return {
          select(cols) {
            return {
              eq(col, val) {
                return {
                  maybeSingle: async () => ({
                    data: table === 'users' && cols === 'user_id' && col === 'username' && val === 'ana1'
                      ? { user_id: 77 }
                      : null,
                    error: null,
                  }),
                }
              },
            }
          },
        }
      },
    }
    const mockPool = createMockMysqlPool({
      users: [{ user_id: 88, username: 'offline1', status: 'active' }],
    })
    const wrapped = wrapSupabaseClientWithMysqlFallback({
      supabaseClient: immutableSupa,
      mysqlClient: createMysql10TableClient({ pool: mockPool }),
    })
    const okRes = await wrapped.from('users').select('user_id').eq('username', 'ana1').maybeSingle()
    assert.deepEqual(okRes.data, { user_id: 77 })

    const unreachableSupa = {
      from() {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => ({ data: null, error: { message: 'TypeError: fetch failed' } }),
                }
              },
            }
          },
        }
      },
    }
    const wrappedFallback = wrapSupabaseClientWithMysqlFallback({
      supabaseClient: unreachableSupa,
      mysqlClient: createMysql10TableClient({ pool: mockPool }),
    })
    const fbRes = await wrappedFallback.from('users').select('user_id').eq('username', 'offline1').maybeSingle()
    assert.equal(fbRes.data?.user_id, 88)
  })
})
