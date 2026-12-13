import { Router } from 'express'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { getSupabaseRequestContext, clearSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'

const uuid = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value)

// Mounted only by explicit test composition. The transaction and its final
// permission check run in the existing PostgreSQL function.
export function createCatalogWrites({
  authStack,
  clientFactory,
  readCache = null,
  writeQueue = createResourceWriteQueue(),
}) {
  const router = Router()
  const store = storeIdSourceFromPaths('params.storeId')
  function route(method, path, rpc, permission) {
    router[method]('/stores/:storeId/' + path, authStack.requireSupabaseAuth, authStack.requireStorePermission(store, permission), async (req, res, next) => {
      try {
        const args = { target_store: req.storeAuthorization.storeId }
        if (req.params.productId !== undefined) {
          if (!uuid(req.params.productId)) return res.status(400).json({ message: 'Invalid product ID.' })
          args.product = req.params.productId
        }
        if (rpc !== 'archive_product') {
          const payload = rpc === 'adjust_stock' ? req.body?.payload : req.body
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res.status(400).json({ message: 'Invalid payload.' })
          args.payload = payload
        }
        if (rpc === 'adjust_stock') {
          if (!uuid(req.body.device) || !uuid(req.body.operation)) return res.status(400).json({ message: 'Device and operation IDs are required.' })
          args.device = req.body.device
          args.operation = req.body.operation
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req).accessToken })
        const storeId = req.storeAuthorization.storeId
        const storeQueueKey = `store:${storeId}`
        const runRpc = () => (writeQueue ? writeQueue.enqueue(storeQueueKey, () => client.rpc(rpc, args)) : client.rpc(rpc, args))
        let rpcResult
        if (rpc === 'adjust_stock' && args.operation && writeQueue) {
          const deduped = await writeQueue
            .deduplicate(`catalog:${storeId}:adjust_stock:${args.operation}`, async () => {
              const outcome = await runRpc()
              if (outcome.error || outcome.data == null) {
                const err = new Error('CATALOG_RPC_ERROR')
                err.rpcResult = outcome
                throw err
              }
              return outcome
            })
            .catch((err) => {
              if (err?.rpcResult) return { value: err.rpcResult, deduplicated: false }
              throw err
            })
          rpcResult = deduped.value
        } else {
          rpcResult = await runRpc()
        }
        const { data, error } = rpcResult
        if (error) {
          const status = { '42501': 403, '22023': 400, '22P02': 400, '23514': 400, '23505': 409, P0001: 409 }[error.code] || 503
          return res.status(status).json({ message: 'Catalog operation could not be confirmed.' })
        }
        if (data == null) return res.status(503).json({ message: 'Catalog operation could not be confirmed.' })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        res.set('Cache-Control', 'no-store').json({ data })
      } catch (error) { next(error) }
      finally { clearSupabaseRequestContext(req) }
    })
  }
  route('post', 'products', 'create_product', 'catalog.write')
  route('patch', 'products/:productId', 'update_product', 'catalog.write')
  route('delete', 'products/:productId', 'archive_product', 'catalog.write')
  route('post', 'stock-adjustments', 'adjust_stock', 'inventory.adjust')
  return router
}
