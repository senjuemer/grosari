import { db } from '../database/localDb'
import { visibleProduct, visibleSale } from '../database/cachePermissions'
import { getLocalScope, scopedFields } from '../database/localScope'
import { fetchWithColdStartWakeup, resolveApiBaseUrl } from './apiBaseUrl'
import { invalidateAnalyticsCache } from './analyticsData'
import { getApiSessionToken } from './mobilePinAuth'
import { applyRealtimeStoreProfileUpdate } from './storeProfile'
import { isLocalOnlyMode, supabase } from './supabase'
import { mapSupabaseInventory } from './supabaseInventory'
import { formatFullName } from '../utils/name'
import { fromDbPhMobile } from '../utils/phMobile'

const STAFF_NAMES_PREFIX = 'grosari:staff-names:v1:'
const SYNC_DEFAULT_BASE_URL = () => resolveApiBaseUrl({})

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

function toCentavosSafe(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

function normalizeStoreKey(value) {
  return String(value ?? '').trim()
}

function groupSalesIntoReceipts(salesRows = [], storeId, staffNameMap = new Map()) {
  const grouped = new Map()
  for (const row of salesRows) {
    const receipt = row.receipt_number || `SALE-${row.sale_id}`
    const actorId = row.pos?.user_id != null ? String(row.pos.user_id) : (row.user_id != null ? String(row.user_id) : '')
    const productId = row.pos?.product_id != null ? String(row.pos.product_id) : null
    const item = {
      key: `${productId || row.sale_id}:${row.unit_label_snapshot || 'pc'}`,
      productId,
      name: row.product_name_snapshot || 'Item',
      unitLabel: row.unit_label_snapshot || 'Piece',
      quantity: Number(row.quantity || 0),
      conversionFactor: Number(row.conversion_factor || 1),
      unitPriceCentavos: toCentavosSafe(row.unit_price),
      subtotalCentavos: toCentavosSafe(row.line_total),
      ...(row.base_unit_cost_snapshot != null
        ? { baseCostCentavos: toCentavosSafe(row.base_unit_cost_snapshot) }
        : {}),
    }

    const existing = grouped.get(receipt)
    if (!existing) {
      grouped.set(receipt, {
        id: receipt,
        serverSaleId: String(row.sale_id),
        receiptNumber: receipt,
        serverReceiptNumber: receipt,
        operationId: receipt,
        eventId: `server:${receipt}`,
        storeId: String(storeId),
        userId: actorId,
        actorId,
        cashier: {
          id: actorId,
          name: (actorId && staffNameMap.get(actorId)) || 'Store Staff',
        },
        subtotalCentavos: toCentavosSafe(row.subtotal),
        discountCentavos: toCentavosSafe(row.discount_amount),
        totalCentavos: toCentavosSafe(row.total_amount),
        amountReceivedCentavos: toCentavosSafe(row.amount_tendered),
        changeCentavos: toCentavosSafe(row.change_amount),
        paymentMethod: row.payment_method || 'cash',
        gcashReference: row.gcash_reference || '',
        status: row.status || 'completed',
        createdAt: row.created_at || new Date().toISOString(),
        syncStatus: 'SYNCED',
        items: [item],
      })
    } else {
      existing.items.push(item)
    }
  }
  return [...grouped.values()]
}

function buildStaffNameMap(users = []) {
  const map = new Map()
  const recordObj = {}
  for (const u of users) {
    const uid = u?.user_id != null ? String(u.user_id) : (u?.id != null ? String(u.id) : '')
    if (!uid) continue
    const full = formatFullName({ firstName: u.first_name, lastName: u.last_name })
    const label = full || (u.username ? `@${String(u.username).toLowerCase()}` : '')
    if (label) {
      map.set(uid, label)
      recordObj[uid] = label
    }
  }
  return { map, recordObj }
}

const bootstrapInFlightByStore = new Map()
const lastBootstrapNotifyByStore = new Map()

/**
 * Pulls the authoritative 10-table store snapshot from `GET /api/stores/:storeId/bootstrap`
 * and reconciles local Dexie (`storeProducts`, `products`, `storeTransactions`,
 * `transactions`, `appRecords`, `storeProfiles`) so Desktop and Mobile render
 * identical data while preserving any unsynced offline outbox items.
 */
export async function bootstrapStoreFromCloud({
  user,
  fetchImpl = globalThis.fetch,
  notify = true,
} = {}) {
  if (!user?.storeId || !user?.id) return { hydrated: false, skipped: 'no_store' }
  if (isLocalOnlyMode() || !isOnline() || typeof fetchImpl !== 'function') {
    return { hydrated: false, skipped: 'offline_or_local' }
  }
  if (!SYNC_DEFAULT_BASE_URL()) {
    return { hydrated: false, skipped: 'no_api_origin' }
  }
  const token = getApiSessionToken()
  if (!token) {
    return { hydrated: false, skipped: 'no_token' }
  }
  if (
    supabase?.isLocalStub
    && import.meta.env?.MODE === 'test'
    && import.meta.env?.VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS !== 'true'
    && fetchImpl === globalThis.fetch
  ) {
    return { hydrated: false, skipped: 'test_local_stub' }
  }

  const scope = getLocalScope(user)
  const storeId = normalizeStoreKey(scope.storeId)

  if (fetchImpl === globalThis.fetch && bootstrapInFlightByStore.has(storeId)) {
    return bootstrapInFlightByStore.get(storeId)
  }

  const execute = (async () => {

  let response
  try {
    response = await fetchWithColdStartWakeup(`/api/stores/${encodeURIComponent(storeId)}/bootstrap`, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    }, {
      timeoutMs: 60_000,
      fetchImpl,
      dispatchProgress: true,
    })
  } catch (err) {
    return { hydrated: false, error: err?.message || 'Bootstrap request failed.' }
  }

  const status = response?.status ?? response?.response?.status ?? 0
  if (!response || !response.ok) {
    const errPayload = response && typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
    return {
      hydrated: false,
      status,
      error: errPayload?.message || `Store bootstrap failed (${status || 'network'}).`,
    }
  }

  const payload = typeof response.json === 'function' ? await response.json().catch(() => null) : null
  if (!payload || typeof payload !== 'object') {
    return { hydrated: false, error: 'Invalid bootstrap response.' }
  }

  const { map: staffNameMap, recordObj: staffNameObj } = buildStaffNameMap(payload.users || [])
  if (Object.keys(staffNameObj).length > 0) {
    try {
      globalThis.localStorage?.setItem(`${STAFF_NAMES_PREFIX}${storeId}`, JSON.stringify(staffNameObj))
    } catch {
      /* ignore storage limits */
    }
  }

  if (payload.store) {
    await applyRealtimeStoreProfileUpdate(user, payload.store).catch(() => {})
  }

  const mappedCatalog = mapSupabaseInventory({
    storeId,
    products: Array.isArray(payload.products) ? payload.products : [],
    inventory: Array.isArray(payload.inventory) ? payload.inventory : [],
    canReadCost: scope.storeRole === 'owner',
  })

  const serverReceipts = groupSalesIntoReceipts(
    Array.isArray(payload.sales) ? payload.sales : [],
    storeId,
    staffNameMap,
  )

  await db.transaction(
    'rw',
    [
      db.storeProducts,
      db.products,
      db.storeTransactions,
      db.transactions,
      db.appRecords,
      db.pendingInventoryOps,
      db.pendingSync,
    ],
    async () => {
      // 1. Reconcile products & inventory while preserving pending offline writes
      const pendingOps = await db.pendingInventoryOps
        .where('[storeId+status]')
        .equals([storeId, 'PENDING_SYNC'])
        .toArray()
        .catch(() => [])
      const pendingCreateIds = new Set(
        pendingOps
          .filter((op) => op.action === 'create')
          .flatMap((op) => [op.localProductId, op.catalogProductId != null ? String(op.catalogProductId) : null])
          .filter(Boolean),
      )

      const pendingSales = (await db.pendingSync.where('storeId').equals(storeId).toArray().catch(() => []))
        .filter((ev) => ev.status !== 'SYNCED')
      const pendingDeductionMilli = new Map()
      for (const ev of pendingSales) {
        for (const ded of ev.inventoryDeductions || []) {
          const pid = String(ded.productId ?? '')
          if (!pid) continue
          pendingDeductionMilli.set(pid, (pendingDeductionMilli.get(pid) || 0) + Number(ded.baseQuantityMilli || 0))
        }
      }

      const existingStoreProducts = await db.storeProducts.where('storeId').equals(storeId).toArray()
      const existingById = new Map(existingStoreProducts.map((row) => [String(row.id), row]))
      const serverProductIds = new Set(mappedCatalog.products.map((p) => String(p.id)))

      for (const prior of existingStoreProducts) {
        const pid = String(prior.id)
        if (!serverProductIds.has(pid) && !pendingCreateIds.has(pid)) {
          await db.storeProducts.delete([storeId, prior.id]).catch(() => {})
        }
      }
      if (scope.storeRole === 'owner') {
        const legacyProducts = await db.products.where('storeId').equals(storeId).toArray().catch(() => [])
        for (const prior of legacyProducts) {
          const pid = String(prior.id)
          if (!serverProductIds.has(pid) && !pendingCreateIds.has(pid)) {
            await db.products.delete(prior.id).catch(() => {})
          }
        }
      }

      for (const prod of mappedCatalog.products) {
        const prior = existingById.get(String(prod.id))
        const serverMilli = Math.round(Number(prod.stockBase || 0) * 1000)
        const dedMilli = pendingDeductionMilli.get(String(prod.id)) || 0
        const resolvedImageUrl = prod.imageUrl || prod.image_url || prod.image || null
        const priorDataUrl = prior?.imagePath === prod.imagePath && typeof prior?.image === 'string' && prior.image.startsWith('data:image/')
          ? prior.image
          : null
        const resolvedImage = resolvedImageUrl || priorDataUrl || null
        const reconciled = {
          ...prod,
          baseUnit: prod.baseUnit || prod.units?.[0]?.label || 'Piece',
          priceCentavos: prod.units?.[0]?.priceCentavos ?? 0,
          image: resolvedImage,
          imageUrl: resolvedImageUrl,
          image_url: resolvedImageUrl,
          stockVersion: Number.isSafeInteger(prior?.stockVersion) ? prior.stockVersion : (prod.stockVersion ?? 0),
          authoritativeStockBase: prod.stockBase,
          pendingDeductionMilli: dedMilli,
          stockBase: Math.max(0, serverMilli - dedMilli) / 1000,
          updatedAt: prod.updatedAt || new Date().toISOString(),
        }
        const safeShared = visibleProduct(reconciled, scope.storeRole)
        await db.storeProducts.put({
          ...safeShared,
          storeId,
          version: Number.isSafeInteger(reconciled.version) ? reconciled.version : 0,
        })
        if (scope.storeRole === 'owner') {
          await db.products.put({ ...safeShared, ...scopedFields(scope) })
        }
      }

      // 2. Reconcile POS sales receipts
      const pendingSaleIds = new Set(pendingSales.map((ev) => String(ev.saleId)))
      const pendingReceipts = new Set(pendingSales.map((ev) => ev.payload?.receiptNumber).filter(Boolean))
      const serverReceiptIds = new Set(serverReceipts.map((r) => String(r.id)))

      const existingSales = await db.storeTransactions.where('storeId').equals(storeId).toArray()
      for (const prior of existingSales) {
        const sid = String(prior.id)
        const rnum = prior.receiptNumber || prior.serverReceiptNumber
        if (
          prior.syncStatus === 'SYNCED'
          && !pendingSaleIds.has(sid)
          && !serverReceiptIds.has(sid)
          && (!rnum || !pendingReceipts.has(rnum))
        ) {
          await db.storeTransactions.delete([storeId, prior.id]).catch(() => {})
        }
      }

      for (const receipt of serverReceipts) {
        if (pendingReceipts.has(receipt.receiptNumber)) continue
        const visible = visibleSale(receipt, scope)
        if (visible) {
          await db.storeTransactions.put({ ...visible, storeId })
        }
      }

      // 3. Reconcile synced Utang / GCash / eLoad records in appRecords (preserving unsynced offline records)
      const existingAppRecords = await db.appRecords.where('storeId').equals(storeId).toArray().catch(() => [])
      for (const row of existingAppRecords) {
        if (
          (row.source === 'cloud' || row.syncStatus === 'SYNCED')
          && ['gcash', 'eload', 'utang', 'customer'].includes(row.type)
        ) {
          await db.appRecords.delete(row.id).catch(() => {})
        }
      }

      const cloudAppRows = []
      const seenCustomers = new Set()
      for (const u of Array.isArray(payload.utang) ? payload.utang : []) {
        const uidStr = String(u.utang_id)
        const custKey = String(u.customer_name || 'Customer').trim().toLowerCase()
        if (custKey && !seenCustomers.has(custKey)) {
          seenCustomers.add(custKey)
          cloudAppRows.push({
            operationId: `cloud:cust:${uidStr}`,
            storeId,
            userId: scope.userId,
            actorId: scope.userId,
            scopeKey: scope.scopeKey,
            serverId: u.utang_id,
            type: 'customer',
            name: u.customer_name || 'Customer',
            contact: fromDbPhMobile(u.contact_number) || '',
            address: u.address || '',
            creditLimitCentavos: u.credit_limit != null ? toCentavosSafe(u.credit_limit) : null,
            createdAt: u.created_at || payload.syncedAt,
            status: 'recorded',
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
        const s = u.sales || {}
        const principalCentavos = toCentavosSafe(u.principal_amount)
        const paidCentavos = toCentavosSafe(u.paid_amount)
        cloudAppRows.push({
          operationId: `cloud:utang:${uidStr}`,
          storeId,
          userId: scope.userId,
          actorId: s.pos?.user_id != null ? String(s.pos.user_id) : scope.userId,
          scopeKey: scope.scopeKey,
          serverId: u.utang_id,
          utangId: u.utang_id,
          saleId: u.sale_id,
          receiptNumber: s.receipt_number || `R-${u.sale_id || uidStr}`,
          type: 'utang',
          kind: 'debt',
          customerId: uidStr,
          name: u.customer_name || 'Customer',
          contact: fromDbPhMobile(u.contact_number) || '',
          address: u.address || '',
          amountCentavos: principalCentavos,
          creditPrincipalCentavos: principalCentavos,
          saleTotalCentavos: s.total_amount != null ? toCentavosSafe(s.total_amount) : principalCentavos,
          subtotalCentavos: s.subtotal != null ? toCentavosSafe(s.subtotal) : principalCentavos,
          discountCentavos: s.discount_amount != null ? toCentavosSafe(s.discount_amount) : 0,
          paidCentavos,
          status: u.status || 'unpaid',
          dueOn: u.due_date || null,
          notes: u.notes || '',
          items: s.product_name_snapshot
            ? [{
                key: String(s.sale_id || uidStr),
                productId: s.pos?.product_id != null ? String(s.pos.product_id) : null,
                name: s.product_name_snapshot,
                unitLabel: s.unit_label_snapshot || 'Piece',
                quantity: Number(s.quantity || 1),
                conversionFactor: Number(s.conversion_factor || 1),
                unitPriceCentavos: toCentavosSafe(s.unit_price),
                subtotalCentavos: toCentavosSafe(s.line_total),
              }]
            : [],
          createdAt: u.created_at || payload.syncedAt,
          syncStatus: 'SYNCED',
          source: 'cloud',
        })
        if (paidCentavos > 0 && u.paid_at) {
          cloudAppRows.push({
            operationId: `cloud:utang-pay:${uidStr}`,
            storeId,
            userId: scope.userId,
            actorId: scope.userId,
            scopeKey: scope.scopeKey,
            serverId: `pay-${uidStr}`,
            utangId: u.utang_id,
            type: 'utang',
            kind: 'payment',
            customerId: uidStr,
            name: u.customer_name || 'Customer',
            amountCentavos: toCentavosSafe(u.payment_amount || u.paid_amount),
            method: u.payment_method || 'cash',
            reference: u.reference_number || '',
            createdAt: u.paid_at,
            status: 'recorded',
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
      }

      for (const g of Array.isArray(payload.gcash) ? payload.gcash : []) {
        const gidStr = String(g.gcash_id)
        cloudAppRows.push({
          operationId: `cloud:gcash:${gidStr}`,
          storeId,
          userId: scope.userId,
          actorId: scope.userId,
          scopeKey: scope.scopeKey,
          serverId: g.gcash_id,
          type: 'gcash',
          kind: g.option === 'cash_out' ? 'cash-out' : 'cash-in',
          name: g.customer_name || 'Customer',
          phone: fromDbPhMobile(g.mobile_number) || '',
          amountCentavos: toCentavosSafe(g.principal_amount),
          serviceFeeCentavos: toCentavosSafe(g.service_fee),
          reference: g.reference_number || '',
          transactionAt: g.occurred_at || g.created_at,
          createdAt: g.created_at || payload.syncedAt,
          status: 'recorded',
          syncStatus: 'SYNCED',
          source: 'cloud',
        })
      }

      for (const e of Array.isArray(payload.eload) ? payload.eload : []) {
        const eidStr = String(e.eload_id)
        cloudAppRows.push({
          operationId: `cloud:eload:${eidStr}`,
          storeId,
          userId: scope.userId,
          actorId: scope.userId,
          scopeKey: scope.scopeKey,
          serverId: e.eload_id,
          type: 'eload',
          kind: e.network || 'Globe',
          name: fromDbPhMobile(e.mobile_number) || String(e.mobile_number || ''),
          promoName: e.promo_name || '',
          amountCentavos: toCentavosSafe(e.load_amount),
          costCentavos: toCentavosSafe(e.cost),
          serviceFeeCentavos: toCentavosSafe(e.service_fee),
          reference: e.reference_number || '',
          createdAt: e.created_at || payload.syncedAt,
          status: 'recorded',
          syncStatus: 'SYNCED',
          source: 'cloud',
        })
      }

      if (cloudAppRows.length > 0) {
        await db.appRecords.bulkAdd(cloudAppRows).catch(() => {})
      }
    },
  )

  invalidateAnalyticsCache(storeId)

  if (notify && typeof window !== 'undefined') {
    const now = Date.now()
    const lastSent = lastBootstrapNotifyByStore.get(storeId) || 0
    if (now - lastSent >= 2000) {
      lastBootstrapNotifyByStore.set(storeId, now)
      window.dispatchEvent(new CustomEvent('grosari:remote-sync', { detail: { storeId, source: 'bootstrap' } }))
    }
  }

  return {
    hydrated: true,
    storeId,
    products: mappedCatalog.products.length,
    transactions: serverReceipts.length,
    utang: (payload.utang || []).length,
    gcash: (payload.gcash || []).length,
    eload: (payload.eload || []).length,
  }
  })()

  if (fetchImpl === globalThis.fetch) {
    bootstrapInFlightByStore.set(storeId, execute)
    try {
      return await execute
    } finally {
      bootstrapInFlightByStore.delete(storeId)
    }
  }
  return execute
}
