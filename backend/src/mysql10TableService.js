import { randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'
import { toDbPhMobile } from './utils/phMobile.js'
import {
  BUSINESS_TIMEZONE,
  SECURITY_QUESTIONS,
  dbId,
  ensurePosRecord,
  hashPasswordScrypt,
  hashPinHex,
  hashSecurityAnswer,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  normalizeProductUnit,
  resolveManilaDateBounds,
  sanitizeEloadRow,
  sanitizeGcashRow,
  sanitizeProductRow,
  sanitizeSaleRow,
  sanitizeStoreRow,
  sanitizeUserRow,
  sanitizeUtangRow,
  TEN_TABLES,
  validateAndConvertMobile,
  verifyPasswordScrypt,
  verifyPinHex,
  verifySecurityAnswer,
} from './supabase10TableService.js'

export {
  BUSINESS_TIMEZONE,
  SECURITY_QUESTIONS,
  dbId,
  hashPasswordScrypt,
  hashPinHex,
  hashSecurityAnswer,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  normalizeProductUnit,
  resolveManilaDateBounds,
  sanitizeEloadRow,
  sanitizeGcashRow,
  sanitizeProductRow,
  sanitizeSaleRow,
  sanitizeStoreRow,
  sanitizeUserRow,
  sanitizeUtangRow,
  TEN_TABLES,
  validateAndConvertMobile,
  verifyPasswordScrypt,
  verifyPinHex,
  verifySecurityAnswer,
}

const VALID_TABLES = new Set(TEN_TABLES)
const SAFE_COL_RX = /^[a-z_][a-z0-9_]*$/i

export const TABLE_PK = Object.freeze({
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
})

export const TABLE_COLUMNS = Object.freeze({
  users: [
    'user_id', 'store_id', 'username', 'mobile_number',
    'first_name', 'last_name', 'profile_picture', 'role', 'status',
    'pin_hash_hex', 'password_hash', 'security_question', 'security_answer_hash',
    'created_at', 'updated_at',
  ],
  store: [
    'store_id', 'user_id', 'store_name', 'owner_name', 'business_type',
    'address', 'contact_number', 'receipt_message', 'gcash_account_name',
    'gcash_qr_path', 'timezone', 'currency', 'created_at', 'updated_at',
  ],
  products: [
    'product_id', 'store_id', 'category', 'sku', 'name', 'description',
    'unit_code', 'unit_label', 'conversion_factor', 'purchase_cost',
    'selling_price', 'barcode', 'is_default', 'image_path', 'supplier',
    'expiration_date', 'created_at', 'updated_at',
  ],
  pos: ['pos_id', 'store_id', 'user_id', 'product_id'],
  inventory: ['inventory_id', 'product_id', 'store_id', 'quantity', 'reorder_level', 'updated_at'],
  sales: [
    'sale_id', 'pos_id', 'receipt_number', 'product_name_snapshot',
    'unit_label_snapshot', 'quantity', 'conversion_factor', 'base_quantity',
    'unit_price', 'base_unit_cost_snapshot', 'line_total', 'subtotal',
    'discount_type', 'discount_amount', 'total_amount', 'amount_tendered',
    'change_amount', 'payment_method', 'gcash_reference', 'status', 'created_at',
  ],
  utang: [
    'utang_id', 'sale_id', 'customer_name', 'contact_number', 'address',
    'credit_limit', 'principal_amount', 'paid_amount', 'payment_amount',
    'payment_method', 'reference_number', 'paid_at', 'status', 'due_date',
    'notes', 'created_at', 'updated_at',
  ],
  gcash: [
    'gcash_id', 'option', 'customer_name', 'mobile_number',
    'principal_amount', 'service_fee', 'reference_number', 'occurred_at', 'created_at',
  ],
  eload: [
    'eload_id', 'network', 'mobile_number', 'promo_name', 'load_amount',
    'cost', 'service_fee', 'reference_number', 'created_at',
  ],
  sync: ['sync_id', 'store_id', 'pos_id', 'entity_type', 'status', 'created_at', 'synced_at'],
})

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

function quoteIdent(col) {
  const clean = String(col || '').trim()
  if (!SAFE_COL_RX.test(clean)) {
    throw Object.assign(new Error(`Unsupported identifier: ${clean}`), { code: 'INVALID_IDENTIFIER' })
  }
  return `\`${clean}\``
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100
}

function roundQty(value) {
  return Math.round(Number(value || 0) * 1000) / 1000
}

export function toMysqlDateTime(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return toMysqlDateTime(new Date())
  const yyyy = date.getUTCFullYear()
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mi = String(date.getUTCMinutes()).padStart(2, '0')
  const ss = String(date.getUTCSeconds()).padStart(2, '0')
  const ms = String(date.getUTCMilliseconds()).padStart(3, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}.${ms}`
}

export function toMysqlDate(value) {
  if (!value) return null
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim()
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString().slice(0, 10)
}

export function sanitizeSyncRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    ...row,
    id: row.sync_id != null ? String(row.sync_id) : row.id,
    sync_id: row.sync_id,
    store_id: row.store_id,
    pos_id: row.pos_id,
  }
}

export function isSupabaseUnreachableError(error) {
  if (!error) return false
  const code = String(error.code || '')
  const msg = String(error.message || '')
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'FETCH_ERROR'].includes(code)) {
    return true
  }
  return /fetch failed|networkerror|network request failed|timed out|enotfound|econnrefused|service unavailable|bad gateway|gateway timeout/i.test(msg)
}

export function isMysqlUnavailableError(error) {
  if (!error) return false
  const code = String(error.code || '')
  const msg = String(error.message || '')
  if ([
    'ECONNREFUSED',
    'ENOTFOUND',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ECONNRESET',
    'PROTOCOL_CONNECTION_LOST',
    'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
    'ER_ACCESS_DENIED_ERROR',
    'ER_BAD_DB_ERROR',
    'POOL_CLOSED',
  ].includes(code)) {
    return true
  }
  return /connect econnrefused|cannot enqueue.*after fatal error|pool is closed|unknown database|access denied for user/i.test(msg)
}

export function coerceMysqlColumnValue(table, col, val) {
  if (val === undefined) return null
  if (val === null) {
    if (table === 'products' && col === 'is_default') return 1
    return null
  }
  if (col.endsWith('_at')) {
    return toMysqlDateTime(val)
  }
  if (col === 'expiration_date' || col === 'due_date') {
    return toMysqlDate(val)
  }
  if (table === 'products' && col === 'barcode') {
    const clean = String(val).trim()
    return clean ? clean : null
  }
  if (table === 'products' && col === 'is_default') {
    return val ? 1 : 0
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

/**
 * Idempotently upserts rows from Supabase (or secondary sync) into local MySQL
 * preserving exact primary keys and backticking reserved identifiers (`option`).
 * Never executes DDL.
 */
export async function upsertMysqlRows(poolOrConn, table, rows, { preserveStoreId = true } = {}) {
  if (!VALID_TABLES.has(table)) {
    throw Object.assign(new Error(`Unsupported table: ${table}`), { code: 'INVALID_TABLE' })
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { upserted: 0, errors: [] }
  }
  const allowedCols = TABLE_COLUMNS[table]
  const pkCol = TABLE_PK[table]
  let upserted = 0
  const errors = []

  for (const rawRow of rows) {
    if (!rawRow || typeof rawRow !== 'object') continue
    const cols = allowedCols.filter((c) => c in rawRow && rawRow[c] !== undefined)
    if (!cols.includes(pkCol)) continue

    const effectiveCols = (table === 'users' && !preserveStoreId && !cols.includes('store_id'))
      ? [...cols, 'store_id']
      : cols

    const buildParams = (overrideMobileZero = false) =>
      effectiveCols.map((c) => {
        if (table === 'users' && !preserveStoreId && c === 'store_id') return null
        if (table === 'users' && c === 'mobile_number' && overrideMobileZero) return 0
        return coerceMysqlColumnValue(table, c, rawRow[c])
      })

    const updateCols = effectiveCols.filter((c) => (
      c !== pkCol
      && !(table === 'users' && !preserveStoreId && c === 'store_id')
    ))
    const colList = effectiveCols.map(quoteIdent).join(', ')
    const placeholders = effectiveCols.map(() => '?').join(', ')
    const updateClause = updateCols.length > 0
      ? updateCols.map((c) => `${quoteIdent(c)} = VALUES(${quoteIdent(c)})`).join(', ')
      : `${quoteIdent(pkCol)} = VALUES(${quoteIdent(pkCol)})`
    const sql = `INSERT INTO \`${table}\` (${colList}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateClause}`

    try {
      await poolOrConn.query(sql, buildParams(false))
      upserted += 1
    } catch (err) {
      if (table === 'users' && (err?.code === 'ER_BAD_NULL_ERROR' || /mobile_number.*cannot be null/i.test(String(err?.message || '')))) {
        try {
          await poolOrConn.query(sql, buildParams(true))
          upserted += 1
          continue
        } catch (retryErr) {
          if (retryErr?.code === 'ER_DUP_ENTRY') continue
          errors.push({ table, pk: rawRow[pkCol], code: retryErr?.code || 'MYSQL_UPSERT_FAILED', message: retryErr?.message })
          continue
        }
      }
      if (err?.code === 'ER_DUP_ENTRY') {
        // Unique constraint on secondary index (e.g. reference_number or barcode) already synced cleanly
        continue
      }
      errors.push({ table, pk: rawRow[pkCol], code: err?.code || 'MYSQL_UPSERT_FAILED', message: err?.message })
    }
  }

  return { upserted, errors }
}

