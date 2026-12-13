import { Router } from 'express'
import { createTtlCache } from '../utils/ttlCache.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function uuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

function resolveDeviceId(req) {
  const header = req.get('x-device-id')
  if (uuid(header)) return header
  const body = req.body?.deviceId
  if (uuid(body)) return body
  const query = req.query?.deviceId
  if (uuid(query)) return query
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
 * Creates the detached authenticated Local POS Express Router.
 * Supports products listing, cash checkout, and owner catalog management.
 * Enforces tenant isolation, device binding, and role permissions.
 */
export function createLocalPosRouter({
  repositories,
  verifyIdentity,
  readCache = createTtlCache({ maxEntries: 300, defaultTtlMs: 10_000 }),
  writeQueue = createResourceWriteQueue(),
} = {}) {
  if (!repositories?.products || !repositories?.sales) {
    throw new TypeError('repositories with products and sales required.')
  }

  const router = Router()

  // Middleware: extract session and device context
  router.use('/stores/:storeId', async (req, res, next) => {
    const storeId = req.params.storeId
    if (!uuid(storeId)) {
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
  router.get('/stores/:storeId/products', async (req, res, next) => {
    try {
      const { storeId, session, deviceId } = req.localPos
      const limit = req.query.limit ? Number(req.query.limit) : 50
      const afterId = req.query.afterId || null
      // Optional free-text / barcode prefix search. Pass null when not provided so the
      // repository omits the LIKE filter and returns the full paginated catalog instead.
      const q = typeof req.query.q === 'string' ? req.query.q : null
      const cacheKey = `store:${storeId}:localPos:${session}:${deviceId}:${afterId || ''}:${limit}:${q || ''}`
      const cached = readCache?.get(cacheKey)
      if (cached) {
        return res.json(cached)
      }

      const products = await repositories.products.listProducts({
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
  router.post('/stores/:storeId/sales/cash', async (req, res, next) => {
    try {
      const { storeId, session, deviceId } = req.localPos
      const { operationId, items, tenderedCentavos } = req.body || {}

      if (!uuid(operationId) || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid cash sale payload.' } })
      }

      const runSale = () =>
        repositories.sales.completeCashSale({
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
      if (error.code === 'IDEMPOTENCY_CONFLICT' || error.code === 'STOCK_VERSION_CONFLICT' || error.code === 'STOCK_CONFLICT' || error.code === 'PRICE_CONFLICT') {
        return res.status(409).json({ error: { code: error.code } })
      }
      if (error.code === 'PRODUCT_UNAVAILABLE') {
        return res.status(404).json({ error: { code: error.code } })
      }
      return res.status(503).json({ error: { code: 'LOCAL_DATABASE_UNAVAILABLE' } })
    }
  })

  // POST /stores/:storeId/products (Owner ONLY)
  router.post('/stores/:storeId/products', async (req, res, next) => {
    if (!repositories.catalog?.createProduct) {
      return res.status(501).json({ error: { code: 'NOT_IMPLEMENTED', message: 'Catalog write operations are not configured.' } })
    }

    try {
      const { storeId, session, deviceId } = req.localPos
      const product = req.body?.product

      if (!product || !uuid(product.id) || !product.name) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid product creation payload.' } })
      }

      const runCreate = () =>
        repositories.catalog.createProduct({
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
  router.patch('/stores/:storeId/products/:productId', async (req, res, next) => {
    if (!repositories.catalog?.updateProduct) {
      return res.status(501).json({ error: { code: 'NOT_IMPLEMENTED', message: 'Catalog write operations are not configured.' } })
    }

    try {
      const { storeId, session, deviceId } = req.localPos
      const productId = req.params.productId
      if (!uuid(productId)) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid product ID.' } })
      }

      const { expectedVersion, updates } = req.body || {}
      if (typeof expectedVersion !== 'number' || !updates) {
        return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'expectedVersion and updates required.' } })
      }

      const runUpdate = () =>
        repositories.catalog.updateProduct({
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
