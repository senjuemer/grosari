import Dexie from 'dexie'
import { categories } from '../data/categories'
import { belongsToScope, getLocalScope, scopedFields } from './localScope'
import { OUTBOX_STATUS, transitionOutboxState } from './outboxState'
import { OUTBOX_SCHEMA_VERSION } from './outboxRetry'
import { requireOwner, visibleProduct, visibleSale } from './cachePermissions'
import { cachedDevice } from './deviceIdentity'

export const db = new Dexie('sariPosDatabase')
db.version(1).stores({ products: 'id, sku, &barcode, category, name', categories: 'name', cart: 'key', transactions: 'id, createdAt, paymentMethod', pendingSync: 'id, transactionId, status, createdAt' })
db.version(2).stores({
  products: 'id, sku, &barcode, category, name',
  categories: 'name',
  cart: 'key',
  transactions: 'id, createdAt, paymentMethod',
  pendingSync: 'id, transactionId, status, createdAt',
  appRecords: '++id, type, createdAt, status',
  heldCarts: 'id, createdAt, customerName',
})
db.version(3).stores({
  products: 'id, sku, &barcode, category, name',
  categories: 'name',
  cart: 'key',
  transactions: 'id, createdAt, paymentMethod',
  pendingSync: 'id, transactionId, status, createdAt',
  appRecords: '++id, type, createdAt, status',
  heldCarts: 'id, createdAt, customerName',
})
db.version(4).stores({
  products: 'id, sku, &barcode, category, name',
  categories: 'name',
  cart: 'key',
  transactions: 'id, createdAt, paymentMethod',
  pendingSync: 'id, transactionId, status, createdAt',
  appRecords: '++id, type, createdAt, status',
  heldCarts: 'id, createdAt, customerName',
})
db.version(5).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId]',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
})
db.version(6).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId]',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
})
// Store-scoped cache tables are intentionally separate from the legacy
// user-scoped tables. Pending outbox events and carts remain user/device scoped;
// catalog and immutable sale projections can be shared by authorized users on
// the same browser profile without changing existing record identities.
db.version(7).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId]',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
})
db.version(8).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId]',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
})
db.version(9).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId]',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
})
db.version(10).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId], storeId, operationId',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
  pendingInventoryOps: 'id, operationId, storeId, scopeKey, action, status, createdAt, [storeId+status]',
})
db.version(11).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId], storeId, operationId',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
  pendingInventoryOps: 'id, operationId, storeId, scopeKey, action, status, createdAt, [storeId+status]',
  localPinAuth: 'mobileNumber, userId, storeId, updatedAt',
  mediaCache: 'key, storeId, kind, updatedAt',
})
db.version(12).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId], storeId, operationId',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
  pendingInventoryOps: 'id, operationId, storeId, scopeKey, action, status, createdAt, [storeId+status]',
  localPinAuth: 'mobileNumber, userId, storeId, updatedAt',
  localUserAuth: 'username, userId, storeId, updatedAt',
  mediaCache: 'key, storeId, kind, updatedAt',
})
db.version(13).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId], storeId, operationId',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
  pendingInventoryOps: 'id, operationId, storeId, scopeKey, action, status, createdAt, [storeId+status]',
  localPinAuth: 'mobileNumber, userId, storeId, updatedAt',
  localUserAuth: 'username, email, userId, storeId, updatedAt',
  mediaCache: 'key, storeId, kind, updatedAt',
})
db.version(14).stores({
  products: 'id, sku, barcode, category, name, scopeKey, [storeId+userId]',
  categories: 'name',
  cart: 'key',
  scopedCarts: 'scopeKey, storeId, userId',
  transactions: 'id, createdAt, paymentMethod, scopeKey, [storeId+userId], &eventId',
  pendingSync: 'id, transactionId, status, createdAt, scopeKey, [storeId+userId], &eventId',
  appRecords: '++id, type, createdAt, status, scopeKey, [storeId+userId], storeId, operationId',
  heldCarts: 'id, createdAt, customerName, scopeKey, [storeId+userId]',
  reconciliationNotes: '++id, eventId, createdAt, scopeKey, [storeId+userId]',
  legacyQuarantine: '++id, sourceTable, sourceId, createdAt, status',
  storeProducts: '[storeId+id], storeId, sku, barcode, category, name, updatedAt, version, [storeId+barcode]',
  storeTransactions: '[storeId+id], storeId, createdAt, actorId, receiptNumber, syncStatus, [storeId+eventId]',
  notifications: 'id, storeId, type, read, dismissed, createdAt, dedupeKey, [storeId+createdAt], [storeId+dedupeKey]',
  storeProfiles: 'storeId, updatedAt, settingsVersion',
  pendingInventoryOps: 'id, operationId, storeId, scopeKey, action, status, createdAt, [storeId+status]',
  localPinAuth: 'mobileNumber, userId, storeId, updatedAt',
  localUserAuth: 'username, userId, storeId, updatedAt',
  mediaCache: 'key, storeId, kind, updatedAt',
})

