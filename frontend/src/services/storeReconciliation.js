import { db } from '../database/localDb'
import { getLocalScope } from '../database/localScope'
import { visibleProduct, visibleSale } from '../database/cachePermissions'
import { unpackDescriptionAndImage } from '../utils/productImage'

const fail = (code) => { throw Object.assign(new Error(code), { code }) }
const operationOf = sale => sale.operationId || sale.eventId

function quantityMilli(quantity) {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity)) fail('INVALID_STOCK_SNAPSHOT')
  const milli = Math.round(quantity * 1000)
  if (!Number.isSafeInteger(milli) || Math.abs(quantity - milli / 1000) > 1e-9) fail('INVALID_STOCK_SNAPSHOT')
  return milli
}

function deductions(event) {
  if (Array.isArray(event.inventoryDeductions)) return event.inventoryDeductions
  if (!Array.isArray(event.payload?.items)) fail('PENDING_DEDUCTION_REVIEW')
  return event.payload.items.map(item => ({ productId: item.productId, baseQuantityMilli: quantityMilli(item.quantity * item.conversionFactor) }))
}

function validateRows(rows, storeId) {
  const ids = new Set()
  for (const row of rows) {
    if (!row?.id || row.storeId !== storeId) fail('STORE_SCOPE_MISMATCH')
    if (ids.has(row.id)) fail('DUPLICATE_SNAPSHOT_ID')
    ids.add(row.id)
  }
}

function sameEvidence(local, server) {
  for (const field of ['subtotalCentavos', 'discountCentavos', 'totalCentavos', 'paymentMethod', 'amountReceivedCentavos', 'changeCentavos']) {
    if (server[field] !== undefined && local[field] !== undefined && server[field] !== local[field]) fail('SALE_EVIDENCE_CONFLICT')
  }
  if (local.items && server.items) {
    if (local.items.length !== server.items.length) fail('SALE_EVIDENCE_CONFLICT')
    for (let i = 0; i < local.items.length; i++) {
      const l = local.items[i]
      const s = server.items[i]
      if (l.quantity !== s.quantity) fail('SALE_EVIDENCE_CONFLICT')
      if (l.conversionFactor !== s.conversionFactor) fail('SALE_EVIDENCE_CONFLICT')
      if (l.unitPriceCentavos !== s.unitPriceCentavos) fail('SALE_EVIDENCE_CONFLICT')
      if (l.subtotalCentavos !== s.subtotalCentavos) fail('SALE_EVIDENCE_CONFLICT')
      if (l.productId && s.productId && l.productId !== s.productId && l.serverVariantId !== s.productId && l.productId !== s.variantId) fail('SALE_EVIDENCE_CONFLICT')
      if (l.unitId && s.unitId && l.unitId !== s.unitId && l.serverUnitId !== s.unitId) fail('SALE_EVIDENCE_CONFLICT')
    }
  }
}

