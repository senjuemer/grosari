import { Router } from 'express'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { getSupabaseRequestContext, clearSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'
import { isSupportedEntityId } from '../supabaseClient.js'
import { toDbPhMobile } from '../utils/phMobile.js'
import {
  hashPasswordScrypt,
  isValidPassword,
  normalizeUsername,
} from '../utils/authCredentials.js'
import {
  AVATAR_BUCKET,
  buildStorageObjectPath,
  createSignedStorageUrl,
  dbId,
  GCASH_QR_BUCKET,
  normalizeProductUnit,
  removeFromStorageBucket,
  sanitizeProductRow,
  sanitizeStoreRow,
  sanitizeUserRow,
  uploadToStorageBucket,
} from '../supabase10TableService.js'

const PRODUCT_IMAGE_BUCKET = 'product-images'
import {
  runInMysqlTransaction,
  toMysqlDate,
  toMysqlDateTime,
} from '../mysql10TableService.js'

function parseImageDataUrl(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(String(dataUrl || '').trim())
  if (!match) return null
  const contentType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()
  const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg'
  return { contentType, ext, buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64') }
}

function mapWriteError(error) {
  const code = String(error?.code || '')
  if (code === '42501') return 403
  if (['22023', '22P02', '23514'].includes(code)) return 400
  if (['23505', 'ER_DUP_ENTRY', 'P0001', 'STOCK_CONFLICT', 'STOCK_VERSION_CONFLICT'].includes(code)) return 409
  return 503
}

export function createCatalogWrites({
  authStack,
  clientFactory,
  readCache = null,
  writeQueue = createResourceWriteQueue(),
  dualDbSync = null,
}) {
  const router = Router()
  const store = storeIdSourceFromPaths('params.storeId')

  async function enqueueStoreWrite(storeId, fn) {
    const key = `store:${storeId}`
    return writeQueue ? writeQueue.enqueue(key, fn) : fn()
  }

  // POST /stores/:storeId/products -> inserts into `products`, `inventory`, and `sync`
  router.post(
    '/stores/:storeId/products',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.write'),
    async (req, res, next) => {
      try {
        const body = req.body
        if (!body || typeof body !== 'object' || Array.isArray(body) || !String(body.name || '').trim()) {
          return res.status(400).json({ message: 'Invalid product payload.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const nowIso = new Date().toISOString()

        const outcome = await enqueueStoreWrite(storeId, async () => {
          const category = String(body.category || body.category_name || 'Others').trim().slice(0, 60) || 'Others'
          const sku = body.sku ? String(body.sku).trim().slice(0, 64) : null
          const prodName = String(body.name).trim().slice(0, 160)
          const description = body.description != null ? String(body.description) : null
          const rawUnitInput = body.unit_label || body.unitLabel || body.baseUnit || body.unit || body.unit_code || body.unitCode || 'piece'
          const normalizedUnit = normalizeProductUnit(rawUnitInput, 'piece')
          const unitCode = normalizeProductUnit(body.unit_code || body.unitCode || normalizedUnit, 'piece').slice(0, 16) || 'piece'
          const unitLabel = String(body.unit_label || body.unitLabel || body.baseUnit || body.unit || normalizedUnit || 'Piece').trim().slice(0, 40) || 'Piece'
          const conversionFactor = Number(body.conversion_factor ?? body.conversionFactor ?? 1) || 1
          const purchaseCost = body.purchase_cost != null ? Number(body.purchase_cost) : (body.costCentavos != null ? Number(body.costCentavos) / 100 : null)
          const sellingPrice = Number(body.selling_price ?? (body.priceCentavos != null ? Number(body.priceCentavos) / 100 : 0))
          const barcode = body.barcode ? String(body.barcode).trim().slice(0, 64) : null
          const isDefault = body.is_default !== undefined ? Boolean(body.is_default) : true
          const imagePath = body.image_path ?? body.imagePath ?? null
          const supplier = body.supplier ? String(body.supplier).trim().slice(0, 120) : null
          const expirationDate = body.expiration_date ?? body.expirationDate ?? null
          const initialQty = Math.max(0, Number(body.quantity ?? body.initial_quantity ?? body.stockBase ?? 0) || 0)
          const reorderLevel = Math.max(0, Number(body.reorder_level ?? body.reorderLevel ?? 0) || 0)
          const syncStatus = client?.defaultSyncStatus || 'synced'

          if (client?.isMysql10Table) {
            return runInMysqlTransaction(client.pool, async (conn) => {
              const nowSql = toMysqlDateTime(nowIso)
              const [prodRes] = await conn.query(
                'INSERT INTO `products` (`store_id`, `category`, `sku`, `name`, `description`, `unit_code`, `unit_label`, `conversion_factor`, `purchase_cost`, `selling_price`, `barcode`, `is_default`, `image_path`, `supplier`, `expiration_date`, `created_at`, `updated_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                  sid,
                  category,
                  sku,
                  prodName,
                  description,
                  unitCode,
                  unitLabel,
                  conversionFactor,
                  purchaseCost,
                  sellingPrice,
                  barcode,
                  isDefault ? 1 : 0,
                  imagePath,
                  supplier,
                  toMysqlDate(expirationDate),
                  nowSql,
                  nowSql,
                ],
              )
              const productId = prodRes.insertId
              const [invRes] = await conn.query(
                'INSERT INTO `inventory` (`product_id`, `store_id`, `quantity`, `reorder_level`, `updated_at`) VALUES (?, ?, ?, ?, ?)',
                [productId, sid, initialQty, reorderLevel, nowSql],
              )
              await conn.query(
                'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, NULL, ?, ?, ?, ?)',
                [sid, 'product', syncStatus, nowSql, syncStatus === 'synced' ? nowSql : null],
              )
              const createdProduct = {
                product_id: productId,
                store_id: sid,
                category,
                sku,
                name: prodName,
                description,
                unit_code: unitCode,
                unit_label: unitLabel,
                conversion_factor: conversionFactor,
                purchase_cost: purchaseCost,
                selling_price: sellingPrice,
                barcode,
                is_default: isDefault,
                image_path: imagePath,
                supplier,
                expiration_date: toMysqlDate(expirationDate),
                created_at: nowIso,
                updated_at: nowIso,
              }
              const createdInv = {
                inventory_id: invRes.insertId,
                product_id: productId,
                store_id: sid,
                quantity: initialQty,
                reorder_level: reorderLevel,
                updated_at: nowIso,
              }
              return { data: sanitizeProductRow(createdProduct, req.storeAuthorization.role, createdInv) }
            })
          }

          const productInsert = await client
            .from('products')
            .insert({
              store_id: sid,
              category,
              sku,
              name: prodName,
              description,
              unit_code: unitCode,
              unit_label: unitLabel,
              conversion_factor: conversionFactor,
              purchase_cost: purchaseCost,
              selling_price: sellingPrice,
              barcode,
              is_default: isDefault,
              image_path: imagePath,
              supplier,
              expiration_date: expirationDate,
              created_at: nowIso,
              updated_at: nowIso,
            })
            .select('*')
            .single()

          if (productInsert.error || !productInsert.data) {
            if (productInsert.error?.code === '23505' && (body.operation_id || body.operationId)) {
              const dupLookup = await client
                .from('products')
                .select('*')
                .eq('store_id', sid)
                .eq(barcode ? 'barcode' : 'sku', barcode || sku)
                .limit(1)
                .maybeSingle()
              if (!dupLookup?.error && dupLookup?.data) {
                const invLookup = await client.from('inventory').select('*').eq('store_id', sid).eq('product_id', dupLookup.data.product_id).maybeSingle()
                return { data: sanitizeProductRow(dupLookup.data, req.storeAuthorization.role, invLookup?.data), deduplicated: true }
              }
            }
            return { error: productInsert.error || { code: '503', message: 'Product insert failed.' } }
          }

          const createdProduct = productInsert.data
          const invInsert = await client
            .from('inventory')
            .insert({
              product_id: createdProduct.product_id,
              store_id: sid,
              quantity: initialQty,
              reorder_level: reorderLevel,
              updated_at: nowIso,
            })
            .select('*')
            .single()

          if (invInsert.error) {
            return { error: invInsert.error }
          }

          await client
            .from('sync')
            .insert({
              store_id: sid,
              pos_id: null,
              entity_type: 'product',
              status: syncStatus,
              created_at: nowIso,
              synced_at: syncStatus === 'synced' ? nowIso : null,
            })

          return { data: sanitizeProductRow(createdProduct, req.storeAuthorization.role, invInsert.data) }
        })

        if (outcome.error) {
          return res.status(mapWriteError(outcome.error)).json({
            code: outcome.error.code || 'CATALOG_WRITE_FAILED',
            message: outcome.error.message || 'Catalog operation could not be confirmed.',
          })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'product' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({
          data: outcome.data,
          product: outcome.data,
        })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // PATCH /stores/:storeId/products/:productId -> updates `products` and `inventory`
  router.patch(
    '/stores/:storeId/products/:productId',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.write'),
    async (req, res, next) => {
      try {
        const { productId } = req.params
        if (!isSupportedEntityId(productId)) {
          return res.status(400).json({ message: 'Invalid product ID.' })
        }
        const body = req.body
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return res.status(400).json({ message: 'Invalid payload.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const pid = dbId(productId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const nowIso = new Date().toISOString()

        const outcome = await enqueueStoreWrite(storeId, async () => {
          const productPatch = { updated_at: nowIso }
          if (body.name !== undefined) productPatch.name = String(body.name).trim().slice(0, 160)
          if (body.category !== undefined || body.category_name !== undefined) productPatch.category = String(body.category ?? body.category_name).trim().slice(0, 60)
          if (body.sku !== undefined) productPatch.sku = body.sku ? String(body.sku).trim().slice(0, 64) : null
          if (body.description !== undefined) productPatch.description = body.description
          if (body.unit_code !== undefined || body.unitCode !== undefined) productPatch.unit_code = String(body.unit_code ?? body.unitCode).trim().slice(0, 16)
          if (body.unit_label !== undefined || body.unitLabel !== undefined) productPatch.unit_label = String(body.unit_label ?? body.unitLabel).trim().slice(0, 40)
          if (body.conversion_factor !== undefined || body.conversionFactor !== undefined) productPatch.conversion_factor = Number(body.conversion_factor ?? body.conversionFactor)
          if (body.purchase_cost !== undefined || body.costCentavos !== undefined) {
            productPatch.purchase_cost = body.purchase_cost != null ? Number(body.purchase_cost) : Number(body.costCentavos) / 100
          }
          if (body.selling_price !== undefined || body.priceCentavos !== undefined) {
            productPatch.selling_price = body.selling_price != null ? Number(body.selling_price) : Number(body.priceCentavos) / 100
          }
          if (body.barcode !== undefined) productPatch.barcode = body.barcode ? String(body.barcode).trim().slice(0, 64) : null
          if (body.is_default !== undefined) productPatch.is_default = Boolean(body.is_default)
          if (body.image_path !== undefined || body.imagePath !== undefined) productPatch.image_path = body.image_path ?? body.imagePath
          if (body.supplier !== undefined) productPatch.supplier = body.supplier ? String(body.supplier).trim().slice(0, 120) : null
          if (body.expiration_date !== undefined || body.expirationDate !== undefined) productPatch.expiration_date = body.expiration_date ?? body.expirationDate

          const prodRes = await client
            .from('products')
            .update(productPatch)
            .eq('store_id', sid)
            .eq('product_id', pid)
            .select('*')
            .single()

          if (prodRes.error || !prodRes.data) {
            return { error: prodRes.error || { code: '404', message: 'Product not found.' } }
          }

          let invData = null
          if (body.quantity !== undefined || body.reorder_level !== undefined || body.reorderLevel !== undefined) {
            const invPatch = { updated_at: nowIso }
            if (body.quantity !== undefined) invPatch.quantity = Number(body.quantity)
            if (body.reorder_level !== undefined || body.reorderLevel !== undefined) invPatch.reorder_level = Number(body.reorder_level ?? body.reorderLevel ?? 0)
            const invRes = await client
              .from('inventory')
              .update(invPatch)
              .eq('store_id', sid)
              .eq('product_id', pid)
              .select('*')
              .maybeSingle()
            if (invRes.error) return { error: invRes.error }
            invData = invRes.data
          }

          return { data: sanitizeProductRow(prodRes.data, req.storeAuthorization.role, invData) }
        })

        if (outcome.error) {
          return res.status(mapWriteError(outcome.error)).json({
            code: outcome.error.code || 'CATALOG_WRITE_FAILED',
            message: outcome.error.message || 'Catalog operation could not be confirmed.',
          })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'product' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({
          data: outcome.data,
          product: outcome.data,
        })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // DELETE /stores/:storeId/products/:productId -> removes `inventory` and `products` row
  router.delete(
    '/stores/:storeId/products/:productId',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.write'),
    async (req, res, next) => {
      try {
        const { productId } = req.params
        if (!isSupportedEntityId(productId)) {
          return res.status(400).json({ message: 'Invalid product ID.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const pid = dbId(productId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        const outcome = await enqueueStoreWrite(storeId, async () => {
          const invDel = await client.from('inventory').delete().eq('store_id', sid).eq('product_id', pid)
          if (invDel.error) return { error: invDel.error }
          const prodDel = await client
            .from('products')
            .delete()
            .eq('store_id', sid)
            .eq('product_id', pid)
            .select('product_id')
            .maybeSingle()
          if (prodDel.error) return { error: prodDel.error }
          return { data: { deleted: true, product_id: pid } }
        })

        if (outcome.error) {
          return res.status(mapWriteError(outcome.error)).json({ message: 'Catalog operation could not be confirmed.' })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorDeleteToMysql({ table: 'products', keyCol: 'product_id', keyVal: productId, storeId }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({ data: outcome.data })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/stock-adjustments -> idempotent inventory adjustment
  router.post(
    '/stores/:storeId/stock-adjustments',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'inventory.adjust'),
    async (req, res, next) => {
      try {
        const { device, operation, payload } = req.body || {}
        if (!isSupportedEntityId(device) || !isSupportedEntityId(operation)) {
          return res.status(400).json({ message: 'Device and operation IDs are required.' })
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return res.status(400).json({ message: 'Invalid payload.' })
        }
        const targetProductId = payload.product_id ?? payload.productId ?? payload.variant_id
        const delta = Number(payload.quantity_delta ?? payload.quantityDelta)
        if (!isSupportedEntityId(targetProductId) || !Number.isFinite(delta) || delta === 0) {
          return res.status(400).json({ message: 'Valid product_id and non-zero quantity_delta are required.' })
        }

        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const pid = dbId(targetProductId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        const executeAdjustment = async () => {
          const syncStatus = client?.defaultSyncStatus || 'synced'
          if (client?.isMysql10Table) {
            return runInMysqlTransaction(client.pool, async (conn) => {
              const [rows] = await conn.query(
                'SELECT `inventory_id`, `product_id`, `store_id`, `quantity`, `reorder_level` FROM `inventory` WHERE `store_id` = ? AND `product_id` = ? LIMIT 1 FOR UPDATE',
                [sid, pid],
              )
              const current = rows?.[0] || null
              const currentQty = Number(current?.quantity ?? 0)
              const nextQty = Math.round((currentQty + delta) * 1000) / 1000
              if (nextQty < 0) return { error: { code: 'STOCK_CONFLICT', message: 'STOCK_CONFLICT' } }

              const nowIso = new Date().toISOString()
              const nowSql = toMysqlDateTime(nowIso)
              let inventoryId = current?.inventory_id
              if (current) {
                await conn.query(
                  'UPDATE `inventory` SET `quantity` = ?, `updated_at` = ? WHERE `inventory_id` = ? AND `store_id` = ?',
                  [nextQty, nowSql, current.inventory_id, sid],
                )
              } else {
                const [insRes] = await conn.query(
                  'INSERT INTO `inventory` (`product_id`, `store_id`, `quantity`, `reorder_level`, `updated_at`) VALUES (?, ?, ?, 0, ?)',
                  [pid, sid, nextQty, nowSql],
                )
                inventoryId = insRes.insertId
              }
              await conn.query(
                'INSERT INTO `sync` (`store_id`, `pos_id`, `entity_type`, `status`, `created_at`, `synced_at`) VALUES (?, NULL, ?, ?, ?, ?)',
                [sid, 'inventory', syncStatus, nowSql, syncStatus === 'synced' ? nowSql : null],
              )
              return {
                data: {
                  inventory_id: inventoryId,
                  product_id: pid,
                  store_id: sid,
                  quantity: nextQty,
                  reorder_level: Number(current?.reorder_level ?? 0),
                  updated_at: nowIso,
                },
              }
            })
          }

          const existingRes = await client
            .from('inventory')
            .select('inventory_id,product_id,store_id,quantity,reorder_level')
            .eq('store_id', sid)
            .eq('product_id', pid)
            .maybeSingle()
          if (existingRes.error) return { error: existingRes.error }
          const current = existingRes.data
          const currentQty = Number(current?.quantity ?? 0)
          const nextQty = Math.round((currentQty + delta) * 1000) / 1000
          if (nextQty < 0) return { error: { code: 'STOCK_CONFLICT', message: 'STOCK_CONFLICT' } }

          const nowIso = new Date().toISOString()
          const updatedRes = current
            ? await client
              .from('inventory')
              .update({ quantity: nextQty, updated_at: nowIso })
              .eq('inventory_id', current.inventory_id)
              .eq('store_id', sid)
              .select('*')
              .single()
            : await client
              .from('inventory')
              .insert({ product_id: pid, store_id: sid, quantity: nextQty, reorder_level: 0, updated_at: nowIso })
              .select('*')
              .single()
          if (updatedRes.error || !updatedRes.data) return { error: updatedRes.error || { code: '503' } }

          await client.from('sync').insert({
            store_id: sid,
            pos_id: null,
            entity_type: 'inventory',
            status: syncStatus,
            created_at: nowIso,
            synced_at: syncStatus === 'synced' ? nowIso : null,
          })

          return { data: updatedRes.data }
        }

        const deduped = writeQueue
          ? await writeQueue.deduplicate(
            `catalog:${storeId}:adjust_stock:${operation}`,
            () => enqueueStoreWrite(storeId, async () => {
              const out = await executeAdjustment()
              if (out.error) {
                const err = new Error('ADJUST_ERROR')
                err.outcome = out
                throw err
              }
              return out
            }),
          ).catch((err) => {
            if (err?.outcome) return { value: err.outcome }
            throw err
          })
          : { value: await executeAdjustment() }

        const outcome = deduped.value
        if (outcome.error) {
          return res.status(mapWriteError(outcome.error)).json({ message: 'Catalog operation could not be confirmed.' })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'inventory' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({ data: outcome.data })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // PATCH /stores/:storeId/profile -> updates `store` row
  router.patch(
    '/stores/:storeId/profile',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res, next) => {
      try {
        const body = req.body
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return res.status(400).json({ message: 'Invalid store profile payload.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        const outcome = await enqueueStoreWrite(storeId, async () => {
          const patch = { updated_at: new Date().toISOString() }
          if (body.store_name !== undefined || body.storeName !== undefined) {
            const name = String(body.store_name ?? body.storeName).trim().slice(0, 160)
            if (!name) return { error: { code: '22023', message: 'Store name is required.' } }
            patch.store_name = name
          }
          if (body.owner_name !== undefined || body.ownerName !== undefined || body.owner !== undefined) {
            patch.owner_name = String(body.owner_name ?? body.ownerName ?? body.owner ?? '').trim().slice(0, 160)
          }
          if (body.business_type !== undefined || body.businessType !== undefined) {
            patch.business_type = String(body.business_type ?? body.businessType).trim().slice(0, 30)
          }
          if (body.address !== undefined) patch.address = String(body.address || '').trim().slice(0, 500)
          if (body.contact_number !== undefined || body.contact !== undefined) {
            const rawContact = body.contact_number ?? body.contact
            patch.contact_number = rawContact ? toDbPhMobile(rawContact) : null
          }
          if (body.receipt_message !== undefined || body.receiptMessage !== undefined) {
            patch.receipt_message = String((body.receipt_message ?? body.receiptMessage) || 'Maraming salamat po!').trim().slice(0, 300)
          }
          if (body.gcash_account_name !== undefined || body.gcashAccountName !== undefined) {
            patch.gcash_account_name = body.gcash_account_name ?? body.gcashAccountName
          }
          if (body.gcash_qr_path !== undefined || body.gcashQrPath !== undefined) {
            patch.gcash_qr_path = body.gcash_qr_path ?? body.gcashQrPath
          }
          if (body.timezone !== undefined) patch.timezone = String(body.timezone).trim().slice(0, 40)
          if (body.currency !== undefined) patch.currency = String(body.currency).trim().slice(0, 3)

          const { data, error } = await client
            .from('store')
            .update(patch)
            .eq('store_id', sid)
            .select('*')
            .single()
          if (error || !data) return { error: error || { code: '503' } }
          return { data: sanitizeStoreRow(data) }
        })

        if (outcome.error) {
          return res.status(mapWriteError(outcome.error)).json({ message: 'Store profile could not be updated.' })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'store' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({ data: outcome.data })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/gcash-qr -> uploads to `store-gcash-qr` bucket and saves `store.gcash_qr_path`
  router.post(
    '/stores/:storeId/gcash-qr',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res, next) => {
      try {
        const { accountName, imageDataUrl, qrPath, previousQrPath } = req.body || {}
        const cleanAccount = String(accountName || '').trim().slice(0, 120)
        if (!cleanAccount) {
          return res.status(400).json({ message: 'GCash Account Name is required.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        let nextPath = qrPath || previousQrPath || null
        if (imageDataUrl) {
          const parsed = parseImageDataUrl(imageDataUrl)
          if (!parsed) return res.status(400).json({ message: 'Invalid GCash QR image format.' })
          nextPath = buildStorageObjectPath('gcash-qr/qr', storeId, parsed.ext)
          await uploadToStorageBucket(client, {
            bucket: GCASH_QR_BUCKET,
            path: nextPath,
            buffer: parsed.buffer,
            contentType: parsed.contentType,
          })
        }

        const { data, error } = await client
          .from('store')
          .update({
            gcash_account_name: cleanAccount,
            gcash_qr_path: nextPath,
            updated_at: new Date().toISOString(),
          })
          .eq('store_id', sid)
          .select('*')
          .single()

        if (error || !data) {
          if (imageDataUrl && nextPath) await removeFromStorageBucket(client, { bucket: GCASH_QR_BUCKET, path: nextPath })
          return res.status(503).json({ message: 'Could not save GCash QR settings.' })
        }
        if (imageDataUrl && previousQrPath && previousQrPath !== nextPath) {
          await removeFromStorageBucket(client, { bucket: GCASH_QR_BUCKET, path: previousQrPath })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'store' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({ data: sanitizeStoreRow(data) })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // DELETE /stores/:storeId/gcash-qr -> removes from `store-gcash-qr` bucket and clears `store.gcash_qr_path`
  router.delete(
    '/stores/:storeId/gcash-qr',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        const existing = await client.from('store').select('gcash_qr_path').eq('store_id', sid).maybeSingle()
        const pathToRemove = req.body?.qrPath || existing?.data?.gcash_qr_path || null
        if (pathToRemove) {
          await removeFromStorageBucket(client, { bucket: GCASH_QR_BUCKET, path: pathToRemove })
        }
        const { data, error } = await client
          .from('store')
          .update({ gcash_qr_path: null, updated_at: new Date().toISOString() })
          .eq('store_id', sid)
          .select('*')
          .single()
        if (error || !data) return res.status(503).json({ message: 'Could not remove GCash QR.' })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'store' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({ data: sanitizeStoreRow(data) })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/products/:productId/image -> uploads to `product-images` bucket via service_role and updates `products.image_path`
  router.post(
    '/stores/:storeId/products/:productId/image',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.write'),
    async (req, res, next) => {
      try {
        const { productId } = req.params
        if (!isSupportedEntityId(productId)) {
          return res.status(400).json({ message: 'Invalid product ID.' })
        }
        const parsed = parseImageDataUrl(req.body?.imageDataUrl || req.body?.dataUrl)
        if (!parsed) {
          return res.status(400).json({ message: 'Valid PNG, JPEG, or WebP image data is required.' })
        }
        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const pid = dbId(productId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const objectPath = `${storeId}/${productId}/product.${parsed.ext}`
        await uploadToStorageBucket(client, {
          bucket: PRODUCT_IMAGE_BUCKET,
          path: objectPath,
          buffer: parsed.buffer,
          contentType: parsed.contentType,
        })
        const { data, error } = await client
          .from('products')
          .update({ image_path: objectPath, updated_at: new Date().toISOString() })
          .eq('store_id', sid)
          .eq('product_id', pid)
          .select('*')
          .single()
        if (error || !data) {
          return res.status(503).json({ message: 'Could not save product image reference.' })
        }
        const imageUrl = await createSignedStorageUrl(client, { bucket: PRODUCT_IMAGE_BUCKET, path: objectPath }).catch(() => null)
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'product' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({
          data: {
            ...sanitizeProductRow(data, req.storeAuthorization.role),
            imageUrl,
            image_url: imageUrl,
          },
          imagePath: objectPath,
          imageUrl,
          image_url: imageUrl,
        })
      } catch (error) {
        return res.status(error?.code === 'STORAGE_UPLOAD_FAILED' || error?.code === 'STORAGE_BUCKET_FAILED' ? 502 : 500).json({
          error: error?.code || 'PRODUCT_IMAGE_UPLOAD_FAILED',
          message: error?.message || 'Could not upload product image.',
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/users/:userId/avatar -> uploads to `store-avatars` and sets `users.profile_picture`
  router.post(
    '/stores/:storeId/users/:userId/avatar',
    authStack.requireSupabaseAuth,
    authStack.requireStoreMembership(store),
    async (req, res, next) => {
      try {
        const { userId } = req.params
        if (!isSupportedEntityId(userId)) return res.status(400).json({ message: 'Invalid user ID.' })
        const { storeId, role } = req.storeAuthorization
        if (role !== 'owner' && String(userId) !== String(req.supabaseAuth.userId)) {
          return res.status(403).json({ message: 'You are not authorized to update this avatar.' })
        }

        const { imageDataUrl, profilePicture, previousAvatarPath } = req.body || {}
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        let nextPath = profilePicture ?? null
        if (imageDataUrl) {
          const parsed = parseImageDataUrl(imageDataUrl)
          if (!parsed) return res.status(400).json({ message: 'Invalid avatar image format.' })
          nextPath = buildStorageObjectPath(`avatars/${userId}/avatar`, storeId, parsed.ext)
          await uploadToStorageBucket(client, {
            bucket: AVATAR_BUCKET,
            path: nextPath,
            buffer: parsed.buffer,
            contentType: parsed.contentType,
          })
        }

        const { data, error } = await client
          .from('users')
          .update({ profile_picture: nextPath, updated_at: new Date().toISOString() })
          .eq('store_id', dbId(storeId))
          .eq('user_id', dbId(userId))
          .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
          .single()
        if (error || !data) {
          if (imageDataUrl && nextPath) await removeFromStorageBucket(client, { bucket: AVATAR_BUCKET, path: nextPath })
          return res.status(503).json({ message: 'Could not update profile picture.' })
        }
        if (imageDataUrl && previousAvatarPath && previousAvatarPath !== nextPath) {
          await removeFromStorageBucket(client, { bucket: AVATAR_BUCKET, path: previousAvatarPath })
        }
        const avatarUrl = nextPath
          ? await createSignedStorageUrl(client, { bucket: AVATAR_BUCKET, path: nextPath }).catch(() => null)
          : null
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'user' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({
          data: sanitizeUserRow(data),
          avatarPath: nextPath,
          avatarUrl,
        })
      } catch (error) {
        return res.status(error?.code === 'STORAGE_UPLOAD_FAILED' || error?.code === 'STORAGE_BUCKET_FAILED' ? 502 : 500).json({
          error: error?.code || 'AVATAR_UPLOAD_FAILED',
          message: error?.message || 'Could not update profile picture.',
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // DELETE /stores/:storeId/users/:userId/avatar -> removes from `store-avatars` and clears `users.profile_picture`
  router.delete(
    '/stores/:storeId/users/:userId/avatar',
    authStack.requireSupabaseAuth,
    authStack.requireStoreMembership(store),
    async (req, res, next) => {
      try {
        const { userId } = req.params
        if (!isSupportedEntityId(userId)) return res.status(400).json({ message: 'Invalid user ID.' })
        const { storeId, role } = req.storeAuthorization
        if (role !== 'owner' && String(userId) !== String(req.supabaseAuth.userId)) {
          return res.status(403).json({ message: 'You are not authorized to delete this avatar.' })
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const existing = await client
          .from('users')
          .select('profile_picture')
          .eq('store_id', dbId(storeId))
          .eq('user_id', dbId(userId))
          .maybeSingle()
        const pathToRemove = req.body?.avatarPath || existing?.data?.profile_picture || null
        if (pathToRemove) {
          await removeFromStorageBucket(client, { bucket: AVATAR_BUCKET, path: pathToRemove })
        }
        const { data, error } = await client
          .from('users')
          .update({ profile_picture: null, updated_at: new Date().toISOString() })
          .eq('store_id', dbId(storeId))
          .eq('user_id', dbId(userId))
          .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
          .single()
        if (error || !data) return res.status(503).json({ message: 'Could not clear profile picture.' })
        const avatarUrl = nextPath
          ? await createSignedStorageUrl(client, { bucket: AVATAR_BUCKET, path: nextPath }).catch(() => null)
          : null
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'user' }).catch(() => {})
        return res.set('Cache-Control', 'no-store').json({
          data: sanitizeUserRow(data),
          avatarPath: nextPath,
          avatarUrl,
        })
      } catch (error) {
        return res.status(error?.code === 'STORAGE_UPLOAD_FAILED' || error?.code === 'STORAGE_BUCKET_FAILED' ? 502 : 500).json({
          error: error?.code || 'AVATAR_UPLOAD_FAILED',
          message: error?.message || 'Could not update profile picture.',
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/staff -> Owner creates a cashier in `users` using username + password
  router.post(
    '/stores/:storeId/staff',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'staff.manage'),
    async (req, res, next) => {
      try {
        const { firstName, lastName, username, password } = req.body || {}
        const cleanFirst = String(firstName || '').trim().slice(0, 60)
        const cleanLast = String(lastName || '').trim().slice(0, 60)
        const cleanUsername = normalizeUsername(username)
        if (!cleanFirst || !cleanLast || !cleanUsername || !isValidPassword(password)) {
          return res.status(400).json({
            message: 'Valid name, username (3-12 letters/numbers), and password (letters + numbers, min 6 chars) are required.',
          })
        }

        const storeId = req.storeAuthorization.storeId
        const sid = dbId(storeId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const nowIso = new Date().toISOString()

        const existing = await client.from('users').select('user_id').eq('username', cleanUsername).maybeSingle()
        if (existing?.error) {
          return res.status(503).json({ message: 'Could not check username availability.' })
        }
        if (existing?.data) {
          return res.status(409).json({ message: 'An account with this username already exists.' })
        }

        const passwordHash = hashPasswordScrypt(password)
        const inserted = await client
          .from('users')
          .insert({
            store_id: sid,
            username: cleanUsername,
            mobile_number: null,
            first_name: cleanFirst,
            last_name: cleanLast,
            role: 'cashier',
            status: 'active',
            password_hash: passwordHash,
            pin_hash_hex: null,
            created_at: nowIso,
            updated_at: nowIso,
          })
          .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
          .single()

        if (inserted.error || !inserted.data) {
          if (inserted.error?.code === '23505') {
            return res.status(409).json({ message: 'An account with this username already exists.' })
          }
          return res.status(503).json({ message: 'Could not create cashier account.' })
        }

        if (client?.isMysql10Table || client?.defaultSyncStatus === 'pending') {
          await client.from('sync').insert({
            store_id: sid,
            pos_id: null,
            entity_type: 'user',
            status: 'pending',
            created_at: nowIso,
            synced_at: null,
          }).catch(() => {})
        }

        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'user' }).catch(() => {})
        return res.status(201).json({ data: sanitizeUserRow(inserted.data) })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // PATCH /stores/:storeId/staff/:userId -> Owner updates cashier info, username, status, or password in `users`
  router.patch(
    '/stores/:storeId/staff/:userId',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'staff.manage'),
    async (req, res, next) => {
      try {
        const { userId } = req.params
        if (!isSupportedEntityId(userId)) return res.status(400).json({ message: 'Invalid staff ID.' })
        const storeId = req.storeAuthorization.storeId
        const body = req.body || {}
        const patch = { updated_at: new Date().toISOString() }
        if (body.firstName !== undefined) patch.first_name = String(body.firstName || '').trim().slice(0, 60)
        if (body.lastName !== undefined) patch.last_name = String(body.lastName || '').trim().slice(0, 60)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        if (body.username !== undefined) {
          const cleanUsername = normalizeUsername(body.username)
          if (!cleanUsername) {
            return res.status(400).json({ message: 'Username must be 3 to 12 English letters and numbers only.' })
          }
          const dup = await client.from('users').select('user_id').eq('username', cleanUsername).maybeSingle()
          if (dup?.error) return res.status(503).json({ message: 'Could not verify username.' })
          if (dup?.data && String(dup.data.user_id) !== String(dbId(userId))) {
            return res.status(409).json({ message: 'An account with this username already exists.' })
          }
          patch.username = cleanUsername
        }
        if (body.status !== undefined) {
          const cleanStatus = body.status === 'inactive' ? 'disabled' : body.status
          if (!['active', 'disabled'].includes(cleanStatus)) return res.status(400).json({ message: 'Invalid status.' })
          patch.status = cleanStatus
        }
        if (body.password !== undefined) {
          if (!isValidPassword(body.password)) {
            return res.status(400).json({ message: 'Password must be at least 6 characters and combine letters and numbers.' })
          }
          patch.password_hash = hashPasswordScrypt(body.password)
        }
        const { data, error } = await client
          .from('users')
          .update(patch)
          .eq('store_id', dbId(storeId))
          .eq('user_id', dbId(userId))
          .eq('role', 'cashier')
          .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
          .single()
        if (error || !data) return res.status(503).json({ message: 'Could not update staff account.' })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'user' }).catch(() => {})
        return res.json({ data: sanitizeUserRow(data) })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // DELETE /stores/:storeId/staff/:userId -> Owner deletes cashier in `users`
  router.delete(
    '/stores/:storeId/staff/:userId',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'staff.manage'),
    async (req, res, next) => {
      try {
        const { userId } = req.params
        if (!isSupportedEntityId(userId)) return res.status(400).json({ message: 'Invalid staff ID.' })
        const storeId = req.storeAuthorization.storeId
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const { error } = await client
          .from('users')
          .delete()
          .eq('store_id', dbId(storeId))
          .eq('user_id', dbId(userId))
          .eq('role', 'cashier')
        if (error) return res.status(503).json({ message: 'Could not delete staff account.' })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorDeleteToMysql({ table: 'users', keyCol: 'user_id', keyVal: userId, storeId }).catch(() => {})
        return res.json({ deleted: true })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  return router
}
