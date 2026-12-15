import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import {
  createMysql10TableClient,
  executeMysqlPosCheckout,
  flushPendingMysqlSyncToSupabase,
  isSupabaseUnreachableError,
  recordMysqlEload,
  recordMysqlGcash,
  recordMysqlUtangPayment,
  sanitizeGcashRow,
  toMysqlDate,
  toMysqlDateTime,
} from '../src/mysql10TableService.js'
import { wrapSupabaseClientWithMysqlFallback } from '../src/supabaseProduction.js'
import { createSyncRouter } from '../src/routes/syncRouter.js'
import { createTtlCache } from '../src/utils/ttlCache.js'
import { createResourceWriteQueue } from '../src/utils/storeWriteQueue.js'

/**
 * Lightweight in-memory parameterized SQL fake for `mysql2/promise` pool/connection
 * executing against exact 10-table SQL statements without touching external databases.
 */
function createInMemoryMysqlPool({
  users = [],
  store = [],
  products = [],
  inventory = [],
  pos = [],
  sales = [],
  utang = [],
  gcash = [],
  eload = [],
  sync = [],
} = {}) {
  const db = {
    users: users.map((r) => ({ ...r })),
    store: store.map((r) => ({ ...r })),
    products: products.map((r) => ({ ...r })),
    inventory: inventory.map((r) => ({ ...r })),
    pos: pos.map((r) => ({ ...r })),
    sales: sales.map((r) => ({ ...r })),
    utang: utang.map((r) => ({ ...r })),
    gcash: gcash.map((r) => ({ ...r })),
    eload: eload.map((r) => ({ ...r })),
    sync: sync.map((r) => ({ ...r })),
  }
  const nextIds = {
    products: Math.max(0, ...db.products.map((r) => Number(r.product_id || 0))) + 1,
    inventory: Math.max(0, ...db.inventory.map((r) => Number(r.inventory_id || 0))) + 1,
    pos: Math.max(0, ...db.pos.map((r) => Number(r.pos_id || 0))) + 1,
    sales: Math.max(0, ...db.sales.map((r) => Number(r.sale_id || 0))) + 1,
    utang: Math.max(0, ...db.utang.map((r) => Number(r.utang_id || 0))) + 1,
    gcash: Math.max(0, ...db.gcash.map((r) => Number(r.gcash_id || 0))) + 1,
    eload: Math.max(0, ...db.eload.map((r) => Number(r.eload_id || 0))) + 1,
    sync: Math.max(0, ...db.sync.map((r) => Number(r.sync_id || 0))) + 1,
  }
  const txLog = []
  let snapshot = null

  const runQuery = async (sql, params = []) => {
    const normalized = String(sql).replace(/\s+/g, ' ').trim()

    if (/^SELECT product_id, store_id, name, unit_code/.test(normalized)) {
      const storeId = Number(params[0])
      const pids = params.slice(1).map(Number)
      return [db.products.filter((p) => Number(p.store_id) === storeId && pids.includes(Number(p.product_id)))]
    }

    if (/^SELECT \* FROM `products` WHERE `store_id` = \? AND `product_id` = \?/.test(normalized)) {
      const [sid, pid] = params.map(Number)
      return [db.products.filter((p) => Number(p.store_id) === sid && Number(p.product_id) === pid)]
    }

    if (/^SELECT inventory_id, product_id, store_id, quantity, reorder_level FROM `inventory`/.test(normalized)) {
      const storeId = Number(params[0])
      const pids = params.slice(1).map(Number)
      return [db.inventory.filter((inv) => Number(inv.store_id) === storeId && pids.includes(Number(inv.product_id)))]
    }

    if (/^SELECT quantity, reorder_level FROM `inventory` WHERE `store_id` = \? AND `product_id` = \?/.test(normalized)) {
      const [sid, pid] = params.map(Number)
      return [db.inventory.filter((inv) => Number(inv.store_id) === sid && Number(inv.product_id) === pid)]
    }

    if (/^SELECT `?pos_id`?, `?store_id`?, `?user_id`?, `?product_id`? FROM `pos`/.test(normalized)) {
      const sid = Number(params[0])
      const pid = Number(params[1])
      const hasUser = normalized.includes('`user_id` = ?')
      const uid = hasUser ? Number(params[2]) : null
      return [db.pos.filter((p) => Number(p.store_id) === sid && Number(p.product_id) === pid && (hasUser ? Number(p.user_id) === uid : p.user_id == null))]
    }

    if (/^INSERT INTO `pos`/.test(normalized)) {
      const [store_id, user_id, product_id] = params
      const row = { pos_id: nextIds.pos++, store_id: Number(store_id), user_id: user_id == null ? null : Number(user_id), product_id: product_id == null ? null : Number(product_id) }
      db.pos.push(row)
      return [{ insertId: row.pos_id }]
    }

    if (/^INSERT INTO `sales`/.test(normalized)) {
      const [
        pos_id, receipt_number, product_name_snapshot, unit_label_snapshot,
        quantity, conversion_factor, base_quantity, unit_price,
        base_unit_cost_snapshot, line_total, subtotal, discount_type,
        discount_amount, total_amount, amount_tendered, change_amount,
        payment_method, gcash_reference, created_at,
      ] = params
      const row = {
        sale_id: nextIds.sales++,
        pos_id: Number(pos_id),
        receipt_number,
        product_name_snapshot,
        unit_label_snapshot,
        quantity: Number(quantity),
        conversion_factor: Number(conversion_factor),
        base_quantity: Number(base_quantity),
        unit_price: Number(unit_price),
        base_unit_cost_snapshot: base_unit_cost_snapshot == null ? null : Number(base_unit_cost_snapshot),
        line_total: Number(line_total),
        subtotal: Number(subtotal),
        discount_type,
        discount_amount: Number(discount_amount),
        total_amount: Number(total_amount),
        amount_tendered: Number(amount_tendered),
        change_amount: Number(change_amount),
        payment_method,
        gcash_reference,
        status: 'completed',
        created_at,
      }
      db.sales.push(row)
      return [{ insertId: row.sale_id }]
    }

    if (/^UPDATE `inventory` SET `quantity` = \?, `updated_at` = \? WHERE `inventory_id` = \? AND `store_id` = \?/.test(normalized)) {
      const [qty, updatedAt, invId, sid] = params
      const inv = db.inventory.find((i) => Number(i.inventory_id) === Number(invId) && Number(i.store_id) === Number(sid))
      if (inv) {
        inv.quantity = Number(qty)
        inv.updated_at = updatedAt
      }
      return [{ affectedRows: inv ? 1 : 0 }]
    }

    if (/^INSERT INTO `utang`/.test(normalized)) {
      const [
        sale_id, customer_name, contact_number, address, credit_limit,
        principal_amount, paid_amount, payment_amount, payment_method,
        reference_number, paid_at, status, due_date, notes, created_at, updated_at,
      ] = params
      const row = {
        utang_id: nextIds.utang++,
        sale_id: Number(sale_id),
        customer_name,
        contact_number: contact_number == null ? null : String(contact_number),
        address,
        credit_limit,
        principal_amount: Number(principal_amount),
        paid_amount: Number(paid_amount),
        payment_amount: Number(payment_amount),
        payment_method,
        reference_number,
        paid_at,
        status,
        due_date,
        notes,
        created_at,
        updated_at,
      }
      db.utang.push(row)
      return [{ insertId: row.utang_id }]
    }

    if (/^SELECT u\.\*, s\.pos_id, p\.store_id FROM `utang` u/.test(normalized)) {
      const [uid, sid] = params.map(Number)
      const u = db.utang.find((r) => Number(r.utang_id) === uid)
      if (!u) return [[]]
      const s = db.sales.find((r) => Number(r.sale_id) === Number(u.sale_id))
      const p = s ? db.pos.find((r) => Number(r.pos_id) === Number(s.pos_id)) : null
      if (!p || Number(p.store_id) !== sid) return [[]]
      return [[{ ...u, pos_id: s.pos_id, store_id: p.store_id }]]
    }

    if (/^UPDATE `utang` SET `paid_amount` = \?/.test(normalized)) {
      const [paid_amount, payment_amount, payment_method, reference_number, paid_at, status, updated_at, uid] = params
      const u = db.utang.find((r) => Number(r.utang_id) === Number(uid))
      if (u) {
        Object.assign(u, { paid_amount, payment_amount, payment_method, reference_number, paid_at, status, updated_at })
      }
      return [{ affectedRows: u ? 1 : 0 }]
    }

    if (/^INSERT INTO `gcash`/.test(normalized)) {
      const [option, customer_name, mobile_number, principal_amount, service_fee, reference_number, occurred_at, created_at] = params
      if (db.gcash.some((g) => g.reference_number === reference_number)) {
        const err = new Error('Duplicate entry')
        err.code = 'ER_DUP_ENTRY'
        throw err
      }
      const row = {
        gcash_id: nextIds.gcash++,
        option,
        customer_name,
        mobile_number: mobile_number == null ? null : String(mobile_number),
        principal_amount: Number(principal_amount),
        service_fee: Number(service_fee),
        reference_number,
        occurred_at,
        created_at,
      }
      db.gcash.push(row)
      return [{ insertId: row.gcash_id }]
    }

    if (/^INSERT INTO `eload`/.test(normalized)) {
      const [network, mobile_number, promo_name, load_amount, cost, service_fee, reference_number, created_at] = params
      const row = {
        eload_id: nextIds.eload++,
        network,
        mobile_number: String(mobile_number),
        promo_name,
        load_amount: Number(load_amount),
        cost: Number(cost),
        service_fee: Number(service_fee),
        reference_number,
        created_at,
      }
      db.eload.push(row)
      return [{ insertId: row.eload_id }]
    }

    if (/^INSERT INTO `sync`/.test(normalized)) {
      if (normalized.includes('VALUES (?, NULL,')) {
        const [store_id, entity_type, status, created_at, synced_at] = params
        const row = { sync_id: nextIds.sync++, store_id: Number(store_id), pos_id: null, entity_type, status, created_at, synced_at }
        db.sync.push(row)
        return [{ insertId: row.sync_id }]
      }
      const [store_id, pos_id, entity_type, status, created_at, synced_at] = params
      const row = { sync_id: nextIds.sync++, store_id: Number(store_id), pos_id: pos_id == null ? null : Number(pos_id), entity_type, status, created_at, synced_at }
      db.sync.push(row)
      return [{ insertId: row.sync_id }]
    }

    if (/^SELECT sync_id, store_id, pos_id, entity_type, status, created_at, synced_at FROM `sync`/.test(normalized)) {
      const statuses = params.slice(0, normalized.includes('`store_id` = ?') ? params.length - 2 : params.length - 1)
      const sid = normalized.includes('`store_id` = ?') ? Number(params[params.length - 2]) : null
      const limit = Number(params[params.length - 1])
      return [db.sync
        .filter((r) => statuses.includes(r.status) && (sid == null || Number(r.store_id) === sid))
        .slice(0, limit)]
    }

    if (/^SELECT \* FROM `sales` WHERE `pos_id` = \?/.test(normalized)) {
      const posId = Number(params[0])
      return [db.sales.filter((s) => Number(s.pos_id) === posId)]
    }

    if (/^SELECT s\.\*, p\.user_id AS _p_user_id, p\.product_id AS _p_product_id FROM `sales` s/.test(normalized)) {
      const [sid, receipt] = params
      return [db.sales
        .filter((s) => s.receipt_number === receipt)
        .map((s) => {
          const p = db.pos.find((pr) => Number(pr.pos_id) === Number(s.pos_id) && Number(pr.store_id) === Number(sid))
          return p ? { ...s, _p_user_id: p.user_id, _p_product_id: p.product_id } : null
        })
        .filter(Boolean)]
    }

    if (/^SELECT \* FROM `utang` WHERE `sale_id` = \?/.test(normalized)) {
      return [db.utang.filter((u) => Number(u.sale_id) === Number(params[0]))]
    }

    if (/^SELECT \* FROM `gcash`/.test(normalized)) {
      return [db.gcash]
    }

    if (/^SELECT \* FROM `eload`/.test(normalized)) {
      return [db.eload]
    }

    if (/^UPDATE `sync` SET `status` = \?, `synced_at` = \? WHERE `sync_id` = \?/.test(normalized)) {
      const [status, syncedAt, syncId] = params
      const row = db.sync.find((s) => Number(s.sync_id) === Number(syncId))
      if (row) {
        row.status = status
        row.synced_at = syncedAt
      }
      return [{ affectedRows: row ? 1 : 0 }]
    }

    if (/^UPDATE `sync` SET `status` = \? WHERE `sync_id` = \?/.test(normalized)) {
      const [status, syncId] = params
      const row = db.sync.find((s) => Number(s.sync_id) === Number(syncId))
      if (row) row.status = status
      return [{ affectedRows: row ? 1 : 0 }]
    }

    if (/^SELECT s\.sale_id, s\.receipt_number, s\.total_amount, s\.change_amount FROM `sales` s INNER JOIN `pos` p/.test(normalized)) {
      const [storeId, receiptNumber] = params
      const rows = db.sales.filter((s) => {
        const pos = db.pos.find((p) => Number(p.pos_id) === Number(s.pos_id))
        return pos && Number(pos.store_id) === Number(storeId) && s.receipt_number === receiptNumber && s.status === 'completed'
      })
      return [rows.slice(0, 1)]
    }

    if (/^SELECT \* FROM `([a-z_]+)`/i.test(normalized)) {
      const table = /^SELECT \* FROM `([a-z_]+)`/i.exec(normalized)[1]
      let rows = [...(db[table] || [])]
      const whereMatch = /\bWHERE\b\s+(.+?)(?:\s+ORDER BY|\s+LIMIT|$)/i.exec(normalized)
      if (whereMatch) {
        const conds = whereMatch[1].split(/\s+AND\s+/i)
        conds.forEach((cond, idx) => {
          const colMatch = /`([a-z_]+)`\s*=\s*\?/i.exec(cond)
          if (colMatch && idx < params.length) {
            rows = rows.filter((r) => String(r[colMatch[1]]) === String(params[idx]))
          }
        })
      }
      return [rows]
    }

    throw new Error(`Unhandled SQL in test fake: ${normalized}`)
  }

  return {
    db,
    txLog,
    query: runQuery,
    async getConnection() {
      return {
        async beginTransaction() {
          txLog.push('BEGIN')
          snapshot = JSON.parse(JSON.stringify(db))
        },
        query: runQuery,
        async commit() {
          txLog.push('COMMIT')
          snapshot = null
        },
        async rollback() {
          txLog.push('ROLLBACK')
          if (snapshot) {
            for (const key of Object.keys(db)) {
              db[key] = snapshot[key]
            }
            snapshot = null
          }
        },
        release() {
          txLog.push('RELEASE')
        },
      }
    },
  }
}