export async function applyStoreSnapshot(response, user) {
  const scope = getLocalScope(user)
  if (!response || (response.products !== undefined && !Array.isArray(response.products)) || (response.transactions !== undefined && !Array.isArray(response.transactions))) fail('INVALID_SNAPSHOT')
  const products = response.products || []
  const sales = response.transactions || []
  validateRows(products, scope.storeId)
  validateRows(sales, scope.storeId)
  for (const sale of sales) {
    if (!operationOf(sale)) fail('INVALID_SALE_IDENTITY')
    if (!sale.actorId && !sale.userId) fail('INVALID_SALE_ACTOR')
    if (!visibleSale(sale, scope)) fail('SALE_ACCESS_DENIED')
  }
  return db.transaction('rw', db.storeProducts, db.storeTransactions, db.transactions, db.pendingSync, async () => {
    const events = await db.pendingSync.where('storeId').equals(scope.storeId).toArray()
    if (response.appliedOperationIds !== undefined && (!Array.isArray(response.appliedOperationIds) || response.appliedOperationIds.some(id => typeof id !== 'string' || !id))) fail('INVALID_SNAPSHOT')
    const included = new Set(response.appliedOperationIds || [])
    // Sales in this same authorized authoritative response prove inclusion.
    sales.forEach(sale => { if (operationOf(sale)) included.add(operationOf(sale)) })
    const cachedSales = await db.storeTransactions.where('storeId').equals(scope.storeId).toArray()
    for (const downloaded of sales) {
      const op = operationOf(downloaded)
      const candidates = events.filter(event => (op && event.operationId === op) || event.acknowledgement?.serverSaleId === downloaded.id)
      if (candidates.length > 1) fail('SALE_IDENTITY_CONFLICT')
      const event = candidates[0]
      const matched = cachedSales.filter(sale => sale.id === downloaded.id || sale.serverSaleId === downloaded.id || (op && operationOf(sale) === op) || (event && sale.id === event.saleId))
      if (matched.length > 1) fail('SALE_IDENTITY_CONFLICT')
      let original = matched[0]
      if (!original && event) original = await db.transactions.get(event.saleId)
      if (original && original.storeId !== scope.storeId) fail('STORE_SCOPE_MISMATCH')
      if (event && (event.userId !== (downloaded.actorId || downloaded.userId) || (event.acknowledgement && event.acknowledgement.serverSaleId !== downloaded.id))) fail('SALE_IDENTITY_CONFLICT')
      if (original && ((original.actorId || original.userId) !== (downloaded.actorId || downloaded.userId) || (original.serverSaleId && original.serverSaleId !== downloaded.id))) fail('SALE_IDENTITY_CONFLICT')
      if (original) sameEvidence(original, downloaded)
      const record = original
        ? { ...original, serverSaleId: downloaded.id, serverReceiptNumber: downloaded.receiptNumber || original.serverReceiptNumber, operationId: op || original.operationId, syncStatus: 'SYNCED' }
        : { ...downloaded, serverSaleId: downloaded.id, syncStatus: 'SYNCED' }
      await db.storeTransactions.put(visibleSale(record, scope))
      // Keep original payload, receipt and outbox evidence; add only identity metadata.
      if (event) {
        const local = await db.transactions.get(event.saleId)
        if (local) await db.transactions.put({ ...local, serverSaleId: downloaded.id, serverReceiptNumber: downloaded.receiptNumber, syncStatus: 'SYNCED' })
      }
    }

    for (const downloaded of products) {
      const prior = await db.storeProducts.get([scope.storeId, downloaded.id])
      const version = downloaded.stockVersion ?? downloaded.version
      if (!Number.isSafeInteger(version) || version < 0) fail('INVALID_STOCK_VERSION')
      const previousVersion = prior?.stockVersion
      if (previousVersion !== undefined && version < previousVersion) fail('STALE_SNAPSHOT')
      const archived = Boolean(downloaded.archivedAt || downloaded.deleted)
      const authoritative = downloaded.stockBase ?? (archived ? prior?.authoritativeStockBase ?? 0 : undefined)
      const serverMilli = quantityMilli(authoritative)
      if (serverMilli < 0) fail('INVALID_STOCK_SNAPSHOT')
      if (previousVersion === version && prior.authoritativeStockBase !== undefined) {
        const priorAuthMilli = quantityMilli(prior.authoritativeStockBase)
        const priorArchivedWithoutUnarchive = Boolean(prior.archivedAt || prior.deleted) && !archived
        if (priorAuthMilli !== serverMilli) {
          // Heal legacy client bug where confirmed Inventory.jsx stock-in updated stockVersion and stockBase
          // locally without updating authoritativeStockBase. Genuine equivocation (prior.stockBase + pending !== server)
          // still raises SNAPSHOT_CONTENT_CONFLICT atomically.
          const priorLocalStockMilli = prior.stockBase !== undefined ? quantityMilli(prior.stockBase) : NaN
          const priorPendingMilli = Number.isSafeInteger(prior.pendingDeductionMilli) ? prior.pendingDeductionMilli : 0
          const alreadyMatchesServer =
            Number.isSafeInteger(priorLocalStockMilli) &&
            priorLocalStockMilli + priorPendingMilli === serverMilli
          if (!alreadyMatchesServer) fail('SNAPSHOT_CONTENT_CONFLICT')
        }
        if (priorArchivedWithoutUnarchive) fail('SNAPSHOT_CONTENT_CONFLICT')
      }
      if (prior?.authoritativeUpdatedAt && downloaded.updatedAt && Date.parse(downloaded.updatedAt) < Date.parse(prior.authoritativeUpdatedAt)) fail('STALE_SNAPSHOT')
      const knownIncluded = new Set([...(prior?.includedOperationIds || []), ...included])
      let pendingMilli = 0
      for (const event of events) {
        if (knownIncluded.has(event.operationId)) continue
        const acknowledgedVersion = event.acknowledgement?.stockVersions?.[downloaded.id]
        if (event.status === 'SYNCED' && Number.isSafeInteger(acknowledgedVersion) && version >= acknowledgedVersion) continue
        // Even terminal/conflicted sales remain evidence of goods sold locally.
        for (const deduction of deductions(event)) {
          if (!deduction.productId || !Number.isSafeInteger(deduction.baseQuantityMilli) || deduction.baseQuantityMilli <= 0) fail('PENDING_DEDUCTION_REVIEW')
          if (deduction.productId === downloaded.id) pendingMilli += deduction.baseQuantityMilli
        }
      }
      if (!Number.isSafeInteger(pendingMilli)) fail('PENDING_DEDUCTION_REVIEW')
      const unpacked = unpackDescriptionAndImage(
        downloaded.description ?? prior?.description ?? '',
        downloaded.image || prior?.image || null,
        downloaded.imagePath || prior?.imagePath || null
      )
      const record = {
        ...prior,
        ...downloaded,
        description: unpacked.description,
        image: unpacked.image,
        imagePath: unpacked.imagePath,
        emoji: downloaded.emoji || prior?.emoji || '📦',
        supplier: downloaded.supplier ?? prior?.supplier ?? '',
        reorderLevel: downloaded.reorderLevel ?? prior?.reorderLevel ?? null,
        expirationDate: downloaded.expirationDate ?? prior?.expirationDate ?? null,
        stockVersion: version,
        authoritativeStockBase: authoritative,
        pendingDeductionMilli: pendingMilli,
        stockBase: Math.max(0, serverMilli - pendingMilli) / 1000,
        stockConflict: pendingMilli > serverMilli,
        includedOperationIds: [...knownIncluded],
      }
      await db.storeProducts.put({ ...visibleProduct(record, scope.storeRole), includedOperationIds: record.includedOperationIds, authoritativeUpdatedAt: downloaded.updatedAt || prior?.authoritativeUpdatedAt })
    }
    return { products: products.length, transactions: sales.length }
  })
}