export function createMysqlDatabasePool(databaseConfig, { createPoolImpl = mysql.createPool } = {}) {
  if (!databaseConfig?.host || !databaseConfig?.user || !databaseConfig?.database) {
    throw new TypeError('MySQL host, user, and database name are required.')
  }
  return createPoolImpl({
    host: databaseConfig.host,
    port: Number(databaseConfig.port || 3306),
    user: databaseConfig.user,
    password: databaseConfig.password ?? '',
    database: databaseConfig.database,
    waitForConnections: true,
    connectionLimit: Number(databaseConfig.connectionLimit || 10),
    queueLimit: 0,
    multipleStatements: false,
    charset: databaseConfig.charset || 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: false,
  })
}

export async function verifyMysql10TableSchema(poolOrConn) {
  const [rows] = await poolOrConn.query('SHOW TABLES')
  const found = new Set(
    (Array.isArray(rows) ? rows : []).map((row) => String(Object.values(row)[0] || '').toLowerCase()),
  )
  const missing = TEN_TABLES.filter((table) => !found.has(table))
  if (missing.length > 0) {
    throw new Error(`Missing MySQL 10-table schema table(s): ${missing.join(', ')}`)
  }
  return { ok: true, tables: [...TEN_TABLES] }
}

/**
 * Runs work inside an atomic SQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK`).
 */
export async function runInMysqlTransaction(poolOrConn, fn) {
  if (typeof poolOrConn?.getConnection === 'function') {
    const conn = await poolOrConn.getConnection()
    try {
      await conn.beginTransaction()
      const result = await fn(conn)
      await conn.commit()
      return result
    } catch (error) {
      await conn.rollback().catch(() => {})
      throw error
    } finally {
      conn.release()
    }
  }
  // Already a single connection / mock connection
  let started = false
  if (typeof poolOrConn?.beginTransaction === 'function') {
    await poolOrConn.beginTransaction()
    started = true
  }
  try {
    const result = await fn(poolOrConn)
    if (started && typeof poolOrConn?.commit === 'function') await poolOrConn.commit()
    return result
  } catch (error) {
    if (started && typeof poolOrConn?.rollback === 'function') await poolOrConn.rollback().catch(() => {})
    throw error
  }
}

export async function ensureMysqlPosRecord(conn, { storeId, userId = null, productId }) {
  const sid = dbId(storeId)
  const uid = userId != null ? dbId(userId) : null
  const pid = dbId(productId)

  const [existing] = uid !== null
    ? await conn.query(
      'SELECT pos_id, store_id, user_id, product_id FROM `pos` WHERE `store_id` = ? AND `product_id` = ? AND `user_id` = ? LIMIT 1',
      [sid, pid, uid],
    )
    : await conn.query(
      'SELECT pos_id, store_id, user_id, product_id FROM `pos` WHERE `store_id` = ? AND `product_id` = ? AND `user_id` IS NULL LIMIT 1',
      [sid, pid],
    )

  if (Array.isArray(existing) && existing[0]?.pos_id != null) {
    return existing[0]
  }

  const [result] = await conn.query(
    'INSERT INTO `pos` (`store_id`, `user_id`, `product_id`) VALUES (?, ?, ?)',
    [sid, uid, pid],
  )
  return {
    pos_id: result.insertId,
    store_id: sid,
    user_id: uid,
    product_id: pid,
  }
}

