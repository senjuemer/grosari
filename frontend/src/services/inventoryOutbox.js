import { db, getScopedRecord, putStoreCatalogRecord } from '../database/localDb'
import { requireOwner } from '../database/cachePermissions'
import { isUuid } from '../database/deviceIdentity'
import { createSecureUuid, getLocalScope, scopedFields } from '../database/localScope'
import { uploadProductImageToStorage } from '../utils/productImage'
import {
  adjustSupabaseStock,
  archiveSupabaseProduct,
  createSupabaseProduct,
  updateSupabaseProduct,
} from './supabaseInventory'
import { ensureRegisteredStoreDevice, isHostedSyncEnabled } from './sync'
import { supabase } from './supabase'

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
      catalogProductId: isUuid(catalogProductId) ? catalogProductId : null,
      serverVariantId: isUuid(serverVariantId) ? serverVariantId : null,
      payload,
      status: 'PENDING_SYNC',
      attempts: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
    }
    await db.pendingInventoryOps.put(record)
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
  if (!user?.storeId || user.storeRole !== 'owner' || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !client?.rpc) {
    return { synced: 0 }
  }
  const scope = getLocalScope(user)
  const pending = (await db.pendingInventoryOps.where('[storeId+status]').equals([scope.storeId, 'PENDING_SYNC']).toArray())
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))

  if (!pending.length) return { synced: 0 }

  let unitRows = null
  const loadUnits = async () => {
    if (unitRows) return unitRows
    const { data, error } = await client
      .from('units_of_measure')
      .select('id, code, name')
      .eq('store_id', scope.storeId)
    if (error) throw new Error(`Could not verify store units: ${error.message}`)
    unitRows = data || []
    return unitRows
  }

  let synced = 0
  for (const op of pending) {
    try {
      if (op.action === 'create') {
        const units = await loadUnits()
        const targetCode = resolveTargetUnitCode(op.payload?.baseUnit)
        const matchedUnit = units.find((u) => u.code === targetCode) || units[0]
        if (!matchedUnit) throw new Error('Store units of measure are not initialized.')

        const created = await createSupabaseProduct({
          user,
          client,
          product: {
            ...op.payload?.rpcPayload,
            operation_id: op.operationId,
            base_unit_id: matchedUnit.id,
          },
        })
        const serverVariantId = created?.variant_id
        const catalogProductId = created?.product_id
        const serverBaseUnitId = created?.product_unit_id
        let uploadedImagePath = op.payload?.rpcPayload?.image_path || null

        if (op.payload?.imageDataUrl && op.payload.imageDataUrl.startsWith('data:image/') && isUuid(catalogProductId)) {
          const storagePath = await uploadProductImageToStorage({
            client,
            storeId: scope.storeId,
            productId: catalogProductId,
            dataUrl: op.payload.imageDataUrl,
          })
          if (storagePath) {
            uploadedImagePath = storagePath
            await updateSupabaseProduct({
              user,
              client,
              productId: catalogProductId,
              product: {
                ...op.payload?.rpcPayload,
                variant_id: serverVariantId,
                base_unit_id: matchedUnit.id,
                image_path: uploadedImagePath,
              },
            }).catch(() => {})
          }
        }

        if (isUuid(serverVariantId) && isUuid(catalogProductId)) {
          await migrateLocalProductIdentity({
            scope,
            oldId: op.localProductId,
            newVariantId: serverVariantId,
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
        const catalogProductId = op.catalogProductId || cached?.catalogProductId
        const serverVariantId = op.serverVariantId || cached?.serverVariantId || (isUuid(op.localProductId) ? op.localProductId : null)
        if (!isUuid(catalogProductId) || !isUuid(serverVariantId)) {
          throw new Error('Missing server product identity for queued update.')
        }

        let uploadedImagePath = op.payload?.rpcPayload?.image_path ?? cached?.imagePath ?? null
        if (op.payload?.imageDataUrl && op.payload.imageDataUrl.startsWith('data:image/')) {
          const storagePath = await uploadProductImageToStorage({
            client,
            storeId: scope.storeId,
            productId: catalogProductId,
            dataUrl: op.payload.imageDataUrl,
          })
          if (storagePath) uploadedImagePath = storagePath
        }

        const { data: variantRow } = await client
          .from('product_variants')
          .select('base_unit_id')
          .eq('store_id', scope.storeId)
          .eq('id', serverVariantId)
          .single()
        let baseUnitId = variantRow?.base_unit_id
        if (!baseUnitId) {
          const units = await loadUnits()
          const targetCode = resolveTargetUnitCode(op.payload?.baseUnit)
          baseUnitId = (units.find((u) => u.code === targetCode) || units[0])?.id
        }

        await updateSupabaseProduct({
          user,
          client,
          productId: catalogProductId,
          product: {
            ...op.payload?.rpcPayload,
            variant_id: serverVariantId,
            base_unit_id: baseUnitId,
            image_path: uploadedImagePath,
            operation_id: op.operationId,
          },
        })
        await db.pendingInventoryOps.update(op.id, { status: 'SYNCED', syncedAt: new Date().toISOString() })
        synced += 1
      } else if (op.action === 'delete') {
        const cached = await db.storeProducts.get([scope.storeId, op.localProductId])
        const catalogProductId = op.catalogProductId || cached?.catalogProductId
        if (isUuid(catalogProductId)) {
          try {
            await archiveSupabaseProduct({ user, client, productId: catalogProductId })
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
        const serverVariantId = op.serverVariantId || cached?.serverVariantId || (isUuid(op.localProductId) ? op.localProductId : null)
        if (!isUuid(serverVariantId)) {
          throw new Error('Missing server variant identity for queued stock adjustment.')
        }
        const device = await ensureRegisteredStoreDevice({ user, client, allowHosted: true })
        const { data: balRow } = await client
          .from('inventory_balances')
          .select('version')
          .eq('store_id', scope.storeId)
          .eq('variant_id', serverVariantId)
          .single()
        const expectedVersion = Number.isSafeInteger(balRow?.version) ? balRow.version : (cached?.stockVersion ?? 0)
        const adjusted = await adjustSupabaseStock({
          user,
          client,
          deviceId: device.deviceId,
          operationId: op.operationId,
          variantId: serverVariantId,
          quantityDelta: op.payload?.quantityDelta,
          expectedVersion,
          reason: op.payload?.reason || 'Stock in delivery',
        })
        if (cached && Number.isSafeInteger(adjusted?.version)) {
          const nextStock = adjusted?.quantity !== undefined && adjusted?.quantity !== null
            ? Math.round(Number(adjusted.quantity) * 1000) / 1000
            : cached.stockBase
          await putStoreCatalogRecord({
            ...cached,
            stockBase: nextStock,
            stockVersion: adjusted.version,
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