function createFakeSupabaseClient({ failInsertFor = null } = {}) {
  const remote = {
    pos: [],
    products: [{ product_id: 101, store_id: 1, name: 'Lucky Me Pancit Canton', sku: 'LM-01' }],
    inventory: [{ inventory_id: 1, store_id: 1, product_id: 101, quantity: 20, reorder_level: 5 }],
    sales: [],
    utang: [],
    gcash: [],
    eload: [],
    sync: [],
  }
  const next = { pos: 500, sales: 600, utang: 700, gcash: 800, eload: 900, sync: 1000 }

  return {
    remote,
    from(table) {
      const state = { op: 'select', filters: [], row: null, patch: null }
      const exec = async () => {
        if (state.op === 'select') {
          let rows = [...(remote[table] || [])]
          for (const f of state.filters) {
            rows = rows.filter((r) => String(r[f.col]) === String(f.val))
          }
          if (state.maybeSingle) return { data: rows[0] || null, error: null }
          return { data: rows, error: null }
        }
        if (state.op === 'insert') {
          if (failInsertFor && failInsertFor(table, state.row)) {
            return { data: null, error: failInsertFor(table, state.row) }
          }
          const pk = table === 'pos'
            ? 'pos_id'
            : table === 'sales'
              ? 'sale_id'
              : table === 'utang'
                ? 'utang_id'
                : table === 'gcash'
                  ? 'gcash_id'
                  : table === 'eload'
                    ? 'eload_id'
                    : 'sync_id'
          const inserted = { [pk]: next[table]++, ...state.row }
          remote[table].push(inserted)
          return { data: state.single ? inserted : [inserted], error: null }
        }
        if (state.op === 'update') {
          const rows = (remote[table] || []).filter((r) => state.filters.every((f) => String(r[f.col]) === String(f.val)))
          rows.forEach((r) => Object.assign(r, state.patch))
          return { data: state.single ? (rows[0] || null) : rows, error: null }
        }
        return { data: [], error: null }
      }
      const b = {
        select() { return b },
        insert(row) { state.op = 'insert'; state.row = row; return b },
        update(patch) { state.op = 'update'; state.patch = patch; return b },
        eq(col, val) { state.filters.push({ col, val }); return b },
        limit() { return b },
        single() { state.single = true; return exec() },
        maybeSingle() { state.maybeSingle = true; return exec() },
        then(res, rej) { return exec().then(res, rej) },
      }
      return b
    },
  }
}

