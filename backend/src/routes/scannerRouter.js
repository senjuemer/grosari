import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { clearSupabaseRequestContext, getSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createTtlCache } from '../utils/ttlCache.js'

const MAX_RECENT_SCANS_PER_STORE = 50
const MAX_SCAN_CODE_LENGTH = 128

function normalizeBarcodeLoose(value) {
  const trimmed = String(value ?? '').trim().toLowerCase()
  const stripped = trimmed.replace(/^0+/, '')
  return stripped || trimmed
}

function mapVariantRow(variant, baseBarcode = '') {
  if (!variant) return null
  const product = Array.isArray(variant.products) ? variant.products[0] : variant.products
  if (!product || product.archived_at) return null
  const units = Array.isArray(variant.product_units)
    ? variant.product_units.filter((u) => !u.archived_at)
    : []
  const baseUnit = units.find((u) => u.unit_id === variant.base_unit_id) || units[0] || null
  const barcode = baseBarcode || baseUnit?.product_barcodes?.[0]?.barcode || ''
  const balance = Array.isArray(variant.inventory_balances)
    ? variant.inventory_balances[0]
    : variant.inventory_balances
  const sellingPrice = Number(baseUnit?.selling_price || 0)

  return {
    id: variant.id,
    variantId: variant.id,
    catalogProductId: product.id || variant.product_id,
    name: variant.name && variant.name !== 'Default' ? `${product.name} - ${variant.name}` : product.name,
    sku: variant.sku || '',
    barcode,
    priceCentavos: Number.isFinite(sellingPrice) ? Math.round(sellingPrice * 100) : 0,
    stockBase: Number(balance?.quantity || 0),
    baseUnit: 'pc',
  }
}

