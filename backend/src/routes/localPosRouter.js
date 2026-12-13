import { Router } from 'express'
import { createTtlCache } from '../utils/ttlCache.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'
import { isSupportedEntityId } from '../supabaseClient.js'
import { dbId, executePosCheckout, sanitizeProductRow } from '../supabase10TableService.js'

function resolveDeviceId(req) {
  const header = req.get('x-device-id')
  if (isSupportedEntityId(header)) return header
  const body = req.body?.deviceId
  if (isSupportedEntityId(body)) return body
  const query = req.query?.deviceId
  if (isSupportedEntityId(query)) return query
  return null
}

function resolveSession(req) {
  const authHeader = req.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }
  return req.cookies?.session || req.headers['x-session-id'] || null
}

/**
 * Creates 10-table Supabase repositories for `localPosRouter` backed strictly
 * by `users`, `products`, `inventory`, `pos`, `sales`, and `sync`.
 */
export function createSupabase10TablePosRepositories({
  clientFactory,
  verifyIdentity,
} = {}) {
  if (typeof clientFactory !== 'function') {
    throw new TypeError('clientFactory is required for Supabase 10-table POS repositories.')
  }

  async function resolveActor({ session, storeId }) {
    const identity = typeof verifyIdentity === 'function' ? await verifyIdentity(session, storeId) : null
    if (!identity?.userId || !['owner', 'cashier'].includes(identity.role)) {
      throw Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' })
    }
    const client = await clientFactory({ accessToken: session })
    const userRes = await client
      .from('users')
      .select('user_id,store_id,role,status')
      .eq('user_id', dbId(identity.userId))
      .eq('store_id', dbId(storeId))
      .maybeSingle()
    if (userRes.error || !userRes.data || userRes.data.status !== 'active') {
      throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
    }
    return { client, userId: userRes.data.user_id, role: userRes.data.role }
  }

  return {
    products: {
      async listProducts({ session, storeId, afterId = null, limit = 50, q = null }) {
        const { client, role } = await resolveActor({ session, storeId })
        const sid = dbId(storeId)
        const cols = role === 'owner'
          ? 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
          : 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
        let query = client.from('products').select(cols).eq('store_id', sid)
        if (afterId && isSupportedEntityId(afterId)) query = query.gt('product_id', dbId(afterId))
        if (q && q.trim()) {
          const term = q.trim().replace(/[,%]/g, '')
          query = query.or(`name.ilike.%${term}%,sku.ilike.%${term}%,barcode.ilike.%${term}%`)
        }
        const [prodRes, invRes] = await Promise.all([
          query.order('product_id').limit(limit),
          client.from('inventory').select('product_id,quantity,reorder_level,updated_at').eq('store_id', sid),
        ])
        if (prodRes.error || invRes.error) {
          throw Object.assign(new Error('LOCAL_DATABASE_UNAVAILABLE'), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
        }
        const invByProduct = new Map((invRes.data || []).map((row) => [String(row.product_id), row]))
        return (prodRes.data || []).map((row) => sanitizeProductRow(row, role, invByProduct.get(String(row.product_id))))
      },
    },
    sales: {
      async completeCashSale({ session, storeId, items, tenderedCentavos }) {
        const { client, userId, role } = await resolveActor({ session, storeId })
        return executePosCheckout(client, {
          storeId,
          userId,
          role,
          items,
          paymentMethod: 'cash',
          amountTendered: Number(tenderedCentavos || 0) / 100,
        })
      },
    },
    catalog: {
      async createProduct({ session, storeId, product }) {
        const { client, role } = await resolveActor({ session, storeId })
        if (role !== 'owner') throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
        const sid = dbId(storeId)
        const nowIso = new Date().toISOString()
        const prodInsert = await client
          .from('products')
          .insert({
            store_id: sid,
            category: String(product.category || 'Others').slice(0, 60),
            sku: product.sku || null,
            name: String(product.name).slice(0, 160),
            description: product.description || null,
            unit_code: product.unitCode || product.unit_code || 'pc',
            unit_label: product.unitLabel || product.unit_label || 'Piece',
            conversion_factor: Number(product.conversionFactor ?? 1),
            purchase_cost: product.costCentavos != null ? Number(product.costCentavos) / 100 : (product.purchase_cost ?? null),
            selling_price: product.priceCentavos != null ? Number(product.priceCentavos) / 100 : Number(product.selling_price || 0),
            barcode: product.barcode || null,
            is_default: product.isDefault ?? true,
            created_at: nowIso,
            updated_at: nowIso,
          })
          .select('*')
          .single()
        if (prodInsert.error || !prodInsert.data) {
          throw Object.assign(new Error('LOCAL_DATABASE_UNAVAILABLE'), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
        }
        const invInsert = await client
          .from('inventory')
          .insert({
            product_id: prodInsert.data.product_id,
            store_id: sid,
            quantity: Number(product.stockUnits ?? product.quantity ?? 0),
            reorder_level: Number(product.reorderLevel ?? 0),
            updated_at: nowIso,
          })
          .select('*')
          .single()
        return sanitizeProductRow(prodInsert.data, role, invInsert.data)
      },
      async updateProduct({ session, storeId, productId, updates }) {
        const { client, role } = await resolveActor({ session, storeId })
        if (role !== 'owner') throw Object.assign(new Error('ACCESS_DENIED'), { code: 'ACCESS_DENIED' })
        const sid = dbId(storeId)
        const pid = dbId(productId)
        const nowIso = new Date().toISOString()
        const patch = { updated_at: nowIso }
        if (updates.name !== undefined) patch.name = updates.name
        if (updates.priceCentavos !== undefined) patch.selling_price = Number(updates.priceCentavos) / 100
        if (updates.selling_price !== undefined) patch.selling_price = Number(updates.selling_price)
        if (updates.costCentavos !== undefined) patch.purchase_cost = Number(updates.costCentavos) / 100
        const prodUpdate = await client
          .from('products')
          .update(patch)
          .eq('store_id', sid)
          .eq('product_id', pid)
          .select('*')
          .maybeSingle()
        if (prodUpdate.error) throw Object.assign(new Error('LOCAL_DATABASE_UNAVAILABLE'), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
        if (!prodUpdate.data) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { code: 'PRODUCT_NOT_FOUND' })
        return sanitizeProductRow(prodUpdate.data, role)
      },
    },
  }
}

/**
 * Creates the authenticated POS Express Router.
 * Supports products listing, cash checkout, and owner catalog management.
 * Accepts both BIGINT and UUID identifiers.
 */
export function createLocalPosRouter({
  repositories,
  clientFactory,
  verifyIdentity,
  readCache = createTtlCache({ maxEntries: 300, defaultTtlMs: 10_000 }),
  writeQueue = createResourceWriteQueue(),
} = {}) {
  const activeRepositories = repositories || (clientFactory ? createSupabase10TablePosRepositories({ clientFactory, verifyIdentity }) : null)
  if (!activeRepositories?.products || !activeRepositories?.sales) {
    throw new TypeError('repositories with products and sales required.')
  }

  const router = Router()

  router.use('/stores/:storeId', async (req, res, next) => {
    const storeId = req.params.storeId
    if (!isSupportedEntityId(storeId)) {
      return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid store ID.' } })
    }

    const session = resolveSession(req)
    if (!session) {
      return res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Authentication is required.' } })
    }

    const deviceId = resolveDeviceId(req)
    if (!deviceId) {
      return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'A valid device ID is required.' } })
    }

    req.localPos = { storeId, session, deviceId }
    return next()
  })

  // GET /stores/:storeId/products (Owner & Cashier allowed)
  router.get('/stores/:storeId/products', async (req, res) => {
    try {
      const { storeId, session, deviceId } = req.localPos
      const limit = req.query.limit ? Number(req.query.limit) : 50
      const afterId = req.query.afterId || null
      const q = typeof req.query.q === 'string' ? req.query.q : null
      const cacheKey = `store:${storeId}:localPos:${session}:${deviceId}:${afterId || ''}:${limit}:${q || ''}`
      const cached = readCache?.get(cacheKey)
      if (cached) {
        return res.json(cached)
      }

      const products = await activeRepositories.products.listProducts({
        session,
        storeId,
        deviceId,
        afterId,
        limit,
        q,
      })
      const payload = { products }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') return res.status(401).json({ error: { code: error.code } })
      if (error.code === 'ACCESS_DENIED') return res.status(403).json({ error: { code: error.code } })
      if (error.code === 'INVALID_PAYLOAD') return res.status(400).json({ error: { code: error.code } })
      return res.status(503).json({ error: { code: 'LOCAL_DATABASE_UNAVAILABLE' } })
    }
  })

  // POST /stores/:storeId/sales/cash (Owner & Cashier allowed)
  router.post('/stores/:storeId/sales/cash', async (req, res) => {
    try {
      const { storeId, session, deviceId } = req.localPos
      const { operationId, items, tenderedCentavos } = req.body || {}

      if (!isSupportedEntityId(operationId) || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid cash sale payload.' } })
      }

      const runSale = () =>
        activeRepositories.sales.completeCashSale({
          session,
          storeId,
          deviceId,
          operationId,
          items,
          tenderedCentavos,
        })
      const executeQueued = () => (writeQueue ? writeQueue.enqueue(`store:${storeId}`, runSale) : runSale())
      const outcome = writeQueue
        ? await writeQueue.deduplicate(`localPos:${storeId}:cash:${operationId}`, executeQueued)
        : { value: await executeQueued(), deduplicated: false }
      const result = outcome.value

      readCache?.invalidatePrefix(`store:${storeId}:`)
      return res.status(201).json({ sale: result })
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') return res.status(401).json({ error: { code: error.code } })
      if (error.code === 'ACCESS_DENIED') return res.status(403).json({ error: { code: error.code } })
      if (error.code === 'INVALID_PAYLOAD' || error.code === 'INVALID_TENDER') {
        return res.status(400).json({ error: { code: error.code } })
      }
      if (['IDEMPOTENCY_CONFLICT', 'STOCK_VERSION_CONFLICT', 'STOCK_CONFLICT', 'PRICE_CONFLICT'].includes(error.code)) {
        return res.status(409).json({ error: { code: error.code } })
      }
      if (error.code === 'PRODUCT_UNAVAILABLE') {
        return res.status(404).json({ error: { code: error.code } })
      }
      return res.status(503).json({ error: { code: 'LOCAL_DATABASE_UNAVAILABLE' } })
    }
  })

  // POST /stores/:storeId/products (Owner ONLY)
  router.post('/stores/:storeId/products', async (req, res) => {
    if (!activeRepositories.catalog?.createProduct) {
      return res.status(501).json({ error: { code: 'NOT_IMPLEMENTED', message: 'Catalog write operations are not configured.' } })
    }

    try {
      const { storeId, session, deviceId } = req.localPos
      const product = req.body?.product

      if (!product || (product.id !== undefined && !isSupportedEntityId(product.id)) || !product.name) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid product creation payload.' } })
      }

      const runCreate = () =>
        activeRepositories.catalog.createProduct({
          session,
          storeId,
          deviceId,
          product,
        })
      const result = writeQueue ? await writeQueue.enqueue(`store:${storeId}`, runCreate) : await runCreate()

      readCache?.invalidatePrefix(`store:${storeId}:`)
      return res.status(201).json({ product: result })
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') return res.status(401).json({ error: { code: error.code } })
      if (error.code === 'ACCESS_DENIED') return res.status(403).json({ error: { code: error.code, message: 'Owner permission required for catalog write.' } })
      if (error.code === 'INVALID_PAYLOAD') return res.status(400).json({ error: { code: error.code } })
      if (error.code === 'PRODUCT_ALREADY_EXISTS') return res.status(409).json({ error: { code: error.code } })
      return res.status(503).json({ error: { code: 'LOCAL_DATABASE_UNAVAILABLE' } })
    }
  })

  // PATCH /stores/:storeId/products/:productId (Owner ONLY)
  router.patch('/stores/:storeId/products/:productId', async (req, res) => {
    if (!activeRepositories.catalog?.updateProduct) {
      return res.status(501).json({ error: { code: 'NOT_IMPLEMENTED', message: 'Catalog write operations are not configured.' } })
    }

    try {
      const { storeId, session, deviceId } = req.localPos
      const productId = req.params.productId
      if (!isSupportedEntityId(productId)) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid product ID.' } })
      }

      const { expectedVersion, updates } = req.body || {}
      if (typeof expectedVersion !== 'number' || !updates) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'expectedVersion and updates required.' } })
      }

      const runUpdate = () =>
        activeRepositories.catalog.updateProduct({
          session,
          storeId,
          deviceId,
          productId,
          expectedVersion,
          updates,
        })
      const result = writeQueue ? await writeQueue.enqueue(`store:${storeId}`, runUpdate) : await runUpdate()

      readCache?.invalidatePrefix(`store:${storeId}:`)
      return res.json({ product: result })
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') return res.status(401).json({ error: { code: error.code } })
      if (error.code === 'ACCESS_DENIED') return res.status(403).json({ error: { code: error.code, message: 'Owner permission required for catalog write.' } })
      if (error.code === 'INVALID_PAYLOAD') return res.status(400).json({ error: { code: error.code } })
      if (error.code === 'PRODUCT_NOT_FOUND') return res.status(404).json({ error: { code: error.code } })
      if (error.code === 'STOCK_VERSION_CONFLICT') return res.status(409).json({ error: { code: error.code } })
      return res.status(503).json({ error: { code: 'LOCAL_DATABASE_UNAVAILABLE' } })
    }
  })

  return router
}
