import { db, getScopedRecords, getStoreScopedRecords } from '../database/localDb'
import { belongsToScope, getLocalScope } from '../database/localScope'
import { cachedDevice, deviceKey, isEntityId } from '../database/deviceIdentity'
import { OUTBOX_STATUS } from '../database/outboxState'
import { normalizeProductUnit } from '../utils/units'
import { registerDevice } from './deviceAuthorization'
import { createHostedSyncAdapter } from './hostedSyncAdapter'
import { createSyncEngine } from './syncEngine'
import { supabase } from './supabase'
import { getApiSessionToken } from './mobilePinAuth'
import {
  createExpressSyncClient,
  shouldUseExpressSyncClient,
  triggerBackendDualDbSync,
} from './expressSyncClient'
import { resolveProductImageFromStorage, uploadProductImageToStorage } from '../utils/productImage'
import { notifySyncIssue, notifySyncRestored, notifySyncSuccess } from './notifications'
import { describeSyncError } from './syncStatus'
import {
  fetchAndCacheActorProfile,
  fetchAndCacheCloudStoreProfile,
  flushPendingStoreProfileSync,
} from './storeProfile'
import { flushPendingLedgerRecords } from './cloudLedgers'
import { flushPendingInventoryOps, pendingInventoryOpCount } from './inventoryOutbox'
import { bootstrapStoreFromCloud } from './storeBootstrap'

export function isHostedSyncEnabled({ allowHosted } = {}) {
  if (typeof allowHosted === 'boolean') return allowHosted
  if (import.meta.env.MODE === 'test' || import.meta.env.VITE_GROSARI_PREVIEW === 'true') {
    return import.meta.env.VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS === 'true'
  }
  if (import.meta.env.VITE_LOCAL_ONLY === 'true') return false
  return true
}

function syncMetaKey(scope) {
  return `grosari:sync-meta:v1:${scope.scopeKey}`
}

export function getSyncDiagnostics(user, storage = globalThis.localStorage) {
  try {
    const scope = getLocalScope(user)
    const raw = storage?.getItem(syncMetaKey(scope))
    return raw ? JSON.parse(raw) : { lastSyncedAt: null, lastErrorCode: null, lastErrorMessage: null }
  } catch {
    return { lastSyncedAt: null, lastErrorCode: null, lastErrorMessage: null }
  }
}

function saveSyncDiagnostics(scope, patch, storage = globalThis.localStorage) {
  try {
    const currentRaw = storage?.getItem(syncMetaKey(scope))
    const current = currentRaw ? JSON.parse(currentRaw) : {}
    const next = { ...current, ...patch }
    storage?.setItem(syncMetaKey(scope), JSON.stringify(next))
    return next
  } catch {
    return patch
  }
}

const RECOVERABLE_OUTBOX_ERROR_CODES = new Set([
  'DEVICE_UNKNOWN',
  'DEVICE_REVOKED',
  'AUTH_REQUIRED',
  'UNKNOWN_OUTCOME',
  'UNMAPPED_PRODUCT_UNIT',
  'UNIT_MAPPING_CONFLICT',
])

/**
 * Automatically repairs queued sales stuck in FAILED_REVIEW / permanent errors
 * (for example, UNMAPPED_PRODUCT_UNIT from legacy product records or missing unit fields)
 * by normalizing every line unit and backfilling server unit/variant IDs before re-queuing.
 */
