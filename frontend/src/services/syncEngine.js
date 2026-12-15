import { db, getStoreScopedRecords } from '../database/localDb'
import { belongsToScope, createSecureUuid, getLocalScope } from '../database/localScope'
import { OUTBOX_STATUS, transitionOutboxState } from '../database/outboxState'
import { classifySyncError, scheduleOutboxRetry, SYNC_ERROR_CLASS } from '../database/outboxRetry'
import { applyStoreSnapshot } from './storeReconciliation'

const DEFAULT_LEASE_MS = 60_000
const syncError = (code) => Object.assign(new Error(code), { code })

function assertEventScope(event, scope) {
  if (!belongsToScope(event, scope)) throw syncError('STORE_SCOPE_MISMATCH')
  if (!event.operationId || !event.eventId || !event.payload) throw syncError('INVALID_PAYLOAD')
  if (event.payload.storeId !== scope.storeId || (event.payload.userId && event.payload.userId !== scope.userId)) throw syncError('STORE_SCOPE_MISMATCH')
  if (typeof event.deviceId !== 'string' || !event.deviceId) throw syncError('DEVICE_UNKNOWN')
}

function isDue(event, now, leaseMs = DEFAULT_LEASE_MS) {
  if (event.status === OUTBOX_STATUS.SYNCING) {
    const attempted = Date.parse(event.lastAttemptAt)
    const expires = event.leaseExpiresAt ? Date.parse(event.leaseExpiresAt) : attempted + leaseMs
    return !Number.isFinite(expires) || expires <= now.getTime()
  }
  return event.status === OUTBOX_STATUS.READY_FOR_SYNC
    || (event.status === OUTBOX_STATUS.RETRY_PENDING && (!event.nextRetryAt || Date.parse(event.nextRetryAt) <= now.getTime()))
}

function validateAcknowledgement(response, event) {
  const normalizedServerSaleId = typeof response?.serverSaleId === 'number'
    ? (Number.isSafeInteger(response.serverSaleId) && response.serverSaleId > 0 ? String(response.serverSaleId) : '')
    : (typeof response?.serverSaleId === 'string' ? response.serverSaleId.trim() : '')
  if (response?.status !== 'accepted' || response.operationId !== event.operationId || !normalizedServerSaleId || !Number.isFinite(Date.parse(response.acknowledgedAt))) throw syncError('INVALID_ACKNOWLEDGEMENT')
  if (event.hostedRequest && (response.totalCentavos !== event.payload.totalCentavos || !response.receiptNumber)) throw syncError('INVALID_ACKNOWLEDGEMENT')
  return { status: 'applied', eventId: event.eventId, serverSaleId: normalizedServerSaleId, acknowledgedAt: response.acknowledgedAt, ...(response.totalCentavos !== undefined ? { totalCentavos: response.totalCentavos } : {}), ...(response.receiptNumber ? { serverReceiptNumber: response.receiptNumber } : {}), ...(response.stockVersions ? { stockVersions: response.stockVersions } : {}) }
}

async function claim(id, scope, now, leaseMs) {
  return db.transaction('rw', db.pendingSync, async () => {
    const event = await db.pendingSync.get(id)
    if (!belongsToScope(event, scope) || !isDue(event, now, leaseMs)) return null
    const recovering = event.status === OUTBOX_STATUS.SYNCING || event.lastErrorClass === SYNC_ERROR_CLASS.UNKNOWN_OUTCOME
    const base = event.status === OUTBOX_STATUS.SYNCING ? { ...event, status: OUTBOX_STATUS.RETRY_PENDING } : event
    const next = { ...transitionOutboxState(base, OUTBOX_STATUS.SYNCING, { attemptedAt: now.toISOString() }), leaseToken: createSecureUuid(), leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString() }
    await db.pendingSync.put(next)
    return { event: next, recovering }
  })
}