test('toMysqlDateTime and toMysqlDate format MySQL DATETIME(3) and DATE strings strictly', () => {
  assert.equal(toMysqlDateTime('2026-12-14T08:05:09.123Z'), '2026-12-14 08:05:09.123')
  assert.equal(toMysqlDate('2026-12-31'), '2026-12-31')
  assert.equal(toMysqlDate('2026-12-31T00:00:00.000Z'), '2026-12-31')
  assert.equal(toMysqlDate(null), null)
})

test('executeMysqlPosCheckout commits atomic transaction, decrements inventory, records pending sync, and strips cashier cost', async () => {
  const pool = createInMemoryMysqlPool({
    products: [
      { product_id: 101, store_id: 1, name: 'Lucky Me Pancit Canton', unit_label: 'Pack', conversion_factor: 1, purchase_cost: 12.5, selling_price: 16 },
    ],
    inventory: [
      { inventory_id: 10, product_id: 101, store_id: 1, quantity: 20, reorder_level: 5 },
    ],
  })

  const outcome = await executeMysqlPosCheckout(pool, {
    storeId: 1,
    userId: 7,
    role: 'cashier',
    paymentMethod: 'cash',
    amountTendered: 50,
    receiptNumber: 'R-MYSQL-001',
    items: [{ productId: 101, quantity: 2 }],
  })

  assert.equal(outcome.status, 'applied')
  assert.equal(outcome.receipt_number, 'R-MYSQL-001')
  assert.equal(outcome.total, '32.00')
  assert.equal(pool.db.inventory[0].quantity, 18)
  assert.equal(pool.db.sales.length, 1)
  assert.equal(pool.db.sales[0].base_unit_cost_snapshot, 12.5)
  assert.equal('base_unit_cost_snapshot' in outcome.lines[0], false)
  assert.equal(pool.db.sync.length, 1)
  assert.equal(pool.db.sync[0].entity_type, 'sale')
  assert.equal(pool.db.sync[0].status, 'pending')
  assert.equal(pool.db.sync[0].synced_at, null)
  assert.deepEqual(pool.txLog, ['BEGIN', 'COMMIT', 'RELEASE'])
})