export async function repairAndRecoverOutboxOperations(user) {
  if (!user?.id || !user?.storeId) return 0
  const scope = getLocalScope(user)
  let recoveredCount = 0

  await db.transaction('rw', db.pendingSync, db.storeProducts, db.products, async () => {
    const storeProducts = await db.storeProducts.where('storeId').equals(scope.storeId).toArray()
    const legacyProducts = await db.products.where('storeId').equals(scope.storeId).toArray().catch(() => [])
    const productById = new Map()

    const normalizeAndIndexProduct = async (product, sourceTable) => {
      if (!product) return null
      const idStr = String(product.id ?? product.catalogProductId ?? '')
      const entityId = product.serverVariantId
        ?? (isEntityId(product.catalogProductId) ? String(product.catalogProductId) : isEntityId(idStr) ? idStr : null)
      const fallbackUnit = normalizeProductUnit(product.baseUnit || product.unitCode || 'piece', 'piece')
      let changed = false
      const normalizedUnits = Array.isArray(product.units)
        ? product.units.map((u) => {
            const nextServerUnitId = u.serverUnitId ?? (isEntityId(u.unitId) ? String(u.unitId) : isEntityId(u.id) ? String(u.id) : entityId)
            const nextServerVariantId = u.serverVariantId ?? entityId
            const nextUnit = normalizeProductUnit(u.unit ?? u.unitCode ?? u.label, fallbackUnit)
            if (nextServerUnitId !== u.serverUnitId || nextServerVariantId !== u.serverVariantId || nextUnit !== u.unit) {
              changed = true
            }
            return {
              ...u,
              unit: nextUnit,
              ...(nextServerUnitId ? { serverUnitId: nextServerUnitId } : {}),
              ...(nextServerVariantId ? { serverVariantId: nextServerVariantId } : {}),
            }
          })
        : []
      const patched = {
        ...product,
        unit: normalizeProductUnit(product.unit ?? product.baseUnit ?? product.unitCode, 'piece'),
        ...(entityId && !product.serverVariantId ? { serverVariantId: entityId } : {}),
        units: normalizedUnits,
      }
      if (entityId && !product.serverVariantId) changed = true
      if (changed) {
        if (sourceTable === 'storeProducts') {
          await db.storeProducts.put({ ...patched, storeId: scope.storeId })
        } else {
          await db.products.put(patched)
        }
      }
      if (idStr) productById.set(idStr, patched)
      if (product.catalogProductId != null) productById.set(String(product.catalogProductId), patched)
      return patched
    }

    for (const p of legacyProducts) await normalizeAndIndexProduct(p, 'products')
    for (const p of storeProducts) {
      const normalized = await normalizeAndIndexProduct(p, 'storeProducts')
      if (normalized && !storeProducts.some((row) => String(row.id) === String(normalized.id))) {
        await db.storeProducts.put({ ...normalized, storeId: scope.storeId })
      }
    }

    // Backfill any owner-only products into storeProducts if missing
    for (const p of legacyProducts) {
      if (p.id && !storeProducts.some((row) => String(row.id) === String(p.id))) {
        const indexed = productById.get(String(p.id)) || p
        await db.storeProducts.put({ ...indexed, storeId: scope.storeId })
      }
    }

    const events = await db.pendingSync.where('scopeKey').equals(scope.scopeKey).toArray()
    for (const event of events) {
      if (!belongsToScope(event, scope) || event.status === OUTBOX_STATUS.SYNCED) continue
      const isUnitError = event.lastErrorCode === 'UNMAPPED_PRODUCT_UNIT' || event.lastErrorCode === 'UNIT_MAPPING_CONFLICT'
      const isPermanentRecoverable = event.lastErrorClass === 'permanent' && (isUnitError || !event.lastErrorCode)
      const isFailedReviewRecoverable = event.status === OUTBOX_STATUS.FAILED_REVIEW && RECOVERABLE_OUTBOX_ERROR_CODES.has(event.lastErrorCode)
      const isConflictRecoverable = event.status === OUTBOX_STATUS.CONFLICT && event.lastErrorCode === 'UNIT_MAPPING_CONFLICT'
      const hasMissingItemUnit = Array.isArray(event.payload?.items) && event.payload.items.some((line) => !line?.unit || !line?.unitId)

      if (!isUnitError && !isPermanentRecoverable && !isFailedReviewRecoverable && !isConflictRecoverable && !hasMissingItemUnit) {
        continue
      }

      const items = Array.isArray(event.payload?.items)
        ? event.payload.items.map((line) => {
            const matchedProduct = productById.get(String(line.productId ?? '')) || null
            const matchedUnit = matchedProduct?.units?.find((u) => String(u.id) === String(line.unitId))
              || (matchedProduct?.units?.length === 1 ? matchedProduct.units[0] : matchedProduct?.units?.[0])
              || null
            const resolvedUnitId = line.unitId ?? matchedUnit?.id ?? (matchedProduct ? String(matchedProduct.id) : null)
            const fallbackUnit = matchedProduct?.baseUnit || matchedProduct?.unit || matchedUnit?.label || 'piece'
            const normalizedUnit = normalizeProductUnit(line.unit ?? line.unitLabel, fallbackUnit)
            return {
              ...line,
              ...(resolvedUnitId ? { unitId: resolvedUnitId } : {}),
              unit: normalizedUnit,
              unitLabel: line.unitLabel || matchedUnit?.label || normalizedUnit,
              conversionFactor: line.conversionFactor ?? matchedUnit?.factor ?? 1,
            }
          })
        : event.payload?.items

      const shouldResetStatus = isUnitError || isPermanentRecoverable || isFailedReviewRecoverable || isConflictRecoverable
      const updatedEvent = {
        ...event,
        payload: event.payload ? { ...event.payload, items } : event.payload,
        ...(isUnitError || isPermanentRecoverable ? { hostedRequest: undefined } : {}),
        ...(shouldResetStatus
          ? {
              status: OUTBOX_STATUS.READY_FOR_SYNC,
              manualReviewRequired: false,
              attempts: 0,
              lastErrorCode: null,
              lastErrorClass: null,
              nextRetryAt: null,
              leaseToken: null,
              leaseExpiresAt: null,
            }
          : {}),
      }
      await db.pendingSync.put(updatedEvent)
      if (shouldResetStatus) recoveredCount += 1
    }
  })

  return recoveredCount
}

