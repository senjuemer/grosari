import { db, getScopedRecord, putStoreCatalogRecord } from '../database/localDb'
import { requireOwner } from '../database/cachePermissions'
import { isEntityId } from '../database/deviceIdentity'
import { createSecureUuid, getLocalScope, scopedFields } from '../database/localScope'
import { uploadProductImageToStorage } from '../utils/productImage'
import {
  adjustSupabaseStock,
  archiveSupabaseProduct,
  createSupabaseProduct,
  updateSupabaseProduct,
} from './supabaseInventory'
import { isHostedSyncEnabled } from './sync'
import { supabase } from './supabase'
import { buildApiUrl } from './apiBaseUrl'
import { getApiSessionToken } from './mobilePinAuth'
import { createExpressSyncClient, emitLocalMutation, shouldUseExpressSyncClient } from './expressSyncClient'

export const UNIT_CODE_MAP = {
  pc: 'pc',
  piece: 'pc',
  bottle: 'pc',
  can: 'pc',
  bar: 'pc',
  tube: 'pc',
  sachet: 'pc',
  kg: 'kg',
  kilogram: 'kg',
  liter: 'liter',
  pack: 'pack',
  tie: 'tie',
  sack: 'sack',
  box: 'box',
  case: 'case',
}

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

export function resolveTargetUnitCode(baseUnit) {
  return UNIT_CODE_MAP[String(baseUnit || 'pc').toLowerCase()] || 'pc'
}

export async function enqueueInventoryOperation({
  user,
  action,
  operationId = createSecureUuid(),
  localProductId,
  catalogProductId = null,
  serverVariantId = null,
  payload = {},
}) {
  const scope = getLocalScope(user)
  requireOwner(scope)
  if (!['create', 'update', 'delete', 'stock_in'].includes(action)) {
    throw new Error(`Unsupported inventory outbox action: ${action}`)
  }
  if (!localProductId) {
    throw new Error('localProductId is required to enqueue an inventory operation.')
  }

  return db.transaction('rw', db.pendingInventoryOps, async () => {
    const existingByOp = await db.pendingInventoryOps.where('operationId').equals(operationId).first()
    if (existingByOp && existingByOp.storeId === scope.storeId) {
      return existingByOp
    }

    const pendingForProduct = (await db.pendingInventoryOps.where('[storeId+status]').equals([scope.storeId, 'PENDING_SYNC']).toArray())
      .filter((op) => op.localProductId === localProductId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))

    const pendingCreate = pendingForProduct.find((op) => op.action === 'create')

    if (action === 'delete' && pendingCreate) {
      for (const op of pendingForProduct) {
        await db.pendingInventoryOps.update(op.id, { status: 'SYNCED', syncedAt: new Date().toISOString() })
      }
      return null
    }

    if (action === 'update' && pendingCreate) {
      const nextCreate = {
        ...pendingCreate,
        payload: {
          ...pendingCreate.payload,
          ...payload,
          rpcPayload: {
            ...pendingCreate.payload?.rpcPayload,
            ...payload?.rpcPayload,
            initial_quantity: pendingCreate.payload?.rpcPayload?.initial_quantity ?? 0,
          },
        },
        updatedAt: new Date().toISOString(),
      }
      await db.pendingInventoryOps.put(nextCreate)
      return nextCreate
    }

    if (action === 'stock_in' && pendingCreate) {
      const prevOpening = Number(pendingCreate.payload?.rpcPayload?.initial_quantity || 0)
      const delta = Number(payload?.quantityDelta || 0)
      const nextOpening = Math.max(0, Math.round((prevOpening + delta) * 1000) / 1000)
      const nextCreate = {
        ...pendingCreate,
        payload: {
          ...pendingCreate.payload,
          rpcPayload: {
            ...pendingCreate.payload?.rpcPayload,
            initial_quantity: nextOpening,
          },
        },
        updatedAt: new Date().toISOString(),
      }
      await db.pendingInventoryOps.put(nextCreate)
      return nextCreate
    }

    const record = {
      id: operationId,
      operationId,
      ...scopedFields(scope),
      action,
      localProductId,
      catalogProductId: isEntityId(catalogProductId) ? catalogProductId : null,
      serverVariantId: isEntityId(serverVariantId) ? serverVariantId : null,
      payload,
      status: 'PENDING_SYNC',
      attempts: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
    }
    await db.pendingInventoryOps.put(record)
    emitLocalMutation('inventory')
    return record
  })
}