// A fenced commit prevents an abandoned worker from overwriting its successor.
async function finish(event, next, scope) {
  return db.transaction('rw', db.pendingSync, db.transactions, db.storeTransactions, async () => {
    const current = await db.pendingSync.get(event.id)
    if (!belongsToScope(current, scope) || current.leaseToken !== event.leaseToken || current.status !== OUTBOX_STATUS.SYNCING) return null
    const result = { ...next, ...(current.hostedRequest ? { hostedRequest: current.hostedRequest } : {}), leaseToken: null, leaseExpiresAt: null }
    if (result.status === OUTBOX_STATUS.SYNCED) {
      const acknowledgement = result.acknowledgement
      const prior = (await db.storeTransactions.where('storeId').equals(scope.storeId).toArray())
        .find(sale => String(sale.serverSaleId ?? '') === String(acknowledgement.serverSaleId) || String(sale.id ?? '') === String(acknowledgement.serverSaleId))
      const matchesSameSale = Boolean(
        prior && (
          prior.id === event.saleId
          || (acknowledgement.serverReceiptNumber && (prior.receiptNumber === acknowledgement.serverReceiptNumber || prior.serverReceiptNumber === acknowledgement.serverReceiptNumber))
          || (event.payload?.receiptNumber && (prior.receiptNumber === event.payload.receiptNumber || prior.serverReceiptNumber === event.payload.receiptNumber))
          || (prior.syncStatus === OUTBOX_STATUS.SYNCED && prior.totalCentavos === event.payload?.totalCentavos)
        ),
      )
      if (prior && !matchesSameSale) throw syncError('SALE_IDENTITY_CONFLICT')
      if (prior && prior.id !== event.saleId) {
        // Cloud sale was already hydrated under serverSaleId; remove stale local-UUID duplicate cleanly
        await db.storeTransactions.delete([scope.storeId, event.saleId]).catch(() => {})
        const localLegacy = await db.transactions.get(event.saleId)
        if (localLegacy && localLegacy.storeId === scope.storeId) {
          await db.transactions.put({ ...localLegacy, syncStatus: OUTBOX_STATUS.SYNCED, serverSaleId: acknowledgement.serverSaleId, ...(acknowledgement.serverReceiptNumber ? { serverReceiptNumber: acknowledgement.serverReceiptNumber } : {}) })
        }
      } else {
        for (const table of [db.transactions, db.storeTransactions]) {
          const key = table === db.transactions ? event.saleId : [scope.storeId, event.saleId]
          const sale = await table.get(key)
          if (sale) {
            if (sale.storeId !== scope.storeId || (sale.actorId || sale.userId) !== scope.userId || (sale.serverSaleId && String(sale.serverSaleId) !== String(acknowledgement.serverSaleId))) throw syncError('SALE_IDENTITY_CONFLICT')
            await table.put({ ...sale, syncStatus: OUTBOX_STATUS.SYNCED, serverSaleId: acknowledgement.serverSaleId, ...(acknowledgement.serverReceiptNumber ? { serverReceiptNumber: acknowledgement.serverReceiptNumber } : {}) })
          }
        }
      }
    }
    await db.pendingSync.put(result)
    return result
  })
}