export function createScannerRouter({
  authStack,
  clientFactory,
  readCache = createTtlCache({ maxEntries: 150, defaultTtlMs: 10_000 }),
}) {
  const router = Router()
  const store = storeIdSourceFromPaths('params.storeId')
  const storeBuckets = new Map()

  function pruneIdleBuckets() {
    if (storeBuckets.size <= 200) return
    for (const [id, candidate] of storeBuckets.entries()) {
      if (candidate.sseClients.size === 0 && candidate.recentScans.length === 0) {
        storeBuckets.delete(id)
      }
    }
  }

  function releaseBucketIfIdle(storeId, bucket) {
    if (bucket && bucket.sseClients.size === 0 && bucket.recentScans.length === 0) {
      storeBuckets.delete(storeId)
    }
  }

  function getStoreBucket(storeId) {
    let bucket = storeBuckets.get(storeId)
    if (!bucket) {
      pruneIdleBuckets()
      bucket = { recentScans: [], sseClients: new Set() }
      storeBuckets.set(storeId, bucket)
    }
    return bucket
  }

  async function lookupStoreProductByCode(client, storeId, code) {
    const trimmed = String(code || '').trim()
    if (!trimmed) return null

    const selectVariant =
      'id,store_id,product_id,base_unit_id,sku,name,archived_at,products!inner(id,name,archived_at),inventory_balances(quantity),product_units(id,unit_id,factor,selling_price,archived_at,product_barcodes(barcode))'

    const { data: barcodeMatches, error: barcodeErr } = await client
      .from('product_barcodes')
      .select('barcode,product_unit_id,product_units!inner(variant_id,archived_at)')
      .eq('store_id', storeId)
      .eq('barcode', trimmed)
      .limit(1)

    if (!barcodeErr && Array.isArray(barcodeMatches) && barcodeMatches.length > 0) {
      const match = barcodeMatches[0]
      const unitInfo = Array.isArray(match.product_units) ? match.product_units[0] : match.product_units
      if (unitInfo?.variant_id && !unitInfo.archived_at) {
        const { data: variantRows } = await client
          .from('product_variants')
          .select(selectVariant)
          .eq('store_id', storeId)
          .eq('id', unitInfo.variant_id)
          .is('archived_at', null)
          .limit(1)
        const mapped = mapVariantRow(variantRows?.[0], match.barcode)
        if (mapped) return mapped
      }
    }

    const { data: skuMatches, error: skuErr } = await client
      .from('product_variants')
      .select(selectVariant)
      .eq('store_id', storeId)
      .ilike('sku', trimmed)
      .is('archived_at', null)
      .limit(1)

    if (!skuErr && Array.isArray(skuMatches) && skuMatches.length > 0) {
      const mapped = mapVariantRow(skuMatches[0])
      if (mapped) return mapped
    }

    const loose = normalizeBarcodeLoose(trimmed)
    if (loose.length >= 6 && loose !== trimmed.toLowerCase()) {
      const { data: looseMatches } = await client
        .from('product_barcodes')
        .select('barcode,product_unit_id,product_units!inner(variant_id,archived_at)')
        .eq('store_id', storeId)
        .ilike('barcode', `%${loose}`)
        .limit(5)

      const candidate = (looseMatches || []).find(
        (row) => normalizeBarcodeLoose(row.barcode) === loose && !row.product_units?.archived_at,
      )
      const variantId = candidate?.product_units?.variant_id
      if (variantId) {
        const { data: variantRows } = await client
          .from('product_variants')
          .select(selectVariant)
          .eq('store_id', storeId)
          .eq('id', variantId)
          .is('archived_at', null)
          .limit(1)
        const mapped = mapVariantRow(variantRows?.[0], candidate.barcode)
        if (mapped) return mapped
      }
    }

    return null
  }

  router.use(
    '/stores/:storeId/scanner',
    rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: 'draft-7', legacyHeaders: false }),
    (_req, res, next) => {
      res.set('Cache-Control', 'private, no-store')
      next()
    },
  )

  router.get(
    '/stores/:storeId/scanner/info',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.read'),
    (req, res) => {
      try {
        const { storeId } = req.storeAuthorization
        const bucket = getStoreBucket(storeId)
        res.json({
          ok: true,
          storeId,
          connectedDisplays: bucket.sseClients.size,
          recentCount: bucket.recentScans.length,
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.get(
    '/stores/:storeId/scanner/catalog',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.read'),
    async (req, res, next) => {
      try {
        const { storeId } = req.storeAuthorization
        const cacheKey = `store:${storeId}:scanner:catalog`
        const cached = readCache?.get(cacheKey)
        if (cached) {
          return res.json(cached)
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req).accessToken })
        const { data, error } = await client
          .from('product_variants')
          .select(
            'id,store_id,product_id,base_unit_id,sku,name,archived_at,products!inner(id,name,archived_at),inventory_balances(quantity),product_units(id,unit_id,factor,selling_price,archived_at,product_barcodes(barcode))',
          )
          .eq('store_id', storeId)
          .is('archived_at', null)
          .is('products.archived_at', null)
          .order('id')
          .limit(500)

        if (error || !Array.isArray(data) || data.some((row) => row.store_id !== storeId)) {
          return res.status(503).json({ message: 'Store scanner catalog is unavailable.' })
        }
        const products = data.map((row) => mapVariantRow(row)).filter(Boolean)
        const payload = {
          ok: true,
          products,
          updatedAt: new Date().toISOString(),
        }
        readCache?.set(cacheKey, payload)
        return res.json(payload)
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.post(
    '/stores/:storeId/scanner/scan',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const { storeId } = req.storeAuthorization
        const rawCode = req.body?.barcode ?? req.body?.code
        const code = String(rawCode ?? '').trim()
        if (!code || code.length > MAX_SCAN_CODE_LENGTH) {
          return res.status(400).json({
            ok: false,
            message: 'A valid barcode or SKU code is required.',
            code: 'INVALID_SCAN_CODE',
          })
        }

        const bucket = getStoreBucket(storeId)
        const scanId = String(req.body?.scanId || '').trim() || randomUUID()
        const existing = bucket.recentScans.find((item) => item.scanId === scanId)
        if (existing) {
          return res.status(200).json({
            ok: true,
            duplicate: true,
            event: existing,
            matchedProduct: existing.matchedProduct || null,
            connectedDisplays: bucket.sseClients.size,
          })
        }

        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req).accessToken })
        const matchedProduct = await lookupStoreProductByCode(client, storeId, code).catch(() => null)
        // Always stamp timestamps authoritatively on the server.
        const createdAt = new Date().toISOString()

        const event = {
          scanId,
          eventId: scanId,
          storeId,
          actorId: req.supabaseAuth.userId,
          barcode: code,
          code,
          productId: matchedProduct?.id || null,
          productName: matchedProduct?.name || null,
          matchedProduct,
          timestamp: createdAt,
          createdAt,
        }

        bucket.recentScans.push(event)
        if (bucket.recentScans.length > MAX_RECENT_SCANS_PER_STORE) {
          bucket.recentScans.splice(0, bucket.recentScans.length - MAX_RECENT_SCANS_PER_STORE)
        }

        const payload = `event: scan\ndata: ${JSON.stringify(event)}\n\n`
        for (const sseRes of bucket.sseClients) {
          try {
            sseRes.write(payload)
          } catch {
            bucket.sseClients.delete(sseRes)
          }
        }

        return res.status(201).json({
          ok: true,
          event,
          matchedProduct,
          connectedDisplays: bucket.sseClients.size,
        })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.get(
    '/stores/:storeId/scanner/pending',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.read'),
    (req, res) => {
      try {
        const { storeId } = req.storeAuthorization
        const bucket = getStoreBucket(storeId)
        const sinceRaw = req.query?.since
        let sinceMs = null
        if (sinceRaw !== undefined && String(sinceRaw).trim() !== '') {
          const trimmed = String(sinceRaw).trim()
          const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed)
          if (Number.isFinite(parsed)) {
            sinceMs = parsed
          }
        }
        const cutoffMs = sinceMs ?? Date.now() - 30_000
        const scans = bucket.recentScans
          .filter((item) => {
            const ts = Date.parse(item.createdAt)
            return Number.isFinite(ts) && ts > cutoffMs
          })
          .slice(-25)

        res.json({
          ok: true,
          scans,
          serverTime: new Date().toISOString(),
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.get(
    '/stores/:storeId/scanner/stream',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.read'),
    (req, res) => {
      const { storeId } = req.storeAuthorization
      clearSupabaseRequestContext(req)

      const bucket = getStoreBucket(storeId)
      res.setHeader('Content-Type', 'text/event-stream')
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('Connection', 'keep-alive')
      res.setHeader('X-Accel-Buffering', 'no')
      res.flushHeaders?.()

      bucket.sseClients.add(res)
      const connectedPayload = {
        ok: true,
        storeId,
        connectedDisplays: bucket.sseClients.size,
        timestamp: new Date().toISOString(),
      }
      res.write(`event: connected\ndata: ${JSON.stringify(connectedPayload)}\n\n`)

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
          bucket.sseClients.delete(res)
          releaseBucketIfIdle(storeId, bucket)
        }
      }, 20_000)

      req.on('close', () => {
        clearInterval(heartbeat)
        bucket.sseClients.delete(res)
        releaseBucketIfIdle(storeId, bucket)
      })
    },
  )

  return router
}
