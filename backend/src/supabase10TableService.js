import { pbkdf2Sync, randomUUID, timingSafeEqual } from 'node:crypto'
import { fromDbPhMobile, normalizePhMobile, toDbPhMobile } from './utils/phMobile.js'
import {
  SECURITY_QUESTIONS,
  hashPasswordScrypt,
  hashSecurityAnswer,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  verifyPasswordScrypt,
  verifySecurityAnswer,
} from './utils/authCredentials.js'
import { toBigIntId } from './supabaseClient.js'

const PRODUCT_UNIT_SYNONYMS = Object.freeze({
  pc: 'piece',
  pcs: 'piece',
  piece: 'piece',
  pieces: 'piece',
  ea: 'piece',
  each: 'piece',
  unit: 'piece',
  units: 'piece',
  pack: 'pack',
  packs: 'pack',
  pkt: 'pack',
  pkts: 'pack',
  packet: 'pack',
  packets: 'pack',
  box: 'box',
  boxes: 'box',
  bx: 'box',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  l: 'liter',
  liter: 'liter',
  liters: 'liter',
  litre: 'liter',
  litres: 'liter',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  bottle: 'bottle',
  bottles: 'bottle',
  btl: 'bottle',
  btls: 'bottle',
  can: 'can',
  cans: 'can',
  sachet: 'sachet',
  sachets: 'sachet',
  tray: 'tray',
  trays: 'tray',
  sack: 'sack',
  sacks: 'sack',
  bundle: 'bundle',
  bundles: 'bundle',
  dozen: 'dozen',
  dozens: 'dozen',
  doz: 'dozen',
})

export function normalizeProductUnit(rawUnit, fallbackUnit = 'piece', _depth = 0) {
  const cleaned = typeof rawUnit === 'string'
    ? rawUnit.trim().toLowerCase().replace(/\s+/g, ' ')
    : ''
  if (!cleaned) {
    if (_depth >= 1) return 'piece'
    return normalizeProductUnit(fallbackUnit, 'piece', _depth + 1)
  }
  return PRODUCT_UNIT_SYNONYMS[cleaned] || cleaned
}

export {
  SECURITY_QUESTIONS,
  hashPasswordScrypt,
  hashSecurityAnswer,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  verifyPasswordScrypt,
  verifySecurityAnswer,
}

