import {
  TABLE_COLUMNS,
  TABLE_PK,
  dbId,
  flushPendingMysqlSyncToSupabase,
  isMysqlUnavailableError,
  isSupabaseUnreachableError,
  toMysqlDate,
  upsertMysqlRows,
} from '../mysql10TableService.js'
import { TEN_TABLES } from '../supabase10TableService.js'

export const FK_SYNC_ORDER = Object.freeze([
  'users',
  'store',
  'products',
  'pos',
  'inventory',
  'sales',
  'utang',
  'gcash',
  'eload',
  'sync',
])

const NUMERIC_COLS = new Set([
  'conversion_factor', 'purchase_cost', 'selling_price', 'quantity',
  'reorder_level', 'base_quantity', 'unit_price', 'base_unit_cost_snapshot',
  'line_total', 'subtotal', 'discount_amount', 'total_amount',
  'amount_tendered', 'change_amount', 'credit_limit', 'principal_amount',
  'paid_amount', 'payment_amount', 'service_fee', 'load_amount', 'cost',
])

const ID_COLS = new Set([
  'user_id', 'store_id', 'product_id', 'pos_id', 'inventory_id',
  'sale_id', 'utang_id', 'gcash_id', 'eload_id', 'sync_id',
])

export function coerceSupabaseColumnValue(table, col, val) {
  if (val === undefined || val === null) {
    if (table === 'products' && col === 'is_default') return true
    return null
  }
  if (col.endsWith('_at')) {
    const d = val instanceof Date ? val : new Date(val)
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
  }
  if (col === 'expiration_date' || col === 'due_date') {
    return toMysqlDate(val)
  }
  if (table === 'products' && col === 'barcode') {
    const clean = String(val).trim()
    return clean ? clean : null
  }
  if (table === 'products' && col === 'is_default') {
    return Boolean(val)
  }
  if (ID_COLS.has(col)) {
    return dbId(val)
  }
  if (col === 'mobile_number' || col === 'contact_number') {
    const digits = String(val).replace(/\D/g, '')
    if (!digits) return null
    const num = Number(digits)
    return Number.isSafeInteger(num) ? num : val
  }
  if (NUMERIC_COLS.has(col)) {
    const num = Number(val)
    return Number.isFinite(num) ? num : null
  }
  return val
}

export function buildSupabaseUpsertRow(table, rawRow, { overrideStoreId } = {}) {
  const cols = TABLE_COLUMNS[table]
  if (!cols || !rawRow || typeof rawRow !== 'object') return null
  const out = {}
  for (const col of cols) {
    if (!(col in rawRow) || rawRow[col] === undefined) continue
    if (table === 'users' && col === 'store_id' && overrideStoreId !== undefined) {
      out.store_id = overrideStoreId
    } else {
      out[col] = coerceSupabaseColumnValue(table, col, rawRow[col])
    }
  }
  return out
}

function withTimeout(promise, ms, fallbackValue) {
  let timer = null
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallbackValue), ms)
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

async function fetchAllSupabaseRows(supabaseClient, table, { filterCol = null, filterVal = null, inCol = null, inVals = null, pageSize = 500 } = {}) {
  if (inCol && Array.isArray(inVals) && inVals.length === 0) return []
  const rows = []
  let from = 0
  for (let page = 0; page < 40; page += 1) {
    let q = supabaseClient.from(table).select('*')
    if (filterCol && filterVal !== null && filterVal !== undefined) {
      q = q.eq(filterCol, filterVal)
    } else if (inCol && Array.isArray(inVals) && inVals.length > 0) {
      q = q.in(inCol, inVals)
    }
    const pk = TABLE_PK[table]
    const res = await q.order(pk, { ascending: true }).range(from, from + pageSize - 1)
    if (res?.error) {
      throw Object.assign(new Error(res.error.message || `Supabase select failed for ${table}`), {
        code: res.error.code || 'SUPABASE_SELECT_FAILED',
      })
    }
    const batch = Array.isArray(res?.data) ? res.data : []
    rows.push(...batch)
    if (batch.length < pageSize) break
    from += pageSize
  }
  return rows
}

/**
 * Bidirectional Supabase (PostgreSQL) <-> Local MySQL 10-table synchronizer.
 * Strict zero-DDL design: adapts strictly to existing schema columns and FK dependencies.
 */
