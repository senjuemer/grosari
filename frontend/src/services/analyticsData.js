import { getStoreAppRecords, getStoreCatalog, getStoreSales } from '../database/localDb'
import { getLocalScope } from '../database/localScope'
import { listStaff } from './staffManagement'
import { getSyncDiagnostics, isHostedSyncEnabled, syncService } from './sync'
import { supabase } from './supabase'
import { getCachedStoreProfile, resolveCashierDisplayName } from './storeProfile'
import { getLowStockThreshold } from './stockValidation'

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

async function safeCloudSelect(client, table, columns, storeId, { ownerOnly = false, isOwner = false, actorId = null } = {}) {
  if (ownerOnly && !isOwner) return []
  try {
    const { data, error } = await client.from(table).select(columns).eq('store_id', storeId)
    if (error || !Array.isArray(data)) return []
    return data.filter((row) => row.store_id === storeId && (!actorId || (row.actor_id || row.recorded_by) === actorId))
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

  const [sales, products, appRecords, pendingCount, cachedProfile] = await Promise.all([
    getStoreSales(user),
    getStoreCatalog(user),
    getStoreAppRecords(user),
    syncService.pendingCount(user).catch(() => 0),
    getCachedStoreProfile(user).catch(() => null),
  ])

  const diagnostics = getSyncDiagnostics(user)

  let memberships = isOwner ? loadCachedStaff(scope.storeId) : []
  let storeRecord = null
  let cloudCustomers = []
  let cloudCreditTx = []
  let cloudCreditPayments = []
  let cloudGcash = []
  let cloudEload = []
  let cloudExpenses = []
  let cloudStockMovements = []
  let cloudSaleItemCosts = []
  let cloudSaleItems = []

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

  if (hosted && online && client?.from) {
    if (isOwner) {
      try {
        const staffResult = await listStaff({ user, client })
        if (Array.isArray(staffResult?.memberships)) {
          memberships = staffResult.memberships
          saveCachedStaff(scope.storeId, memberships)
        }
      } catch {
        /* retain cached staff */
      }
    }

    const selectWithFallback = async (primaryTable, primaryCols, fallbackTable, fallbackCols, opts = {}) => {
      if (opts.ownerOnly && !opts.isOwner) return []
      try {
        const res = await client.from(primaryTable).select(primaryCols).eq('store_id', scope.storeId)
        if (!res.error && Array.isArray(res.data)) {
          return res.data.filter((row) => row.store_id === scope.storeId && (!opts.actorId || (row.actor_id || row.recorded_by) === opts.actorId))
        }
      } catch {
        /* fallback */
      }
      return safeCloudSelect(client, fallbackTable, fallbackCols, scope.storeId, opts)
    }

    const [
      storeRows,
      customersRows,
      creditTxRows,
      creditPayRows,
      gcashRows,
      eloadRows,
      expenseRows,
      movementRows,
      costRows,
      saleItemRows,
    ] = await Promise.all([
      client.from('stores').select('id,name,owner_name,address,contact,receipt_message,timezone').eq('id', scope.storeId).limit(1).then((r) => (r.error ? client.from('stores').select('id,name,address,contact,receipt_message,timezone').eq('id', scope.storeId).limit(1).then((fallback) => fallback.data || []) : r.data || [])).catch(() => []),
      safeCloudSelect(client, 'customers', 'id,store_id,name,contact,address,credit_limit,archived_at,created_at', scope.storeId),
      selectWithFallback(
        'utang',
        'id,store_id,customer_id,sale_id,principal_amount,paid_amount,due_date,created_at',
        'credit_transactions',
        'id,store_id,customer_id,sale_id,principal,due_on,created_at',
      ),
      safeCloudSelect(client, 'credit_payments', 'id,store_id,customer_id,operation_id,amount,method,reference,received_by,created_at', scope.storeId),
      selectWithFallback(
        'gcash',
        'id,store_id,operation_id,tx_type,customer_id,customer_name,mobile_number,principal_amount,service_fee,reference_number,occurred_at,actor_id,created_at',
        'gcash_transactions',
        'id,store_id,operation_id,kind,customer_id,customer_name,phone,principal,service_fee,reference,occurred_at,recorded_by,created_at',
        { actorId: isOwner ? null : scope.userId },
      ),
      selectWithFallback(
        'eload',
        'id,store_id,operation_id,network,mobile_number,load_amount,service_fee,total_charged,reference_number,actor_id,created_at',
        'eload_transactions',
        'id,store_id,operation_id,network,mobile_number,amount,cost,reference,recorded_by,created_at',
        { actorId: isOwner ? null : scope.userId },
      ),
      safeCloudSelect(client, 'expenses', 'id,store_id,operation_id,category,description,amount,incurred_on,recorded_by,voided_at,created_at', scope.storeId, { ownerOnly: true, isOwner }),
      selectWithFallback(
        'stock',
        'id,store_id,product_id,variant_id,sale_id,adjustment_id,quantity_delta,balance_after,movement_type,recorded_by,created_at',
        'stock_movements',
        'id,store_id,variant_id,sale_id,adjustment_id,quantity_delta,balance_after,kind,actor_id,created_at',
        { ownerOnly: true, isOwner },
      ),
      safeCloudSelect(client, 'sale_item_costs', 'store_id,sale_item_id,base_unit_cost', scope.storeId, { ownerOnly: true, isOwner }),
      safeCloudSelect(client, 'sale_items', 'id,store_id,sale_id,variant_id', scope.storeId, { ownerOnly: true, isOwner }),
    ])

    storeRecord = storeRows[0] || null
    cloudCustomers = customersRows.filter((c) => !c.archived_at)
    cloudCreditTx = creditTxRows
    cloudCreditPayments = creditPayRows
    cloudGcash = gcashRows
    cloudEload = eloadRows
    cloudExpenses = expenseRows.filter((e) => !e.voided_at)
    cloudStockMovements = movementRows
    cloudSaleItemCosts = costRows
    cloudSaleItems = saleItemRows
  }

  // Merge cloud sale_item_costs into Owner's sales item details
  const costBySaleItemId = new Map(cloudSaleItemCosts.map((c) => [c.sale_item_id, toCentavosSafe(c.base_unit_cost)]))
  const variantBySaleItemId = new Map(cloudSaleItems.map((si) => [si.id, si.variant_id]))
  const productById = new Map(products.map((p) => [p.id, p]))
  for (const product of products) {
    if (product.serverVariantId) productById.set(product.serverVariantId, product)
    if (product.catalogProductId) productById.set(product.catalogProductId, product)
  }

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
      let baseCostCentavos = item.baseCostCentavos ?? null
      if (isOwner && baseCostCentavos === null && item.key && costBySaleItemId.has(item.key)) {
        baseCostCentavos = costBySaleItemId.get(item.key)
      }
      if (isOwner && baseCostCentavos === null) {
        const variantId = variantBySaleItemId.get(item.key) || item.productId
        const prod = productById.get(variantId)
        if (prod && Number.isSafeInteger(prod.costCentavos)) {
          baseCostCentavos = prod.costCentavos
        }
      }
      return {
        ...item,
        ...(isOwner ? { baseCostCentavos } : {}),
      }
    }),
  }))

  // Merge cloud & local customers
  const localCustomers = appRecords.filter((r) => r.type === 'customer')
  const customerMap = new Map()
  cloudCustomers.forEach((c) => customerMap.set(c.id, {
    id: c.id,
    name: c.name,
    contact: c.contact || '',
    address: c.address || '',
    creditLimitCentavos: c.credit_limit != null ? toCentavosSafe(c.credit_limit) : null,
    createdAt: c.created_at,
    source: 'cloud',
  }))
  localCustomers.forEach((c) => {
    const key = c.serverId || `local:${c.id}`
    if (!customerMap.has(key)) {
      customerMap.set(key, {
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
    const k = g.operation_id || g.id
    const rawKind = g.tx_type || g.kind
    gcashMap.set(k, {
      id: g.id,
      operationId: g.operation_id,
      kind: rawKind === 'cash_in' ? 'cash-in' : 'cash-out',
      name: g.customer_name,
      phone: g.mobile_number ?? g.phone ?? '',
      amountCentavos: toCentavosSafe(g.principal_amount ?? g.principal),
      serviceFeeCentavos: toCentavosSafe(g.service_fee),
      reference: g.reference_number ?? g.reference ?? '',
      transactionAt: g.occurred_at || g.created_at,
      createdAt: g.created_at,
      recordedBy: g.actor_id || g.recorded_by,
      source: 'cloud',
    })
  })
  localGcash.forEach((g) => {
    const k = g.operationId || `local:${g.id}`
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
    const k = e.operation_id || e.id
    const amountCentavos = toCentavosSafe(e.total_charged ?? e.amount)
    const costCentavos = toCentavosSafe(e.load_amount ?? e.cost)
    eloadMap.set(k, {
      id: e.id,
      operationId: e.operation_id,
      kind: e.network,
      name: e.mobile_number,
      amountCentavos,
      costCentavos,
      earningsCentavos: Math.max(0, amountCentavos - costCentavos),
      reference: e.reference_number ?? e.reference ?? '',
      createdAt: e.created_at,
      recordedBy: e.actor_id || e.recorded_by,
      source: 'cloud',
    })
  })
  localEload.forEach((e) => {
    const k = e.operationId || `local:${e.id}`
    if (!eloadMap.has(k)) {
      const amountCentavos = e.amountCentavos || 0
      const costCentavos = Number.isSafeInteger(e.costCentavos) ? e.costCentavos : null
      eloadMap.set(k, {
        ...e,
        costCentavos,
        earningsCentavos: costCentavos !== null ? Math.max(0, amountCentavos - costCentavos) : null,
        source: 'local',
      })
    }
  })

  // Merge cloud & local Expenses (Owner-only)
  const localExpenses = isOwner ? appRecords.filter((r) => r.type === 'expense') : []
  const expenseMap = new Map()
  cloudExpenses.forEach((ex) => {
    const k = ex.operation_id || ex.id
    expenseMap.set(k, {
      id: ex.id,
      operationId: ex.operation_id,
      kind: ex.category,
      name: ex.description,
      amountCentavos: toCentavosSafe(ex.amount),
      createdAt: ex.incurred_on ? `${ex.incurred_on}T12:00:00+08:00` : ex.created_at,
      recordedBy: ex.recorded_by,
      source: 'cloud',
    })
  })
  localExpenses.forEach((ex) => {
    const k = ex.operationId || `local:${ex.id}`
    if (!expenseMap.has(k)) {
      expenseMap.set(k, { ...ex, source: 'local' })
    }
  })

  // Merge Utang (Cloud credit_transactions + credit_payments vs legacy local appRecords utang)
  const localUtang = appRecords.filter((r) => r.type === 'utang')
  const customersById = new Map([...customerMap.values()].map((c) => [c.id, c]))

  const creditDebts = []
  const creditPayments = []
  if (cloudCreditTx.length > 0 || cloudCreditPayments.length > 0) {
    cloudCreditTx.forEach((t) => {
      creditDebts.push({
        id: t.id,
        customerId: t.customer_id,
        customerName: customersById.get(t.customer_id)?.name || 'Customer',
        amountCentavos: toCentavosSafe(t.principal_amount ?? t.principal),
        dueOn: t.due_date || t.due_on || null,
        createdAt: t.created_at,
        source: 'cloud',
      })
    })
    cloudCreditPayments.forEach((p) => {
      creditPayments.push({
        id: p.id,
        customerId: p.customer_id,
        customerName: customersById.get(p.customer_id)?.name || 'Customer',
        amountCentavos: toCentavosSafe(p.amount),
        method: p.method,
        reference: p.reference || '',
        createdAt: p.created_at,
        source: 'cloud',
      })
    })
  }
  localUtang.forEach((u) => {
    if (u.kind === 'payment') {
      creditPayments.push({
        id: `local-${u.id}`,
        customerId: u.customerId || u.name,
        customerName: u.name || 'Customer',
        amountCentavos: u.amountCentavos || 0,
        method: 'cash',
        createdAt: u.createdAt,
        source: 'local',
      })
    } else {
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

  // Stock history & movements
  const localStockHistory = appRecords.filter((r) => r.type === 'stock')
  const stockMovements = [
    ...cloudStockMovements.map((m) => ({
      id: m.id,
      productId: m.variant_id || m.product_id,
      productName: productById.get(m.variant_id || m.product_id)?.name || 'Product',
      action: m.movement_type || m.kind,
      quantityDelta: Number(m.quantity_delta),
      balanceAfter: Number(m.balance_after),
      createdAt: m.created_at,
      source: 'cloud',
    })),
    ...localStockHistory.map((h) => ({
      id: `local-${h.id}`,
      productId: h.productId,
      productName: h.productName || 'Product',
      action: h.action || 'adjustment',
      quantityDelta: Number(h.quantity || 0),
      unit: h.unit || '',
      note: h.note || '',
      createdAt: h.createdAt,
      source: 'local',
    })),
  ].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))

  const storeMeta = {
    id: scope.storeId,
    name: storeRecord?.name || cachedProfile?.storeName || user?.storeName || '',
    ownerName: storeRecord?.owner_name || cachedProfile?.owner || '',
    address: storeRecord?.address || cachedProfile?.address || '',
    contact: storeRecord?.contact || cachedProfile?.contact || '',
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

  const confirmedCurSales = curSales.filter((s) => !isPending(s))
  const pendingCurSales = curSales.filter(isPending)
  const confirmedPrevSales = prevSales.filter((s) => !isPending(s))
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