export async function ensureRegisteredStoreDevice({ user, client = supabase, label = 'POS Browser Terminal', allowHosted, forceReRegister = false } = {}) {
  const enabled = isHostedSyncEnabled({ allowHosted })
  if (!enabled) return null
  const scope = getLocalScope(user)
  await repairAndRecoverOutboxOperations(user).catch(() => 0)
  if (forceReRegister) {
    try { globalThis.localStorage?.removeItem(deviceKey(user)) } catch { /* ignore */ }
  }
  let device = cachedDevice(user)
  if (!device) {
    device = await registerDevice({ user, label, client, allowHosted: true })
  }
  // Bind any locally queued sales in this exact user+store scope that were recorded before device registration completed,
  // or whose cached device was re-registered on this browser.
  await db.transaction('rw', db.pendingSync, async () => {
    const events = await db.pendingSync.where('scopeKey').equals(scope.scopeKey).toArray()
    for (const event of events) {
      if (belongsToScope(event, scope) && event.status !== OUTBOX_STATUS.SYNCED) {
        const needsDevice = !event.deviceId || (forceReRegister && event.deviceId !== device.deviceId)
        const recoverableFailure = event.status === OUTBOX_STATUS.FAILED_REVIEW && RECOVERABLE_OUTBOX_ERROR_CODES.has(event.lastErrorCode)
        if (needsDevice || recoverableFailure) {
          await db.pendingSync.update(event.id, {
            deviceId: device.deviceId,
            ...(event.hostedRequest ? { hostedRequest: { ...event.hostedRequest, deviceId: device.deviceId } } : {}),
            ...(recoverableFailure || event.status === OUTBOX_STATUS.RETRY_PENDING
              ? { status: OUTBOX_STATUS.READY_FOR_SYNC, manualReviewRequired: false, attempts: 0, nextRetryAt: null, lastErrorCode: null, lastErrorClass: null }
              : {}),
          })
        }
      }
    }
  })
  return device
}

async function hydrateStoreProductImages({ user, client = supabase }) {
  if (!client?.storage) return
  const scope = getLocalScope(user)
  const products = await db.storeProducts.where('storeId').equals(scope.storeId).toArray()
  const legacyProducts = scope.storeRole === 'owner' ? await getScopedRecords('products', user).catch(() => []) : []
  const legacyById = new Map((legacyProducts || []).map((p) => [p.id, p]))

  let changed = false
  for (const product of products) {
    if (product.archivedAt || product.deleted) continue
    const catalogProductId = product.catalogProductId || product.id
    if (!catalogProductId) continue

    const legacy = legacyById.get(product.id)
    const currentImage = product.image || legacy?.image || null

    if (scope.storeRole === 'owner' && currentImage && currentImage.startsWith('data:image/')) {
      const uploadedPath = await uploadProductImageToStorage({
        client,
        storeId: scope.storeId,
        productId: catalogProductId,
        dataUrl: currentImage,
      })
      if (uploadedPath) {
        await db.storeProducts.update([scope.storeId, product.id], { image: currentImage, imagePath: uploadedPath })
        if (legacy && legacy.storeId === scope.storeId) {
          await db.products.update(product.id, { image: currentImage, imagePath: uploadedPath })
        }
        changed = true
      }
      continue
    }

    if (!product.image && product.imagePath) {
      const resolved = await resolveProductImageFromStorage({
        client,
        storeId: scope.storeId,
        productId: catalogProductId,
        imagePath: product.imagePath,
      })
      if (resolved?.image) {
        await db.storeProducts.update([scope.storeId, product.id], {
          image: resolved.image,
          imagePath: resolved.imagePath,
        })
        if (scope.storeRole === 'owner' && legacy && legacy.storeId === scope.storeId) {
          await db.products.update(product.id, {
            image: resolved.image,
            imagePath: resolved.imagePath,
          })
        }
        changed = true
      }
    }
  }
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
  }
}