export async function initializeDatabase() {
  await db.transaction('rw', db.categories, async () => {
    if (await db.categories.count() === 0) {
      await db.categories.bulkAdd(categories.map((name, order) => ({ name, order })))
    }
  })
}

const emptyCart = () => ({ items: [], discount: { type: 'fixed', value: 0 } })
const resolveScope = (userOrScope) => userOrScope?.scopeKey
  ? (scopedFields(userOrScope), userOrScope)
  : getLocalScope(userOrScope)

export async function getScopedRecords(tableName, user) {
  const scope = resolveScope(user)
  const records = await db.table(tableName).where('scopeKey').equals(scope.scopeKey).filter((record) => belongsToScope(record, scope)).toArray()
  if (tableName === 'products') return records.map(record => visibleProduct(record, scope.storeRole))
  if (tableName === 'transactions') return records.map(record => visibleSale(record, scope)).filter(Boolean)
  return records
}

export async function getScopedRecord(tableName, id, scopeOrUser) {
  const scope = resolveScope(scopeOrUser)
  const record = await db.table(tableName).get(id)
  if (!belongsToScope(record, scope)) return undefined
  if (tableName === 'products') return visibleProduct(record, scope.storeRole)
  if (tableName === 'transactions') return visibleSale(record, scope) || undefined
  return record
}

export async function addScopedRecord(tableName, record, userOrScope) {
  const scope = userOrScope?.scopeKey ? userOrScope : getLocalScope(userOrScope)
  if (tableName === 'products') requireOwner(scope)
  return db.table(tableName).add({ ...record, ...scopedFields(scope) })
}

export async function updateScopedRecord(tableName, id, changes, userOrScope) {
  const scope = resolveScope(userOrScope)
  if (tableName === 'products') requireOwner(scope)
  const record = await getScopedRecord(tableName, id, scope)
  if (!record) throw new Error('This local record is not available in the active account.')
  return db.table(tableName).update(id, changes)
}

export async function deleteScopedRecord(tableName, id, userOrScope) {
  const scope = resolveScope(userOrScope)
  if (tableName === 'products') requireOwner(scope)
  const record = await getScopedRecord(tableName, id, scope)
  if (!record) throw new Error('This local record is not available in the active account.')
  return db.table(tableName).delete(id)
}

export async function loadCart(user) {
  const scope = resolveScope(user)
  return (await db.scopedCarts.get(scope.scopeKey))?.value || emptyCart()
}

export async function saveCart(cart, user) {
  const scope = resolveScope(user)
  return db.scopedCarts.put({ ...scopedFields(scope), value: cart, updatedAt: new Date().toISOString() })
}

function requireStoreId(storeId) {
  const normalized = typeof storeId === 'number' && Number.isSafeInteger(storeId) && storeId > 0
    ? String(storeId)
    : typeof storeId === 'string' ? storeId.trim() : ''
  if (!normalized) throw new Error('A verified store is required for shared local data.')
  return normalized
}

export async function getStoreScopedRecords(tableName, storeId) {
  requireStoreId(storeId)
  return db.table(tableName).where('storeId').equals(storeId).toArray()
}

export async function getStoreCatalog(user) {
  const scope = resolveScope(user)
  const [shared, legacy] = await Promise.all([
    getStoreScopedRecords('storeProducts', scope.storeId),
    getScopedRecords('products', scope),
  ])
  const byId = new Map(legacy.map((record) => [record.id, record]))
  shared.forEach((record) => {
    const existing = byId.get(record.id)
    byId.set(record.id, {
      ...existing,
      ...record,
      image: record.image || existing?.image || null,
      imagePath: record.imagePath || existing?.imagePath || null,
      emoji: record.emoji || existing?.emoji || '📦',
    })
  })
  return Array.from(byId.values()).filter(record => !record.archivedAt && !record.deleted).map(record => visibleProduct(record, scope.storeRole))
}

