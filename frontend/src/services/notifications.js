import { db } from '../database/localDb'
import { getLocalScope } from '../database/localScope'
import { createUuid } from '../utils/uuid'
import { formatPeso } from '../utils/currency'
import { formatStockQuantity, getAvailableBaseMilli, getLowStockThreshold } from './stockValidation'

const STOCK_ALERT_STATE_PREFIX = 'grosari:stock-alert-state:'
const MAX_STORED_NOTIFICATIONS = 150

function isOwnerUser(user) {
  return user?.storeRole === 'owner' || user?.role === 'admin'
}

function resolveNotificationScope(user) {
  if (!user?.id || !user?.storeId) return null
  try {
    return getLocalScope(user)
  } catch {
    return null
  }
}

function emitNotificationsUpdated(storeId) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:notifications-updated', { detail: { storeId } }))
  }
}

function readStockAlertMap(storeId) {
  try {
    const raw = localStorage.getItem(`${STOCK_ALERT_STATE_PREFIX}${storeId}`)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeStockAlertMap(storeId, map) {
  try {
    localStorage.setItem(`${STOCK_ALERT_STATE_PREFIX}${storeId}`, JSON.stringify(map))
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

function canViewNotification(record, user) {
  if (!record || record.storeId !== user?.storeId) return false
  if (record.roleTarget === 'owner' && !isOwnerUser(user)) return false
  return true
}

export async function addNotification(user, payload) {
  const scope = resolveNotificationScope(user)
  if (!scope || !payload?.title) return null

  const dedupeKey = payload.dedupeKey ? String(payload.dedupeKey) : null
  if (dedupeKey) {
    const existing = await db.notifications
      .where('[storeId+dedupeKey]')
      .equals([scope.storeId, dedupeKey])
      .filter((row) => !row.dismissed && !row.read)
      .first()
    if (existing) return existing
  }

  const record = {
    id: payload.id || createUuid(),
    storeId: scope.storeId,
    scopeKey: scope.scopeKey,
    roleTarget: payload.roleTarget || 'all',
    type: payload.type || 'info',
    severity: payload.severity || 'info',
    title: String(payload.title),
    message: String(payload.message || ''),
    route: payload.route || '/pos',
    entityId: payload.entityId || null,
    dedupeKey,
    read: false,
    dismissed: false,
    createdAt: payload.createdAt || new Date().toISOString(),
  }

  await db.notifications.put(record)

  const count = await db.notifications.where('storeId').equals(scope.storeId).count()
  if (count > MAX_STORED_NOTIFICATIONS) {
    const rows = await db.notifications.where('storeId').equals(scope.storeId).sortBy('createdAt')
    const excessIds = rows.slice(0, rows.length - MAX_STORED_NOTIFICATIONS).map((row) => row.id)
    if (excessIds.length) await db.notifications.bulkDelete(excessIds)
  }

  emitNotificationsUpdated(scope.storeId)
  return record
}

export async function getNotifications(user, { includeDismissed = false, limit = 50 } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope) return []
  const rows = await db.notifications
    .where('storeId')
    .equals(scope.storeId)
    .reverse()
    .sortBy('createdAt')
  return rows
    .filter((row) => (includeDismissed || !row.dismissed) && canViewNotification(row, user))
    .slice(0, limit)
}

export async function getUnreadNotificationCount(user) {
  const list = await getNotifications(user, { limit: 150 })
  return list.filter((item) => !item.read).length
}

export async function markNotificationRead(user, notificationId) {
  const scope = resolveNotificationScope(user)
  if (!scope || !notificationId) return
  const existing = await db.notifications.get(notificationId)
  if (!existing || existing.storeId !== scope.storeId) return
  await db.notifications.update(notificationId, { read: true })
  emitNotificationsUpdated(scope.storeId)
}

export async function markAllNotificationsRead(user) {
  const scope = resolveNotificationScope(user)
  if (!scope) return
  const rows = await db.notifications.where('storeId').equals(scope.storeId).toArray()
  const unreadIds = rows
    .filter((row) => !row.read && !row.dismissed && canViewNotification(row, user))
    .map((row) => row.id)
  if (!unreadIds.length) return
  await db.notifications.bulkUpdate(unreadIds.map((id) => ({ key: id, changes: { read: true } })))
  emitNotificationsUpdated(scope.storeId)
}

export async function dismissNotification(user, notificationId) {
  const scope = resolveNotificationScope(user)
  if (!scope || !notificationId) return
  const existing = await db.notifications.get(notificationId)
  if (!existing || existing.storeId !== scope.storeId) return
  await db.notifications.update(notificationId, { dismissed: true, read: true })
  emitNotificationsUpdated(scope.storeId)
}

export async function clearAllNotifications(user) {
  const scope = resolveNotificationScope(user)
  if (!scope) return
  const rows = await db.notifications.where('storeId').equals(scope.storeId).toArray()
  const targetIds = rows
    .filter((row) => !row.dismissed && canViewNotification(row, user))
    .map((row) => row.id)
  if (!targetIds.length) return
  await db.notifications.bulkUpdate(targetIds.map((id) => ({ key: id, changes: { dismissed: true, read: true } })))
  emitNotificationsUpdated(scope.storeId)
}

export async function evaluateCatalogNotifications({ user, products } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope || !Array.isArray(products) || products.length === 0) return []

  const stateMap = readStockAlertMap(scope.storeId)
  const candidates = []
  const restockedProductIds = new Set()
  let stateChanged = false
  const now = new Date()
  const nowMs = now.getTime()

  for (const product of products) {
    if (!product?.id) continue
    const availableBase = getAvailableBaseMilli(product) / 1000
    const productThreshold = getLowStockThreshold(product)
    const nextState = availableBase <= 0
      ? 'out'
      : productThreshold !== null && availableBase <= productThreshold
        ? 'low'
        : 'ok'
    const prevState = stateMap[product.id] || null

    if (prevState !== nextState) {
      stateMap[product.id] = nextState
      stateChanged = true

      if (nextState === 'out') {
        candidates.push({
          type: 'out_of_stock',
          severity: 'critical',
          roleTarget: 'all',
          title: 'Out of stock alert',
          message: `${product.name} is out of stock (0 ${product.baseUnit || 'units'} left).`,
          route: '/inventory',
          entityId: product.id,
          dedupeKey: `out_of_stock:${product.id}`,
        })
      } else if (nextState === 'low') {
        candidates.push({
          type: 'low_stock',
          severity: 'warning',
          roleTarget: 'all',
          title: 'Low stock alert',
          message: `${product.name} has ${formatStockQuantity(availableBase)} ${product.baseUnit || 'units'} left (threshold: ${formatStockQuantity(productThreshold)}).`,
          route: '/inventory',
          entityId: product.id,
          dedupeKey: `low_stock:${product.id}`,
        })
      } else if (prevState === 'low' || prevState === 'out') {
        restockedProductIds.add(product.id)
        candidates.push({
          type: 'restocked',
          severity: 'success',
          roleTarget: 'all',
          title: 'Stock replenished',
          message: `${product.name} restocked to ${formatStockQuantity(availableBase)} ${product.baseUnit || 'units'}.`,
          route: '/inventory',
          entityId: product.id,
        })
      }
    }

    if (product.expirationDate) {
      const expiryTime = Date.parse(product.expirationDate)
      if (Number.isFinite(expiryTime)) {
        const diffDays = Math.ceil((expiryTime - nowMs) / (24 * 60 * 60 * 1000))
        if (diffDays <= 0) {
          candidates.push({
            type: 'expired',
            severity: 'critical',
            roleTarget: 'all',
            title: 'Expired product alert',
            message: `${product.name} passed its expiration date (${new Date(expiryTime).toLocaleDateString('en-PH')}).`,
            route: '/inventory',
            entityId: product.id,
            dedupeKey: `expired:${product.id}:${new Date(expiryTime).toISOString().slice(0, 10)}`,
          })
        } else if (diffDays <= 7) {
          candidates.push({
            type: 'expiring_soon',
            severity: 'warning',
            roleTarget: 'all',
            title: 'Expiring soon',
            message: `${product.name} expires in ${diffDays} day${diffDays === 1 ? '' : 's'}.`,
            route: '/inventory',
            entityId: product.id,
            dedupeKey: `expiring:${product.id}:${new Date(expiryTime).toISOString().slice(0, 10)}`,
          })
        }
      }
    }
  }

  if (stateChanged) {
    writeStockAlertMap(scope.storeId, stateMap)
  }

  if (candidates.length === 0 && restockedProductIds.size === 0) {
    return []
  }

  const existingRows = await db.notifications.where('storeId').equals(scope.storeId).toArray()
  const activeByDedupe = new Map()
  const openStockNoticeIds = []

  for (const row of existingRows) {
    if (row.dedupeKey && !row.dismissed && !row.read) {
      activeByDedupe.set(row.dedupeKey, row)
    }
    if (
      restockedProductIds.size > 0
      && restockedProductIds.has(row.entityId)
      && ['low_stock', 'out_of_stock'].includes(row.type)
      && !row.read
    ) {
      openStockNoticeIds.push(row.id)
    }
  }

  if (openStockNoticeIds.length > 0) {
    await db.notifications.bulkUpdate(openStockNoticeIds.map((id) => ({ key: id, changes: { read: true } })))
  }

  const created = []
  const toInsert = []
  const baseCreatedAt = now.toISOString()

  for (const payload of candidates) {
    const dedupeKey = payload.dedupeKey ? String(payload.dedupeKey) : null
    if (dedupeKey && activeByDedupe.has(dedupeKey)) {
      created.push(activeByDedupe.get(dedupeKey))
      continue
    }
    const record = {
      id: payload.id || createUuid(),
      storeId: scope.storeId,
      scopeKey: scope.scopeKey,
      roleTarget: payload.roleTarget || 'all',
      type: payload.type || 'info',
      severity: payload.severity || 'info',
      title: String(payload.title),
      message: String(payload.message || ''),
      route: payload.route || '/pos',
      entityId: payload.entityId || null,
      dedupeKey,
      read: false,
      dismissed: false,
      createdAt: payload.createdAt || baseCreatedAt,
    }
    if (dedupeKey) activeByDedupe.set(dedupeKey, record)
    toInsert.push(record)
    created.push(record)
  }

  if (toInsert.length > 0) {
    await db.notifications.bulkPut(toInsert)
    const totalCount = existingRows.length + toInsert.length
    if (totalCount > MAX_STORED_NOTIFICATIONS) {
      const sorted = await db.notifications.where('storeId').equals(scope.storeId).sortBy('createdAt')
      const excessIds = sorted.slice(0, Math.max(0, sorted.length - MAX_STORED_NOTIFICATIONS)).map((row) => row.id)
      if (excessIds.length) await db.notifications.bulkDelete(excessIds)
    }
  }

  if (toInsert.length > 0 || openStockNoticeIds.length > 0) {
    emitNotificationsUpdated(scope.storeId)
  }

  return created
}

export async function notifySaleCompleted({ user, transaction } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope || !transaction) return null
  return addNotification(user, {
    type: 'sale_completed',
    severity: 'success',
    roleTarget: 'owner',
    title: 'New sale completed',
    message: `Receipt ${transaction.receiptNumber || transaction.id?.slice(0, 8)} · ${formatPeso(transaction.totalCentavos || 0)}`,
    route: '/sales',
    entityId: transaction.id,
    dedupeKey: transaction.id ? `sale:${transaction.id}` : null,
  })
}

export async function notifySyncIssue({ user, errorCode, message } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope || !errorCode) return null
  const hourBucket = new Date().toISOString().slice(0, 13)
  return addNotification(user, {
    type: 'sync_issue',
    severity: 'critical',
    roleTarget: 'all',
    title: errorCode === 'STOCK_CONFLICT'
      ? 'Inventory sync conflict'
      : errorCode === 'UNMAPPED_PRODUCT_UNIT' || errorCode === 'UNIT_MAPPING_CONFLICT'
        ? 'Product units updated automatically'
        : 'Cloud synchronization needs attention',
    message: message || 'Some store updates could not finish syncing yet. Open Sync Center to tap Sync Now.',
    route: '/sync',
    dedupeKey: `sync:error:${errorCode}:${hourBucket}`,
  })
}

