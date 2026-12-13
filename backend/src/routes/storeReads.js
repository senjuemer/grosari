import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { clearSupabaseRequestContext, getSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createTtlCache } from '../utils/ttlCache.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const saleFields = 'id,store_id,cashier_id,sold_at,receipt_number,status,subtotal,discount,total'
const inventoryFields = 'id,store_id,sku,name,product_id,base_unit_id,reorder_level,products!inner(name,archived_at),inventory_balances(quantity,version),product_units(id,unit_id,factor,selling_price,archived_at,product_barcodes(barcode))'

export function createStoreReads({
  authStack,
  clientFactory,
  readCache = createTtlCache({ maxEntries: 300, defaultTtlMs: 10_000 }),
}) {
  const router = Router()
  const store = storeIdSourceFromPaths('params.storeId')
  router.use('/stores/:storeId', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/stores/:storeId/membership', authStack.requireSupabaseAuth, authStack.requireStoreMembership(store), (req, res) => {
    clearSupabaseRequestContext(req)
    res.json(req.storeAuthorization)
  })

  function page(route, permission, table, fields) {
    router.get('/stores/:storeId/' + route, authStack.requireSupabaseAuth, authStack.requireStorePermission(store, permission), async (req, res, next) => {
      try {
        const { limit = '50', after } = req.query
        if (Object.keys(req.query).some(key => !['limit', 'after'].includes(key))
          || typeof limit !== 'string' || !/^(?:[1-9]\d?|100)$/.test(limit)
          || (after !== undefined && (typeof after !== 'string' || !uuid.test(after)))) {
          return res.status(400).json({ message: 'Invalid page limit or cursor.' })
        }
        const { role, storeId } = req.storeAuthorization
        const cacheKey = `store:${storeId}:read:${route}:${req.supabaseAuth.userId}:${limit}:${after || ''}`
        const cached = readCache?.get(cacheKey)
        if (cached) {
          return res.json(cached)
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req).accessToken })
        const columns = table === 'product_variants' && role === 'owner' ? fields + ',product_costs(purchase_cost)' : fields
        let query = client.from(table).select(columns).eq('store_id', storeId)
        if (table === 'products' || table === 'product_variants') query = query.is('archived_at', null)
        if (table === 'product_variants') query = query.is('products.archived_at', null).is('product_units.archived_at', null)
        if (table === 'sales' && role === 'cashier') query = query.eq('cashier_id', req.supabaseAuth.userId)
        if (after) query = query.gt('id', after)
        const size = Number(limit)
        const { data, error } = await query.order('id').limit(size + 1)
        if (error || !Array.isArray(data) || data.some(row => row.store_id !== storeId || !uuid.test(row.id)
          || (table === 'sales' && role === 'cashier' && row.cashier_id !== req.supabaseAuth.userId))) {
          return res.status(503).json({ message: 'Store records are unavailable.' })
        }
        const rows = data.slice(0, size)
        const payload = { rows, nextCursor: data.length > size ? rows.at(-1).id : null }
        readCache?.set(cacheKey, payload)
        res.json(payload)
      } catch (error) { next(error) }
      finally { clearSupabaseRequestContext(req) }
    })
  }
  page('products', 'catalog.read', 'products', 'id,store_id,name,description,category_id,image_path,updated_at')
  page('inventory', 'catalog.read', 'product_variants', inventoryFields)
  page('sales', 'sales.read_own', 'sales', saleFields)
  page('reports/sales', 'reports.read', 'sales', saleFields)
  return router
}