export async function executeMysqlPosCheckout(poolOrConn, {
  storeId,
  userId = null,
  role = 'cashier',
  items = [],
  paymentMethod = 'cash',
  discountType = 'fixed',
  discountAmount = 0,
  amountTendered = null,
  gcashReference = null,
  receiptNumber = null,
  utangCustomer = null,
  syncStatus = 'pending',
  allowNegativeStockOnSync = false,
  now = new Date(),
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw Object.assign(new Error('At least one sale item is required.'), { code: 'INVALID_PAYLOAD' })
  }
  const cleanMethod = String(paymentMethod || 'cash').toLowerCase()
  if (!['cash', 'gcash', 'credit'].includes(cleanMethod)) {
    throw Object.assign(new Error('Unsupported payment method.'), { code: 'INVALID_PAYLOAD' })
  }

  const sid = dbId(storeId)
  const uid = userId != null ? dbId(userId) : null
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowSql = toMysqlDateTime(nowDate)
  const nowIso = nowDate.toISOString()
  const explicitReceipt = receiptNumber != null && String(receiptNumber).trim() ? String(receiptNumber).trim().slice(0, 40) : null
  const finalReceiptNumber = String(
    explicitReceipt || `R-${nowIso.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(-6).toUpperCase()}`,
  ).slice(0, 40)

  const productIds = [...new Set(items.map((item) => dbId(item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id)).filter((v) => v != null))]
  if (productIds.length === 0) {
    throw Object.assign(new Error('Valid product IDs are required.'), { code: 'INVALID_PAYLOAD' })
  }

  return runInMysqlTransaction(poolOrConn, async (conn) => {
    if (explicitReceipt) {
      const [existingSales] = await conn.query(
        'SELECT s.sale_id, s.receipt_number, s.total_amount, s.change_amount FROM `sales` s INNER JOIN `pos` p ON p.pos_id = s.pos_id WHERE p.store_id = ? AND s.receipt_number = ? AND s.status = \'completed\' LIMIT 1',
        [sid, explicitReceipt],
      )
      if (Array.isArray(existingSales) && existingSales[0]?.sale_id != null) {
        const existingSale = existingSales[0]
        const existingTotal = roundMoney(existingSale.total_amount ?? 0)
        return {
          status: 'applied',
          sale_id: existingSale.sale_id,
          receipt_number: existingSale.receipt_number || explicitReceipt,
          total: existingTotal.toFixed(2),
          totalCentavos: Math.round(existingTotal * 100),
          changeCentavos: Math.round(roundMoney(existingSale.change_amount ?? 0) * 100),
          lines: [],
          deduplicated: true,
        }
      }
    }
    const placeholders = productIds.map(() => '?').join(', ')
    const [products] = await conn.query(
      `SELECT product_id, store_id, name, unit_code, unit_label, conversion_factor, purchase_cost, selling_price FROM \`products\` WHERE \`store_id\` = ? AND \`product_id\` IN (${placeholders})`,
      [sid, ...productIds],
    )
    const [inventoryRows] = await conn.query(
      `SELECT inventory_id, product_id, store_id, quantity, reorder_level FROM \`inventory\` WHERE \`store_id\` = ? AND \`product_id\` IN (${placeholders}) FOR UPDATE`,
      [sid, ...productIds],
    )

    const productsById = new Map((products || []).map((p) => [String(p.product_id), p]))
    const inventoryByProductId = new Map((inventoryRows || []).map((inv) => [String(inv.product_id), inv]))

    const pendingDeductions = new Map()
    const preparedLines = []
    let subtotal = 0

    for (const item of items) {
      const pid = dbId(item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id)
      const product = productsById.get(String(pid))
      if (!product) {
        throw Object.assign(new Error(`Product ${pid} was not found in store ${sid}.`), { code: 'PRODUCT_UNAVAILABLE' })
      }
      const qty = roundQty(item.quantity)
      if (!Number.isFinite(qty) || qty <= 0) {
        throw Object.assign(new Error('Item quantity must be greater than zero.'), { code: 'INVALID_PAYLOAD' })
      }
      const factor = Number(item.conversionFactor ?? item.conversion_factor ?? item.expected_factor ?? product.conversion_factor ?? 1)
      if (!Number.isFinite(factor) || factor <= 0) {
        throw Object.assign(new Error('Unit conversion factor must be positive.'), { code: 'INVALID_PAYLOAD' })
      }
      const unitPrice = item.unitPriceCentavos != null
        ? roundMoney(Number(item.unitPriceCentavos) / 100)
        : roundMoney(item.unitPrice ?? item.unit_price ?? item.expected_price ?? product.selling_price)
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw Object.assign(new Error('Invalid unit price.'), { code: 'INVALID_PAYLOAD' })
      }
      const expectedPrice = item.expectedPrice ?? item.expected_price
      if (expectedPrice != null && roundMoney(expectedPrice) !== unitPrice) {
        throw Object.assign(new Error('PRICE_CONFLICT'), { code: 'PRICE_CONFLICT' })
      }

      const baseQuantity = roundQty(qty * factor)
      const prevDeduction = pendingDeductions.get(String(pid)) || 0
      const nextDeduction = roundQty(prevDeduction + baseQuantity)
      const inv = inventoryByProductId.get(String(pid))
      const currentStock = Number(inv?.quantity ?? 0)
      if (!allowNegativeStockOnSync && nextDeduction > currentStock) {
        throw Object.assign(new Error('STOCK_CONFLICT'), { code: 'STOCK_CONFLICT' })
      }
      pendingDeductions.set(String(pid), nextDeduction)

      const lineTotal = roundMoney(qty * unitPrice)
      subtotal = roundMoney(subtotal + lineTotal)
      const baseCost = item.baseUnitCostCentavos != null
        ? roundMoney(Number(item.baseUnitCostCentavos) / 100)
        : item.base_unit_cost != null
          ? roundMoney(item.base_unit_cost)
          : product.purchase_cost != null
            ? roundMoney(product.purchase_cost)
            : null

      preparedLines.push({
        product,
        quantity: qty,
        conversionFactor: factor,
        baseQuantity,
        unitPrice,
        lineTotal,
        baseUnitCostSnapshot: baseCost,
        unitLabelSnapshot: String(
          item.unitLabel
          || item.unit_label
          || normalizeProductUnit(item.unit ?? product.unit_label ?? product.unit_code, 'piece')
          || 'piece',
        ).slice(0, 40),
      })
    }

    const cleanDiscountType = String(discountType || 'fixed').toLowerCase() === 'percent' ? 'percent' : 'fixed'
    const numericDiscount = Number(discountAmount || 0)
    const computedDiscount = cleanDiscountType === 'percent'
      ? roundMoney(subtotal * Math.min(100, Math.max(0, numericDiscount)) / 100)
      : roundMoney(Math.min(subtotal, Math.max(0, numericDiscount)))
    const totalAmount = roundMoney(Math.max(0, subtotal - computedDiscount))
    const tendered = roundMoney(
      amountTendered != null && amountTendered !== ''
        ? amountTendered
        : cleanMethod === 'credit'
          ? 0
          : totalAmount,
    )
    if (cleanMethod === 'cash' && tendered < totalAmount) {
      throw Object.assign(new Error('Amount tendered is insufficient.'), { code: 'INVALID_TENDER' })
    }
    const changeAmount = cleanMethod === 'cash' ? roundMoney(Math.max(0, tendered - totalAmount)) : 0

    const insertedSales = []
    let firstPosId = null

    for (const line of preparedLines) {
      const posRow = await ensureMysqlPosRecord(conn, {
        storeId: sid,
        userId: uid,
        productId: line.product.product_id,
      })
      if (firstPosId === null) firstPosId = posRow.pos_id

      const [saleRes] = await conn.query(
        `INSERT INTO \`sales\` (
          \`pos_id\`, \`receipt_number\`, \`product_name_snapshot\`, \`unit_label_snapshot\`,
          \`quantity\`, \`conversion_factor\`, \`base_quantity\`, \`unit_price\`,
          \`base_unit_cost_snapshot\`, \`line_total\`, \`subtotal\`, \`discount_type\`,
          \`discount_amount\`, \`total_amount\`, \`amount_tendered\`, \`change_amount\`,
          \`payment_method\`, \`gcash_reference\`, \`status\`, \`created_at\`
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
        [
          posRow.pos_id,
          finalReceiptNumber,
          String(line.product.name).slice(0, 160),
          line.unitLabelSnapshot,
          line.quantity,
          line.conversionFactor,
          line.baseQuantity,
          line.unitPrice,
          line.baseUnitCostSnapshot,
          line.lineTotal,
          subtotal,
          cleanDiscountType,
          computedDiscount,
          totalAmount,
          tendered,
          changeAmount,
          cleanMethod,
          cleanMethod === 'gcash' ? (gcashReference || null) : null,
          nowSql,
        ],
      )

      insertedSales.push({
        sale_id: saleRes.insertId,
        pos_id: posRow.pos_id,
        receipt_number: finalReceiptNumber,
        product_name_snapshot: String(line.product.name).slice(0, 160),
        unit_label_snapshot: line.unitLabelSnapshot,
        quantity: line.quantity,
        conversion_factor: line.conversionFactor,
        base_quantity: line.baseQuantity,
        unit_price: line.unitPrice,
        base_unit_cost_snapshot: line.baseUnitCostSnapshot,
        line_total: line.lineTotal,
        subtotal,
        discount_type: cleanDiscountType,
        discount_amount: computedDiscount,
        total_amount: totalAmount,
        amount_tendered: tendered,
        change_amount: changeAmount,
        payment_method: cleanMethod,
        gcash_reference: cleanMethod === 'gcash' ? (gcashReference || null) : null,
        status: 'completed',
        created_at: nowIso,
      })
    }

    for (const [pidKey, deduction] of pendingDeductions.entries()) {
      const inv = inventoryByProductId.get(pidKey)
      const nextQuantity = roundQty(Math.max(0, Number(inv?.quantity ?? 0) - deduction))
      if (inv?.inventory_id != null) {
        await conn.query(
          'UPDATE `inventory` SET `quantity` = ?, `updated_at` = ? WHERE `inventory_id` = ? AND `store_id` = ?',
          [nextQuantity, nowSql, inv.inventory_id, sid],
        )
      } else {
        await conn.query(
          'INSERT INTO `inventory` (`product_id`, `store_id`, `quantity`, `reorder_level`, `updated_at`) VALUES (?, ?, ?, 0, ?)',
          [dbId(pidKey), sid, nextQuantity, nowSql],
        )
      }
    }

    let utangRow = null
    if (cleanMethod === 'credit' && insertedSales[0]?.sale_id != null) {
      const customerName = String(utangCustomer?.customerName || utangCustomer?.name || 'Customer').trim().slice(0, 120)
      const dbContact = toDbPhMobile(utangCustomer?.contactNumber || utangCustomer?.contact)
      const paidAmount = roundMoney(Number(utangCustomer?.paidAmount || 0))
      const principalAmount = roundMoney(Math.max(0, totalAmount - paidAmount))
      const utangStatus = principalAmount <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid'
      const dueDate = toMysqlDate(utangCustomer?.dueDate)
      const notes = utangCustomer?.notes ? String(utangCustomer.notes).slice(0, 300) : null
      const paidMethod = paidAmount > 0 ? (utangCustomer?.paymentMethod || 'cash') : null
      const paidRef = utangCustomer?.referenceNumber || null
      const address = String(utangCustomer?.address || '').trim().slice(0, 300)
      const creditLimit = utangCustomer?.creditLimit != null ? Number(utangCustomer.creditLimit) : null

      const [utangRes] = await conn.query(
        `INSERT INTO \`utang\` (
          \`sale_id\`, \`customer_name\`, \`contact_number\`, \`address\`, \`credit_limit\`,
          \`principal_amount\`, \`paid_amount\`, \`payment_amount\`, \`payment_method\`,
          \`reference_number\`, \`paid_at\`, \`status\`, \`due_date\`, \`notes\`,
          \`created_at\`, \`updated_at\`
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          insertedSales[0].sale_id,
          customerName,
          dbContact,
          address,
          creditLimit,
          principalAmount,
          paidAmount,
          paidAmount,
          paidMethod,
          paidRef,
          paidAmount > 0 ? nowSql : null,
          utangStatus,
          dueDate,
          notes,
          nowSql,
          nowSql,
        ],
      )

      utangRow = sanitizeUtangRow({
        utang_id: utangRes.insertId,
        sale_id: insertedSales[0].sale_id,
        customer_name: customerName,
        contact_number: dbContact,
        address,
        credit_limit: creditLimit,
        principal_amount: principalAmount,
        paid_amount: paidAmount,
        payment_amount: paidAmount,
        payment_method: paidMethod,
        reference_number: paidRef,
        paid_at: paidAmount > 0 ? nowIso : null,
        status: utangStatus,
        due_date: dueDate,
        notes,
        created_at: nowIso,
        updated_at: nowIso,
      })
    }

    const syncedAtSql = syncStatus === 'synced' ? nowSql : null
    const [syncRes] = await conn.query(
      'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, ?, ?, ?, ?, ?)',
      [sid, firstPosId, 'sale', syncStatus, nowSql, syncedAtSql],
    )

    const primarySale = insertedSales[0]
    return {
      status: 'applied',
      sale_id: primarySale.sale_id,
      receipt_number: finalReceiptNumber,
      total: totalAmount.toFixed(2),
      totalCentavos: Math.round(totalAmount * 100),
      changeCentavos: Math.round(changeAmount * 100),
      lines: insertedSales.map((row) => sanitizeSaleRow(row, role)),
      sync: {
        sync_id: syncRes.insertId,
        store_id: sid,
        pos_id: firstPosId,
        entity_type: 'sale',
        status: syncStatus,
        created_at: nowIso,
        synced_at: syncStatus === 'synced' ? nowIso : null,
      },
      ...(utangRow ? { utang: utangRow } : {}),
    }
  })
}

export async function recordMysqlGcash(poolOrConn, {
  storeId,
  option,
  customerName,
  mobileNumber = null,
  principalAmount,
  serviceFee = 0,
  referenceNumber,
  occurredAt = new Date(),
  syncStatus = 'pending',
  now = new Date(),
}) {
  const sid = dbId(storeId)
  const dbMobile = mobileNumber ? toDbPhMobile(mobileNumber) : null
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowSql = toMysqlDateTime(nowDate)
  const nowIso = nowDate.toISOString()
  const occurredSql = toMysqlDateTime(occurredAt)
  const occurredIso = (occurredAt instanceof Date ? occurredAt : new Date(occurredAt)).toISOString()

  return runInMysqlTransaction(poolOrConn, async (conn) => {
    const [res] = await conn.query(
      'INSERT INTO `gcash` (`option`, `customer_name`, `mobile_number`, `principal_amount`, `service_fee`, `reference_number`, `occurred_at`, `created_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [option, customerName, dbMobile, roundMoney(principalAmount), roundMoney(serviceFee), referenceNumber, occurredSql, nowSql],
    )
    const syncedAtSql = syncStatus === 'synced' ? nowSql : null
    await conn.query(
      'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, NULL, ?, ?, ?, ?)',
      [sid, 'gcash', syncStatus, nowSql, syncedAtSql],
    )
    return sanitizeGcashRow({
      gcash_id: res.insertId,
      option,
      customer_name: customerName,
      mobile_number: dbMobile,
      principal_amount: roundMoney(principalAmount),
      service_fee: roundMoney(serviceFee),
      reference_number: referenceNumber,
      occurred_at: occurredIso,
      created_at: nowIso,
    })
  })
}