export async function putStoreCatalogRecord(record, user) {
  const scope = resolveScope(user)
  requireOwner(scope)
  if (!record?.id || (record.storeId && record.storeId !== scope.storeId)) throw new Error('Shared catalog record does not match the active store.')
  return db.storeProducts.put({ ...record, storeId: scope.storeId, version: Number.isSafeInteger(record.version) ? record.version : 0 })
}

export async function deleteStoreCatalogRecord(productId, user) {
  const scope = resolveScope(user)
  requireOwner(scope)
  // A tombstone also hides legacy copies without deleting offline evidence.
  const current = await db.storeProducts.get([scope.storeId, productId])
  return db.storeProducts.put({ ...current, id: productId, storeId: scope.storeId, archivedAt: new Date().toISOString() })
}

export async function getStoreSales(user, { ownerOnly = false } = {}) {
  const scope = resolveScope(user)
  if (ownerOnly) requireOwner(scope)
  const [shared, legacy] = await Promise.all([
    getStoreScopedRecords('storeTransactions', scope.storeId),
    getScopedRecords('transactions', scope),
  ])
  const byId = new Map(legacy.map((record) => [record.id, record]))
  shared.forEach((record) => byId.set(record.id, record))
  const seen = new Set()
  return Array.from(byId.values()).filter(record => {
    const key = record.operationId || record.eventId || record.serverSaleId || record.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).map(record => visibleSale(record, scope)).filter(Boolean)
}

export async function putStoreSale(record, user) {
  const scope = resolveScope(user)
  if (!record?.id || record.storeId !== scope.storeId || record.userId !== scope.userId) {
    throw new Error('Shared sale actor or store does not match the active account.')
  }
  return db.storeTransactions.put({ ...record, actorId: record.userId, storeId: scope.storeId, syncStatus: record.syncStatus || 'LOCAL_PENDING' })
}

export async function getStoreAppRecords(user, type = null) {
  const scope = resolveScope(user)
  if (type === 'expense' && scope.storeRole !== 'owner') return []
  const rows = await db.appRecords
    .where('storeId')
    .equals(scope.storeId)
    .filter((record) => {
      if (type && record.type !== type) return false
      if (scope.storeRole === 'owner') return true
      if (record.type === 'expense') return false
      if (['customer', 'utang'].includes(record.type)) return true
      return (record.actorId || record.userId) === scope.userId
    })
    .toArray()
  return rows
}

export class InsufficientLocalStockError extends Error {
  constructor(shortages) {
    super('Local stock is insufficient; this sale cannot be completed offline.')
    this.name = 'InsufficientLocalStockError'
    this.shortages = shortages
  }
}

function payloadFingerprint(transaction) {
  const { payloadFingerprint: _ignored, ...payload } = transaction
  return JSON.stringify(payload)
}

export async function completeLocalSale(transaction, inventoryDeductions, user, {
  clearActiveCart = true,
} = {}) {
  const scope = getLocalScope(user)
  if (!transaction?.id || !transaction?.eventId || transaction.storeId !== scope.storeId || transaction.userId !== scope.userId) {
    throw new Error('Sale identity does not match the verified active account and store.')
  }
  if (!Array.isArray(inventoryDeductions) || inventoryDeductions.length === 0) {
    throw new Error('At least one valid inventory deduction is required.')
  }
  const deductions = new Map()
  for (const item of inventoryDeductions) {
    if (!item?.productId || !Number.isSafeInteger(item.baseQuantityMilli) || item.baseQuantityMilli <= 0) {
      throw new Error('Sale contains an invalid stock conversion.')
    }
    const current = deductions.get(item.productId)
    deductions.set(item.productId, {
      productId: item.productId,
      name: item.name,
      baseQuantityMilli: item.baseQuantityMilli + (current?.baseQuantityMilli || 0),
    })
  }

  const fingerprint = payloadFingerprint(transaction)
  return db.transaction('rw', db.products, db.storeProducts, db.transactions, db.storeTransactions, db.pendingSync, db.scopedCarts, async () => {
    const existing = await db.transactions.get(transaction.id)
    if (existing) {
      if (!belongsToScope(existing, scope) || existing.eventId !== transaction.eventId || existing.payloadFingerprint !== fingerprint) {
        throw new Error('This sale ID was already used for a different sale.')
      }
      const event = await db.pendingSync.get(existing.eventId)
      if (!belongsToScope(event, scope) || event.payloadFingerprint !== fingerprint) {
        throw new Error('The saved sale has no matching account-scoped outbox event.')
      }
      return existing
    }

    const shortages = []
    const products = new Map()
    const sharedProducts = new Map()
    for (const deduction of deductions.values()) {
      const sharedProduct = await db.storeProducts.get([scope.storeId, deduction.productId])
      const product = sharedProduct || await db.products.get(deduction.productId)
      if (product?.archivedAt || product?.deleted) throw new Error('Product is archived and cannot be sold.')
      if (!sharedProduct && !belongsToScope(product, scope)) {
        throw new Error(`Product "${deduction.name}" is not available in the active account and store.`)
      }
      const stock = Number(product.stockBase)
      const availableMilli = Math.round(stock * 1000)
      if (!Number.isFinite(stock) || !Number.isSafeInteger(availableMilli) || Math.abs(stock - availableMilli / 1000) > 1e-9) {
        throw new Error(`Product "${deduction.name}" has an invalid local stock quantity.`)
      }
      products.set(product.id, product)
      if (sharedProduct) sharedProducts.set(product.id, sharedProduct)
      if (deduction.baseQuantityMilli > availableMilli) {
        shortages.push({
          productId: product.id,
          name: deduction.name,
          baseUnit: product.baseUnit,
          requestedMilli: deduction.baseQuantityMilli,
          availableMilli,
          shortfallMilli: deduction.baseQuantityMilli - availableMilli,
        })
      }
    }
    if (shortages.length) throw new InsufficientLocalStockError(shortages)

    const stockWarning = null
    const savedSale = {
      ...transaction,
      ...scopedFields(scope),
      stockWarning,
      syncStatus: 'LOCAL_PENDING',
      payloadFingerprint: fingerprint,
    }

    const event = transitionOutboxState({
      id: transaction.eventId,
      eventId: transaction.eventId,
      clientSaleId: transaction.id,
      storeId: scope.storeId,
      userId: scope.userId,
      scopeKey: scope.scopeKey,
      operationId: transaction.eventId,
      // Local hint only. Every hosted RPC must verify the actual server device.
      // Existing null-device events are never silently rebound on registration.
      deviceId: cachedDevice(user)?.deviceId || null,
      saleId: transaction.id,
      createdAt: transaction.createdAt,
      schemaVersion: OUTBOX_SCHEMA_VERSION,
      payload: savedSale,
      inventoryDeductions: Array.from(deductions.values()),
      payloadFingerprint: fingerprint,
      status: OUTBOX_STATUS.LOCAL_PENDING,
      attempts: 0,
      lastAttemptAt: null,
      nextRetryAt: null,
      lastErrorCode: null,
      lastErrorClass: null,
      acknowledgement: null,
    }, OUTBOX_STATUS.READY_FOR_SYNC)

    for (const deduction of deductions.values()) {
      const product = products.get(deduction.productId)
      const nextMilli = Math.round(Number(product.stockBase) * 1000) - deduction.baseQuantityMilli
      if (sharedProducts.has(product.id)) {
        await db.storeProducts.update([scope.storeId, product.id], {
          stockBase: nextMilli / 1000,
          updatedAt: transaction.createdAt,
        })
        const localProduct = await db.products.get(product.id)
        if (belongsToScope(localProduct, scope)) {
          await db.products.update(product.id, { stockBase: nextMilli / 1000, updatedAt: transaction.createdAt })
        }
      } else await db.products.update(product.id, {
        stockBase: nextMilli / 1000,
        updatedAt: transaction.createdAt,
      })
    }
    await db.transactions.add(savedSale)
    await db.storeTransactions.put({ ...savedSale, storeId: scope.storeId, actorId: scope.userId, syncStatus: 'LOCAL_PENDING' })
    await db.pendingSync.add(event)
    if (clearActiveCart) {
      await db.scopedCarts.put({ ...scopedFields(scope), value: emptyCart(), updatedAt: transaction.createdAt })
    }
    return savedSale
  })
}