export function createSyncEngine({ transport, clock = () => new Date(), retryPolicy, authorize, leaseMs = DEFAULT_LEASE_MS } = {}) {
  if (!transport || typeof transport.uploadSale !== 'function') throw new TypeError('A synchronization transport is required.')
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new TypeError('A positive lease duration is required.')
  async function uploadPending(user) {
    const activeUser = { ...user }
    const scope = getLocalScope(activeUser)
    const events = (await getStoreScopedRecords('pendingSync', scope.storeId)).filter(event => belongsToScope(event, scope) && isDue(event, clock(), leaseMs)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)))
    const results = []
    for (const original of events) {
      const claimed = await claim(original.id, scope, clock(), leaseMs)
      if (!claimed) continue
      const { event, recovering } = claimed
      let next
      try {
        assertEventScope(event, scope)
        if (authorize) await authorize({ user: { ...activeUser }, scope: { ...scope }, operation: 'upload', event: structuredClone(event) })
        const args = { event: structuredClone(event), user: { ...activeUser }, scope: { ...scope } }
        let response
        if (recovering && transport.reconcileOperation) {
          response = await transport.reconcileOperation(args)
          if (response?.status === 'not_found') response = undefined
          else if (!['accepted', 'conflict', 'rejected'].includes(response?.status)) throw syncError('UNKNOWN_OUTCOME')
        }
        // Replaying the same operation is the fallback reconciliation protocol.
        // The trusted transport/server MUST enforce idempotency and current access.
        if (!response) response = await transport.uploadSale(args)
        if (response?.status === 'rejected') throw syncError(response.code || 'INVALID_PAYLOAD')
        next = response?.status === 'conflict'
          ? transitionOutboxState(event, OUTBOX_STATUS.CONFLICT, { errorCode: response.code || 'STOCK_CONFLICT', errorClass: SYNC_ERROR_CLASS.CONFLICT })
          : transitionOutboxState(event, OUTBOX_STATUS.SYNCED, { acknowledgement: validateAcknowledgement(response, event) })
      } catch (error) {
        next = scheduleOutboxRetry(event, { errorCode: error.code || 'SYNC_RETRY', errorClass: classifySyncError(error), now: clock(), policy: retryPolicy })
      }
      let saved
      try { saved = await finish(event, next, scope) }
      catch (error) {
        if (error.code !== 'SALE_IDENTITY_CONFLICT') throw error
        saved = await finish(event, transitionOutboxState(event, OUTBOX_STATUS.CONFLICT, { errorCode: error.code, errorClass: SYNC_ERROR_CLASS.CONFLICT }), scope)
      }
      if (saved) results.push(saved)
    }
    return results
  }
  async function downloadStoreUpdates(user) {
    const activeUser = { ...user }
    const scope = getLocalScope(activeUser)
    if (typeof transport.downloadStoreUpdates !== 'function') return { products: 0, transactions: 0 }
    if (authorize) await authorize({ user, scope: { ...scope }, operation: 'download' })
    const response = await transport.downloadStoreUpdates({ user: { ...user }, storeId: scope.storeId })
    return applyStoreSnapshot(response, activeUser)
  }
  // Explicit recovery of earlier clients' terminal context/session failures.
  // Only the original scope is eligible; transport authorization is repeated on
  // the subsequent reconciliation. No payload, device or operation is rebound.
  async function resumePending(user) {
    const scope = getLocalScope(user)
    return db.transaction('rw', db.pendingSync, async () => {
      const rows = await db.pendingSync.where('scopeKey').equals(scope.scopeKey).toArray()
      let resumed = 0
      for (const row of rows) {
        if (!belongsToScope(row, scope) || row.status !== OUTBOX_STATUS.FAILED_REVIEW || !['AUTH_REQUIRED', 'STORE_SCOPE_MISMATCH', 'UNKNOWN_OUTCOME', 'INVALID_ACKNOWLEDGEMENT', 'UNMAPPED_PRODUCT_UNIT', 'UNIT_MAPPING_CONFLICT'].includes(row.lastErrorCode)) continue
        assertEventScope(row, scope)
        await db.pendingSync.put({ ...row, status: OUTBOX_STATUS.RETRY_PENDING, manualReviewRequired: false, lastErrorClass: SYNC_ERROR_CLASS.UNKNOWN_OUTCOME, nextRetryAt: null, leaseToken: null, leaseExpiresAt: null })
        resumed++
      }
      return resumed
    })
  }
  async function sync(user) {
    const uploaded = await uploadPending(user)
    const downloaded = await downloadStoreUpdates(user)
    return { uploaded, downloaded, synced: uploaded.filter(event => event.status === OUTBOX_STATUS.SYNCED).length }
  }
  return Object.freeze({ uploadPending, downloadStoreUpdates, resumePending, sync })
}

export { assertEventScope, isDue, validateAcknowledgement }