export async function recordMysqlEload(poolOrConn, {
  storeId,
  network = 'Globe',
  mobileNumber,
  promoName = null,
  loadAmount,
  cost = 0,
  serviceFee = 0,
  referenceNumber = '',
  syncStatus = 'pending',
  now = new Date(),
}) {
  const sid = dbId(storeId)
  const dbMobile = toDbPhMobile(mobileNumber)
  if (!dbMobile) throw Object.assign(new Error('Valid Philippine mobile number is required.'), { code: 'INVALID_PAYLOAD' })
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowSql = toMysqlDateTime(nowDate)
  const nowIso = nowDate.toISOString()

  return runInMysqlTransaction(poolOrConn, async (conn) => {
    const [res] = await conn.query(
      'INSERT INTO `eload` (`network`, `mobile_number`, `promo_name`, `load_amount`, `cost`, `service_fee`, `reference_number`, `created_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [network, dbMobile, promoName, roundMoney(loadAmount), roundMoney(cost), roundMoney(serviceFee), referenceNumber, nowSql],
    )
    const syncedAtSql = syncStatus === 'synced' ? nowSql : null
    await conn.query(
      'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, NULL, ?, ?, ?, ?)',
      [sid, 'eload', syncStatus, nowSql, syncedAtSql],
    )
    return sanitizeEloadRow({
      eload_id: res.insertId,
      network,
      mobile_number: dbMobile,
      promo_name: promoName,
      load_amount: roundMoney(loadAmount),
      cost: roundMoney(cost),
      service_fee: roundMoney(serviceFee),
      reference_number: referenceNumber,
      created_at: nowIso,
    })
  })
}