export const TEN_TABLES = Object.freeze([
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

export const AVATAR_BUCKET = 'store-avatars'
export const GCASH_QR_BUCKET = 'store-gcash-qr'
export const PRODUCT_IMAGE_BUCKET = 'product-images'
export const BUSINESS_TIMEZONE = 'Asia/Manila'

const PBKDF2_ITERATIONS = 100_000

export function hashPinHex(pin, userId) {
  const salt = `grosari-pin-v1:${String(userId)}`
  return pbkdf2Sync(String(pin), salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex')
}

export function verifyPinHex(pin, storedHex, userId) {
  const cleanStored = String(storedHex || '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(cleanStored)) return false
  const expected = hashPinHex(pin, userId)
  const actualBuf = Buffer.from(cleanStored, 'hex')
  const expectedBuf = Buffer.from(expected, 'hex')
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf)
}

function manilaDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function addDaysToKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}-${String(utc.getUTCDate()).padStart(2, '0')}`
}

export function resolveManilaDateBounds({ preset = '', startDate = '', endDate = '', now = new Date() } = {}) {
  const todayKey = manilaDateKey(now)
  let startKey = ''
  let endKey = ''

  if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    startKey = startDate <= endDate ? startDate : endDate
    endKey = startDate <= endDate ? endDate : startDate
  } else if (preset === 'today') {
    startKey = todayKey
    endKey = todayKey
  } else if (preset === 'yesterday') {
    startKey = addDaysToKey(todayKey, -1)
    endKey = startKey
  } else if (preset === 'last7') {
    startKey = addDaysToKey(todayKey, -6)
    endKey = todayKey
  } else if (preset === 'thisMonth') {
    startKey = `${todayKey.slice(0, 7)}-01`
    endKey = todayKey
  } else if (preset === 'last30') {
    startKey = addDaysToKey(todayKey, -29)
    endKey = todayKey
  }

  if (!startKey || !endKey) return null
  return {
    startKey,
    endKey,
    startIso: new Date(`${startKey}T00:00:00.000+08:00`).toISOString(),
    endIso: new Date(`${endKey}T23:59:59.999+08:00`).toISOString(),
  }
}

export function dbId(value) {
  const numeric = toBigIntId(value)
  return numeric !== null ? numeric : value
}

export function sanitizeUserRow(row) {
  if (!row || typeof row !== 'object') return null
  const {
    pin_hash_hex: _ignoredPin,
    password_hash: _ignoredPassword,
    security_answer_hash: _ignoredSecurityAnswer,
    ...rest
  } = row
  return {
    ...rest,
    id: row.user_id != null ? String(row.user_id) : row.id,
    user_id: row.user_id,
    store_id: row.store_id,
    username: row.username ? String(row.username).trim().toLowerCase() : null,
    security_question: row.security_question ? String(row.security_question).trim() : null,
    mobile_number: fromDbPhMobile(row.mobile_number),
  }
}

export function sanitizeStoreRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    ...row,
    id: row.store_id != null ? String(row.store_id) : row.id,
    store_id: row.store_id,
    contact_number: fromDbPhMobile(row.contact_number),
  }
}

export function sanitizeProductRow(row, role = 'cashier', inventoryRow = null) {
  if (!row || typeof row !== 'object') return null
  const inv = inventoryRow || (Array.isArray(row.inventory) ? row.inventory[0] : row.inventory) || null
  const output = {
    ...row,
    id: row.product_id != null ? String(row.product_id) : row.id,
    product_id: row.product_id,
    store_id: row.store_id,
    quantity: inv?.quantity !== undefined ? Number(inv.quantity) : Number(row.quantity ?? 0),
    reorder_level: inv?.reorder_level !== undefined ? Number(inv.reorder_level) : Number(row.reorder_level ?? 0),
  }
  if ('inventory' in output) delete output.inventory
  if (role !== 'owner') {
    delete output.purchase_cost
  }
  return output
}

export function sanitizeSaleRow(row, role = 'cashier') {
  if (!row || typeof row !== 'object') return null
  const output = {
    ...row,
    id: row.sale_id != null ? String(row.sale_id) : row.id,
    sale_id: row.sale_id,
    pos_id: row.pos_id,
  }
  if (role !== 'owner') {
    delete output.base_unit_cost_snapshot
  }
  return output
}

export function sanitizeUtangRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    ...row,
    id: row.utang_id != null ? String(row.utang_id) : row.id,
    utang_id: row.utang_id,
    contact_number: fromDbPhMobile(row.contact_number),
  }
}

export function sanitizeGcashRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    ...row,
    id: row.gcash_id != null ? String(row.gcash_id) : row.id,
    gcash_id: row.gcash_id,
    mobile_number: fromDbPhMobile(row.mobile_number),
  }
}

export function sanitizeEloadRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    ...row,
    id: row.eload_id != null ? String(row.eload_id) : row.id,
    eload_id: row.eload_id,
    mobile_number: fromDbPhMobile(row.mobile_number),
  }
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100
}

function roundQty(value) {
  return Math.round(Number(value || 0) * 1000) / 1000
}

export async function ensurePosRecord(client, { storeId, userId, productId }) {
  const sid = dbId(storeId)
  const uid = userId != null ? dbId(userId) : null
  const pid = dbId(productId)

  let lookup = client
    .from('pos')
    .select('pos_id,store_id,user_id,product_id')
    .eq('store_id', sid)
    .eq('product_id', pid)
  if (uid !== null) {
    lookup = lookup.eq('user_id', uid)
  } else {
    lookup = lookup.is('user_id', null)
  }

  const existing = await lookup.limit(1).maybeSingle()
  if (existing?.error) {
    throw Object.assign(new Error(existing.error.message || 'Could not query pos mapping.'), { code: existing.error.code || 'POS_LOOKUP_FAILED' })
  }
  if (existing?.data?.pos_id != null) {
    return existing.data
  }

  const inserted = await client
    .from('pos')
    .insert({ store_id: sid, user_id: uid, product_id: pid })
    .select('pos_id,store_id,user_id,product_id')
    .single()
  if (inserted?.error || !inserted?.data) {
    throw Object.assign(new Error(inserted?.error?.message || 'Could not create pos mapping.'), { code: inserted?.error?.code || 'POS_INSERT_FAILED' })
  }
  return inserted.data
}

/**
 * Executes a complete POS checkout strictly across `products`, `inventory`, `pos`,
 * `sales`, optional `utang`, and `sync`.
 */
export async function executePosCheckout(client, {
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
  const parsedNow = now instanceof Date ? now : new Date(now)
  const nowIso = Number.isFinite(parsedNow.getTime()) ? parsedNow.toISOString() : new Date().toISOString()
  const explicitReceipt = receiptNumber != null && String(receiptNumber).trim() ? String(receiptNumber).trim().slice(0, 40) : null
  const finalReceiptNumber = String(
    explicitReceipt || `R-${nowIso.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(-6).toUpperCase()}`,
  ).slice(0, 40)

  // Idempotent duplicate check: if a retry arrives for an already-completed receipt, return 200 cleanly.
  if (explicitReceipt) {
    const existingSaleRes = await client
      .from('sales')
      .select('sale_id,receipt_number,total_amount,change_amount,status,pos!inner(store_id)')
      .eq('pos.store_id', sid)
      .eq('receipt_number', explicitReceipt)
      .eq('status', 'completed')
      .limit(1)
      .maybeSingle()
    if (!existingSaleRes?.error && existingSaleRes?.data?.sale_id != null) {
      const existingSale = existingSaleRes.data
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

  const requestedIds = [...new Set(items.map((item) => dbId(item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id)).filter((v) => v != null))]
  const hasMetadataFallback = items.some((item) => item?.sku || item?.barcode || item?.name)
  if (requestedIds.length === 0 && !hasMetadataFallback) {
    throw Object.assign(new Error('Valid product IDs are required.'), { code: 'INVALID_PAYLOAD' })
  }

  let productRows = []
  if (requestedIds.length > 0) {
    const productsRes = await client
      .from('products')
      .select('product_id,store_id,sku,barcode,name,unit_code,unit_label,conversion_factor,purchase_cost,selling_price')
      .eq('store_id', sid)
      .in('product_id', requestedIds)
    if (productsRes?.error) {
      throw Object.assign(new Error('Could not verify product inventory.'), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
    }
    productRows = productsRes.data || []
  }

  const foundIdSet = new Set(productRows.map((p) => String(p.product_id)))
  const missingAnyLine = items.some((item) => !foundIdSet.has(String(dbId(item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id))))
  if (missingAnyLine && hasMetadataFallback) {
    const allProdRes = await client
      .from('products')
      .select('product_id,store_id,sku,barcode,name,unit_code,unit_label,conversion_factor,purchase_cost,selling_price')
      .eq('store_id', sid)
    if (!allProdRes?.error && Array.isArray(allProdRes.data)) {
      productRows = allProdRes.data
    }
  }

  const resolvedProductIds = [...new Set(productRows.map((p) => dbId(p.product_id)).filter((v) => v != null))]
  const inventoryRes = resolvedProductIds.length > 0
    ? await client
      .from('inventory')
      .select('inventory_id,product_id,store_id,quantity,reorder_level')
      .eq('store_id', sid)
      .in('product_id', resolvedProductIds)
    : { data: [], error: null }

  if (inventoryRes?.error) {
    throw Object.assign(new Error('Could not verify product inventory.'), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
  }

  const productsById = new Map(productRows.map((p) => [String(p.product_id), p]))
  const inventoryByProductId = new Map((inventoryRes.data || []).map((inv) => [String(inv.product_id), inv]))

  const findProductForLine = (item) => {
    const rawPid = dbId(item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id)
    if (rawPid != null && productsById.has(String(rawPid))) {
      return productsById.get(String(rawPid))
    }
    const cleanBarcode = typeof item.barcode === 'string' ? item.barcode.trim() : ''
    if (cleanBarcode) {
      const match = productRows.find((p) => String(p.barcode || '').trim() === cleanBarcode)
      if (match) return match
    }
    const cleanSku = typeof item.sku === 'string' ? item.sku.trim().toLowerCase() : ''
    if (cleanSku) {
      const match = productRows.find((p) => String(p.sku || '').trim().toLowerCase() === cleanSku)
      if (match) return match
    }
    const cleanName = typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
    if (cleanName) {
      const matches = productRows.filter((p) => String(p.name || '').trim().toLowerCase() === cleanName)
      if (matches.length === 1) return matches[0]
    }
    return null
  }

  const pendingDeductions = new Map()
  const preparedLines = []
  let subtotal = 0

  for (const item of items) {
    const product = findProductForLine(item)
    if (!product) {
      const rawPid = item.productId ?? item.product_id ?? item.expected_variant_id ?? item.unit_id ?? item.name ?? 'unknown'
      throw Object.assign(new Error(`Product ${rawPid} was not matched in store ${sid}.`), { code: 'PRODUCT_NOT_MATCHED' })
    }
    const pid = dbId(product.product_id)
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
    if (item.expectedVersion != null && inv && Number(item.expectedVersion) !== Number(inv.reorder_level ?? 0) && item.strictVersion === true) {
      throw Object.assign(new Error('STOCK_VERSION_CONFLICT'), { code: 'STOCK_VERSION_CONFLICT' })
    }

    pendingDeductions.set(String(pid), nextDeduction)
    const lineTotal = roundMoney(qty * unitPrice)
    subtotal = roundMoney(subtotal + lineTotal)

    preparedLines.push({
      product,
      inventory: inv || null,
      quantity: qty,
      conversionFactor: factor,
      baseQuantity,
      unitLabelSnapshot: String(
        item.unitLabel
        || item.unit_label
        || normalizeProductUnit(item.unit ?? product.unit_label ?? product.unit_code, 'piece')
        || 'piece',
      ).slice(0, 40),
      unitPrice,
      baseUnitCostSnapshot: product.purchase_cost != null ? Number(product.purchase_cost) : null,
      lineTotal,
    })
  }

  const cleanDiscountType = discountType === 'percent' ? 'percent' : 'fixed'
  const rawDiscount = Math.max(0, Number(discountAmount || 0))
  const computedDiscount = cleanDiscountType === 'percent'
    ? roundMoney((subtotal * Math.min(100, rawDiscount)) / 100)
    : roundMoney(Math.min(subtotal, rawDiscount))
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
    const posRow = await ensurePosRecord(client, {
      storeId: sid,
      userId: uid,
      productId: line.product.product_id,
    })
    if (firstPosId === null) firstPosId = posRow.pos_id

    const saleInsert = await client
      .from('sales')
      .insert({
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
      .select('*')
      .single()

    if (saleInsert?.error || !saleInsert?.data) {
      throw Object.assign(new Error(saleInsert?.error?.message || 'Could not record sale line.'), { code: 'SALE_INSERT_FAILED' })
    }
    insertedSales.push(saleInsert.data)
  }

  for (const [pidKey, deduction] of pendingDeductions.entries()) {
    const inv = inventoryByProductId.get(pidKey)
    const nextQuantity = roundQty(Math.max(0, Number(inv?.quantity ?? 0) - deduction))
    if (inv?.inventory_id != null) {
      const invUpdate = await client
        .from('inventory')
        .update({ quantity: nextQuantity, updated_at: nowIso })
        .eq('inventory_id', inv.inventory_id)
        .eq('store_id', sid)
      if (invUpdate?.error) {
        throw Object.assign(new Error(invUpdate.error.message || 'Could not update inventory.'), { code: 'INVENTORY_UPDATE_FAILED' })
      }
    } else {
      const invInsert = await client
        .from('inventory')
        .insert({
          product_id: dbId(pidKey),
          store_id: sid,
          quantity: nextQuantity,
          reorder_level: 0,
          updated_at: nowIso,
        })
      if (invInsert?.error) {
        throw Object.assign(new Error(invInsert.error.message || 'Could not insert inventory.'), { code: 'INVENTORY_UPDATE_FAILED' })
      }
    }
  }

  let utangRow = null
  if (cleanMethod === 'credit' && insertedSales[0]?.sale_id != null) {
    const customerName = String(utangCustomer?.customerName || utangCustomer?.name || 'Customer').trim().slice(0, 120)
    const dbContact = toDbPhMobile(utangCustomer?.contactNumber || utangCustomer?.contact)
    const principalAmount = roundMoney(Math.max(0, totalAmount - Number(utangCustomer?.paidAmount || 0)))
    const paidAmount = roundMoney(Number(utangCustomer?.paidAmount || 0))
    const utangStatus = principalAmount <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid'
    const utangRes = await client
      .from('utang')
      .insert({
        sale_id: insertedSales[0].sale_id,
        customer_name: customerName,
        contact_number: dbContact,
        address: String(utangCustomer?.address || '').trim().slice(0, 300),
        credit_limit: utangCustomer?.creditLimit != null ? Number(utangCustomer.creditLimit) : null,
        principal_amount: principalAmount,
        paid_amount: paidAmount,
        payment_amount: paidAmount,
        payment_method: paidAmount > 0 ? (utangCustomer?.paymentMethod || 'cash') : null,
        reference_number: utangCustomer?.referenceNumber || null,
        paid_at: paidAmount > 0 ? nowIso : null,
        status: utangStatus,
        due_date: utangCustomer?.dueDate || null,
        notes: utangCustomer?.notes ? String(utangCustomer.notes).slice(0, 300) : null,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single()
    if (!utangRes?.error && utangRes?.data) {
      utangRow = sanitizeUtangRow(utangRes.data)
    }
  }

  const syncInsert = await client
    .from('sync')
    .insert({
      store_id: sid,
      pos_id: firstPosId,
      entity_type: 'sale',
      status: 'synced',
      created_at: nowIso,
      synced_at: nowIso,
    })
    .select('*')
    .single()

  if (syncInsert?.error) {
    throw Object.assign(new Error(syncInsert.error.message || 'Could not record sync entry.'), { code: 'SYNC_INSERT_FAILED' })
  }

  const primarySale = insertedSales[0]
  return {
    status: 'applied',
    sale_id: primarySale.sale_id,
    receipt_number: finalReceiptNumber,
    total: totalAmount.toFixed(2),
    totalCentavos: Math.round(totalAmount * 100),
    changeCentavos: Math.round(changeAmount * 100),
    lines: insertedSales.map((row) => sanitizeSaleRow(row, role)),
    sync: syncInsert.data || null,
    ...(utangRow ? { utang: utangRow } : {}),
  }
}

export function buildStorageObjectPath(prefix, storeId, fileNameOrExt = 'png', uniqueId = Date.now()) {
  const cleanExt = String(fileNameOrExt || 'png').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'png'
  const cleanUid = String(uniqueId).replace(/[^a-zA-Z0-9_-]/g, '')
  return `${storeId}/${prefix}-${cleanUid}.${cleanExt}`
}

export async function ensureStorageBucket(client, bucket, { publicBucket = true } = {}) {
  if (!client?.storage || !bucket) return
  if (typeof client.storage.getBucket === 'function' && typeof client.storage.createBucket === 'function') {
    const existing = await client.storage.getBucket(bucket).catch(() => null)
    const notFound = existing?.error && /not\s*found|404|does not exist/i.test(String(existing.error.message || existing.error.statusCode || ''))
    if (notFound || (!existing?.data && existing?.error)) {
      const created = await client.storage.createBucket(bucket, { public: publicBucket }).catch(() => null)
      if (created?.error && !/already\s*exists|409/i.test(String(created.error.message || created.error.statusCode || ''))) {
        throw Object.assign(new Error(created.error.message || `Could not create storage bucket ${bucket}.`), { code: 'STORAGE_BUCKET_FAILED' })
      }
    }
  }
}

export async function uploadToStorageBucket(client, { bucket, path, buffer, contentType, publicBucket = true }) {
  if (!client?.storage) {
    throw Object.assign(new Error('Supabase Storage client is unavailable.'), { code: 'STORAGE_UNAVAILABLE' })
  }
  await ensureStorageBucket(client, bucket, { publicBucket })
  const { error } = await client.storage
    .from(bucket)
    .upload(path, buffer, { contentType, upsert: true })
  if (error) {
    throw Object.assign(new Error(error.message || `Could not upload object to ${bucket}.`), { code: 'STORAGE_UPLOAD_FAILED' })
  }
  return path
}

export async function removeFromStorageBucket(client, { bucket, path }) {
  if (!client?.storage || !path) return
  await client.storage.from(bucket).remove([path]).catch(() => {})
}

export async function createSignedStorageUrl(client, { bucket, path, expiresIn = 3600 }) {
  const clean = typeof path === 'string' ? path.trim() : ''
  if (!clean) return null
  if (/^(?:https?:\/\/|data:image\/)/i.test(clean)) return clean
  if (!client?.storage) return null
  const { data, error } = await client.storage.from(bucket).createSignedUrl(clean, expiresIn).catch(() => ({}))
  if (!error && data?.signedUrl) return data.signedUrl
  if (typeof client.storage.from(bucket).getPublicUrl === 'function') {
    const pub = client.storage.from(bucket).getPublicUrl(clean)
    if (pub?.data?.publicUrl) return pub.data.publicUrl
  }
  return null
}

export async function attachProductImageUrls(client, rows = [], { bucket = PRODUCT_IMAGE_BUCKET, expiresIn = 3600 } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return rows || []
  const uniquePaths = [...new Set(
    rows
      .map((row) => (typeof row?.image_path === 'string' ? row.image_path.trim() : ''))
      .filter(Boolean),
  )]
  if (uniquePaths.length === 0) {
    return rows.map((row) => ({ ...row, imageUrl: null, image_url: null }))
  }
  const urlByPath = new Map()
  await Promise.all(
    uniquePaths.map(async (imgPath) => {
      const url = await createSignedStorageUrl(client, { bucket, path: imgPath, expiresIn }).catch(() => null)
      urlByPath.set(imgPath, url || null)
    }),
  )
  return rows.map((row) => {
    const clean = typeof row?.image_path === 'string' ? row.image_path.trim() : ''
    const resolvedUrl = clean ? (urlByPath.get(clean) || null) : null
    return {
      ...row,
      imageUrl: resolvedUrl,
      image_url: resolvedUrl,
    }
  })
}

export function validateAndConvertMobile(value) {
  const normalized = normalizePhMobile(value)
  if (!normalized) return null
  return {
    e164: normalized,
    dbBigInt: toDbPhMobile(normalized),
  }
}
