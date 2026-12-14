import { getStoreAppRecords, getStoreCatalog, getStoreSales } from '../database/localDb'
import { toBigIntId } from '../database/deviceIdentity'
import { getLocalScope } from '../database/localScope'
import { fromDbPhMobile } from '../utils/phMobile'
import { listStaff } from './staffManagement'
import { createExpressSyncClient, shouldUseExpressSyncClient } from './expressSyncClient'
import { getSyncDiagnostics, isHostedSyncEnabled, syncService } from './sync'
import { supabase } from './supabase'
import { getCachedStoreProfile, resolveCashierDisplayName } from './storeProfile'
import { getLowStockThreshold } from './stockValidation'

function toDbId(value) {
  return toBigIntId(value) ?? value
}

export const BUSINESS_TIMEZONE = 'Asia/Manila'

export const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 days' },
  { id: 'last30', label: 'Last 30 days' },
  { id: 'thisMonth', label: 'This month' },
  { id: 'custom', label: 'Custom range' },
]

const manilaDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const manilaHourFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  hour: 'numeric',
  hour12: false,
})

const manilaDisplayDateFormatter = new Intl.DateTimeFormat('en-PH', {
  timeZone: BUSINESS_TIMEZONE,
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

export function toManilaDateKey(input) {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return null
  return manilaDateFormatter.format(date)
}

export function toManilaHour(input) {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return null
  const hour = Number(manilaHourFormatter.format(date))
  return Number.isFinite(hour) ? hour % 24 : null
}

function manilaStartOfDayMs(dateKey) {
  return Date.parse(`${dateKey}T00:00:00+08:00`)
}

function manilaEndOfDayMs(dateKey) {
  return Date.parse(`${dateKey}T23:59:59.999+08:00`)
}

function addDaysToKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const yyyy = utc.getUTCFullYear()
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(utc.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export function resolveDateRange(preset = 'last30', customStart = '', customEnd = '', now = new Date()) {
  const todayKey = toManilaDateKey(now) || '2026-11-23'
  let startKey = todayKey
  let endKey = todayKey

  if (preset === 'today') {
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
  } else if (preset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(customStart) && /^\d{4}-\d{2}-\d{2}$/.test(customEnd)) {
    startKey = customStart <= customEnd ? customStart : customEnd
    endKey = customStart <= customEnd ? customEnd : customStart
  } else {
    startKey = addDaysToKey(todayKey, -29)
    endKey = todayKey
  }

  const startMs = manilaStartOfDayMs(startKey)
  const endMs = manilaEndOfDayMs(endKey)
  const spanDays = Math.max(1, Math.round((endMs - startMs + 1) / 86_400_000))
  const prevEndKey = addDaysToKey(startKey, -1)
  const prevStartKey = addDaysToKey(prevEndKey, -(spanDays - 1))
  const prevStartMs = manilaStartOfDayMs(prevStartKey)
  const prevEndMs = manilaEndOfDayMs(prevEndKey)

  const startLabel = manilaDisplayDateFormatter.format(new Date(startMs))
  const endLabel = manilaDisplayDateFormatter.format(new Date(endMs))

  return {
    preset,
    startKey,
    endKey,
    startMs,
    endMs,
    prevStartKey,
    prevEndKey,
    prevStartMs,
    prevEndMs,
    spanDays,
    label: startKey === endKey ? startLabel : `${startLabel} – ${endLabel}`,
  }
}

function inRangeMs(isoOrDate, startMs, endMs) {
  const ts = Date.parse(isoOrDate)
  return Number.isFinite(ts) && ts >= startMs && ts <= endMs
}

function pctChange(current, previous) {
  if (previous === null || previous === undefined || current === null || current === undefined) return null
  if (previous === 0) return current > 0 ? 100 : 0
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10
}

function toCentavosSafe(numericPesos) {
  const n = Number(numericPesos)
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100)
}

function staffCacheKey(storeId) {
  return `grosari:staff-cache:v1:${storeId}`
}

function loadCachedStaff(storeId) {
  try {
    const raw = globalThis.localStorage?.getItem(staffCacheKey(storeId))
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function saveCachedStaff(storeId, memberships) {
  try {
    if (Array.isArray(memberships)) {
      globalThis.localStorage?.setItem(staffCacheKey(storeId), JSON.stringify(memberships))
    }
  } catch {
    /* ignore */
  }
}

async function safeCloudQuery(promiseFn) {
  try {
    const res = await promiseFn()
    if (!res || res.error || !Array.isArray(res.data)) return []
    return res.data
  } catch {
    return []
  }
}

function isPendingRecord(record) {
  return record?.syncStatus === 'PENDING_SYNC' || record?.syncStatus === 'LOCAL_PENDING'
}

export function computeGcashSummary(records = [], { includePendingAsConfirmed = false } = {}) {
  let cashInCentavos = 0
  let cashOutCentavos = 0
  let serviceFeesCentavos = 0
  let count = 0
  let pendingCount = 0
  let pendingCashInCentavos = 0
  let pendingCashOutCentavos = 0
  let pendingServiceFeesCentavos = 0

  for (const g of records || []) {
    const normKind = String(g?.kind || '').toLowerCase().replace(/\s+/g, '-')
    if (normKind !== 'cash-in' && normKind !== 'cash-out') continue
    const principal = Number.isSafeInteger(g.amountCentavos) ? g.amountCentavos : 0
    const fee = Number.isSafeInteger(g.serviceFeeCentavos) ? g.serviceFeeCentavos : 0
    if (isPendingRecord(g) && !includePendingAsConfirmed) {
      pendingCount += 1
      if (normKind === 'cash-in') pendingCashInCentavos += principal
      else pendingCashOutCentavos += principal
      pendingServiceFeesCentavos += fee
      continue
    }
    count += 1
    if (normKind === 'cash-in') cashInCentavos += principal
    else cashOutCentavos += principal
    serviceFeesCentavos += fee
  }

  return {
    cashInCentavos,
    cashOutCentavos,
    serviceFeesCentavos,
    count,
    pendingCount,
    pendingCashInCentavos,
    pendingCashOutCentavos,
    pendingServiceFeesCentavos,
  }
}

const DATASET_CACHE_TTL_MS = 15_000
const datasetMemoryCache = new Map()

export function invalidateAnalyticsCache(storeId = null) {
  if (!storeId) {
    datasetMemoryCache.clear()
    return
  }
  for (const key of datasetMemoryCache.keys()) {
    if (key.startsWith(`${storeId}:`)) datasetMemoryCache.delete(key)
  }
}

if (typeof window !== 'undefined') {
  const clearAllAnalyticsCache = () => invalidateAnalyticsCache()
  window.addEventListener('grosari:sync-completed', clearAllAnalyticsCache)
  window.addEventListener('grosari:remote-sync', clearAllAnalyticsCache)
  window.addEventListener('grosari:store-profile-updated', clearAllAnalyticsCache)
}

export async function loadStoreAnalyticsDataset({ user, client = supabase, forceRefresh = false } = {}) {
  const scope = getLocalScope(user)
  const cacheEntry = datasetMemoryCache.get(scope.scopeKey)
  if (
    !forceRefresh &&
    client === supabase &&
    cacheEntry &&
    Date.now() - cacheEntry.cachedAt < DATASET_CACHE_TTL_MS
  ) {
    return {
      ...cacheEntry.dataset,
      timing: { ...cacheEntry.dataset.timing, fromCache: true },
    }
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const isOwner = scope.storeRole === 'owner'
  const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  const hosted = isHostedSyncEnabled()

  const [localSales, localProducts, appRecords, pendingCount, cachedProfile] = await Promise.all([
    getStoreSales(user),
    getStoreCatalog(user),
    getStoreAppRecords(user),
    syncService.pendingCount(user).catch(() => 0),
    getCachedStoreProfile(user).catch(() => null),
  ])

  const diagnostics = getSyncDiagnostics(user)

  let memberships = isOwner ? loadCachedStaff(scope.storeId) : []
  let storeRecord = null
  let cloudProducts = []
  let cloudInventory = []
  let cloudSalesRows = []
  let cloudUtangRows = []
  let cloudGcash = []
  let cloudEload = []

  if (isOwner && !hosted) {
    try {
      const staffResult = await listStaff({ user })
      if (Array.isArray(staffResult?.memberships)) {
        memberships = staffResult.memberships
        saveCachedStaff(scope.storeId, memberships)
      }
    } catch {
      /* retain cached staff */
    }
  }

  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client

  if (hosted && online && activeClient?.from) {
    if (isOwner) {
      try {
        const staffResult = await listStaff({ user, client: activeClient })
        if (Array.isArray(staffResult?.memberships)) {
          memberships = staffResult.memberships
          saveCachedStaff(scope.storeId, memberships)
        }
      } catch {
        /* retain cached staff */
      }
    }

    const sid = toDbId(scope.storeId)
    const productCols = isOwner
      ? 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
      : 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
    const saleCols = isOwner
      ? 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,base_unit_cost_snapshot,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,gcash_reference,status,created_at,pos!inner(pos_id,store_id,user_id,product_id)'
      : 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,gcash_reference,status,created_at,pos!inner(pos_id,store_id,user_id,product_id)'
    const eloadCols = isOwner
      ? 'eload_id,network,mobile_number,promo_name,load_amount,cost,service_fee,reference_number,created_at'
      : 'eload_id,network,mobile_number,promo_name,load_amount,service_fee,reference_number,created_at'

    const [
      storeRows,
      productRows,
      inventoryRows,
      salesRows,
      utangRows,
      gcashRows,
      eloadRows,
    ] = await Promise.all([
      safeCloudQuery(() =>
        activeClient
          .from('store')
          .select('store_id,user_id,store_name,owner_name,business_type,address,contact_number,receipt_message,gcash_account_name,gcash_qr_path,timezone,currency,created_at,updated_at')
          .eq('store_id', sid)
          .limit(1),
      ),
      safeCloudQuery(() => activeClient.from('products').select(productCols).eq('store_id', sid)),
      safeCloudQuery(() => activeClient.from('inventory').select('inventory_id,product_id,store_id,quantity,reorder_level,updated_at').eq('store_id', sid)),
      safeCloudQuery(() =>
        activeClient
          .from('sales')
          .select(saleCols)
          .eq('pos.store_id', sid)
          .eq('status', 'completed')
          .order('sale_id', { ascending: false }),
      ),
      safeCloudQuery(() =>
        activeClient
          .from('utang')
          .select('utang_id,sale_id,customer_name,contact_number,address,credit_limit,principal_amount,paid_amount,payment_amount,payment_method,reference_number,paid_at,status,due_date,notes,created_at,updated_at,sales!inner(sale_id,pos!inner(store_id))')
          .eq('sales.pos.store_id', sid),
      ),
      safeCloudQuery(() =>
        activeClient
          .from('gcash')
          .select('gcash_id,option,customer_name,mobile_number,principal_amount,service_fee,reference_number,occurred_at,created_at')
          .order('gcash_id', { ascending: false }),
      ),
      safeCloudQuery(() => activeClient.from('eload').select(eloadCols).order('eload_id', { ascending: false })),
    ])

    storeRecord = storeRows[0] || null
    cloudProducts = productRows
    cloudInventory = inventoryRows
    cloudSalesRows = salesRows
    cloudUtangRows = utangRows
    cloudGcash = gcashRows
    cloudEload = eloadRows
  }

  const inventoryByProductId = new Map(cloudInventory.map((inv) => [String(inv.product_id), inv]))
  const productsMap = new Map()
  cloudProducts.forEach((p) => {
    const idStr = String(p.product_id)
    const inv = inventoryByProductId.get(idStr)
    const priceCentavos = toCentavosSafe(p.selling_price)
    const unitLabel = p.unit_label || 'Piece'
    const unitCode = p.unit_code || 'pc'
    productsMap.set(idStr, {
      id: idStr,
      serverProductId: p.product_id,
      storeId: String(p.store_id),
      category: p.category || 'Others',
      sku: p.sku || '',
      name: p.name || '',
      description: p.description || '',
      barcode: p.barcode || '',
      stockBase: inv ? Number(inv.quantity || 0) : 0,
      reorderLevel: inv?.reorder_level ?? 0,
      priceCentavos,
      sellingPriceCentavos: priceCentavos,
      ...(isOwner && p.purchase_cost != null ? { costCentavos: toCentavosSafe(p.purchase_cost) } : {}),
      supplier: p.supplier || '',
      expirationDate: p.expiration_date || null,
      imagePath: p.image_path || null,
      baseUnit: unitLabel,
      units: [
        {
          id: `unit:${idStr}`,
          label: unitLabel,
          code: unitCode,
          factor: Number(p.conversion_factor || 1),
          priceCentavos,
          allowFraction: false,
        },
      ],
      createdAt: p.created_at,
      updatedAt: p.updated_at || inv?.updated_at || p.created_at,
    })
  })
  localProducts.forEach((p) => {
    const key = String(p.serverProductId ?? p.id)
    if (isOwner) {
      if (!productsMap.has(key)) productsMap.set(key, p)
      return
    }
    const { costCentavos: _cost, purchase_cost: _purchaseCost, ...sanitized } = p
    if (!productsMap.has(key)) {
      productsMap.set(key, sanitized)
    }
  })
  const products = [...productsMap.values()]

  const productById = new Map()
  for (const product of products) {
    productById.set(String(product.id), product)
    if (product.serverProductId != null) productById.set(String(product.serverProductId), product)
    if (product.serverVariantId) productById.set(String(product.serverVariantId), product)
    if (product.catalogProductId) productById.set(String(product.catalogProductId), product)
  }

  const cloudSalesByReceipt = new Map()
  cloudSalesRows.forEach((row) => {
    if (row.status && row.status !== 'completed') return
    const key = row.receipt_number || `sale:${row.sale_id}`
    const actorId = row.pos?.user_id != null ? String(row.pos.user_id) : null
    const productId = row.pos?.product_id != null ? String(row.pos.product_id) : null
    const item = {
      key: String(row.sale_id),
      productId,
      name: row.product_name_snapshot || 'Item',
      unitLabel: row.unit_label_snapshot || 'Piece',
      quantity: Number(row.quantity || 0),
      conversionFactor: Number(row.conversion_factor || 1),
      unitPriceCentavos: toCentavosSafe(row.unit_price),
      subtotalCentavos: toCentavosSafe(row.line_total),
      ...(isOwner && row.base_unit_cost_snapshot != null
        ? { baseCostCentavos: toCentavosSafe(row.base_unit_cost_snapshot) }
        : {}),
    }
    const existing = cloudSalesByReceipt.get(key)
    if (!existing) {
      cloudSalesByReceipt.set(key, {
        id: row.sale_id,
        serverSaleId: row.sale_id,
        storeId: String(row.pos?.store_id ?? scope.storeId),
        userId: actorId,
        actorId,
        receiptNumber: key,
        status: row.status || 'completed',
        createdAt: row.created_at,
        subtotalCentavos: toCentavosSafe(row.subtotal),
        discountCentavos: toCentavosSafe(row.discount_amount),
        totalCentavos: toCentavosSafe(row.total_amount),
        amountReceivedCentavos: toCentavosSafe(row.amount_tendered),
        changeCentavos: toCentavosSafe(row.change_amount),
        paymentMethod: row.payment_method || 'cash',
        gcashReference: row.gcash_reference || '',
        syncStatus: 'SYNCED',
        source: 'cloud',
        items: [item],
      })
    } else {
      existing.items.push(item)
    }
  })

  const salesMap = new Map()
  cloudSalesByReceipt.forEach((sale, key) => {
    salesMap.set(key, sale)
  })
  localSales.forEach((sale) => {
    if (sale.status && sale.status !== 'completed') return
    const key = sale.receiptNumber || sale.serverReceiptNumber || `local:${sale.id}`
    if (!salesMap.has(key)) {
      salesMap.set(key, sale)
    }
  })
  const sales = [...salesMap.values()]

  const enrichedSales = sales.map((sale) => ({
    ...sale,
    cashier: {
      ...(sale.cashier || {}),
      id: sale.actorId || sale.cashier?.id || sale.userId,
      name: resolveCashierDisplayName({
        actorId: sale.actorId || sale.cashier?.id || sale.userId,
        rawName: sale.cashier?.name,
        user,
        storeId: scope.storeId,
      }),
    },
    items: (Array.isArray(sale.items) ? sale.items : []).map((item) => {
      let baseCostCentavos = isOwner ? (item.baseCostCentavos ?? null) : null
      if (isOwner && baseCostCentavos === null && item.productId != null) {
        const prod = productById.get(String(item.productId))
        if (prod && Number.isSafeInteger(prod.costCentavos)) {
          baseCostCentavos = prod.costCentavos
        }
      }
      if (!isOwner) {
        const rest = { ...item }
        delete rest.baseCostCentavos
        delete rest.base_unit_cost_snapshot
        return rest
      }
      return {
        ...item,
        baseCostCentavos,
      }
    }),
  }))

  // Merge cloud & local customers derived from `utang`
  const localCustomers = appRecords.filter((r) => r.type === 'customer')
  const customerMap = new Map()
  cloudUtangRows.forEach((u) => {
    const idStr = String(u.utang_id)
    const nameKey = `cust:${String(u.customer_name || idStr).toLowerCase()}`
    if (!customerMap.has(nameKey)) {
      customerMap.set(nameKey, {
        id: idStr,
        name: u.customer_name || 'Customer',
        contact: fromDbPhMobile(u.contact_number) || '',
        address: u.address || '',
        creditLimitCentavos: u.credit_limit != null ? toCentavosSafe(u.credit_limit) : null,
        createdAt: u.created_at,
        source: 'cloud',
      })
    }
  })
  localCustomers.forEach((c) => {
    const nameKey = `cust:${String(c.name || c.id).toLowerCase()}`
    if (!customerMap.has(nameKey)) {
      customerMap.set(nameKey, {
        id: c.id,
        name: c.name,
        contact: c.contact || '',
        address: c.address || '',
        creditLimitCentavos: null,
        createdAt: c.createdAt,
        source: 'local',
      })
    }
  })

  // Merge cloud & local GCash records (principal separate from service_fee)
  const localGcash = appRecords.filter((r) => r.type === 'gcash')
  const gcashMap = new Map()
  cloudGcash.forEach((g) => {
    const k = String(g.gcash_id ?? g.id)
    gcashMap.set(k, {
      id: k,
      kind: g.option === 'cash_out' ? 'cash-out' : 'cash-in',
      name: g.customer_name,
      phone: fromDbPhMobile(g.mobile_number) || '',
      amountCentavos: toCentavosSafe(g.principal_amount),
      serviceFeeCentavos: toCentavosSafe(g.service_fee),
      reference: g.reference_number || '',
      transactionAt: g.occurred_at || g.created_at,
      createdAt: g.created_at,
      source: 'cloud',
    })
  })
  localGcash.forEach((g) => {
    const k = g.serverId != null ? String(g.serverId) : (g.operationId || `local:${g.id}`)
    if (!gcashMap.has(k)) {
      gcashMap.set(k, {
        ...g,
        kind: String(g.kind || '').toLowerCase().replace(/\s+/g, '-'),
        serviceFeeCentavos: Number.isSafeInteger(g.serviceFeeCentavos) ? g.serviceFeeCentavos : 0,
        source: 'local',
      })
    }
  })

  // Merge cloud & local E-load records
  const localEload = appRecords.filter((r) => r.type === 'eload')
  const eloadMap = new Map()
  cloudEload.forEach((e) => {
    const k = String(e.eload_id ?? e.id)
    const loadAmountCentavos = toCentavosSafe(e.load_amount)
    const serviceFeeCentavos = toCentavosSafe(e.service_fee)
    const costCentavos = isOwner && e.cost != null ? toCentavosSafe(e.cost) : null
    const earningsCentavos = isOwner && costCentavos !== null
      ? Math.max(0, loadAmountCentavos + serviceFeeCentavos - costCentavos)
      : serviceFeeCentavos
    eloadMap.set(k, {
      id: k,
      kind: e.network,
      name: fromDbPhMobile(e.mobile_number) || String(e.mobile_number || ''),
      promoName: e.promo_name || '',
      amountCentavos: loadAmountCentavos,
      serviceFeeCentavos,
      ...(isOwner && costCentavos !== null ? { costCentavos } : {}),
      earningsCentavos,
      reference: e.reference_number || '',
      createdAt: e.created_at,
      source: 'cloud',
    })
  })
  localEload.forEach((e) => {
    const k = e.serverId != null ? String(e.serverId) : (e.operationId || `local:${e.id}`)
    if (!eloadMap.has(k)) {
      const amountCentavos = e.amountCentavos || 0
      const costCentavos = isOwner && Number.isSafeInteger(e.costCentavos) ? e.costCentavos : null
      eloadMap.set(k, {
        ...e,
        costCentavos,
        earningsCentavos: costCentavos !== null
          ? Math.max(0, amountCentavos + (e.serviceFeeCentavos || 0) - costCentavos)
          : (Number.isSafeInteger(e.serviceFeeCentavos) ? e.serviceFeeCentavos : null),
        source: 'local',
      })
    }
  })

  // Expenses remain local-only if recorded offline/local-mode (Owner-only)
  const localExpenses = isOwner ? appRecords.filter((r) => r.type === 'expense') : []
  const expenseMap = new Map()
  localExpenses.forEach((ex) => {
    const k = ex.operationId || `local:${ex.id}`
    if (!expenseMap.has(k)) {
      expenseMap.set(k, { ...ex, source: 'local' })
    }
  })

  // Merge Utang (10-table `utang` + local appRecords utang)
  const localUtang = appRecords.filter((r) => r.type === 'utang')
  const creditDebts = []
  const creditPayments = []
  cloudUtangRows.forEach((u) => {
    const utangIdStr = String(u.utang_id)
    const principalCentavos = toCentavosSafe(u.principal_amount)
    const paidCentavos = toCentavosSafe(u.paid_amount)
    const paymentAmtCentavos = toCentavosSafe(u.payment_amount ?? u.paid_amount)
    creditDebts.push({
      id: utangIdStr,
      customerId: utangIdStr,
      customerName: u.customer_name || 'Customer',
      contact: fromDbPhMobile(u.contact_number) || '',
      amountCentavos: principalCentavos,
      paidCentavos,
      status: u.status || 'unpaid',
      dueOn: u.due_date || null,
      createdAt: u.created_at,
      source: 'cloud',
    })
    if (paidCentavos > 0 && paymentAmtCentavos > 0) {
      creditPayments.push({
        id: `${utangIdStr}:pay`,
        customerId: utangIdStr,
        customerName: u.customer_name || 'Customer',
        amountCentavos: paidCentavos,
        method: u.payment_method || 'cash',
        reference: u.reference_number || '',
        createdAt: u.paid_at || u.updated_at || u.created_at,
        source: 'cloud',
      })
    }
  })
  localUtang.forEach((u) => {
    if (u.kind === 'payment') {
      creditPayments.push({
        id: `local-${u.id}`,
        customerId: u.customerId || u.name,
        customerName: u.name || 'Customer',
        amountCentavos: u.amountCentavos || 0,
        method: u.method || 'cash',
        createdAt: u.createdAt,
        source: 'local',
      })
    } else if (u.utangId == null && u.serverSaleId == null) {
      creditDebts.push({
        id: `local-${u.id}`,
        customerId: u.customerId || u.name,
        customerName: u.name || 'Customer',
        amountCentavos: u.amountCentavos || 0,
        paidCentavos: u.paidCentavos ?? (u.status === 'paid' ? (u.amountCentavos || 0) : 0),
        dueOn: u.dueOn || null,
        createdAt: u.createdAt,
        source: 'local',
      })
    }
  })

  // Local stock history
  const localStockHistory = appRecords.filter((r) => r.type === 'stock')
  const stockMovements = localStockHistory
    .map((h) => ({
      id: `local-${h.id}`,
      productId: h.productId,
      productName: h.productName || 'Product',
      action: h.action || 'adjustment',
      quantityDelta: Number(h.quantity || 0),
      unit: h.unit || '',
      note: h.note || '',
      createdAt: h.createdAt,
      source: 'local',
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))

  const storeMeta = {
    id: scope.storeId,
    name: storeRecord?.store_name || cachedProfile?.storeName || user?.storeName || '',
    ownerName: storeRecord?.owner_name || cachedProfile?.owner || '',
    address: storeRecord?.address || cachedProfile?.address || '',
    contact: fromDbPhMobile(storeRecord?.contact_number) || storeRecord?.contact_number || cachedProfile?.contact || '',
    receiptMessage: storeRecord?.receipt_message || cachedProfile?.receiptMessage || 'Maraming salamat po!',
    timezone: storeRecord?.timezone || cachedProfile?.timezone || BUSINESS_TIMEZONE,
  }

  const elapsedMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 10) / 10
  const datasetResult = {
    scope,
    isOwner,
    online,
    hosted,
    pendingCount,
    lastSyncedAt: diagnostics?.lastSyncedAt || null,
    lastErrorCode: diagnostics?.lastErrorCode || null,
    store: storeMeta,
    products,
    sales: enrichedSales,
    customers: [...customerMap.values()],
    gcash: [...gcashMap.values()],
    eload: [...eloadMap.values()],
    expenses: [...expenseMap.values()],
    creditDebts,
    creditPayments,
    stockMovements,
    memberships,
    timing: { loadMs: elapsedMs, fromCache: false },
  }

  if (client === supabase) {
    datasetMemoryCache.set(scope.scopeKey, { cachedAt: Date.now(), dataset: datasetResult })
  }

  return datasetResult
}

export function computeAnalyticsSnapshot(dataset, range) {
  const computeStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const {
    hosted,
    isOwner,
    online,
    pendingCount,
    lastSyncedAt,
    products,
    sales,
    customers,
    gcash,
    eload,
    expenses,
    creditDebts,
    creditPayments,
    stockMovements,
    memberships,
  } = dataset
  const localOnly = hosted === false
  const isPending = (record) => !localOnly && isPendingRecord(record)

  const productById = new Map()
  products.forEach((p) => {
    productById.set(p.id, p)
    if (p.serverVariantId) productById.set(p.serverVariantId, p)
    if (p.catalogProductId) productById.set(p.catalogProductId, p)
  })

  const filterWindow = (items, field = 'createdAt', startMs = range.startMs, endMs = range.endMs) =>
    items.filter((item) => inRangeMs(item[field] || item.createdAt, startMs, endMs))

  const curSales = filterWindow(sales, 'createdAt', range.startMs, range.endMs).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  const prevSales = filterWindow(sales, 'createdAt', range.prevStartMs, range.prevEndMs)

  const curGcash = filterWindow(gcash, 'transactionAt', range.startMs, range.endMs).sort((a, b) => String(b.transactionAt || b.createdAt).localeCompare(String(a.transactionAt || a.createdAt)))
  const prevGcash = filterWindow(gcash, 'transactionAt', range.prevStartMs, range.prevEndMs)

  const curEload = filterWindow(eload, 'createdAt', range.startMs, range.endMs).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  const prevEload = filterWindow(eload, 'createdAt', range.prevStartMs, range.prevEndMs)

  const curExpenses = filterWindow(expenses, 'createdAt', range.startMs, range.endMs).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  const prevExpenses = filterWindow(expenses, 'createdAt', range.prevStartMs, range.prevEndMs)

  const curCreditIssued = filterWindow(creditDebts, 'createdAt', range.startMs, range.endMs)
  const curCreditPaid = filterWindow(creditPayments, 'createdAt', range.startMs, range.endMs)
  const prevCreditPaid = filterWindow(creditPayments, 'createdAt', range.prevStartMs, range.prevEndMs)

  const curMovements = filterWindow(stockMovements, 'createdAt', range.startMs, range.endMs)

  const isCompletedSale = (s) => !isPending(s) && (s.status == null || s.status === 'completed')
  const confirmedCurSales = curSales.filter(isCompletedSale)
  const pendingCurSales = curSales.filter(isPending)
  const confirmedPrevSales = prevSales.filter(isCompletedSale)
  const confirmedCurExpenses = curExpenses.filter((e) => !isPending(e))
  const confirmedPrevExpenses = prevExpenses.filter((e) => !isPending(e))
  const confirmedCurEload = curEload.filter((e) => !isPending(e))
  const confirmedPrevEload = prevEload.filter((e) => !isPending(e))

  // Core Sales KPIs (authoritative confirmed totals; pending offline sales tracked separately)
  const totalSalesCentavos = confirmedCurSales.reduce((s, row) => s + (row.totalCentavos || 0), 0)
  const pendingSalesCentavos = pendingCurSales.reduce((s, row) => s + (row.totalCentavos || 0), 0)
  const prevTotalSalesCentavos = confirmedPrevSales.reduce((s, row) => s + (row.totalCentavos || 0), 0)
  const totalDiscountsCentavos = confirmedCurSales.reduce((s, row) => s + (row.discountCentavos || 0), 0)
  const completedTransactions = confirmedCurSales.length
  const prevTransactions = confirmedPrevSales.length
  const avgTransactionCentavos = completedTransactions ? Math.round(totalSalesCentavos / completedTransactions) : 0
  const prevAvgTransactionCentavos = prevTransactions ? Math.round(prevTotalSalesCentavos / prevTransactions) : 0

  // Gross Profit (Owner-only, ONLY when valid cost data exists — never fabricated)
  let totalCostCentavos = 0
  let coveredLines = 0
  let totalLines = 0
  if (isOwner) {
    confirmedCurSales.forEach((sale) => {
      (Array.isArray(sale.items) ? sale.items : []).forEach((item) => {
        totalLines += 1
        if (Number.isSafeInteger(item.baseCostCentavos)) {
          const factor = Number(item.conversionFactor || 1)
          const qty = Number(item.quantity || 0)
          totalCostCentavos += Math.round(item.baseCostCentavos * factor * qty)
          coveredLines += 1
        }
      })
    })
  }
  const hasReliableCostData = isOwner && totalLines > 0 && coveredLines === totalLines
  const grossProfitCentavos = hasReliableCostData ? totalSalesCentavos - totalCostCentavos : null

  // Expenses & Net Profit (Owner-only)
  const expensesCentavos = isOwner ? confirmedCurExpenses.reduce((s, r) => s + (r.amountCentavos || 0), 0) : null
  const prevExpensesCentavos = isOwner ? confirmedPrevExpenses.reduce((s, r) => s + (r.amountCentavos || 0), 0) : null

  // GCash metrics via shared summary helper (principal separated from service fees; excludes pending offline)
  const gcashSummary = computeGcashSummary(curGcash, { includePendingAsConfirmed: localOnly })
  const prevGcashSummary = computeGcashSummary(prevGcash, { includePendingAsConfirmed: localOnly })
  const gcashCashInCentavos = gcashSummary.cashInCentavos
  const gcashCashOutCentavos = gcashSummary.cashOutCentavos
  const gcashServiceFeesCentavos = gcashSummary.serviceFeesCentavos
  const prevGcashServiceFeesCentavos = prevGcashSummary.serviceFeesCentavos

  // E-load metrics
  const eloadSalesCentavos = confirmedCurEload.reduce((s, e) => s + (e.amountCentavos || 0), 0)
  const prevEloadSalesCentavos = confirmedPrevEload.reduce((s, e) => s + (e.amountCentavos || 0), 0)
  const eloadEarningsTracked = confirmedCurEload.filter((e) => Number.isSafeInteger(e.earningsCentavos))
  const eloadEarningsCentavos = eloadEarningsTracked.length > 0
    ? eloadEarningsTracked.reduce((s, e) => s + e.earningsCentavos, 0)
    : null

  // Net Profit ONLY when valid accounting cost data exists
  const netProfitCentavos = hasReliableCostData
    ? grossProfitCentavos + gcashServiceFeesCentavos + (eloadEarningsCentavos || 0) - expensesCentavos
    : null

  // Utang overall balances (point-in-time outstanding across all debts - payments)
  const totalDebtIssuedAll = creditDebts.reduce((s, d) => s + (d.amountCentavos || 0), 0)
  const totalDebtPaidViaLegacy = creditDebts.reduce((s, d) => s + (d.paidCentavos || 0), 0)
  const totalPaymentsAll = creditPayments.reduce((s, p) => s + (p.amountCentavos || 0), 0)
  const outstandingUtangCentavos = Math.max(0, totalDebtIssuedAll - Math.max(totalDebtPaidViaLegacy, totalPaymentsAll))
  const creditIssuedCentavos = curCreditIssued.reduce((s, d) => s + (d.amountCentavos || 0), 0)
  const creditCollectionsCentavos = curCreditPaid.reduce((s, p) => s + (p.amountCentavos || 0), 0)
  const prevCreditCollectionsCentavos = prevCreditPaid.reduce((s, p) => s + (p.amountCentavos || 0), 0)

  // Inventory metrics (only use product-specific configured reorderLevel; no silent invented fallback)
  const outOfStockProducts = products.filter((p) => Number(p.stockBase || 0) <= 0)
  const lowStockProducts = products.filter((p) => {
    const stock = Number(p.stockBase || 0)
    const threshold = p.reorderLevel !== null && p.reorderLevel !== undefined ? Number(p.reorderLevel) : null
    return stock <= 0 || (threshold !== null && Number.isFinite(threshold) && threshold > 0 && stock <= threshold)
  })
  const inventoryValueCentavos = isOwner
    ? products.reduce((s, p) => s + (Number.isSafeInteger(p.costCentavos) ? Math.round(p.costCentavos * Number(p.stockBase || 0)) : 0), 0)
    : null
  const todayKey = toManilaDateKey(new Date())
  const thirtyDaysKey = addDaysToKey(todayKey, 30)
  const expiringProducts = products.filter((p) => p.expirationDate && p.expirationDate >= todayKey && p.expirationDate <= thirtyDaysKey)

  // Staff KPIs
  const activeCashiers = isOwner ? memberships.filter((m) => m.role === 'cashier' && m.status === 'active').length : null
  const disabledCashiers = isOwner ? memberships.filter((m) => m.role === 'cashier' && m.status !== 'active').length : null

  // --- SERIES BUILDERS FOR CHARTS (Phase 7 A - I) ---
  // Daily timeline in Asia/Manila
  const dayBuckets = new Map()
  for (let i = 0; i < range.spanDays; i++) {
    const key = addDaysToKey(range.startKey, i)
    dayBuckets.set(key, {
      dateKey: key,
      label: manilaDisplayDateFormatter.format(new Date(manilaStartOfDayMs(key))).replace(/, \d{4}$/, ''),
      salesCentavos: 0,
      discountsCentavos: 0,
      transactions: 0,
      expensesCentavos: 0,
      gcashCashInCentavos: 0,
      gcashCashOutCentavos: 0,
      gcashFeesCentavos: 0,
      eloadSalesCentavos: 0,
      creditCollectionsCentavos: 0,
    })
  }

  confirmedCurSales.forEach((sale) => {
    const key = toManilaDateKey(sale.createdAt)
    const bucket = dayBuckets.get(key)
    if (!bucket) return
    bucket.salesCentavos += sale.totalCentavos || 0
    bucket.discountsCentavos += sale.discountCentavos || 0
    bucket.transactions += 1
  })
  if (isOwner) {
    confirmedCurExpenses.forEach((exp) => {
      const key = toManilaDateKey(exp.createdAt)
      const bucket = dayBuckets.get(key)
      if (bucket) bucket.expensesCentavos += exp.amountCentavos || 0
    })
  }
  curGcash.filter((g) => !isPending(g)).forEach((g) => {
    const key = toManilaDateKey(g.transactionAt || g.createdAt)
    const bucket = dayBuckets.get(key)
    if (!bucket) return
    if (g.kind === 'cash-in') bucket.gcashCashInCentavos += g.amountCentavos || 0
    else bucket.gcashCashOutCentavos += g.amountCentavos || 0
    bucket.gcashFeesCentavos += g.serviceFeeCentavos || 0
  })
  confirmedCurEload.forEach((e) => {
    const key = toManilaDateKey(e.createdAt)
    const bucket = dayBuckets.get(key)
    if (bucket) bucket.eloadSalesCentavos += e.amountCentavos || 0
  })
  curCreditPaid.forEach((p) => {
    const key = toManilaDateKey(p.createdAt)
    const bucket = dayBuckets.get(key)
    if (bucket) bucket.creditCollectionsCentavos += p.amountCentavos || 0
  })

  const dailySeries = [...dayBuckets.values()].map((d) => ({
    ...d,
    salesPesos: d.salesCentavos / 100,
    discountsPesos: d.discountsCentavos / 100,
    expensesPesos: d.expensesCentavos / 100,
    avgSalePesos: d.transactions ? Math.round(d.salesCentavos / d.transactions) / 100 : 0,
    gcashCashInPesos: d.gcashCashInCentavos / 100,
    gcashCashOutPesos: d.gcashCashOutCentavos / 100,
    gcashFeesPesos: d.gcashFeesCentavos / 100,
    eloadSalesPesos: d.eloadSalesCentavos / 100,
    creditCollectionsPesos: d.creditCollectionsCentavos / 100,
  }))

  // Weekly aggregation
  const weeklySeries = []
  for (let i = 0; i < dailySeries.length; i += 7) {
    const chunk = dailySeries.slice(i, i + 7)
    const salesC = chunk.reduce((s, d) => s + d.salesCentavos, 0)
    const discC = chunk.reduce((s, d) => s + d.discountsCentavos, 0)
    const expC = chunk.reduce((s, d) => s + d.expensesCentavos, 0)
    const eloadC = chunk.reduce((s, d) => s + d.eloadSalesCentavos, 0)
    weeklySeries.push({
      label: chunk.length > 1 ? `${chunk[0].label}–${chunk.at(-1).label}` : chunk[0].label,
      salesCentavos: salesC,
      discountsCentavos: discC,
      expensesCentavos: expC,
      eloadSalesCentavos: eloadC,
      salesPesos: salesC / 100,
      discountsPesos: discC / 100,
      expensesPesos: expC / 100,
      eloadSalesPesos: eloadC / 100,
    })
  }

  // Monthly aggregation across all available sales/expenses/etc. (last 6 months context)
  const monthlyMap = new Map()
  const addToMonth = (iso, field, centavos) => {
    const key = toManilaDateKey(iso)?.slice(0, 7)
    if (!key) return
    const cur = monthlyMap.get(key) || { month: key, salesCentavos: 0, expensesCentavos: 0, gcashVolumeCentavos: 0, eloadSalesCentavos: 0, creditCollectionsCentavos: 0 }
    cur[field] += centavos
    monthlyMap.set(key, cur)
  }
  sales.filter((s) => !isPending(s)).forEach((s) => addToMonth(s.createdAt, 'salesCentavos', s.totalCentavos || 0))
  if (isOwner) expenses.filter((e) => !isPending(e)).forEach((e) => addToMonth(e.createdAt, 'expensesCentavos', e.amountCentavos || 0))
  gcash.filter((g) => !isPending(g)).forEach((g) => addToMonth(g.transactionAt || g.createdAt, 'gcashVolumeCentavos', g.amountCentavos || 0))
  eload.filter((e) => !isPending(e)).forEach((e) => addToMonth(e.createdAt, 'eloadSalesCentavos', e.amountCentavos || 0))
  creditPayments.filter((p) => !isPending(p)).forEach((p) => addToMonth(p.createdAt, 'creditCollectionsCentavos', p.amountCentavos || 0))

  const monthlySeries = [...monthlyMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-12)
    .map((m) => ({
      ...m,
      label: m.month,
      salesPesos: m.salesCentavos / 100,
      expensesPesos: m.expensesCentavos / 100,
      gcashVolumePesos: m.gcashVolumeCentavos / 100,
      eloadSalesPesos: m.eloadSalesCentavos / 100,
      creditCollectionsPesos: m.creditCollectionsCentavos / 100,
    }))

  // Sales by hour (0-23 Asia/Manila)
  const hourlyBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`,
    salesCentavos: 0,
    transactions: 0,
  }))
  confirmedCurSales.forEach((s) => {
    const h = toManilaHour(s.createdAt)
    if (h !== null && hourlyBuckets[h]) {
      hourlyBuckets[h].salesCentavos += s.totalCentavos || 0
      hourlyBuckets[h].transactions += 1
    }
  })
  const salesByHour = hourlyBuckets.map((h) => ({ ...h, salesPesos: h.salesCentavos / 100 }))

  // Sales by Category & Top-Selling Products & Fast/Slow Moving
  const categorySalesMap = new Map()
  const productSalesMap = new Map()
  confirmedCurSales.forEach((sale) => {
    (Array.isArray(sale.items) ? sale.items : []).forEach((item) => {
      const prod = productById.get(item.productId)
      const cat = prod?.category || 'Uncategorized'
      const lineTotal = item.subtotalCentavos || 0
      const qty = Number(item.quantity || 0)
      const baseQty = Number(item.baseQuantity || qty * Number(item.conversionFactor || 1))

      categorySalesMap.set(cat, (categorySalesMap.get(cat) || 0) + lineTotal)
      const pKey = prod?.id || item.productId || item.name
      const prev = productSalesMap.get(pKey) || { id: pKey, name: prod?.name || item.name || 'Product', category: cat, quantity: 0, baseQuantity: 0, revenueCentavos: 0 }
      prev.quantity += qty
      prev.baseQuantity += baseQty
      prev.revenueCentavos += lineTotal
      productSalesMap.set(pKey, prev)
    })
  })
  const salesByCategory = [...categorySalesMap.entries()]
    .map(([name, valueCentavos]) => ({ name, valueCentavos, valuePesos: valueCentavos / 100 }))
    .filter((c) => c.valueCentavos > 0)
    .sort((a, b) => b.valueCentavos - a.valueCentavos)

  const topProducts = [...productSalesMap.values()]
    .sort((a, b) => b.revenueCentavos - a.revenueCentavos || b.quantity - a.quantity)
    .slice(0, 10)
    .map((p) => ({ ...p, revenuePesos: p.revenueCentavos / 100 }))

  const slowMovingProducts = products
    .filter((p) => Number(p.stockBase || 0) > 0)
    .map((p) => {
      const sold = productSalesMap.get(p.id)?.baseQuantity || 0
      return { id: p.id, name: p.name, category: p.category, stockBase: p.stockBase, baseUnit: p.baseUnit, soldQuantity: sold }
    })
    .sort((a, b) => a.soldQuantity - b.soldQuantity)
    .slice(0, 8)

  // Sales by Payment Method
  const paymentBreakdown = [
    { label: 'Cash', method: 'cash', color: '#047857' },
    { label: 'GCash', method: 'gcash', color: '#0284c7' },
    { label: 'Utang / Credit', method: 'credit', color: '#f59e0b' },
  ].map((entry) => {
    const matching = confirmedCurSales.filter((s) => s.paymentMethod === entry.method)
    const valueCentavos = matching.reduce((sum, s) => sum + (s.totalCentavos || 0), 0)
    return { ...entry, count: matching.length, valueCentavos, valuePesos: valueCentavos / 100 }
  }).filter((item) => item.valueCentavos > 0)

  // Stock by Category
  const stockCatMap = new Map()
  products.forEach((p) => {
    const cat = p.category || 'Uncategorized'
    const cur = stockCatMap.get(cat) || { name: cat, productCount: 0, totalStockBase: 0, valueCentavos: 0, lowStockCount: 0 }
    cur.productCount += 1
    cur.totalStockBase += Number(p.stockBase || 0)
    if (isOwner && Number.isSafeInteger(p.costCentavos)) {
      cur.valueCentavos += Math.round(p.costCentavos * Number(p.stockBase || 0))
    }
    const th = getLowStockThreshold(p)
    if (Number(p.stockBase || 0) <= 0 || (th !== null && Number(p.stockBase || 0) <= th)) cur.lowStockCount += 1
    stockCatMap.set(cat, cur)
  })
  const stockByCategory = [...stockCatMap.values()]
    .sort((a, b) => b.productCount - a.productCount)
    .map((c) => ({ ...c, valuePesos: c.valueCentavos / 100 }))

  // Stock adjustment trend by day
  const adjustmentByDay = new Map()
  curMovements.forEach((m) => {
    const key = toManilaDateKey(m.createdAt)
    if (!key) return
    const cur = adjustmentByDay.get(key) || { dateKey: key, label: dayBuckets.get(key)?.label || key, count: 0, additions: 0, deductions: 0 }
    cur.count += 1
    if (m.quantityDelta > 0) cur.additions += m.quantityDelta
    else if (m.quantityDelta < 0) cur.deductions += Math.abs(m.quantityDelta)
    adjustmentByDay.set(key, cur)
  })
  const stockAdjustmentTrends = [...adjustmentByDay.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey))

  // Utang Customer Balances & Aging (authoritative confirmed debts & repayments)
  const utangCustomerMap = new Map()
  creditDebts.forEach((d) => {
    const k = String(d.customerId || d.customerName || 'Customer')
    const cur = utangCustomerMap.get(k) || {
      key: k,
      name: d.customerName || 'Customer',
      issuedCentavos: 0,
      legacyPaidCentavos: 0,
      paymentRowsCentavos: 0,
      dueOn: d.dueOn,
      oldestDebtAt: d.createdAt,
    }
    cur.issuedCentavos += d.amountCentavos || 0
    if (d.paidCentavos) cur.legacyPaidCentavos += d.paidCentavos
    if (d.dueOn && (!cur.dueOn || d.dueOn < cur.dueOn)) cur.dueOn = d.dueOn
    if (d.createdAt && d.createdAt < cur.oldestDebtAt) cur.oldestDebtAt = d.createdAt
    utangCustomerMap.set(k, cur)
  })
  creditPayments.forEach((p) => {
    const idKey = String(p.customerId || p.customerName || 'Customer')
    let cur = utangCustomerMap.get(idKey)
    if (!cur && p.customerName) {
      const targetName = String(p.customerName).trim().toLowerCase()
      cur = [...utangCustomerMap.values()].find((entry) => String(entry.name || '').trim().toLowerCase() === targetName)
    }
    if (!cur) {
      cur = {
        key: idKey,
        name: p.customerName || 'Customer',
        issuedCentavos: 0,
        legacyPaidCentavos: 0,
        paymentRowsCentavos: 0,
        dueOn: null,
        oldestDebtAt: p.createdAt,
      }
      utangCustomerMap.set(idKey, cur)
    }
    cur.paymentRowsCentavos += p.amountCentavos || 0
  })
  const utangByCustomer = [...utangCustomerMap.values()]
    .map((u) => {
      const paidCentavos = Math.max(u.legacyPaidCentavos, u.paymentRowsCentavos)
      const outstandingCentavos = Math.max(0, u.issuedCentavos - paidCentavos)
      const ageDays = Math.max(0, Math.floor((Date.now() - Date.parse(u.oldestDebtAt || Date.now())) / 86_400_000))
      const agingBucket = ageDays <= 7 ? '0–7 days' : ageDays <= 30 ? '8–30 days' : '30+ days'
      return { ...u, paidCentavos, outstandingCentavos, outstandingPesos: outstandingCentavos / 100, ageDays, agingBucket }
    })
    .sort((a, b) => b.outstandingCentavos - a.outstandingCentavos)

  // E-Load by Network (authoritative confirmed records matching kpis.eloadSalesCentavos)
  const eloadNetMap = new Map()
  confirmedCurEload.forEach((e) => {
    const net = e.kind || 'Other'
    const cur = eloadNetMap.get(net) || { name: net, count: 0, amountCentavos: 0, earningsCentavos: 0 }
    cur.count += 1
    cur.amountCentavos += e.amountCentavos || 0
    if (Number.isSafeInteger(e.earningsCentavos)) cur.earningsCentavos += e.earningsCentavos
    eloadNetMap.set(net, cur)
  })
  const eloadByNetwork = [...eloadNetMap.values()]
    .map((n) => ({ ...n, amountPesos: n.amountCentavos / 100, earningsPesos: n.earningsCentavos / 100 }))
    .sort((a, b) => b.amountCentavos - a.amountCentavos)

  // Expenses by Category (Owner-only)
  const expCatMap = new Map()
  if (isOwner) {
    confirmedCurExpenses.forEach((e) => {
      const cat = e.kind || 'Other'
      const cur = expCatMap.get(cat) || { name: cat, count: 0, valueCentavos: 0 }
      cur.count += 1
      cur.valueCentavos += e.amountCentavos || 0
      expCatMap.set(cat, cur)
    })
  }
  const expensesByCategory = [...expCatMap.values()]
    .map((entry) => ({ ...entry, valuePesos: entry.valueCentavos / 100 }))
    .sort((a, b) => b.valueCentavos - a.valueCentavos)

  // Employee Performance (Owner-only, strict user ID attribution)
  const employeeStats = []
  if (isOwner) {
    const accountedTxIds = new Set()
    memberships.forEach((member) => {
      const mAllSales = curSales.filter((sale) => {
        const actor = sale.actorId || sale.userId || sale.cashier?.id
        return actor === member.user_id
      })
      mAllSales.forEach((s) => accountedTxIds.add(s.id || s.operationId || s.eventId))
      const mConfirmedSales = mAllSales.filter((r) => !isPending(r))
      const rev = mConfirmedSales.reduce((s, r) => s + (r.totalCentavos || 0), 0)
      const pending = mAllSales.length - mConfirmedSales.length
      employeeStats.push({
        userId: member.user_id,
        name: member.display_name || member.email || 'Staff',
        email: member.email || '',
        role: member.role,
        status: member.status,
        transactions: mConfirmedSales.length,
        revenueCentavos: rev,
        revenuePesos: rev / 100,
        averageSaleCentavos: mConfirmedSales.length ? Math.round(rev / mConfirmedSales.length) : 0,
        averageSalePesos: mConfirmedSales.length ? Math.round(rev / mConfirmedSales.length) / 100 : 0,
        syncedCount: mConfirmedSales.length,
        pendingCount: pending,
      })
    })
    const remaining = curSales.filter((s) => !accountedTxIds.has(s.id || s.operationId || s.eventId))
    if (remaining.length > 0) {
      const byActor = new Map()
      remaining.forEach((s) => {
        const aid = s.actorId || s.userId || s.cashier?.id || 'unattributed'
        const cur = byActor.get(aid) || {
          userId: aid,
          name: s.cashier?.name || 'Store Staff',
          email: '',
          role: 'staff',
          status: 'active',
          rows: [],
        }
        cur.rows.push(s)
        byActor.set(aid, cur)
      })
      byActor.forEach((entry) => {
        const confirmedRows = entry.rows.filter((r) => !isPending(r))
        const rev = confirmedRows.reduce((sum, r) => sum + (r.totalCentavos || 0), 0)
        const pending = entry.rows.length - confirmedRows.length
        employeeStats.push({
          userId: entry.userId,
          name: entry.name,
          email: entry.email,
          role: entry.role,
          status: entry.status,
          transactions: confirmedRows.length,
          revenueCentavos: rev,
          revenuePesos: rev / 100,
          averageSaleCentavos: confirmedRows.length ? Math.round(rev / confirmedRows.length) : 0,
          averageSalePesos: confirmedRows.length ? Math.round(rev / confirmedRows.length) / 100 : 0,
          syncedCount: confirmedRows.length,
          pendingCount: pending,
        })
      })
    }
    employeeStats.sort((a, b) => b.revenueCentavos - a.revenueCentavos)
  }

  // Customer analytics
  const customerAnalytics = customers.map((c) => {
    const utangInfo = utangCustomerMap.get(String(c.id)) || utangCustomerMap.get(String(c.name))
    const outstanding = utangInfo ? Math.max(0, utangInfo.issuedCentavos - utangInfo.paidCentavos) : 0
    return {
      ...c,
      outstandingCentavos: outstanding,
      outstandingPesos: outstanding / 100,
    }
  })

  // Recent Unified Activity Feed (role-filtered)
  const activityFeed = [
    ...curSales.slice(0, 15).map((s) => ({
      id: `sale-${s.id}`,
      type: 'sale',
      title: `Sale ${s.receiptNumber}`,
      subtitle: `${(s.paymentMethod || 'cash').toUpperCase()}${s.cashier?.name ? ` · ${s.cashier.name}` : ''}${localOnly ? ' · Local only' : isPending(s) ? ' · Pending sync' : ''}`,
      amountCentavos: s.totalCentavos || 0,
      tone: 'emerald',
      createdAt: s.createdAt,
    })),
    ...curGcash.slice(0, 10).map((g) => ({
      id: `gcash-${g.id}`,
      type: 'gcash',
      title: `GCash ${g.kind === 'cash-in' ? 'Cash In' : 'Cash Out'} · ${g.name}`,
      subtitle: `Ref ${g.reference}${g.serviceFeeCentavos ? ` · Fee +₱${(g.serviceFeeCentavos / 100).toFixed(2)}` : ''}`,
      amountCentavos: g.amountCentavos || 0,
      tone: 'sky',
      createdAt: g.transactionAt || g.createdAt,
    })),
    ...curEload.slice(0, 10).map((e) => ({
      id: `eload-${e.id}`,
      type: 'eload',
      title: `E-Load ${e.kind || ''} · ${e.name}`,
      subtitle: e.reference ? `Ref ${e.reference}` : 'Mobile load',
      amountCentavos: e.amountCentavos || 0,
      tone: 'violet',
      createdAt: e.createdAt,
    })),
    ...curCreditPaid.slice(0, 10).map((p) => ({
      id: `credit-pay-${p.id}`,
      type: 'utang_payment',
      title: `Utang payment · ${p.customerName}`,
      subtitle: `${(p.method || 'cash').toUpperCase()} collection`,
      amountCentavos: p.amountCentavos || 0,
      tone: 'teal',
      createdAt: p.createdAt,
    })),
    ...(isOwner ? curExpenses.slice(0, 10).map((ex) => ({
      id: `expense-${ex.id}`,
      type: 'expense',
      title: `Expense · ${ex.name}`,
      subtitle: ex.kind || 'Operating',
      amountCentavos: ex.amountCentavos || 0,
      tone: 'rose',
      createdAt: ex.createdAt,
    })) : []),
    ...(isOwner ? curMovements.slice(0, 10).map((m) => ({
      id: `stock-${m.id}`,
      type: 'stock',
      title: `Stock ${m.action} · ${m.productName}`,
      subtitle: `${m.quantityDelta > 0 ? '+' : ''}${m.quantityDelta} ${m.unit || 'units'}`,
      amountCentavos: null,
      tone: 'amber',
      createdAt: m.createdAt,
    })) : []),
  ]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 20)

  const confirmedSalesCount = confirmedCurSales.length
  const pendingSalesCount = pendingCurSales.length
  const computeMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - computeStartedAt) * 10) / 10

  return {
    range,
    isOwner,
    isOffline: !online,
    localOnly,
    isDraft: localOnly || !online || pendingCount > 0 || pendingSalesCount > 0 || gcashSummary.pendingCount > 0,
    lastSyncedAt,
    pendingCount,
    confirmedSalesCount,
    pendingSalesCount,
    pendingSalesCentavos,
    confirmedGcashCount: gcashSummary.count,
    pendingGcashCount: gcashSummary.pendingCount,
    pendingGcashCentavos: gcashSummary.pendingCashInCentavos + gcashSummary.pendingCashOutCentavos,
    computeMs,
    kpis: {
      totalSalesCentavos,
      pendingSalesCentavos,
      totalSalesChange: pctChange(totalSalesCentavos, prevTotalSalesCentavos),
      completedTransactions,
      transactionsChange: pctChange(completedTransactions, prevTransactions),
      avgTransactionCentavos,
      avgTransactionChange: pctChange(avgTransactionCentavos, prevAvgTransactionCentavos),
      totalDiscountsCentavos,
      grossProfitCentavos,
      hasReliableCostData,
      costCoveragePercent: totalLines ? Math.round((coveredLines / totalLines) * 100) : 0,
      expensesCentavos,
      expensesChange: pctChange(expensesCentavos, prevExpensesCentavos),
      expenseToSalesRatio: isOwner && totalSalesCentavos > 0 ? Math.round((expensesCentavos / totalSalesCentavos) * 1000) / 10 : null,
      netProfitCentavos,
      outstandingUtangCentavos,
      creditIssuedCentavos,
      creditCollectionsCentavos,
      creditCollectionsChange: pctChange(creditCollectionsCentavos, prevCreditCollectionsCentavos),
      gcashCashInCentavos,
      gcashCashOutCentavos,
      gcashServiceFeesCentavos,
      gcashServiceFeesChange: pctChange(gcashServiceFeesCentavos, prevGcashServiceFeesCentavos),
      gcashCount: gcashSummary.count,
      gcashPendingCount: gcashSummary.pendingCount,
      eloadSalesCentavos,
      eloadSalesChange: pctChange(eloadSalesCentavos, prevEloadSalesCentavos),
      eloadEarningsCentavos,
      eloadCount: confirmedCurEload.length,
      lowStockCount: lowStockProducts.length,
      outOfStockCount: outOfStockProducts.length,
      totalProducts: products.length,
      expiringCount: expiringProducts.length,
      activeCashiers,
      disabledCashiers,
      inventoryValueCentavos,
      totalCustomers: customers.length,
    },
    charts: {
      dailySeries,
      weeklySeries,
      monthlySeries,
      salesByCategory,
      paymentBreakdown,
      topProducts,
      slowMovingProducts,
      salesByHour,
      stockByCategory,
      lowStockProducts,
      outOfStockProducts,
      expiringProducts,
      stockAdjustmentTrends,
      utangByCustomer,
      eloadByNetwork,
      expensesByCategory,
      employeeStats,
    },
    records: {
      sales: curSales,
      confirmedSales: confirmedCurSales,
      products,
      lowStockProducts,
      expiringProducts,
      gcash: curGcash,
      confirmedGcash: curGcash.filter((g) => !isPending(g)),
      eload: curEload,
      confirmedEload: confirmedCurEload,
      expenses: isOwner ? curExpenses : [],
      confirmedExpenses: isOwner ? confirmedCurExpenses : [],
      creditDebts,
      creditPayments,
      utangByCustomer,
      customers: customerAnalytics,
      employees: employeeStats,
      stockMovements: curMovements,
      activityFeed,
    },
  }
}