export async function recordMysqlUtangPayment(poolOrConn, {
  storeId,
  utangId,
  paymentAmount,
  paymentMethod = 'cash',
  referenceNumber = null,
  syncStatus = 'pending',
  now = new Date(),
}) {
  const sid = dbId(storeId)
  const uid = dbId(utangId)
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowSql = toMysqlDateTime(nowDate)
  const nowIso = nowDate.toISOString()

  return runInMysqlTransaction(poolOrConn, async (conn) => {
    const [rows] = await conn.query(
      `SELECT u.*, s.pos_id, p.store_id
       FROM \`utang\` u
       INNER JOIN \`sales\` s ON s.sale_id = u.sale_id
       INNER JOIN \`pos\` p ON p.pos_id = s.pos_id
       WHERE u.utang_id = ? AND p.store_id = ?
       LIMIT 1
       FOR UPDATE`,
      [uid, sid],
    )
    const existing = rows?.[0]
    if (!existing) {
      throw Object.assign(new Error('Utang record not found.'), { code: 'NOT_FOUND', statusCode: 404 })
    }
    const principal = Number(existing.principal_amount || 0)
    const prevPaid = Number(existing.paid_amount || 0)
    const remaining = Math.max(0, principal - prevPaid)
    const numericPay = Number(paymentAmount)
    if (numericPay > remaining + 0.001) {
      throw Object.assign(new Error('Payment amount exceeds outstanding balance.'), { code: 'INVALID_PAYMENT', statusCode: 400 })
    }
    const nextPaid = roundMoney(prevPaid + numericPay)
    const nextStatus = nextPaid >= principal - 0.001 ? 'paid' : 'partial'
    const refVal = paymentMethod === 'gcash' ? referenceNumber : null

    await conn.query(
      `UPDATE \`utang\`
       SET \`paid_amount\` = ?, \`payment_amount\` = ?, \`payment_method\` = ?, \`reference_number\` = ?, \`paid_at\` = ?, \`status\` = ?, \`updated_at\` = ?
       WHERE \`utang_id\` = ?`,
      [nextPaid, roundMoney(numericPay), paymentMethod, refVal, nowSql, nextStatus, nowSql, uid],
    )

    const syncedAtSql = syncStatus === 'synced' ? nowSql : null
    await conn.query(
      'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, ?, ?, ?, ?, ?)',
      [sid, existing.pos_id ?? null, 'utang', syncStatus, nowSql, syncedAtSql],
    )

    return sanitizeUtangRow({
      ...existing,
      paid_amount: nextPaid,
      payment_amount: roundMoney(numericPay),
      payment_method: paymentMethod,
      reference_number: refVal,
      paid_at: nowIso,
      status: nextStatus,
      updated_at: nowIso,
    })
  })
}

/**
 * PostgREST-style query builder backed by parameterized `mysql2/promise` queries
 * for `storeReads`, `catalogWrites`, `syncRouter`, `scannerRouter`, `otpAuthRouter`,
 * and `supabaseAuthorizationQueries`.
 */
export function createMysql10TableClient({ pool, defaultSyncStatus = 'pending' } = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A MySQL pool with query() is required.')
  }

  return {
    isMysql10Table: true,
    pool,
    defaultSyncStatus,
    from(table) {
      if (!VALID_TABLES.has(table)) {
        throw Object.assign(new Error(`Unsupported table: ${table}`), { code: 'INVALID_TABLE' })
      }
      const state = {
        op: 'select',
        selectCols: '*',
        insertRow: null,
        updatePatch: null,
        filters: [],
        orderBy: null,
        limitVal: null,
        offsetVal: 0,
        wantSingle: false,
        wantMaybeSingle: false,
      }

      const execute = async () => {
        try {
          if (state.op === 'insert' || state.op === 'upsert') {
            const incomingList = Array.isArray(state.insertRow) ? state.insertRow : [state.insertRow]
            const results = []
            const pkCol = TABLE_PK[table]
            for (const item of incomingList) {
              const row = { ...item }
              if (table === 'sync' && !row.status) row.status = defaultSyncStatus
              if (table === 'sync' && row.status === 'pending') row.synced_at = null
              const cols = Object.keys(row)
              const params = cols.map((c) => coerceMysqlColumnValue(table, c, row[c]))
              let sql = `INSERT INTO \`${table}\` (${cols.map(quoteIdent).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
              if (state.op === 'upsert') {
                const updateCols = cols.filter((c) => c !== pkCol)
                const updateClause = updateCols.length > 0
                  ? updateCols.map((c) => `${quoteIdent(c)} = VALUES(${quoteIdent(c)})`).join(', ')
                  : `${quoteIdent(pkCol)} = VALUES(${quoteIdent(pkCol)})`
                sql += ` ON DUPLICATE KEY UPDATE ${updateClause}`
              }
              const [res] = await pool.query(sql, params)
              const resolvedPk = row[pkCol] != null ? row[pkCol] : res.insertId
              results.push({ [pkCol]: resolvedPk, ...row })
            }
            return {
              data: (state.wantSingle || state.wantMaybeSingle) ? (results[0] || null) : results,
              error: null,
            }
          }

          const buildWhere = (aliasMap = {}) => {
            if (!state.filters.length) return { sql: '', params: [] }
            const parts = []
            const params = []
            for (const f of state.filters) {
              let colExpr
              if (f.col.includes('.')) {
                const segs = f.col.split('.')
                const leaf = quoteIdent(segs.pop())
                const rel = segs.pop()
                const alias = aliasMap[rel] || rel
                colExpr = `${alias}.${leaf}`
              } else {
                const baseAlias = aliasMap._base ? `${aliasMap._base}.` : ''
                colExpr = `${baseAlias}${quoteIdent(f.col)}`
              }
              if (f.type === 'eq') {
                parts.push(`${colExpr} = ?`)
                params.push(f.val)
              } else if (f.type === 'is' && f.val === null) {
                parts.push(`${colExpr} IS NULL`)
              } else if (f.type === 'in') {
                const list = Array.isArray(f.val) ? f.val : []
                if (list.length === 0) {
                  parts.push('1 = 0')
                } else {
                  parts.push(`${colExpr} IN (${list.map(() => '?').join(', ')})`)
                  params.push(...list)
                }
              } else if (f.type === 'gt') {
                parts.push(`${colExpr} > ?`)
                params.push(f.val)
              } else if (f.type === 'gte') {
                parts.push(`${colExpr} >= ?`)
                params.push(f.col.endsWith('_at') ? toMysqlDateTime(f.val) : f.val)
              } else if (f.type === 'lte') {
                parts.push(`${colExpr} <= ?`)
                params.push(f.col.endsWith('_at') ? toMysqlDateTime(f.val) : f.val)
              } else if (f.type === 'ilike') {
                parts.push(`LOWER(${colExpr}) LIKE LOWER(?)`)
                params.push(String(f.val))
              }
            }
            return { sql: ` WHERE ${parts.join(' AND ')}`, params }
          }

          if (state.op === 'update') {
            const patch = { ...state.updatePatch }
            const cols = Object.keys(patch)
            const setSql = cols.map((c) => `${quoteIdent(c)} = ?`).join(', ')
            const setParams = cols.map((c) => {
              const v = patch[c]
              if (c.endsWith('_at') && v != null) return toMysqlDateTime(v)
              if (['expiration_date', 'due_date'].includes(c)) return toMysqlDate(v)
              return v === undefined ? null : v
            })
            const where = buildWhere()
            await pool.query(`UPDATE \`${table}\` SET ${setSql}${where.sql}`, [...setParams, ...where.params])
            if (state.wantSingle || state.wantMaybeSingle) {
              const [rows] = await pool.query(`SELECT * FROM \`${table}\`${where.sql} LIMIT 1`, where.params)
              return { data: rows?.[0] || null, error: null }
            }
            const [rows] = await pool.query(`SELECT * FROM \`${table}\`${where.sql}`, where.params)
            return { data: rows || [], error: null }
          }

          if (state.op === 'delete') {
            const where = buildWhere()
            let before = []
            if (state.wantSingle || state.wantMaybeSingle) {
              const [found] = await pool.query(`SELECT * FROM \`${table}\`${where.sql} LIMIT 1`, where.params)
              before = found || []
            }
            await pool.query(`DELETE FROM \`${table}\`${where.sql}`, where.params)
            return { data: (state.wantSingle || state.wantMaybeSingle) ? (before[0] || null) : [], error: null }
          }

          // SELECT with optional embedded joins used by storeReads/syncRouter (`pos!inner(...)`, `sales!inner(...)`)
          const hasSalesJoin = table === 'utang' && state.selectCols.includes('sales!inner')
          const hasPosJoin = (table === 'sales' && state.selectCols.includes('pos!inner')) || hasSalesJoin
          const aliasMap = hasSalesJoin
            ? { _base: 'u', sales: 's', pos: 'p' }
            : hasPosJoin
              ? { _base: 's', pos: 'p' }
              : {}

          const where = buildWhere(aliasMap)
          let sql
          if (hasSalesJoin) {
            sql = `SELECT u.*, s.receipt_number AS _s_receipt_number, s.pos_id AS _s_pos_id, p.store_id AS _p_store_id, p.user_id AS _p_user_id, p.product_id AS _p_product_id
                   FROM \`utang\` u
                   INNER JOIN \`sales\` s ON s.sale_id = u.sale_id
                   INNER JOIN \`pos\` p ON p.pos_id = s.pos_id${where.sql}`
          } else if (hasPosJoin) {
            sql = `SELECT s.*, p.store_id AS _p_store_id, p.user_id AS _p_user_id, p.product_id AS _p_product_id
                   FROM \`sales\` s
                   INNER JOIN \`pos\` p ON p.pos_id = s.pos_id${where.sql}`
          } else {
            sql = `SELECT * FROM \`${table}\`${where.sql}`
          }

          if (state.orderBy) {
            const prefix = aliasMap._base ? `${aliasMap._base}.` : ''
            sql += ` ORDER BY ${prefix}${quoteIdent(state.orderBy.col)} ${state.orderBy.asc ? 'ASC' : 'DESC'}`
          }
          if (state.limitVal != null) {
            sql += ` LIMIT ${Number(state.limitVal)}`
            if (state.offsetVal > 0) sql += ` OFFSET ${Number(state.offsetVal)}`
          }

          const [rawRows] = await pool.query(sql, where.params)
          const rows = (rawRows || []).map((r) => {
            if (hasSalesJoin) {
              const { _s_receipt_number, _s_pos_id, _p_store_id, _p_user_id, _p_product_id, ...rest } = r
              return {
                ...rest,
                sales: {
                  sale_id: r.sale_id,
                  pos_id: _s_pos_id,
                  receipt_number: _s_receipt_number,
                  pos: { pos_id: _s_pos_id, store_id: _p_store_id, user_id: _p_user_id, product_id: _p_product_id },
                },
              }
            }
            if (hasPosJoin) {
              const { _p_store_id, _p_user_id, _p_product_id, ...rest } = r
              return {
                ...rest,
                pos: { pos_id: r.pos_id, store_id: _p_store_id, user_id: _p_user_id, product_id: _p_product_id },
              }
            }
            return r
          })

          if (state.wantSingle) {
            if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'Expected single row' } }
            return { data: rows[0], error: null }
          }
          if (state.wantMaybeSingle) {
            return { data: rows[0] || null, error: null }
          }
          return { data: rows, error: null }
        } catch (err) {
          const normalizedCode = err?.code === 'ER_DUP_ENTRY' ? '23505' : (err?.code || 'MYSQL_ERROR')
          return { data: null, error: { code: normalizedCode, message: err?.message || 'MySQL query failed' } }
        }
      }

      const builder = {
        select(cols = '*') {
          state.selectCols = String(cols || '*')
          return builder
        },
        insert(row) {
          state.op = 'insert'
          state.insertRow = row
          return builder
        },
        upsert(row) {
          state.op = 'upsert'
          state.insertRow = row
          return builder
        },
        update(patch) {
          state.op = 'update'
          state.updatePatch = patch
          return builder
        },
        delete() {
          state.op = 'delete'
          return builder
        },
        eq(col, val) { state.filters.push({ type: 'eq', col, val }); return builder },
        is(col, val) { state.filters.push({ type: 'is', col, val }); return builder },
        in(col, val) { state.filters.push({ type: 'in', col, val }); return builder },
        gt(col, val) { state.filters.push({ type: 'gt', col, val }); return builder },
        gte(col, val) { state.filters.push({ type: 'gte', col, val }); return builder },
        lte(col, val) { state.filters.push({ type: 'lte', col, val }); return builder },
        ilike(col, val) { state.filters.push({ type: 'ilike', col, val }); return builder },
        order(col, opts = {}) {
          state.orderBy = { col, asc: opts?.ascending !== false }
          return builder
        },
        limit(n) { state.limitVal = Number(n); return builder },
        range(from, to) {
          const start = Math.max(0, Number(from || 0))
          const end = Math.max(start, Number(to || start))
          state.offsetVal = start
          state.limitVal = end - start + 1
          return builder
        },
        single() { state.wantSingle = true; return execute() },
        maybeSingle() { state.wantMaybeSingle = true; return execute() },
        then(resolve, reject) { return execute().then(resolve, reject) },
        catch(fn) { return execute().catch(fn) },
      }
      return builder
    },
  }
}