export async function pendingInventoryOpCount(user) {
  const scope = getLocalScope(user)
  if (scope.storeRole !== 'owner') return 0
  return db.pendingInventoryOps.where('[storeId+status]').equals([scope.storeId, 'PENDING_SYNC']).count()
}

async function migrateLocalProductIdentity({ scope, oldId, newVariantId, catalogProductId, serverBaseUnitId, imagePath }) {
  await db.transaction('rw', db.products, db.storeProducts, async () => {
    const storeRow = await db.storeProducts.get([scope.storeId, oldId])
    const legacyRow = await getScopedRecord('products', oldId, scope)
    const source = storeRow || legacyRow
    if (!source) return

    const updatedUnits = Array.isArray(source.units)
      ? source.units.map((u, idx) =>
        idx === 0
          ? {
            ...u,
            ...(serverBaseUnitId ? { id: serverBaseUnitId, serverUnitId: serverBaseUnitId } : {}),
            serverVariantId: newVariantId,
          }
          : { ...u, serverVariantId: newVariantId },
      )
      : []

    const nextRecord = {
      ...source,
      id: newVariantId,
      variantId: newVariantId,
      serverVariantId: newVariantId,
      catalogProductId,
      ...(imagePath !== undefined ? { imagePath } : {}),
      units: updatedUnits,
    }

    if (oldId !== newVariantId) {
      await db.storeProducts.delete([scope.storeId, oldId]).catch(() => {})
      if (legacyRow) {
        await db.products.delete(oldId).catch(() => {})
      }
    }
    await putStoreCatalogRecord(nextRecord, scope)
    if (legacyRow) {
      await db.products.put({ ...nextRecord, ...scopedFields(scope) })
    }
  })
}