export async function notifySyncRestored({ user } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope) return null
  const openErrors = await db.notifications
    .where('storeId')
    .equals(scope.storeId)
    .filter((row) => row.type === 'sync_issue' && !row.read)
    .toArray()
  if (openErrors.length) {
    await db.notifications.bulkUpdate(openErrors.map((row) => ({ key: row.id, changes: { read: true } })))
  }
  return addNotification(user, {
    type: 'sync_restored',
    severity: 'success',
    roleTarget: 'all',
    title: 'Synchronization restored',
    message: 'Synchronization restored. Your latest confirmed store data is available.',
    route: '/sync',
    dedupeKey: `sync:restored:${new Date().toISOString().slice(0, 13)}`,
  })
}

export async function notifySyncSuccess({ user, syncedCount = 0 } = {}) {
  const scope = resolveNotificationScope(user)
  if (!scope || syncedCount <= 0) return null
  return addNotification(user, {
    type: 'sync_success',
    severity: 'success',
    roleTarget: 'all',
    title: 'Store data synchronized',
    message: `Your store data is up to date (${syncedCount} item${syncedCount === 1 ? '' : 's'} synced).`,
    route: '/sync',
    dedupeKey: `sync:ok:${new Date().toISOString().slice(0, 13)}:${syncedCount}`,
  })
}