test('executeMysqlPosCheckout rolls back on insufficient stock without mutating tables', async () => {
  const pool = createInMemoryMysqlPool({
    products: [
      { product_id: 101, store_id: 1, name: 'Coke Mismo', unit_label: 'Bottle', conversion_factor: 1, purchase_cost: 11, selling_price: 15 },
    ],
    inventory: [
      { inventory_id: 10, product_id: 101, store_id: 1, quantity: 1, reorder_level: 5 },
    ],
  })

  await assert.rejects(
    () => executeMysqlPosCheckout(pool, {
      storeId: 1,
      userId: 7,
      role: 'owner',
      paymentMethod: 'cash',
      amountTendered: 100,
      items: [{ productId: 101, quantity: 5 }],
    }),
    (err) => err.code === 'STOCK_CONFLICT',
  )

  assert.equal(pool.db.inventory[0].quantity, 1)
  assert.equal(pool.db.sales.length, 0)
  assert.equal(pool.db.sync.length, 0)
  assert.deepEqual(pool.txLog, ['BEGIN', 'ROLLBACK', 'RELEASE'])
})

test('recordMysqlGcash, recordMysqlEload, and recordMysqlUtangPayment convert +639... <-> 639... and append pending sync rows', async () => {
  const pool = createInMemoryMysqlPool({
    products: [{ product_id: 101, store_id: 1, name: 'Sardines', unit_label: 'Can', conversion_factor: 1, purchase_cost: 20, selling_price: 25 }],
    inventory: [{ inventory_id: 10, product_id: 101, store_id: 1, quantity: 10, reorder_level: 2 }],
  })

  const sale = await executeMysqlPosCheckout(pool, {
    storeId: 1,
    userId: 7,
    role: 'owner',
    paymentMethod: 'credit',
    receiptNumber: 'R-CREDIT-1',
    items: [{ productId: 101, quantity: 2 }],
    utangCustomer: { customerName: 'Ate Maria', contactNumber: '+639171234567' },
  })
  assert.equal(pool.db.utang[0].contact_number, '639171234567')
  assert.equal(sale.utang.contact_number, '639171234567')

  const paidUtang = await recordMysqlUtangPayment(pool, {
    storeId: 1,
    utangId: pool.db.utang[0].utang_id,
    paymentAmount: 20,
    paymentMethod: 'cash',
  })
  assert.equal(paidUtang.status, 'partial')
  assert.equal(paidUtang.paid_amount, 20)

  const gcashRow = await recordMysqlGcash(pool, {
    storeId: 1,
    option: 'cash_in',
    customerName: 'Juan Dela Cruz',
    mobileNumber: '+639181112233',
    principalAmount: 500,
    serviceFee: 10,
    referenceNumber: 'GC-9001',
  })
  assert.equal(pool.db.gcash[0].mobile_number, '639181112233')
  assert.equal(gcashRow.mobile_number, '639181112233')
  assert.equal(sanitizeGcashRow(pool.db.gcash[0]).mobile_number, '639181112233')

  const eloadRow = await recordMysqlEload(pool, {
    storeId: 1,
    network: 'Smart',
    mobileNumber: '+639191234567',
    promoName: 'Giga50',
    loadAmount: 50,
    cost: 48,
    serviceFee: 2,
    referenceNumber: 'EL-77',
  })
  assert.equal(pool.db.eload[0].mobile_number, '639191234567')
  assert.equal(eloadRow.mobile_number, '639191234567')
  assert.deepEqual(pool.db.sync.map((s) => `${s.entity_type}:${s.status}`), [
    'sale:pending',
    'utang:pending',
    'gcash:pending',
    'eload:pending',
  ])
})

