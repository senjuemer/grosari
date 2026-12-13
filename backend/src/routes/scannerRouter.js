import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { clearSupabaseRequestContext, getSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createTtlCache } from '../utils/ttlCache.js'
import { dbId } from '../supabase10TableService.js'

const MAX_RECENT_SCANS_PER_STORE = 50
const MAX_SCAN_CODE_LENGTH = 128

function normalizeBarcodeLoose(value) {
  const trimmed = String(value ?? '').trim().toLowerCase()
  const stripped = trimmed.replace(/^0+/, '')
  return stripped || trimmed
}

function mapProductRow(product, inventoryRow = null) {
  if (!product) return null
  const inv = inventoryRow || (Array.isArray(product.inventory) ? product.inventory[0] : product.inventory) || null
  const sellingPrice = Number(product.selling_price || 0)
  const idStr = String(product.product_id)

  return {
    id: idStr,
    productId: product.product_id,
    catalogProductId: product.product_id,
    name: product.name,
    sku: product.sku || '',
    barcode: product.barcode || '',
    priceCentavos: Number.isFinite(sellingPrice) ? Math.round(sellingPrice * 100) : 0,
    stockBase: Number(inv?.quantity || 0),
    baseUnit: product.unit_label || product.unit_code || 'pc',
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
    const sid = dbId(storeId)
    const selectCols = 'product_id,store_id,sku,name,unit_code,unit_label,selling_price,barcode'

    const { data: exactMatches, error: exactErr } = await client
      .from('products')
      .select(selectCols)
      .eq('store_id', sid)
      .eq('barcode', trimmed)
      .limit(1)

    let matched = !exactErr && Array.isArray(exactMatches) && exactMatches.length > 0 ? exactMatches[0] : null
    if (!matched) {
      const { data: skuMatches, error: skuErr } = await client
        .from('products')
        .select(selectCols)
        .eq('store_id', sid)
        .ilike('sku', trimmed)
        .limit(1)
      if (!skuErr && Array.isArray(skuMatches) && skuMatches.length > 0) {
        matched = skuMatches[0]
      }
    }

    if (!matched) {
      const loose = normalizeBarcodeLoose(trimmed)
      if (loose.length >= 6 && loose !== trimmed.toLowerCase()) {
        const { data: looseMatches } = await client
          .from('products')
          .select(selectCols)
          .eq('store_id', sid)
          .ilike('barcode', `%${loose}`)
          .limit(5)
        matched = (looseMatches || []).find((row) => normalizeBarcodeLoose(row.barcode) === loose) || null
      }
    }

    if (!matched) return null
    const invRes = await client
      .from('inventory')
      .select('product_id,quantity')
      .eq('store_id', sid)
      .eq('product_id', matched.product_id)
      .maybeSingle()

    return mapProductRow(matched, invRes?.data || null)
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
        const sid = dbId(storeId)
        const [prodRes, invRes] = await Promise.all([
          client
            .from('products')
            .select('product_id,store_id,sku,name,unit_code,unit_label,selling_price,barcode')
            .eq('store_id', sid)
            .order('product_id')
            .limit(500),
          client
            .from('inventory')
            .select('product_id,store_id,quantity')
            .eq('store_id', sid),
        ])

        if (
          prodRes.error
          || invRes.error
          || !Array.isArray(prodRes.data)
          || prodRes.data.some((row) => String(row.store_id) !== String(storeId))
        ) {
          return res.status(503).json({ message: 'Store scanner catalog is unavailable.' })
        }
        const invMap = new Map((invRes.data || []).map((row) => [String(row.product_id), row]))
        const products = prodRes.data.map((row) => mapProductRow(row, invMap.get(String(row.product_id)))).filter(Boolean)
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