export function createDualDbSyncService({
  supabaseClientFactory = null,
  mysqlPool = null,
  writeQueue = null,
  readCache = null,
  autoSyncEnabled = process.env.MYSQL_AUTO_SYNC !== 'false',
  minProbeCooldownMs = 15_000,
  clock = () => new Date(),
} = {}) {
  let inFlight = null
  let lastMysqlProbeAt = 0
  let lastMysqlAvailable = false
  let lastSyncedAt = null
  let lastError = null
  let lastReason = null
  let lastSummary = null

  async function probeMysql({ force = false, timeoutMs = 1200 } = {}) {
    if (!mysqlPool || typeof mysqlPool.query !== 'function') {
      lastMysqlAvailable = false
      return { available: false, reason: 'mysql_not_configured' }
    }
    const nowMs = clock().getTime()
    if (!force && !lastMysqlAvailable && (nowMs - lastMysqlProbeAt) < minProbeCooldownMs) {
      return { available: false, reason: 'mysql_cooldown' }
    }
    lastMysqlProbeAt = nowMs
    try {
      const probed = await withTimeout(
        mysqlPool.query('SELECT 1 AS ok').then(() => true),
        timeoutMs,
        'timeout',
      )
      if (probed !== true) {
        lastMysqlAvailable = false
        return { available: false, reason: 'mysql_timeout' }
      }
      lastMysqlAvailable = true
      return { available: true }
    } catch (error) {
      lastMysqlAvailable = false
      return {
        available: false,
        reason: isMysqlUnavailableError(error) ? 'mysql_unreachable' : (error?.code || 'mysql_error'),
      }
    }
  }

  async function probeSupabase() {
    if (typeof supabaseClientFactory !== 'function') {
      return { available: false, client: null, reason: 'supabase_not_configured' }
    }
    try {
      const client = await supabaseClientFactory()
      if (!client || typeof client.from !== 'function') {
        return { available: false, client: null, reason: 'supabase_client_invalid' }
      }
      const res = await withTimeout(
        client.from('store').select('store_id').limit(1),
        3000,
        { error: { code: 'ETIMEDOUT', message: 'Supabase probe timed out' } },
      )
      if (res?.error && isSupabaseUnreachableError(res.error)) {
        return { available: false, client: null, reason: 'supabase_unreachable' }
      }
      return { available: true, client }
    } catch {
      return { available: false, client: null, reason: 'supabase_unreachable' }
    }
  }

  async function syncSupabaseToMysql({ supabaseClient, storeId = null } = {}) {
    const sid = storeId != null ? dbId(storeId) : null
    const counts = {}
    const errors = []

    const storeRows = await fetchAllSupabaseRows(
      supabaseClient,
      'store',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const userRowsByStore = await fetchAllSupabaseRows(
      supabaseClient,
      'users',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const ownerIds = [...new Set(storeRows.map((s) => s.user_id).filter((id) => id != null))]
    const existingIds = new Set(userRowsByStore.map((u) => String(u.user_id)))
    const missingOwnerIds = ownerIds.filter((id) => !existingIds.has(String(id)))
    const extraOwnerRows = missingOwnerIds.length > 0
      ? await fetchAllSupabaseRows(supabaseClient, 'users', { inCol: 'user_id', inVals: missingOwnerIds })
      : []
    const userRows = [...userRowsByStore, ...extraOwnerRows]

    // Circular FK-safe order:
    // 1. Upsert users with store_id: null (prevents FK error on brand-new local stores)
    const u1 = await upsertMysqlRows(mysqlPool, 'users', userRows, { preserveStoreId: false })
    errors.push(...u1.errors)
    // 2. Upsert stores
    const st = await upsertMysqlRows(mysqlPool, 'store', storeRows)
    counts.store = st.upserted
    errors.push(...st.errors)
    // 3. Upsert users with store_id preserved
    const u2 = await upsertMysqlRows(mysqlPool, 'users', userRows, { preserveStoreId: true })
    counts.users = Math.max(u1.upserted, u2.upserted)
    errors.push(...u2.errors)

    // 4-6. products -> pos -> inventory
    const productRows = await fetchAllSupabaseRows(
      supabaseClient,
      'products',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const pr = await upsertMysqlRows(mysqlPool, 'products', productRows)
    counts.products = pr.upserted
    errors.push(...pr.errors)

    const posRows = await fetchAllSupabaseRows(
      supabaseClient,
      'pos',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const po = await upsertMysqlRows(mysqlPool, 'pos', posRows)
    counts.pos = po.upserted
    errors.push(...po.errors)

    const invRows = await fetchAllSupabaseRows(
      supabaseClient,
      'inventory',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const iv = await upsertMysqlRows(mysqlPool, 'inventory', invRows)
    counts.inventory = iv.upserted
    errors.push(...iv.errors)

    // 7-8. sales -> utang
    const posIds = posRows.map((p) => p.pos_id).filter((id) => id != null)
    const saleRows = sid != null
      ? await fetchAllSupabaseRows(supabaseClient, 'sales', { inCol: 'pos_id', inVals: posIds })
      : await fetchAllSupabaseRows(supabaseClient, 'sales')
    const sa = await upsertMysqlRows(mysqlPool, 'sales', saleRows)
    counts.sales = sa.upserted
    errors.push(...sa.errors)

    const saleIds = saleRows.map((s) => s.sale_id).filter((id) => id != null)
    const utangRows = sid != null
      ? await fetchAllSupabaseRows(supabaseClient, 'utang', { inCol: 'sale_id', inVals: saleIds })
      : await fetchAllSupabaseRows(supabaseClient, 'utang')
    const ut = await upsertMysqlRows(mysqlPool, 'utang', utangRows)
    counts.utang = ut.upserted
    errors.push(...ut.errors)

    // 9-10. gcash -> eload
    const gcashRows = await fetchAllSupabaseRows(supabaseClient, 'gcash')
    const gc = await upsertMysqlRows(mysqlPool, 'gcash', gcashRows)
    counts.gcash = gc.upserted
    errors.push(...gc.errors)

    const eloadRows = await fetchAllSupabaseRows(supabaseClient, 'eload')
    const el = await upsertMysqlRows(mysqlPool, 'eload', eloadRows)
    counts.eload = el.upserted
    errors.push(...el.errors)

    // 11. sync
    const syncRows = await fetchAllSupabaseRows(
      supabaseClient,
      'sync',
      sid != null ? { filterCol: 'store_id', filterVal: sid } : {},
    )
    const sy = await upsertMysqlRows(mysqlPool, 'sync', syncRows)
    counts.sync = sy.upserted
    errors.push(...sy.errors)

    return { counts, errors }
  }

  async function syncMissingMysqlRowsToSupabase({ supabaseClient, storeId = null } = {}) {
    const sid = storeId != null ? dbId(storeId) : null
    const counts = {}
    const errors = []

    const upsertTableToSupabase = async (table, mysqlRows, { overrideStoreId } = {}) => {
      if (!mysqlRows?.length) return 0
      const pkCol = TABLE_PK[table]
      const remoteRows = await fetchAllSupabaseRows(supabaseClient, table).catch(() => [])
      const remoteByPk = new Map(remoteRows.map((r) => [String(r[pkCol]), r]))
      let pushed = 0

      for (const localRow of mysqlRows) {
        const pk = localRow[pkCol]
        if (pk == null) continue
        const remote = remoteByPk.get(String(pk))

        if (!remote) {
          if (table === 'gcash' && localRow.reference_number && remoteRows.some((r) => String(r.reference_number || '') === String(localRow.reference_number))) {
            continue
          }
          if (table === 'eload' && localRow.reference_number && remoteRows.some((r) => String(r.reference_number || '') === String(localRow.reference_number))) {
            continue
          }
          if (table === 'sales' && localRow.receipt_number && remoteRows.some((r) => String(r.receipt_number || '') === String(localRow.receipt_number) && String(r.product_name_snapshot || '') === String(localRow.product_name_snapshot || ''))) {
            continue
          }
        }

        if (remote) {
          // Only overwrite an existing PK if timestamps are missing or local row is strictly newer,
          // and for `users` only if username matches to avoid colliding offline auto-increments.
          if (table === 'users' && remote.username && localRow.username && remote.username !== localRow.username) {
            continue
          }
          const localUpdated = Date.parse(localRow.updated_at || localRow.paid_at || localRow.created_at || 0)
          const remoteUpdated = Date.parse(remote.updated_at || remote.paid_at || remote.created_at || 0)
          if (Number.isFinite(remoteUpdated) && Number.isFinite(localUpdated) && localUpdated <= remoteUpdated) {
            continue
          }
        }

        const payload = buildSupabaseUpsertRow(table, localRow, { overrideStoreId })
        if (!payload) continue

        let res
        if (typeof supabaseClient.from(table).upsert === 'function') {
          res = await supabaseClient.from(table).upsert(payload, { onConflict: pkCol })
        } else if (remote) {
          res = await supabaseClient.from(table).update(payload).eq(pkCol, dbId(pk))
        } else {
          res = await supabaseClient.from(table).insert(payload)
        }

        if (res?.error) {
          if (res.error.code === '23505') continue
          errors.push({ table, pk, code: res.error.code || 'SUPABASE_PUSH_FAILED', message: res.error.message })
        } else {
          pushed += 1
        }
      }
      return pushed
    }

    const queryMysql = async (sql, params = []) => {
      const [rows] = await mysqlPool.query(sql, params)
      return Array.isArray(rows) ? rows : []
    }

    const users = sid != null
      ? await queryMysql('SELECT * FROM `users` WHERE `store_id` = ? OR `user_id` IN (SELECT `user_id` FROM `store` WHERE `store_id` = ? AND `user_id` IS NOT NULL)', [sid, sid])
      : await queryMysql('SELECT * FROM `users`')
    const stores = sid != null
      ? await queryMysql('SELECT * FROM `store` WHERE `store_id` = ?', [sid])
      : await queryMysql('SELECT * FROM `store`')

    // Circular FK safe pass 1 -> store -> pass 2
    const u1 = await upsertTableToSupabase('users', users, { overrideStoreId: null })
    counts.store = await upsertTableToSupabase('store', stores)
    const u2 = await upsertTableToSupabase('users', users)
    counts.users = Math.max(u1, u2)

    const products = sid != null
      ? await queryMysql('SELECT * FROM `products` WHERE `store_id` = ?', [sid])
      : await queryMysql('SELECT * FROM `products`')
    counts.products = await upsertTableToSupabase('products', products)

    const posRows = sid != null
      ? await queryMysql('SELECT * FROM `pos` WHERE `store_id` = ?', [sid])
      : await queryMysql('SELECT * FROM `pos`')
    counts.pos = await upsertTableToSupabase('pos', posRows)

    const invRows = sid != null
      ? await queryMysql('SELECT * FROM `inventory` WHERE `store_id` = ?', [sid])
      : await queryMysql('SELECT * FROM `inventory`')
    counts.inventory = await upsertTableToSupabase('inventory', invRows)

    const sales = sid != null
      ? await queryMysql('SELECT s.* FROM `sales` s INNER JOIN `pos` p ON p.pos_id = s.pos_id WHERE p.store_id = ?', [sid])
      : await queryMysql('SELECT * FROM `sales`')
    counts.sales = await upsertTableToSupabase('sales', sales)

    const utang = sid != null
      ? await queryMysql('SELECT u.* FROM `utang` u INNER JOIN `sales` s ON s.sale_id = u.sale_id INNER JOIN `pos` p ON p.pos_id = s.pos_id WHERE p.store_id = ?', [sid])
      : await queryMysql('SELECT * FROM `utang`')
    counts.utang = await upsertTableToSupabase('utang', utang)

    const gcash = await queryMysql('SELECT * FROM `gcash`')
    counts.gcash = await upsertTableToSupabase('gcash', gcash)

    const eload = await queryMysql('SELECT * FROM `eload`')
    counts.eload = await upsertTableToSupabase('eload', eload)

    return { counts, errors }
  }

  async function syncNow({ storeId = null, retryFailed = false, reason = 'manual' } = {}) {
    if (!autoSyncEnabled) {
      return { ok: false, skipped: 'auto_sync_disabled', mysqlAvailable: false, supabaseAvailable: false }
    }
    if (inFlight) return inFlight

    const run = async () => {
      const mysqlProbe = await probeMysql({ force: reason === 'manual' || reason === 'startup' })
      if (!mysqlProbe.available) {
        return {
          ok: false,
          skipped: mysqlProbe.reason,
          mysqlAvailable: false,
          supabaseAvailable: null,
          lastSyncedAt,
        }
      }

      const supaProbe = await probeSupabase()
      if (!supaProbe.available || !supaProbe.client) {
        return {
          ok: false,
          skipped: supaProbe.reason,
          mysqlAvailable: true,
          supabaseAvailable: false,
          lastSyncedAt,
        }
      }

      const executeSync = async () => {
        const flushed = await flushPendingMysqlSyncToSupabase({
          pool: mysqlPool,
          supabaseClient: supaProbe.client,
          storeId,
          retryFailed,
          now: clock(),
        })
        const pushed = await syncMissingMysqlRowsToSupabase({
          supabaseClient: supaProbe.client,
          storeId,
        })
        const pulled = await syncSupabaseToMysql({
          supabaseClient: supaProbe.client,
          storeId,
        })
        return { flushed, pushed, pulled }
      }

      const result = writeQueue
        ? await writeQueue.enqueue(`dual-sync:${storeId ?? 'all'}`, executeSync)
        : await executeSync()

      const nowIso = clock().toISOString()
      const allErrors = [
        ...(result.pushed?.errors || []),
        ...(result.pulled?.errors || []),
      ]
      lastSyncedAt = nowIso
      lastReason = reason
      lastError = allErrors.length > 0 ? allErrors[0].message : null
      lastSummary = {
        flushed: result.flushed,
        pushed: result.pushed?.counts || {},
        pulled: result.pulled?.counts || {},
        errors: allErrors,
      }

      if (readCache && (result.flushed?.synced > 0 || Object.values(lastSummary.pulled).some((n) => n > 0))) {
        if (storeId != null) readCache.invalidatePrefix?.(`store:${storeId}:`)
        else readCache.clear?.()
      }

      return {
        ok: allErrors.length === 0,
        mysqlAvailable: true,
        supabaseAvailable: true,
        lastSyncedAt,
        reason,
        ...lastSummary,
      }
    }

    inFlight = run()
      .catch((error) => {
        lastError = error?.message || 'Bidirectional sync failed.'
        return {
          ok: false,
          mysqlAvailable: lastMysqlAvailable,
          supabaseAvailable: null,
          error: lastError,
          lastSyncedAt,
        }
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  async function mirrorStoreActivity({ storeId = null, entityType = 'all', timeoutMs = 1800 } = {}) {
    if (!autoSyncEnabled || !mysqlPool) {
      return { skipped: 'mysql_unavailable' }
    }
    const probe = await probeMysql({ force: false, timeoutMs: 500 })
    if (!probe.available) {
      return { skipped: probe.reason }
    }
    return withTimeout(
      syncNow({ storeId, reason: `live:${entityType}` }),
      timeoutMs,
      { skipped: 'mirror_timeout' },
    )
  }

  async function mirrorDeleteToMysql({ table, keyCol, keyVal, storeId = null } = {}) {
    if (!mysqlPool || !TEN_TABLES.includes(table) || keyVal == null) return false
    const probe = await probeMysql({ force: false, timeoutMs: 400 })
    if (!probe.available) return false
    try {
      if (table === 'products') {
        await mysqlPool.query('DELETE FROM `inventory` WHERE `product_id` = ? AND `store_id` = ?', [dbId(keyVal), dbId(storeId)])
      }
      if (storeId != null && ['products', 'users'].includes(table)) {
        await mysqlPool.query(`DELETE FROM \`${table}\` WHERE \`${keyCol}\` = ? AND \`store_id\` = ?`, [dbId(keyVal), dbId(storeId)])
      } else {
        await mysqlPool.query(`DELETE FROM \`${table}\` WHERE \`${keyCol}\` = ?`, [dbId(keyVal)])
      }
      return true
    } catch {
      return false
    }
  }

  async function getStatus() {
    const [mysqlProbe, supaProbe] = await Promise.all([
      probeMysql({ force: true }),
      probeSupabase(),
    ])
    let pendingMysqlSyncCount = 0
    const mysqlCounts = {}
    const supabaseCounts = {}

    if (mysqlProbe.available) {
      try {
        const [[pendingRow]] = await mysqlPool.query("SELECT COUNT(*) AS c FROM `sync` WHERE `status` IN ('pending', 'failed')")
        pendingMysqlSyncCount = Number(pendingRow?.c || 0)
        for (const table of TEN_TABLES) {
          const [[row]] = await mysqlPool.query(`SELECT COUNT(*) AS c FROM \`${table}\``)
          mysqlCounts[table] = Number(row?.c || 0)
        }
      } catch {
        /* ignore diagnostic count errors */
      }
    }

    if (supaProbe.available && supaProbe.client) {
      for (const table of TEN_TABLES) {
        try {
          const res = await supaProbe.client.from(table).select('*', { count: 'exact', head: true })
          supabaseCounts[table] = typeof res?.count === 'number' ? res.count : null
        } catch {
          supabaseCounts[table] = null
        }
      }
    }

    return {
      autoSyncEnabled,
      mysqlAvailable: mysqlProbe.available,
      mysqlReason: mysqlProbe.reason || null,
      supabaseAvailable: supaProbe.available,
      supabaseReason: supaProbe.reason || null,
      lastSyncedAt,
      lastReason,
      lastError,
      lastSummary,
      pendingMysqlSyncCount,
      tableCounts: {
        mysql: mysqlCounts,
        supabase: supabaseCounts,
      },
    }
  }

  function createRunner() {
    let stopped = false
    return {
      async tick() {
        if (stopped || !autoSyncEnabled) return null
        return syncNow({ reason: 'interval' })
      },
      async stop() {
        stopped = true
        await inFlight
      },
    }
  }

  return Object.freeze({
    isMysqlReachable: probeMysql,
    isSupabaseReachable: probeSupabase,
    syncSupabaseToMysql,
    syncMysqlToSupabase: syncMissingMysqlRowsToSupabase,
    syncNow,
    mirrorStoreActivity,
    mirrorDeleteToMysql,
    getStatus,
    createRunner,
  })
}