test('flushPendingMysqlSyncToSupabase pushes pending records and updates sync status to synced, conflict, or failed', async () => {
  const pool = createInMemoryMysqlPool({
    products: [{ product_id: 101, store_id: 1, name: 'Lucky Me Pancit Canton', sku: 'LM-01', unit_label: 'Pack', conversion_factor: 1, purchase_cost: 12.5, selling_price: 16 }],
    inventory: [{ inventory_id: 10, product_id: 101, store_id: 1, quantity: 20, reorder_level: 5 }],
  })

  await executeMysqlPosCheckout(pool, {
    storeId: 1,
    userId: 7,
    role: 'owner',
    paymentMethod: 'cash',
    amountTendered: 50,
    receiptNumber: 'R-OFFLINE-1',
    items: [{ productId: 101, quantity: 2 }],
  })
  await recordMysqlGcash(pool, {
    storeId: 1,
    option: 'cash_in',
    customerName: 'Ana',
    mobileNumber: '+639171110000',
    principalAmount: 200,
    serviceFee: 5,
    referenceNumber: 'GC-OFF-1',
  })
  await recordMysqlEload(pool, {
    storeId: 1,
    network: 'Globe',
    mobileNumber: '+639172220000',
    loadAmount: 100,
    cost: 96,
    serviceFee: 5,
    referenceNumber: 'EL-OFF-1',
  })

  const supa = createFakeSupabaseClient({
    failInsertFor(table, row) {
      if (table === 'gcash' && row.reference_number === 'GC-OFF-1') {
        return { code: '23505', message: 'duplicate reference_number' }
      }
      if (table === 'eload') {
        return { code: 'ETIMEDOUT', message: 'timed out' }
      }
      return null
    },
  })

  const summary = await flushPendingMysqlSyncToSupabase({
    pool,
    supabaseClient: supa,
    storeId: 1,
    now: new Date('2026-12-14T10:00:00.000Z'),
  })

  assert.equal(summary.processed, 3)
  assert.equal(summary.synced, 1)
  assert.equal(summary.conflict, 1)
  assert.equal(summary.failed, 1)
  assert.equal(pool.db.sync[0].status, 'synced')
  assert.equal(pool.db.sync[0].synced_at, '2026-12-14 10:00:00.000')
  assert.equal(pool.db.sync[1].status, 'conflict')
  assert.equal(pool.db.sync[2].status, 'failed')
  assert.equal(supa.remote.sales.length, 1)
  assert.equal(supa.remote.inventory[0].quantity, 18)
})

