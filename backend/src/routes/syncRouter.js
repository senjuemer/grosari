import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { getSupabaseRequestContext, clearSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
const contracts = {
  assert_store_device: ['target_store', 'device'],
  complete_sale: ['target_store', 'device', 'operation', 'payload'],
  get_store_operation_result: ['target_store', 'device', 'operation', 'payload'],
  begin_store_sync_snapshot: ['target_store', 'device', 'request_id'],
  read_store_sync_snapshot: ['target_store', 'device', 'snapshot_id', 'section', 'page_offset', 'page_size'],
}
// Explicit dependency injection only: startup does not create hosted clients.
export function createSyncRouter({
  authStack,
  clientFactory,
  readCache = null,
  writeQueue = createResourceWriteQueue(),
}) {
  if (!authStack?.requireSupabaseAuth || typeof clientFactory !== 'function') throw new TypeError('Authenticated request dependencies required')
  const router = Router()
  router.use(rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }))
  router.post('/stores/:storeId/sync/:method', authStack.requireSupabaseAuth, (req, res, next) => {
    const fields = Object.hasOwn(contracts, req.params.method) ? contracts[req.params.method] : null
    const args = req.body
    if (!fields || !args || Array.isArray(args) || Object.keys(args).length !== fields.length || fields.some(key => !Object.hasOwn(args, key))
      || args.target_store !== req.params.storeId || !uuid(args.target_store) || !uuid(args.device)
      || ['operation', 'request_id', 'snapshot_id'].some(key => key in args && !uuid(args[key]))
      || ('payload' in args && (!args.payload || typeof args.payload !== 'object' || Array.isArray(args.payload)))
      || ('section' in args && (!['products', 'transactions', 'appliedOperationIds'].includes(args.section) || !Number.isSafeInteger(args.page_offset) || args.page_offset < 0 || !Number.isInteger(args.page_size) || args.page_size < 1 || args.page_size > 500))) {
      clearSupabaseRequestContext(req)
      return res.status(400).json({ error: { code: '22023', message: 'Invalid sync request' } })
    }
    return next()
  }, (req, res, next) => authStack.requireStorePermission(storeIdSourceFromPaths('params.storeId'), ['complete_sale', 'get_store_operation_result'].includes(req.params.method) ? 'sales.create' : 'catalog.read')(req, res, next), async (req, res, next) => {
    try {
      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      // SQL checks current membership/device again atomically, including retries.
      const device = await client.rpc('assert_store_device', { target_store: req.params.storeId, device: req.body.device })
      if (device.error || device.data?.user_id !== req.supabaseAuth.userId || device.data?.store_id !== req.params.storeId || device.data?.device_id !== req.body.device || device.data?.status !== 'active' || device.data?.role !== req.storeAuthorization.role) return res.status(403).json({ error: { code: '42501', message: 'Device access denied' } })
      const executeSyncMethod = async () => {
        if (req.params.method === 'assert_store_device') return device
        const runRpc = () =>
          writeQueue && req.params.method === 'complete_sale'
            ? writeQueue.enqueue(`store:${req.params.storeId}`, () => client.rpc(req.params.method, req.body))
            : client.rpc(req.params.method, req.body)

        if (req.params.method === 'complete_sale' && req.body.operation && writeQueue) {
          const deduped = await writeQueue
            .deduplicate(`sync:${req.params.storeId}:complete_sale:${req.body.operation}`, async () => {
              const outcome = await runRpc()
              if (outcome.error) {
                const err = new Error('SYNC_RPC_ERROR')
                err.rpcResult = outcome
                throw err
              }
              return outcome
            })
            .catch((err) => {
              if (err?.rpcResult) return { value: err.rpcResult, deduplicated: false }
              throw err
            })
          return deduped.value
        }
        return runRpc()
      }
      const result = await executeSyncMethod()
      if (result.error) {
        const conflict = ['STOCK_VERSION_CONFLICT', 'STOCK_CONFLICT', 'PRICE_CONFLICT', 'EXPIRY_OR_LOT_CONFLICT', 'UNIT_MAPPING_CONFLICT'].find(code => String(result.error.message).includes(code))
        const code = ['42501', '22023', '23505'].includes(result.error.code) ? result.error.code : 'UNKNOWN_OUTCOME'
        return res.status(conflict ? 409 : code === '42501' ? 403 : code === 'UNKNOWN_OUTCOME' ? 503 : 400).json({ error: { code, message: conflict || code } })
      }
      if (req.params.method === 'complete_sale') {
        readCache?.invalidatePrefix(`store:${req.params.storeId}:`)
      }
      res.set('Cache-Control', 'no-store').json({ data: result.data })
    } catch (error) { next(error) }
    finally { clearSupabaseRequestContext(req) }
  })
  return router
}