const inFlightByScope = new Map()

export const syncService = Object.freeze({
  async pendingCount(user) {
    const records = await getScopedRecords('pendingSync', user)
    const salePending = records.filter((event) => event.status !== 'SYNCED').length
    const invPending = await pendingInventoryOpCount(user).catch(() => 0)
    return salePending + invPending
  },
  async sync(user, { client = supabase, allowHosted, manual = false, onProgress } = {}) {
    const scope = getLocalScope(user)
    const enabled = isHostedSyncEnabled({ allowHosted })
    const emitProgress = (phase, step) => {
      try { onProgress?.({ phase, step }) } catch { /* ignore */ }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('grosari:sync-progress', { detail: { storeId: scope.storeId, phase, step } }))
      }
    }
    if (!enabled) {
      return {
        synced: 0,
        transportEnabled: false,
        state: 'disabled',
        message: 'Cloud synchronization is disabled. Local pending sales were not sent.',
      }
    }
    if (!manual && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const pending = await this.pendingCount(user)
      return {
        synced: 0,
        pending,
        transportEnabled: true,
        state: 'offline',
        message: pending > 0 ? 'Offline — changes pending' : 'Offline',
      }
    }
    if (inFlightByScope.has(scope.scopeKey)) {
      return inFlightByScope.get(scope.scopeKey)
    }
    const prevDiagnostics = getSyncDiagnostics(user)
    const run = (async () => {
      let activePhase = 'device'
      const executeAttempt = async (forceReRegister = false) => {
        activePhase = 'device'
        emitProgress('device', 'Checking terminal and authorization…')
        const syncClient = shouldUseExpressSyncClient(client, supabase)
          ? createExpressSyncClient({ user })
          : client
        const device = await ensureRegisteredStoreDevice({ user, client: syncClient, allowHosted: true, forceReRegister })
        if (manual) {
          await db.transaction('rw', db.pendingSync, async () => {
            const rows = await db.pendingSync.where('scopeKey').equals(scope.scopeKey).toArray()
            for (const row of rows) {
              if (belongsToScope(row, scope) && row.status === OUTBOX_STATUS.RETRY_PENDING && row.nextRetryAt) {
                await db.pendingSync.update(row.id, { nextRetryAt: null })
              }
            }
          })
        }
        const rawAdapter = createHostedSyncAdapter({
          enabled: true,
          clientFactory: async () => syncClient,
          getSession: async () => {
            if (typeof syncClient.auth?.getSession === 'function') {
              const { data } = await syncClient.auth.getSession()
              if (data?.session?.access_token && String(data.session.user?.id) === String(scope.userId)) {
                return { userId: scope.userId, accessToken: data.session.access_token }
              }
            }
            const { data: userData } = await syncClient.auth.getUser()
            if (userData?.user?.id != null && String(userData.user.id) === String(scope.userId)) {
              return { userId: scope.userId, accessToken: 'authenticated-session' }
            }
            const apiToken = getApiSessionToken()
            if (apiToken) {
              return { userId: scope.userId, accessToken: apiToken }
            }
            return null
          },
          getActiveUser: () => ({ id: scope.userId, storeId: scope.storeId, storeRole: user.storeRole }),
        })
        const adapter = Object.freeze({
          uploadSale: async (args) => {
            activePhase = 'upload'
            emitProgress('upload', 'Uploading local sales…')
            const ack = await rawAdapter.uploadSale(args)
            return ack
          },
          reconcileOperation: async (args) => {
            activePhase = 'upload'
            emitProgress('upload', 'Verifying pending upload…')
            return rawAdapter.reconcileOperation(args)
          },
          downloadStoreUpdates: async (args) => {
            activePhase = 'download'
            emitProgress('download', 'Checking cloud snapshot…')
            const snapshot = await rawAdapter.downloadStoreUpdates(args)
            activePhase = 'reconcile'
            emitProgress('reconcile', 'Updating local records and verifying consistency…')
            return snapshot
          },
        })
        const engine = createSyncEngine({ transport: adapter })
        activePhase = 'upload'
        await flushPendingInventoryOps({ user, client: syncClient, allowHosted: true }).catch(() => {})
        await engine.resumePending(user)
        let result
        if (syncClient.isExpressSyncClient) {
          const uploaded = await engine.uploadPending(user)
          activePhase = 'download'
          emitProgress('download', 'Syncing store snapshot across devices…')
          const boot = await bootstrapStoreFromCloud({ user, notify: false }).catch(() => ({ hydrated: false }))
          result = {
            uploaded,
            downloaded: {
              products: boot?.products || 0,
              transactions: boot?.transactions || 0,
            },
            synced: uploaded.filter((event) => event.status === OUTBOX_STATUS.SYNCED).length,
          }
        } else {
          result = await engine.sync(user)
        }
        activePhase = 'settings'
        emitProgress('settings', 'Refreshing store settings and staff profiles…')
        const flushRes = await flushPendingStoreProfileSync({ user, client: syncClient, allowHosted: true }).catch(() => ({ status: 'pending' }))
        await fetchAndCacheCloudStoreProfile({ user, client: syncClient, allowHosted: true }).catch(() => {})
        await fetchAndCacheActorProfile({ user, client: syncClient, allowHosted: true }).catch(() => {})
        await flushPendingLedgerRecords({ user, client: syncClient, allowHosted: true }).catch(() => {})
        await hydrateStoreProductImages({ user, client: syncClient }).catch(() => {})
        if (syncClient.isExpressSyncClient || client === supabase) {
          await triggerBackendDualDbSync(scope.storeId).catch(() => {})
          if (syncClient.isExpressSyncClient) {
            await bootstrapStoreFromCloud({ user, notify: false }).catch(() => {})
          }
        }
        return { device, result, settingsStatus: flushRes?.status || 'clean' }
      }

      const nowIso = new Date().toISOString()
      try {
        let attemptOutcome
        try {
          attemptOutcome = await executeAttempt(false)
        } catch (firstError) {
          if (['DEVICE_REVOKED', 'DEVICE_UNKNOWN'].includes(firstError?.code)) {
            attemptOutcome = await executeAttempt(true)
          } else {
            throw firstError
          }
        }
        const { device, result, settingsStatus } = attemptOutcome
        const remaining = (await getStoreScopedRecords('pendingSync', scope.storeId))
          .filter((event) => belongsToScope(event, scope) && event.status !== OUTBOX_STATUS.SYNCED)
        const failed = remaining.filter((event) => [OUTBOX_STATUS.FAILED_REVIEW, OUTBOX_STATUS.CONFLICT, OUTBOX_STATUS.RETRY_PENDING].includes(event.status))
        if (failed.length > 0 || settingsStatus === 'conflict') {
          const lastErrCode = failed[0]?.lastErrorCode || (settingsStatus === 'conflict' ? 'STORE_SETTINGS_CONFLICT' : 'OUTBOX_RETRY_PENDING')
          const errPhase = failed.length > 0 ? 'upload' : 'settings'
          const guide = describeSyncError(lastErrCode, errPhase)
          const diag = saveSyncDiagnostics(scope, {
            lastAttemptAt: nowIso,
            lastStatus: 'error',
            lastErrorCode: lastErrCode,
            lastErrorPhase: errPhase,
            lastErrorMessage: guide?.explanation || `Operation reported ${lastErrCode}.`,
            phases: {
              upload: failed.length > 0 ? 'failed' : 'ok',
              download: 'ok',
              reconcile: 'ok',
              settings: settingsStatus === 'conflict' ? 'conflict' : settingsStatus === 'pending' ? 'pending' : 'ok',
            },
          })
          void notifySyncIssue({
            user,
            errorCode: lastErrCode,
            message: guide?.explanation || `${failed.length} queued operation(s) reported ${lastErrCode}.`,
          }).catch(() => {})
          return {
            synced: result.synced,
            downloaded: result.downloaded,
            pending: remaining.length,
            failedCount: failed.length,
            pendingSettings: settingsStatus === 'pending',
            settingsConflict: settingsStatus === 'conflict',
            deviceId: device?.deviceId || null,
            transportEnabled: true,
            state: 'failed',
            errorCode: lastErrCode,
            errorPhase: errPhase,
            lastSyncedAt: diag.lastSyncedAt || null,
            lastAttemptAt: nowIso,
            phases: diag.phases,
            message: 'Synchronization failed — retry available',
          }
        }
        const phases = {
          upload: 'ok',
          download: 'ok',
          reconcile: 'ok',
          settings: settingsStatus === 'pending' ? 'pending' : 'ok',
        }
        saveSyncDiagnostics(scope, {
          lastSyncedAt: nowIso,
          lastAttemptAt: nowIso,
          lastStatus: settingsStatus === 'pending' ? 'pending' : 'synced',
          lastErrorCode: null,
          lastErrorPhase: null,
          lastErrorMessage: null,
          phases,
        })
        if (prevDiagnostics?.lastErrorCode) {
          void notifySyncRestored({ user }).catch(() => {})
        } else if (result.synced > 0) {
          void notifySyncSuccess({ user, syncedCount: result.synced }).catch(() => {})
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
        }
        const uploadedCount = result.synced || 0
        const downloadedProducts = result.downloaded?.products || 0
        const downloadedTransactions = result.downloaded?.transactions || 0
        const noChanges = uploadedCount === 0 && downloadedProducts === 0 && downloadedTransactions === 0 && settingsStatus !== 'pending'
        return {
          synced: result.synced,
          downloaded: result.downloaded,
          pending: remaining.length,
          failedCount: 0,
          pendingSettings: settingsStatus === 'pending',
          settingsConflict: false,
          noChanges,
          deviceId: device?.deviceId || null,
          transportEnabled: true,
          state: 'synced',
          lastSyncedAt: nowIso,
          lastAttemptAt: nowIso,
          phases,
          message: 'Online and synced',
        }
      } catch (error) {
        const pending = await this.pendingCount(user).catch(() => 0)
        const errCode = error?.code || 'SYNC_FAILED'
        const inferredPhase = ['SNAPSHOT_CONTENT_CONFLICT', 'STALE_SNAPSHOT', 'INVALID_STOCK_VERSION', 'INVALID_STOCK_SNAPSHOT', 'SALE_EVIDENCE_CONFLICT', 'DUPLICATE_SNAPSHOT_ID', 'STORE_SCOPE_MISMATCH', 'INVALID_SNAPSHOT'].includes(errCode)
          ? 'reconcile'
          : ['AUTH_REQUIRED'].includes(errCode)
            ? 'auth'
            : ['DEVICE_REVOKED', 'DEVICE_UNKNOWN'].includes(errCode)
              ? 'device'
              : activePhase
        const guide = describeSyncError(errCode, inferredPhase, error?.message)
        const phases = {
          upload: inferredPhase === 'upload' ? 'failed' : (pending === 0 ? 'ok' : 'skipped'),
          download: inferredPhase === 'download' ? 'failed' : inferredPhase === 'reconcile' ? 'ok' : 'skipped',
          reconcile: inferredPhase === 'reconcile' ? 'failed' : 'skipped',
          settings: prevDiagnostics?.phases?.settings || 'skipped',
        }
        const diag = saveSyncDiagnostics(scope, {
          lastAttemptAt: nowIso,
          lastStatus: pending === 0 ? 'partial_cloud_error' : 'error',
          lastErrorCode: errCode,
          lastErrorPhase: inferredPhase,
          lastErrorMessage: guide?.explanation || error?.message || 'Could not complete cloud synchronization.',
          phases,
        })
        void notifySyncIssue({
          user,
          errorCode: errCode,
          message: guide?.explanation,
        }).catch(() => {})
        return {
          synced: 0,
          pending,
          failedCount: 0,
          cloudRefreshFailed: pending === 0,
          deviceId: null,
          transportEnabled: true,
          state: 'failed',
          errorCode: errCode,
          errorPhase: inferredPhase,
          lastSyncedAt: diag.lastSyncedAt || null,
          lastAttemptAt: nowIso,
          phases,
          message: 'Synchronization failed — retry available',
        }
      } finally {
        inFlightByScope.delete(scope.scopeKey)
      }
    })()
    inFlightByScope.set(scope.scopeKey, run)
    return run
  },
})