test('wrapSupabaseClientWithMysqlFallback routes offline failures to MySQL 10-table client with pending sync', async () => {
  assert.equal(isSupabaseUnreachableError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), true)
  assert.equal(isSupabaseUnreachableError({ message: 'TypeError: fetch failed' }), true)
  assert.equal(isSupabaseUnreachableError({ code: '23505', message: 'duplicate key' }), false)

  const pool = createInMemoryMysqlPool({
    products: [{ product_id: 101, store_id: 1, name: 'Coffee', unit_label: 'Pack', conversion_factor: 1, selling_price: 15 }],
  })
  const mysqlClient = createMysql10TableClient({ pool, defaultSyncStatus: 'pending' })
  const brokenSupabase = {
    storage: {},
    auth: {},
    from() {
      const b = {
        select() { return b },
        eq() { return b },
        limit() { return b },
        async maybeSingle() {
          return { data: null, error: { code: 'FETCH_ERROR', message: 'fetch failed' } }
        },
        then(res) {
          return Promise.resolve({ data: null, error: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' } }).then(res)
        },
      }
      return b
    },
  }

  const wrapped = wrapSupabaseClientWithMysqlFallback({ supabaseClient: brokenSupabase, mysqlClient })
  const res = await wrapped.from('products').select('*').eq('store_id', 1)
  assert.equal(res.error, null)
  assert.equal(res.data.length, 1)
  assert.equal(res.data[0].name, 'Coffee')
})

let server, origin, readCache, testPool, testSupa
before(async () => {
  testPool = createInMemoryMysqlPool({
    users: [{ user_id: 7, store_id: 1, role: 'owner', status: 'active' }],
    store: [{ store_id: 1, store_name: 'Tindahan ni Maria' }],
    products: [{ product_id: 101, store_id: 1, name: 'Noodles', unit_label: 'Pack', conversion_factor: 1, purchase_cost: 8, selling_price: 12 }],
    inventory: [{ inventory_id: 10, product_id: 101, store_id: 1, quantity: 10, reorder_level: 2 }],
  })
  testSupa = createFakeSupabaseClient()
  readCache = createTtlCache({ defaultTtlMs: 60_000 })
  readCache.set('store:1:products', [{ product_id: 101 }])

  const writeQueue = createResourceWriteQueue()
  const authStack = {
    requireSupabaseAuth(req, _res, next) {
      req.supabaseAuth = { userId: '7', role: 'owner', accessToken: 'tok' }
      next()
    },
    requireStorePermission(_store, _perm) {
      return (req, _res, next) => {
        req.storeAuthorization = { storeId: '1', userId: '7', role: 'owner' }
        next()
      }
    },
  }

  const app = express()
  app.use(express.json())
  app.use('/api', createSyncRouter({
    authStack,
    clientFactory: () => createMysql10TableClient({ pool: testPool, defaultSyncStatus: 'pending' }),
    mysqlPool: testPool,
    supabaseSyncClientFactory: () => testSupa,
    readCache,
    writeQueue,
  }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
})

test('POST /stores/:storeId/sync/flush flushes MySQL pending sync rows and invalidates readCache', async () => {
  const saleRes = await fetch(`${origin}/api/stores/1/sync/complete_sale`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_store: '1',
      device: '1',
      operation: '1001',
      payload: {
        payment_method: 'cash',
        tendered: 30,
        receipt_number: 'R-ROUTE-1',
        items: [{ productId: 101, quantity: 2 }],
      },
    }),
  })
  assert.equal(saleRes.status, 200)
  assert.equal(testPool.db.sync[0].status, 'pending')
  assert.equal(readCache.get('store:1:products'), undefined)

  readCache.set('store:1:reports', { stale: true })

  const flushRes = await fetch(`${origin}/api/stores/1/sync/flush`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(flushRes.status, 200)
  const body = await flushRes.json()
  assert.equal(body.data.synced, 1)
  assert.equal(testPool.db.sync[0].status, 'synced')
  assert.equal(testSupa.remote.sales.length, 1)
  assert.equal(readCache.get('store:1:reports'), undefined)
})