export async function flushPendingInventoryOps({ user, client = supabase, allowHosted } = {}) {
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  if (!user?.storeId || user.storeRole !== 'owner' || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !activeClient?.from) {
    return { synced: 0 }
  }
  const scope = getLocalScope(user)
  const pending = (await db.pendingInventoryOps.where('[storeId+status]').equals([scope.storeId, 'PENDING_SYNC']).toArray())
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))

  if (!pending.length) return { synced: 0 }

  let synced = 0
  for (const op of pending) {
    try {
      if (op.action === 'create') {
        const unitCode = resolveTargetUnitCode(op.payload?.baseUnit)
        const unitLabel = op.payload?.baseUnit || 'Piece'
        const created = await createSupabaseProduct({
          user,
          client: activeClient,
          product: {
            ...op.payload?.rpcPayload,
            unit_code: op.payload?.rpcPayload?.unit_code || unitCode,
            unit_label: op.payload?.rpcPayload?.unit_label || unitLabel,
            operation_id: op.operationId,
          },
        })
        const catalogProductId = created?.product_id ?? null
        const serverVariantId = created?.variant_id ?? catalogProductId
        const serverBaseUnitId = created?.product_unit_id ?? (catalogProductId != null ? String(catalogProductId) : null)
        let uploadedImagePath = op.payload?.rpcPayload?.image_path || null

        if (op.payload?.imageDataUrl && op.payload.imageDataUrl.startsWith('data:image/') && isEntityId(catalogProductId)) {
          try {
            const storagePath = await uploadProductImageToStorage({
              client: activeClient,
              storeId: scope.storeId,
              productId: catalogProductId,
              dataUrl: op.payload.imageDataUrl,
            })
            if (storagePath) {
              uploadedImagePath = storagePath
              await updateSupabaseProduct({
                user,
                client: activeClient,
                productId: catalogProductId,
                product: {
                  ...op.payload?.rpcPayload,
                  unit_code: unitCode,
                  unit_label: unitLabel,
                  image_path: uploadedImagePath,
                },
              }).catch(() => {})
            }
          } catch {
            /* ignore image bucket errors offline/missing */
          }
        }

        if (isEntityId(catalogProductId)) {
          await migrateLocalProductIdentity({
            scope,
            oldId: op.localProductId,
            newVariantId: String(serverVariantId),
            catalogProductId,
            serverBaseUnitId,
            imagePath: uploadedImagePath,
          })
        }
        await db.pendingInventoryOps.update(op.id, {
          status: 'SYNCED',
          catalogProductId: catalogProductId || null,
          serverVariantId: serverVariantId || null,
          syncedAt: new Date().toISOString(),
        })
        synced += 1
      } else if (op.action === 'update') {
        const cached = await db.storeProducts.get([scope.storeId, op.localProductId])
        const targetProductId = op.catalogProductId || cached?.catalogProductId || op.serverVariantId || cached?.serverVariantId || (isEntityId(op.localProductId) ? op.localProductId : null)
        if (!isEntityId(targetProductId)) {
          throw new Error('Missing server product identity for queued update.')
        }

        let uploadedImagePath = op.payload?.rpcPayload?.image_path ?? cached?.imagePath ?? null
        if (op.payload?.imageDataUrl && op.payload.imageDataUrl.startsWith('data:image/')) {
          try {
            const storagePath = await uploadProductImageToStorage({
              client: activeClient,
              storeId: scope.storeId,
              productId: targetProductId,
              dataUrl: op.payload.imageDataUrl,
            })
            if (storagePath) uploadedImagePath = storagePath
          } catch {
            /* ignore missing bucket */
          }
        }

        await updateSupabaseProduct({
          user,
          client: activeClient,
          productId: targetProductId,
          product: {
            ...op.payload?.rpcPayload,
            unit_code: op.payload?.rpcPayload?.unit_code || resolveTargetUnitCode(op.payload?.baseUnit),
            unit_label: op.payload?.rpcPayload?.unit_label || op.payload?.baseUnit || cached?.baseUnit || 'Piece',
            image_path: uploadedImagePath,
            operation_id: op.operationId,
          },
        })
        await db.pendingInventoryOps.update(op.id, { status: 'SYNCED', syncedAt: new Date().toISOString() })
        synced += 1
      } else if (op.action === 'delete') {
        const cached = await db.storeProducts.get([scope.storeId, op.localProductId])
        const catalogProductId = op.catalogProductId || cached?.catalogProductId || (isEntityId(op.localProductId) ? op.localProductId : null)
        if (isEntityId(catalogProductId)) {
          try {
            await archiveSupabaseProduct({ user, client: activeClient, productId: catalogProductId })
          } catch (err) {
            if (!/Product unavailable/i.test(String(err?.message || ''))) {
              throw err
            }
          }
        }
        await db.pendingInventoryOps.update(op.id, { status: 'SYNCED', syncedAt: new Date().toISOString() })
        synced += 1
      } else if (op.action === 'stock_in') {
        const cached = await db.storeProducts.get([scope.storeId, op.localProductId])
        const targetProductId = op.catalogProductId || cached?.catalogProductId || op.serverVariantId || cached?.serverVariantId || (isEntityId(op.localProductId) ? op.localProductId : null)
        if (!isEntityId(targetProductId)) {
          throw new Error('Missing server product identity for queued stock adjustment.')
        }
        let adjusted = null
        if (activeClient.isExpressSyncClient) {
          const token = getApiSessionToken()
          const adjRes = await globalThis.fetch(buildApiUrl(`/api/stores/${encodeURIComponent(scope.storeId)}/stock-adjustments`), {
            method: 'POST',
            credentials: 'omit',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              device: '1',
              operation: op.operationId || Date.now(),
              payload: { product_id: targetProductId, quantity_delta: op.payload?.quantityDelta },
            }),
          })
          const adjBody = await adjRes.json().catch(() => ({}))
          if (!adjRes.ok) throw new Error(adjBody?.message || `Stock adjustment failed (${adjRes.status})`)
          adjusted = adjBody?.data || null
        } else {
          adjusted = await adjustSupabaseStock({
            user,
            client: activeClient,
            productId: targetProductId,
            quantityDelta: op.payload?.quantityDelta,
          })
        }
        if (cached && adjusted?.quantity !== undefined && adjusted?.quantity !== null) {
          const nextStock = Math.round(Number(adjusted.quantity) * 1000) / 1000
          await putStoreCatalogRecord({
            ...cached,
            stockBase: nextStock,
            authoritativeStockBase: nextStock,
            authoritativeUpdatedAt: new Date().toISOString(),
            pendingDeductionMilli: 0,
            stockConflict: false,
          }, scope)
        }
        await db.pendingInventoryOps.update(op.id, { status: 'SYNCED', syncedAt: new Date().toISOString() })
        synced += 1
      }
    } catch (error) {
      await db.pendingInventoryOps.update(op.id, {
        attempts: (op.attempts || 0) + 1,
        lastError: error?.message || 'Inventory sync deferred',
      }).catch(() => {})
    }
  }

  return { synced }
}