/**
 * Flushes pending rows from MySQL `grosari_local.sync` (`status = 'pending'`)
 * into Supabase's 10-table schema when online, updating MySQL `sync.status` to
 * `'synced'`, `'conflict'`, or `'failed'` without crashing the server.
 */
export async function flushPendingMysqlSyncToSupabase({
  pool,
  supabaseClient,
  storeId = null,
  limit = 100,
  retryFailed = false,
  now = new Date(),
} = {}) {
  if (!pool || typeof pool.query !== 'function') {
    return { processed: 0, synced: 0, conflict: 0, failed: 0, details: [], skipped: 'mysql_unavailable' }
  }
  if (!supabaseClient || typeof supabaseClient.from !== 'function') {
    return { processed: 0, synced: 0, conflict: 0, failed: 0, details: [], skipped: 'supabase_unavailable' }
  }

  const statuses = retryFailed ? ['pending', 'failed'] : ['pending']
  const statusPlaceholders = statuses.map(() => '?').join(', ')
  const whereStore = storeId != null ? ' AND `store_id` = ?' : ''
  const params = [...statuses, ...(storeId != null ? [dbId(storeId)] : []), Math.max(1, Math.min(500, Number(limit || 100)))]
  const [pendingSyncRows] = await pool.query(
    `SELECT sync_id, store_id, pos_id, entity_type, status, created_at, synced_at
     FROM \`sync\`
     WHERE \`status\` IN (${statusPlaceholders})${whereStore}
     ORDER BY \`sync_id\` ASC
     LIMIT ?`,
    params,
  )

  const summary = { processed: 0, synced: 0, conflict: 0, failed: 0, details: [] }
  if (!Array.isArray(pendingSyncRows) || pendingSyncRows.length === 0) {
    return summary
  }

  const findSupabaseProductId = async (sid, localProductId) => {
    const [prodRows] = await pool.query(
      'SELECT * FROM `products` WHERE `store_id` = ? AND `product_id` = ? LIMIT 1',
      [sid, localProductId],
    )
    const localProd = prodRows?.[0]
    if (!localProd) return { localProd: null, supaProductId: null }

    const directRes = await supabaseClient
      .from('products')
      .select('product_id')
      .eq('store_id', sid)
      .eq('product_id', dbId(localProductId))
      .maybeSingle()
    if (directRes?.data?.product_id != null) {
      return { localProd, supaProductId: directRes.data.product_id }
    }

    if (localProd.sku) {
      const bySku = await supabaseClient
        .from('products')
        .select('product_id')
        .eq('store_id', sid)
        .eq('sku', localProd.sku)
        .limit(1)
        .maybeSingle()
      if (bySku?.data?.product_id != null) {
        return { localProd, supaProductId: bySku.data.product_id }
      }
    }

    const byName = await supabaseClient
      .from('products')
      .select('product_id')
      .eq('store_id', sid)
      .eq('name', localProd.name)
      .limit(1)
      .maybeSingle()
    if (byName?.data?.product_id != null) {
      return { localProd, supaProductId: byName.data.product_id }
    }

    const nowIso = (now instanceof Date ? now : new Date(now)).toISOString()
    const inserted = await supabaseClient
      .from('products')
      .insert({
        store_id: sid,
        category: localProd.category || 'Others',
        sku: localProd.sku,
        name: localProd.name,
        description: localProd.description,
        unit_code: localProd.unit_code || 'pc',
        unit_label: localProd.unit_label || 'Piece',
        conversion_factor: Number(localProd.conversion_factor || 1),
        purchase_cost: localProd.purchase_cost,
        selling_price: Number(localProd.selling_price || 0),
        barcode: localProd.barcode,
        is_default: Boolean(localProd.is_default),
        image_path: localProd.image_path,
        supplier: localProd.supplier,
        expiration_date: toMysqlDate(localProd.expiration_date),
        created_at: localProd.created_at ? new Date(localProd.created_at).toISOString() : nowIso,
        updated_at: localProd.updated_at ? new Date(localProd.updated_at).toISOString() : nowIso,
      })
      .select('product_id')
      .single()
    if (inserted?.error || !inserted?.data?.product_id) {
      throw Object.assign(new Error(inserted?.error?.message || 'Could not sync product to Supabase.'), {
        code: inserted?.error?.code || 'PRODUCT_SYNC_FAILED',
      })
    }
    return { localProd, supaProductId: inserted.data.product_id }
  }

  for (const syncRow of pendingSyncRows) {
    summary.processed += 1
    const sid = dbId(syncRow.store_id)
    const nowDate = now instanceof Date ? now : new Date(now)
    const nowIso = nowDate.toISOString()
    const syncTimeSql = toMysqlDateTime(nowDate)
    const createdAtSql = toMysqlDateTime(syncRow.created_at || nowDate)
    let pushedPosId = null

    try {
      const entityType = String(syncRow.entity_type || '').toLowerCase()

      if (entityType === 'sale') {
        const [directSales] = syncRow.pos_id != null
          ? await pool.query(
            'SELECT * FROM `sales` WHERE `pos_id` = ? AND ABS(TIMESTAMPDIFF(SECOND, `created_at`, ?)) <= 5 ORDER BY `sale_id` ASC',
            [syncRow.pos_id, createdAtSql],
          )
          : await pool.query(
            `SELECT s.* FROM \`sales\` s INNER JOIN \`pos\` p ON p.pos_id = s.pos_id
             WHERE p.store_id = ? AND ABS(TIMESTAMPDIFF(SECOND, s.created_at, ?)) <= 5
             ORDER BY s.sale_id ASC LIMIT 20`,
            [sid, createdAtSql],
          )

        const receiptNum = directSales?.[0]?.receipt_number
        const [allReceiptSales] = receiptNum
          ? await pool.query(
            `SELECT s.*, p.user_id AS _p_user_id, p.product_id AS _p_product_id
             FROM \`sales\` s
             INNER JOIN \`pos\` p ON p.pos_id = s.pos_id
             WHERE p.store_id = ? AND s.receipt_number = ?
             ORDER BY s.sale_id ASC`,
            [sid, receiptNum],
          )
          : [[]]

        const saleRowsToSync = allReceiptSales?.length ? allReceiptSales : directSales
        let firstSupaSaleId = null

        for (const s of saleRowsToSync || []) {
          let localUserId = s._p_user_id ?? null
          let localProductId = s._p_product_id ?? null
          if (localProductId == null && s.pos_id != null) {
            const [pRows] = await pool.query('SELECT user_id, product_id FROM `pos` WHERE `pos_id` = ? LIMIT 1', [s.pos_id])
            localUserId = pRows?.[0]?.user_id ?? null
            localProductId = pRows?.[0]?.product_id ?? null
          }
          const { supaProductId } = localProductId != null ? await findSupabaseProductId(sid, localProductId) : { supaProductId: null }
          const supaPos = await ensurePosRecord(supabaseClient, {
            storeId: sid,
            userId: localUserId,
            productId: supaProductId ?? localProductId,
          })
          if (pushedPosId === null) pushedPosId = supaPos.pos_id

          const existingSale = await supabaseClient
            .from('sales')
            .select('sale_id')
            .eq('pos_id', supaPos.pos_id)
            .eq('receipt_number', s.receipt_number)
            .eq('product_name_snapshot', s.product_name_snapshot)
            .limit(1)
            .maybeSingle()

          let supaSaleId = existingSale?.data?.sale_id ?? null
          if (supaSaleId == null) {
            const saleIns = await supabaseClient
              .from('sales')
              .insert({
                pos_id: supaPos.pos_id,
                receipt_number: s.receipt_number,
                product_name_snapshot: s.product_name_snapshot,
                unit_label_snapshot: s.unit_label_snapshot,
                quantity: Number(s.quantity),
                conversion_factor: Number(s.conversion_factor || 1),
                base_quantity: Number(s.base_quantity),
                unit_price: Number(s.unit_price),
                base_unit_cost_snapshot: s.base_unit_cost_snapshot != null ? Number(s.base_unit_cost_snapshot) : null,
                line_total: Number(s.line_total),
                subtotal: Number(s.subtotal),
                discount_type: s.discount_type || 'fixed',
                discount_amount: Number(s.discount_amount || 0),
                total_amount: Number(s.total_amount),
                amount_tendered: Number(s.amount_tendered || 0),
                change_amount: Number(s.change_amount || 0),
                payment_method: s.payment_method,
                gcash_reference: s.gcash_reference,
                status: s.status || 'completed',
                created_at: s.created_at ? new Date(s.created_at).toISOString() : nowIso,
              })
              .select('sale_id')
              .single()
            if (saleIns?.error || !saleIns?.data?.sale_id) {
              throw Object.assign(new Error(saleIns?.error?.message || 'Supabase sale insert failed.'), {
                code: saleIns?.error?.code || 'SALE_SYNC_FAILED',
              })
            }
            supaSaleId = saleIns.data.sale_id

            if (supaProductId != null) {
              const [invRows] = await pool.query(
                'SELECT quantity, reorder_level FROM `inventory` WHERE `store_id` = ? AND `product_id` = ? LIMIT 1',
                [sid, localProductId],
              )
              if (invRows?.[0]) {
                await supabaseClient
                  .from('inventory')
                  .update({ quantity: Number(invRows[0].quantity), updated_at: nowIso })
                  .eq('store_id', sid)
                  .eq('product_id', supaProductId)
              }
            }
          }
          if (firstSupaSaleId === null) firstSupaSaleId = supaSaleId
        }

        // Push attached credit `utang` row if present on the sale
        const localFirstSaleId = saleRowsToSync?.[0]?.sale_id
        if (localFirstSaleId != null && firstSupaSaleId != null) {
          const [utangRows] = await pool.query('SELECT * FROM `utang` WHERE `sale_id` = ? LIMIT 1', [localFirstSaleId])
          if (utangRows?.[0]) {
            const u = utangRows[0]
            const existingUtang = await supabaseClient
              .from('utang')
              .select('utang_id')
              .eq('sale_id', firstSupaSaleId)
              .maybeSingle()
            if (!existingUtang?.data?.utang_id) {
              const utangIns = await supabaseClient.from('utang').insert({
                sale_id: firstSupaSaleId,
                customer_name: u.customer_name,
                contact_number: u.contact_number,
                address: u.address,
                credit_limit: u.credit_limit,
                principal_amount: Number(u.principal_amount),
                paid_amount: Number(u.paid_amount || 0),
                payment_amount: Number(u.payment_amount || 0),
                payment_method: u.payment_method,
                reference_number: u.reference_number,
                paid_at: u.paid_at ? new Date(u.paid_at).toISOString() : null,
                status: u.status || 'unpaid',
                due_date: toMysqlDate(u.due_date),
                notes: u.notes,
                created_at: u.created_at ? new Date(u.created_at).toISOString() : nowIso,
                updated_at: u.updated_at ? new Date(u.updated_at).toISOString() : nowIso,
              })
              if (utangIns?.error) {
                throw Object.assign(new Error(utangIns.error.message || 'Supabase utang sync failed.'), { code: utangIns.error.code })
              }
            }
          }
        }
      } else if (entityType === 'utang') {
        const [uRows] = await pool.query(
          `SELECT u.*, s.receipt_number, s.pos_id
           FROM \`utang\` u
           INNER JOIN \`sales\` s ON s.sale_id = u.sale_id
           INNER JOIN \`pos\` p ON p.pos_id = s.pos_id
           WHERE p.store_id = ? AND ABS(TIMESTAMPDIFF(SECOND, COALESCE(u.paid_at, u.updated_at, u.created_at), ?)) <= 5
           ORDER BY u.utang_id DESC LIMIT 1`,
          [sid, createdAtSql],
        )
        const u = uRows?.[0]
        if (u) {
          const supaUtangRes = await supabaseClient
            .from('utang')
            .select('utang_id,sales!inner(receipt_number,pos!inner(store_id))')
            .eq('sales.pos.store_id', sid)
            .eq('sales.receipt_number', u.receipt_number)
            .maybeSingle()
          if (supaUtangRes?.data?.utang_id) {
            const up = await supabaseClient
              .from('utang')
              .update({
                paid_amount: Number(u.paid_amount || 0),
                payment_amount: Number(u.payment_amount || 0),
                payment_method: u.payment_method,
                reference_number: u.reference_number,
                paid_at: u.paid_at ? new Date(u.paid_at).toISOString() : nowIso,
                status: u.status,
                updated_at: nowIso,
              })
              .eq('utang_id', supaUtangRes.data.utang_id)
            if (up?.error) throw Object.assign(new Error(up.error.message), { code: up.error.code })
          }
        }
      } else if (entityType === 'gcash') {
        const [gRows] = await pool.query(
          'SELECT * FROM `gcash` WHERE ABS(TIMESTAMPDIFF(SECOND, `created_at`, ?)) <= 5 ORDER BY `gcash_id` DESC LIMIT 5',
          [createdAtSql],
        )
        for (const g of gRows || []) {
          const existing = await supabaseClient
            .from('gcash')
            .select('gcash_id')
            .eq('reference_number', g.reference_number)
            .limit(1)
            .maybeSingle()
          if (existing?.data?.gcash_id != null) continue
          const ins = await supabaseClient.from('gcash').insert({
            option: g.option,
            customer_name: g.customer_name,
            mobile_number: g.mobile_number,
            principal_amount: Number(g.principal_amount),
            service_fee: Number(g.service_fee || 0),
            reference_number: g.reference_number,
            occurred_at: g.occurred_at ? new Date(g.occurred_at).toISOString() : nowIso,
            created_at: g.created_at ? new Date(g.created_at).toISOString() : nowIso,
          })
          if (ins?.error) {
            throw Object.assign(new Error(ins.error.message || 'GCash sync failed'), { code: ins.error.code })
          }
        }
      } else if (entityType === 'eload') {
        const [eRows] = await pool.query(
          'SELECT * FROM `eload` WHERE ABS(TIMESTAMPDIFF(SECOND, `created_at`, ?)) <= 5 ORDER BY `eload_id` DESC LIMIT 5',
          [createdAtSql],
        )
        for (const e of eRows || []) {
          const existing = e.reference_number
            ? await supabaseClient.from('eload').select('eload_id').eq('reference_number', e.reference_number).limit(1).maybeSingle()
            : null
          if (existing?.data?.eload_id != null) continue
          const ins = await supabaseClient.from('eload').insert({
            network: e.network,
            mobile_number: e.mobile_number,
            promo_name: e.promo_name,
            load_amount: Number(e.load_amount),
            cost: Number(e.cost || 0),
            service_fee: Number(e.service_fee || 0),
            reference_number: e.reference_number || '',
            created_at: e.created_at ? new Date(e.created_at).toISOString() : nowIso,
          })
          if (ins?.error) {
            throw Object.assign(new Error(ins.error.message || 'E-Load sync failed'), { code: ins.error.code })
          }
        }
      } else if (entityType === 'product' || entityType === 'inventory') {
        const [invRows] = await pool.query(
          'SELECT p.*, i.quantity, i.reorder_level FROM `products` p LEFT JOIN `inventory` i ON i.product_id = p.product_id AND i.store_id = p.store_id WHERE p.store_id = ?',
          [sid],
        )
        for (const p of invRows || []) {
          const { supaProductId } = await findSupabaseProductId(sid, p.product_id)
          if (supaProductId != null && p.quantity != null) {
            await supabaseClient
              .from('inventory')
              .update({
                quantity: Number(p.quantity),
                reorder_level: Number(p.reorder_level || 0),
                updated_at: nowIso,
              })
              .eq('store_id', sid)
              .eq('product_id', supaProductId)
          }
        }
      }

      // Record synced marker in Supabase `sync` & mark MySQL `sync` row synced
      await supabaseClient.from('sync').insert({
        store_id: sid,
        pos_id: pushedPosId,
        entity_type: entityType || 'sale',
        status: 'synced',
        created_at: syncRow.created_at ? new Date(syncRow.created_at).toISOString() : nowIso,
        synced_at: nowIso,
      })

      await pool.query(
        'UPDATE `sync` SET `status` = ?, `synced_at` = ? WHERE `sync_id` = ?',
        ['synced', syncTimeSql, syncRow.sync_id],
      )
      summary.synced += 1
      summary.details.push({ sync_id: syncRow.sync_id, entity_type: entityType, status: 'synced' })
    } catch (error) {
      const code = String(error?.code || '')
      const isConflict = ['23505', 'STOCK_CONFLICT', 'PRICE_CONFLICT', 'STOCK_VERSION_CONFLICT', 'P0001'].includes(code)
        || /duplicate|conflict/i.test(String(error?.message || ''))
      const nextStatus = isConflict ? 'conflict' : 'failed'
      await pool.query(
        'UPDATE `sync` SET `status` = ? WHERE `sync_id` = ?',
        [nextStatus, syncRow.sync_id],
      ).catch(() => {})
      if (isConflict) summary.conflict += 1
      else summary.failed += 1
      summary.details.push({
        sync_id: syncRow.sync_id,
        entity_type: syncRow.entity_type,
        status: nextStatus,
        code: code || 'SYNC_FAILED',
      })
    }
  }

  return summary
}

/**
 * WorkerLifecycle-compatible runner (`{ tick, stop }`) that flushes pending MySQL `sync` rows
 * to Supabase periodically when online without crashing on connectivity failures.
 */
export function createMysqlToSupabaseSyncRunner({
  pool,
  supabaseClientFactory,
  readCache = null,
  writeQueue = null,
  limit = 100,
} = {}) {
  let stopped = false
  let inFlight = null

  async function runTick() {
    if (stopped || !pool || typeof supabaseClientFactory !== 'function') return null
    const supabaseClient = await supabaseClientFactory()
    const doFlush = () => flushPendingMysqlSyncToSupabase({ pool, supabaseClient, limit })
    const summary = writeQueue
      ? await writeQueue.enqueue('mysql:sync:flush', doFlush)
      : await doFlush()
    if (summary?.synced > 0) {
      readCache?.clear?.()
    }
    return summary
  }

  return {
    async tick() {
      if (stopped) return null
      if (inFlight) return inFlight
      inFlight = runTick()
        .catch(() => null)
        .finally(() => { inFlight = null })
      return inFlight
    },
    async stop() {
      stopped = true
      await inFlight
    },
  }
}
