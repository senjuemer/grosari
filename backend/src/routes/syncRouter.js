import { createHmac, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { getSupabaseRequestContext, clearSupabaseRequestContext } from '../supabaseRequestContext.js'
import { createResourceWriteQueue } from '../utils/storeWriteQueue.js'
import { isSupportedEntityId } from '../supabaseClient.js'
import { validatePhMobileInput } from '../utils/phMobile.js'
import {
  attachProductImageUrls,
  dbId,
  executePosCheckout,
  sanitizeEloadRow,
  sanitizeGcashRow,
  sanitizeProductRow,
  sanitizeSaleRow,
  sanitizeUtangRow,
} from '../supabase10TableService.js'
import {
  executeMysqlPosCheckout,
  flushPendingMysqlSyncToSupabase,
  recordMysqlEload,
  recordMysqlGcash,
  recordMysqlUtangPayment,
} from '../mysql10TableService.js'

const contracts = {
  assert_store_device: ['target_store', 'device'],
  complete_sale: ['target_store', 'device', 'operation', 'payload'],
  get_store_operation_result: ['target_store', 'device', 'operation', 'payload'],
  begin_store_sync_snapshot: ['target_store', 'device', 'request_id'],
  read_store_sync_snapshot: ['target_store', 'device', 'snapshot_id', 'section', 'page_offset', 'page_size'],
}

export function createSyncRouter({
  authStack,
  clientFactory,
  mysqlPool = null,
  supabaseSyncClientFactory = null,
  readCache = null,
  writeQueue = createResourceWriteQueue(),
  dualDbSync = null,
}) {
  if (!authStack?.requireSupabaseAuth || typeof clientFactory !== 'function') {
    throw new TypeError('Authenticated request dependencies required')
  }
  const router = Router()
  const store = storeIdSourceFromPaths('params.storeId')
  const completedOperations = new Map()
  const syncClientsByStore = new Map()
  const syncScheduleByStore = new Map()
  const MIN_SCHEDULE_MINUTES = 10
  const MAX_SCHEDULE_MINUTES = 1440
  const DEFAULT_SCHEDULE_MINUTES = 10
  router.use(rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }))

  function parseScheduleEntityType(raw) {
    const match = /^sync_schedule:(0|1):(\d+)$/.exec(String(raw || '').trim())
    if (!match) return null
    const minutes = Number(match[2])
    if (!Number.isInteger(minutes) || minutes < MIN_SCHEDULE_MINUTES || minutes > MAX_SCHEDULE_MINUTES) return null
    return {
      enabled: match[1] === '1',
      intervalMinutes: minutes,
    }
  }

  router.get(
    '/stores/:storeId/sync/schedule',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'catalog.read'),
    async (req, res) => {
      try {
        const storeId = String(req.storeAuthorization.storeId)
        if (syncScheduleByStore.has(storeId)) {
          return res.set('Cache-Control', 'no-store').json(syncScheduleByStore.get(storeId))
        }
        const activeClient = await Promise.resolve(
          clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken }),
        ).catch(() => null)
        if (activeClient?.from) {
          const syncQuery = activeClient
            .from('sync')
            .select('entity_type,created_at,synced_at')
            .eq('store_id', dbId(storeId))
            .order('sync_id', { ascending: false })
            .limit(20)
          const { data } = await Promise.resolve(syncQuery).catch(() => ({ data: [] }))
          if (Array.isArray(data)) {
            for (const row of data) {
              const parsed = parseScheduleEntityType(row?.entity_type)
              if (parsed) {
                const payload = { ...parsed, updatedAt: row.synced_at || row.created_at || null }
                syncScheduleByStore.set(storeId, payload)
                return res.set('Cache-Control', 'no-store').json(payload)
              }
            }
          }
        }
        return res.set('Cache-Control', 'no-store').json({
          enabled: true,
          intervalMinutes: DEFAULT_SCHEDULE_MINUTES,
          updatedAt: null,
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.patch(
    '/stores/:storeId/sync/schedule',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res) => {
      try {
        const storeId = String(req.storeAuthorization.storeId)
        const rawMinutes = Number(req.body?.intervalMinutes)
        const enabled = req.body?.enabled !== false
        if (!Number.isInteger(rawMinutes) || rawMinutes < MIN_SCHEDULE_MINUTES || rawMinutes > MAX_SCHEDULE_MINUTES) {
          return res.status(400).json({
            error: 'INVALID_SYNC_INTERVAL',
            message: 'Sync interval must be an integer between 10 minutes and 24 hours (1,440 minutes).',
          })
        }
        const nowIso = new Date().toISOString()
        const saved = {
          enabled,
          intervalMinutes: rawMinutes,
          updatedAt: nowIso,
        }
        syncScheduleByStore.set(storeId, saved)

        const activeClient = await Promise.resolve(
          clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken }),
        ).catch(() => null)
        if (activeClient?.from) {
          await Promise.resolve(activeClient.from('sync').insert({
            store_id: dbId(storeId),
            pos_id: null,
            entity_type: `sync_schedule:${enabled ? '1' : '0'}:${rawMinutes}`,
            status: 'synced',
            created_at: nowIso,
            synced_at: nowIso,
          })).catch(() => {})
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        return res.set('Cache-Control', 'no-store').json(saved)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  function getStoreSyncClients(storeId) {
    const key = String(storeId)
    if (!syncClientsByStore.has(key)) syncClientsByStore.set(key, [])
    return syncClientsByStore.get(key)
  }

  function buildBridgeConfig() {
    const dbHost = String(process.env.DB_HOST || '127.0.0.1').trim()
    const dbPort = Number(process.env.DB_PORT || 3306)
    const dbName = String(process.env.DB_NAME || 'grosari_local').trim()
    return {
      host: dbHost,
      port: Number.isFinite(dbPort) ? dbPort : 3306,
      database: dbName,
      viteApiBaseUrl: `http://localhost:${process.env.PORT || 4000}`,
      syncIntervalMs: 20_000,
    }
  }

  router.get(
    '/stores/:storeId/sync/clients',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const clients = getStoreSyncClients(storeId)
        const status = dualDbSync ? await dualDbSync.getStatus().catch(() => null) : null
        return res.set('Cache-Control', 'no-store').json({
          clients,
          config: buildBridgeConfig(),
          dualDbStatus: status,
        })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.post(
    '/stores/:storeId/sync/clients',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const label = String(req.body?.label || req.body?.client_label || 'Local MySQL Mirror').trim().slice(0, 120) || 'Local MySQL Mirror'
        const ttlDays = Math.min(365, Math.max(1, Number(req.body?.ttlDays ?? req.body?.ttl_days ?? 90) || 90))
        const clientId = randomUUID()
        const now = new Date()
        const expiresAt = new Date(now.getTime() + ttlDays * 86_400_000)
        const secret = process.env.OTP_TOKEN_SECRET || process.env.JWT_SECRET || 'grosari-local-mysql-sync-bridge'
        const payloadB64 = Buffer.from(JSON.stringify({
          cid: clientId,
          sid: String(storeId),
          label,
          exp: Math.floor(expiresAt.getTime() / 1000),
        }), 'utf8').toString('base64url')
        const sig = createHmac('sha256', secret).update(payloadB64).digest('base64url')
        const token = `grosari_sync_${payloadB64}.${sig}`

        const record = {
          id: clientId,
          store_id: dbId(storeId),
          label,
          created_at: now.toISOString(),
          expires_at: expiresAt.toISOString(),
          last_seen_at: now.toISOString(),
          last_checkpoint_seq: 0,
          revoked_at: null,
        }
        const list = getStoreSyncClients(storeId)
        list.unshift(record)
        if (list.length > 25) list.length = 25

        const activeClient = await Promise.resolve(
          clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken }),
        ).catch(() => null)
        if (activeClient?.from) {
          await Promise.resolve(activeClient.from('sync').insert({
            store_id: dbId(storeId),
            pos_id: null,
            entity_type: 'sync_client',
            status: 'synced',
            created_at: now.toISOString(),
            synced_at: now.toISOString(),
          })).catch(() => {})
        }

        return res.status(201).set('Cache-Control', 'no-store').json({
          id: clientId,
          client: record,
          token,
          config: buildBridgeConfig(),
        })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.delete(
    '/stores/:storeId/sync/clients/:clientId',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'settings.manage'),
    async (req, res) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const targetId = String(req.params.clientId || '')
        const list = getStoreSyncClients(storeId)
        const target = list.find((c) => String(c.id) === targetId)
        if (!target) {
          return res.status(404).json({ message: 'Sync client not found.' })
        }
        target.revoked_at = new Date().toISOString()
        return res.set('Cache-Control', 'no-store').json({ revoked: true, id: targetId, client: target })
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/sync/flush -> pushes MySQL pending `sync` rows to Supabase
  router.post(
    '/stores/:storeId/sync/flush',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const activeClient = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const pool = mysqlPool || activeClient?.pool || null
        const supabaseClient = supabaseSyncClientFactory
          ? await supabaseSyncClientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
          : (activeClient?.isMysql10Table ? null : activeClient)

        const runFlush = () => flushPendingMysqlSyncToSupabase({
          pool,
          supabaseClient,
          storeId,
          limit: req.body?.limit,
          retryFailed: Boolean(req.body?.retry_failed ?? req.body?.retryFailed),
        })

        const summary = writeQueue
          ? await writeQueue.enqueue(`store:${storeId}:sync-flush`, runFlush)
          : await runFlush()

        if (summary.synced > 0) {
          readCache?.invalidatePrefix(`store:${storeId}:`)
        }
        return res.json({ data: summary })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  router.post(
    '/stores/:storeId/sync/:method',
    authStack.requireSupabaseAuth,
    (req, res, next) => {
      const fields = Object.hasOwn(contracts, req.params.method) ? contracts[req.params.method] : null
      const args = req.body
      if (
        !fields
        || !args
        || Array.isArray(args)
        || Object.keys(args).length !== fields.length
        || fields.some((key) => !Object.hasOwn(args, key))
        || String(args.target_store) !== String(req.params.storeId)
        || !isSupportedEntityId(args.target_store)
        || !isSupportedEntityId(args.device)
        || ['operation', 'request_id', 'snapshot_id'].some((key) => key in args && !isSupportedEntityId(args[key]))
        || ('payload' in args && (!args.payload || typeof args.payload !== 'object' || Array.isArray(args.payload)))
        || (
          'section' in args
          && (
            !['products', 'transactions', 'appliedOperationIds'].includes(args.section)
            || !Number.isSafeInteger(args.page_offset)
            || args.page_offset < 0
            || !Number.isInteger(args.page_size)
            || args.page_size < 1
            || args.page_size > 500
          )
        )
      ) {
        clearSupabaseRequestContext(req)
        return res.status(400).json({ error: { code: '22023', message: 'Invalid sync request' } })
      }
      return next()
    },
    (req, res, next) =>
      authStack.requireStorePermission(
        store,
        ['complete_sale', 'get_store_operation_result'].includes(req.params.method) ? 'sales.create' : 'catalog.read',
      )(req, res, next),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const role = req.storeAuthorization.role
        const userId = req.supabaseAuth.userId
        const sid = dbId(storeId)
        const uid = dbId(userId)
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })

        const [userCheck, storeCheck] = await Promise.all([
          client.from('users').select('user_id,store_id,role,status').eq('user_id', uid).eq('store_id', sid).maybeSingle(),
          client.from('store').select('store_id').eq('store_id', sid).maybeSingle(),
        ])

        if (
          userCheck.error
          || storeCheck.error
          || !userCheck.data
          || !storeCheck.data
          || userCheck.data.status !== 'active'
          || userCheck.data.role !== role
        ) {
          return res.status(403).json({ error: { code: '42501', message: 'Device access denied' } })
        }

        const method = req.params.method
        if (method === 'assert_store_device') {
          return res.set('Cache-Control', 'no-store').json({
            data: {
              user_id: userCheck.data.user_id,
              store_id: userCheck.data.store_id,
              device_id: req.body.device,
              role: userCheck.data.role,
              status: userCheck.data.status,
            },
          })
        }

        if (method === 'complete_sale') {
          const opCacheKey = `${storeId}:${req.body.operation}`
          const runSale = async () => {
            const cachedOutcome = completedOperations.get(opCacheKey)
            if (cachedOutcome) return { data: cachedOutcome.result }
            const payload = req.body.payload || {}
            const checkoutArgs = {
              storeId,
              userId,
              role,
              items: payload.items || [],
              paymentMethod: payload.payment_method || payload.paymentMethod || 'cash',
              discountType: payload.discount_type || payload.discountType || 'fixed',
              discountAmount: payload.discount ?? payload.discount_amount ?? 0,
              amountTendered: payload.tendered ?? payload.amount_tendered,
              receiptNumber: payload.receipt_number || payload.receiptNumber || null,
              utangCustomer: payload.utang || null,
              allowNegativeStockOnSync: true,
              now: payload.occurred_at || payload.sold_at || payload.created_at || new Date(),
            }
            const outcome = client?.isMysql10Table
              ? await executeMysqlPosCheckout(client.pool, {
                ...checkoutArgs,
                syncStatus: client.defaultSyncStatus || 'pending',
              })
              : await executePosCheckout(client, checkoutArgs)
            if (completedOperations.size >= 1000) {
              const firstKey = completedOperations.keys().next().value
              if (firstKey !== undefined) completedOperations.delete(firstKey)
            }
            completedOperations.set(opCacheKey, {
              status: 'applied',
              applied_at: new Date().toISOString(),
              result: {
                status: outcome.status,
                sale_id: outcome.sale_id,
                receipt_number: outcome.receipt_number,
                total: outcome.total,
              },
            })
            return { data: outcome }
          }

          const executeQueued = () => (writeQueue ? writeQueue.enqueue(`store:${storeId}`, runSale) : runSale())
          const deduped = writeQueue && req.body.operation
            ? await writeQueue.deduplicate(`sync:${storeId}:complete_sale:${req.body.operation}`, executeQueued)
            : { value: await executeQueued(), deduplicated: false }

          readCache?.invalidatePrefix(`store:${storeId}:`)
          await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'sale' }).catch(() => {})
          return res.set('Cache-Control', 'no-store').json({ data: deduped.value.data })
        }

        if (method === 'get_store_operation_result') {
          const opCacheKey = `${storeId}:${req.body.operation}`
          const cachedOp = completedOperations.get(opCacheKey)
          if (cachedOp) {
            return res.set('Cache-Control', 'no-store').json({ data: cachedOp })
          }
          const receipt = req.body.payload?.receipt_number || req.body.payload?.receiptNumber || null
          if (receipt) {
            const existing = await client
              .from('sales')
              .select('sale_id,receipt_number,total_amount,created_at,pos!inner(store_id)')
              .eq('pos.store_id', sid)
              .eq('receipt_number', receipt)
              .limit(1)
              .maybeSingle()
            if (!existing.error && existing.data) {
              return res.set('Cache-Control', 'no-store').json({
                data: {
                  status: 'applied',
                  applied_at: existing.data.created_at,
                  result: {
                    status: 'applied',
                    sale_id: existing.data.sale_id,
                    receipt_number: existing.data.receipt_number,
                    total: Number(existing.data.total_amount || 0).toFixed(2),
                  },
                },
              })
            }
          }
          return res.set('Cache-Control', 'no-store').json({ data: { status: 'not_found' } })
        }

        if (method === 'begin_store_sync_snapshot') {
          const nowIso = new Date().toISOString()
          const syncRes = await client
            .from('sync')
            .insert({
              store_id: sid,
              pos_id: null,
              entity_type: 'snapshot',
              status: 'synced',
              created_at: nowIso,
              synced_at: nowIso,
            })
            .select('sync_id')
            .single()
          if (syncRes.error || !syncRes.data) {
            return res.status(503).json({ error: { code: 'UNKNOWN_OUTCOME', message: 'Snapshot failed' } })
          }
          return res.set('Cache-Control', 'no-store').json({ data: String(syncRes.data.sync_id) })
        }

        if (method === 'read_store_sync_snapshot') {
          const { snapshot_id: snapshotId, section, page_offset: offset, page_size: pageSize } = req.body
          let rows = []
          if (section === 'products') {
            const productCols = role === 'owner'
              ? 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
              : 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
            const [prodRes, invRes] = await Promise.all([
              client.from('products').select(productCols).eq('store_id', sid).order('product_id').range(offset, offset + pageSize - 1),
              client.from('inventory').select('product_id,quantity,reorder_level,updated_at').eq('store_id', sid),
            ])
            if (prodRes.error || invRes.error) {
              return res.status(503).json({ error: { code: 'UNKNOWN_OUTCOME', message: 'Snapshot read failed' } })
            }
            const invMap = new Map((invRes.data || []).map((i) => [String(i.product_id), i]))
            rows = await attachProductImageUrls(
              client,
              (prodRes.data || []).map((p) => sanitizeProductRow(p, role, invMap.get(String(p.product_id)))),
            )
          } else if (section === 'transactions') {
            const saleCols = role === 'owner'
              ? 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,base_unit_cost_snapshot,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,status,created_at,pos!inner(store_id,user_id)'
              : 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,status,created_at,pos!inner(store_id,user_id)'
            let q = client.from('sales').select(saleCols).eq('pos.store_id', sid)
            if (role === 'cashier') q = q.eq('pos.user_id', uid)
            const salesRes = await q.order('sale_id').range(offset, offset + pageSize - 1)
            if (salesRes.error) {
              return res.status(503).json({ error: { code: 'UNKNOWN_OUTCOME', message: 'Snapshot read failed' } })
            }
            rows = (salesRes.data || []).map((row) => sanitizeSaleRow(row, role))
          } else if (section === 'appliedOperationIds') {
            const syncRes = await client
              .from('sync')
              .select('sync_id')
              .eq('store_id', sid)
              .eq('status', 'synced')
              .order('sync_id')
              .range(offset, offset + pageSize - 1)
            if (syncRes.error) {
              return res.status(503).json({ error: { code: 'UNKNOWN_OUTCOME', message: 'Snapshot read failed' } })
            }
            rows = (syncRes.data || []).map((s) => String(s.sync_id))
          }
          return res.set('Cache-Control', 'no-store').json({
            data: {
              snapshotId,
              storeId,
              section,
              offset,
              rows,
              nextOffset: rows.length === pageSize ? offset + pageSize : null,
            },
          })
        }

        return res.status(400).json({ error: { code: '22023', message: 'Unsupported sync method' } })
      } catch (error) {
        if (['STOCK_VERSION_CONFLICT', 'STOCK_CONFLICT', 'PRICE_CONFLICT'].includes(error?.code)) {
          return res.status(409).json({ error: { code: error.code, message: error.code } })
        }
        if (['PRODUCT_NOT_MATCHED', 'PRODUCT_UNAVAILABLE'].includes(error?.code)) {
          return res.status(400).json({ error: { code: 'PRODUCT_NOT_MATCHED', message: error.message } })
        }
        if (['INVALID_PAYLOAD', 'INVALID_TENDER'].includes(error?.code)) {
          return res.status(400).json({ error: { code: '22023', message: error.message } })
        }
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/sales -> idempotent REST sale creation/replay across 10 tables
  router.post(
    '/stores/:storeId/sales',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const role = req.storeAuthorization.role
        const userId = req.supabaseAuth.userId
        const body = req.body || {}
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const opKey = body.operation_id || body.operationId || body.client_tx_id || body.receipt_number || body.receiptNumber || null
        const opCacheKey = opKey ? `${storeId}:sale:${opKey}` : null

        const runSale = async () => {
          if (opCacheKey && completedOperations.has(opCacheKey)) {
            return { data: { ...completedOperations.get(opCacheKey).result, deduplicated: true } }
          }
          const checkoutArgs = {
            storeId,
            userId,
            role,
            items: body.items || [],
            paymentMethod: body.payment_method || body.paymentMethod || 'cash',
            discountType: body.discount_type || body.discountType || 'fixed',
            discountAmount: body.discount ?? body.discount_amount ?? 0,
            amountTendered: body.tendered ?? body.amount_tendered ?? body.cash_received,
            receiptNumber: body.receipt_number || body.receiptNumber || null,
            utangCustomer: body.utang || null,
            now: body.sold_at || body.occurred_at || body.created_at || new Date(),
          }
          const outcome = client?.isMysql10Table
            ? await executeMysqlPosCheckout(client.pool, {
                ...checkoutArgs,
                syncStatus: client.defaultSyncStatus || 'pending',
              })
            : await executePosCheckout(client, checkoutArgs)
          if (opCacheKey) {
            if (completedOperations.size >= 1000) {
              const firstKey = completedOperations.keys().next().value
              if (firstKey !== undefined) completedOperations.delete(firstKey)
            }
            completedOperations.set(opCacheKey, { status: 'applied', applied_at: new Date().toISOString(), result: outcome })
          }
          return { data: outcome }
        }

        const deduped = writeQueue && opKey
          ? await writeQueue.deduplicate(`sync:${storeId}:sale:${opKey}`, () => writeQueue.enqueue(`store:${storeId}`, runSale))
          : { value: writeQueue ? await writeQueue.enqueue(`store:${storeId}`, runSale) : await runSale() }

        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'sale' }).catch(() => {})
        return res.status(deduped.value?.data?.deduplicated ? 200 : 201).set('Cache-Control', 'no-store').json({ data: deduped.value.data })
      } catch (error) {
        if (['STOCK_VERSION_CONFLICT', 'STOCK_CONFLICT', 'PRICE_CONFLICT'].includes(error?.code)) {
          return res.status(409).json({ error: { code: error.code, message: error.message } })
        }
        if (['PRODUCT_NOT_MATCHED', 'PRODUCT_UNAVAILABLE'].includes(error?.code)) {
          return res.status(400).json({ error: { code: 'PRODUCT_NOT_MATCHED', message: error.message } })
        }
        if (['INVALID_PAYLOAD', 'INVALID_TENDER'].includes(error?.code)) {
          return res.status(400).json({ error: { code: '22023', message: error.message } })
        }
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/gcash -> inserts into `gcash` and `sync` (idempotent on sync replay)
  router.post(
    '/stores/:storeId/gcash',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const body = req.body || {}
        const rawOption = String(body.option || body.kind || '').trim().toLowerCase().replace('-', '_')
        if (!['cash_in', 'cash_out'].includes(rawOption)) {
          return res.status(400).json({ message: 'GCash option must be cash_in or cash_out.' })
        }
        const customerName = String(body.customer_name || body.customerName || body.name || '').trim().slice(0, 120)
        const ref = String(body.reference_number || body.reference || '').trim().slice(0, 64)
        const principal = Number(body.principal_amount ?? body.principal ?? 0)
        const serviceFee = Number(body.service_fee ?? body.serviceFee ?? 0)
        if (!customerName || !ref || !Number.isFinite(principal) || principal <= 0 || !Number.isFinite(serviceFee) || serviceFee < 0) {
          return res.status(400).json({ message: 'Invalid GCash payload.' })
        }
        const rawMobile = body.mobile_number ?? body.mobileNumber ?? body.phone ?? ''
        const mobileCheck = validatePhMobileInput(rawMobile, { required: false })
        if (!mobileCheck.valid) {
          return res.status(400).json({ error: 'INVALID_MOBILE_NUMBER', message: mobileCheck.error })
        }
        const dbMobile = mobileCheck.value
        const nowIso = new Date().toISOString()
        const occurredAt = body.occurred_at || body.transactionAt || nowIso
        const replayOpId = body.operation_id || body.operationId || body.client_tx_id || null
        const isIdempotentReplay = Boolean(replayOpId || body.idempotent === true)

        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        if (isIdempotentReplay && replayOpId && completedOperations.has(`${storeId}:gcash:${replayOpId}`)) {
          return res.status(200).json({ data: completedOperations.get(`${storeId}:gcash:${replayOpId}`).result, deduplicated: true })
        }
        if (client?.isMysql10Table) {
          const runMysql = () => recordMysqlGcash(client.pool, {
            storeId,
            option: rawOption,
            customerName,
            mobileNumber: body.mobile_number ?? body.mobileNumber ?? null,
            principalAmount: principal,
            serviceFee,
            referenceNumber: ref,
            occurredAt,
            syncStatus: client.defaultSyncStatus || 'pending',
          })
          try {
            const saved = writeQueue
              ? await writeQueue.enqueue(`store:${storeId}`, runMysql)
              : await runMysql()
            readCache?.invalidatePrefix(`store:${storeId}:`)
            return res.status(201).json({ data: saved })
          } catch (mysqlErr) {
            if (mysqlErr?.code === 'ER_DUP_ENTRY' || mysqlErr?.code === '23505') {
              if (isIdempotentReplay) {
                return res.status(200).json({ data: { reference_number: ref, option: rawOption, customer_name: customerName, principal_amount: principal, service_fee: serviceFee }, deduplicated: true })
              }
              return res.status(409).json({ message: 'Duplicate GCash reference number.' })
            }
            return res.status(503).json({ message: 'Could not save GCash transaction.' })
          }
        }

        if (isIdempotentReplay) {
          const existing = await client
            .from('gcash')
            .select('*')
            .eq('reference_number', ref)
            .limit(1)
            .maybeSingle()
          if (!existing?.error && existing?.data) {
            return res.status(200).json({ data: sanitizeGcashRow(existing.data), deduplicated: true })
          }
        }

        const runInsert = () => client
          .from('gcash')
          .insert({
            option: rawOption,
            customer_name: customerName,
            mobile_number: dbMobile,
            principal_amount: principal,
            service_fee: serviceFee,
            reference_number: ref,
            occurred_at: occurredAt,
            created_at: nowIso,
          })
          .select('*')
          .single()

        const { data, error } = writeQueue
          ? await writeQueue.enqueue(`store:${storeId}`, runInsert)
          : await runInsert()

        if (error || !data) {
          if (error?.code === '23505') {
            if (isIdempotentReplay) {
              const dupRow = await client.from('gcash').select('*').eq('reference_number', ref).limit(1).maybeSingle()
              if (!dupRow?.error && dupRow?.data) {
                return res.status(200).json({ data: sanitizeGcashRow(dupRow.data), deduplicated: true })
              }
            }
            return res.status(409).json({ message: 'Duplicate GCash reference number.' })
          }
          return res.status(503).json({ message: 'Could not save GCash transaction.' })
        }
        await client.from('sync').insert({
          store_id: dbId(storeId),
          pos_id: null,
          entity_type: 'gcash',
          status: 'synced',
          created_at: nowIso,
          synced_at: nowIso,
        })
        const cleanData = sanitizeGcashRow(data)
        if (replayOpId) {
          completedOperations.set(`${storeId}:gcash:${replayOpId}`, { status: 'applied', result: cleanData })
        }
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'gcash' }).catch(() => {})
        return res.status(201).json({ data: cleanData })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/eload -> inserts into `eload` and `sync` (idempotent on sync replay)
  router.post(
    '/stores/:storeId/eload',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const body = req.body || {}
        const rawEloadMobile = body.mobile_number ?? body.mobileNumber
        const mobileCheck = validatePhMobileInput(rawEloadMobile, { required: true })
        const loadAmount = Number(body.load_amount ?? body.amount ?? 0)
        const cost = Number(body.cost ?? loadAmount)
        const serviceFee = Number(body.service_fee ?? body.serviceFee ?? 0)
        if (!mobileCheck.valid) {
          return res.status(400).json({ error: 'INVALID_MOBILE_NUMBER', message: mobileCheck.error })
        }
        const dbMobile = mobileCheck.value
        if (!Number.isFinite(loadAmount) || loadAmount <= 0) {
          return res.status(400).json({ message: 'Valid load_amount is required.' })
        }
        const nowIso = new Date().toISOString()
        const replayOpId = body.operation_id || body.operationId || body.client_tx_id || null
        if (replayOpId && completedOperations.has(`${storeId}:eload:${replayOpId}`)) {
          return res.status(200).json({ data: completedOperations.get(`${storeId}:eload:${replayOpId}`).result, deduplicated: true })
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        if (client?.isMysql10Table) {
          const runMysql = () => recordMysqlEload(client.pool, {
            storeId,
            network: String(body.network || 'Globe').trim().slice(0, 24) || 'Globe',
            mobileNumber: body.mobile_number ?? body.mobileNumber,
            promoName: body.promo_name ? String(body.promo_name).trim().slice(0, 80) : null,
            loadAmount,
            cost: Number.isFinite(cost) && cost >= 0 ? cost : 0,
            serviceFee: Number.isFinite(serviceFee) && serviceFee >= 0 ? serviceFee : 0,
            referenceNumber: String(body.reference_number ?? body.reference ?? '').trim().slice(0, 64),
            syncStatus: client.defaultSyncStatus || 'pending',
          })
          const saved = writeQueue
            ? await writeQueue.enqueue(`store:${storeId}`, runMysql)
            : await runMysql()
          if (replayOpId) completedOperations.set(`${storeId}:eload:${replayOpId}`, { status: 'applied', result: saved })
          readCache?.invalidatePrefix(`store:${storeId}:`)
          return res.status(201).json({ data: saved })
        }

        const runInsert = () => client
          .from('eload')
          .insert({
            network: String(body.network || 'Globe').trim().slice(0, 24) || 'Globe',
            mobile_number: dbMobile,
            promo_name: body.promo_name ? String(body.promo_name).trim().slice(0, 80) : null,
            load_amount: loadAmount,
            cost: Number.isFinite(cost) && cost >= 0 ? cost : 0,
            service_fee: Number.isFinite(serviceFee) && serviceFee >= 0 ? serviceFee : 0,
            reference_number: String(body.reference_number ?? body.reference ?? '').trim().slice(0, 64),
            created_at: nowIso,
          })
          .select('*')
          .single()

        const { data, error } = writeQueue
          ? await writeQueue.enqueue(`store:${storeId}`, runInsert)
          : await runInsert()

        if (error || !data) {
          return res.status(503).json({ message: 'Could not save E-Load transaction.' })
        }
        await client.from('sync').insert({
          store_id: dbId(storeId),
          pos_id: null,
          entity_type: 'eload',
          status: 'synced',
          created_at: nowIso,
          synced_at: nowIso,
        })
        const cleanData = sanitizeEloadRow(data)
        if (replayOpId) completedOperations.set(`${storeId}:eload:${replayOpId}`, { status: 'applied', result: cleanData })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'eload' }).catch(() => {})
        return res.status(201).json({ data: cleanData })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/utang -> idempotent utang record creation/replay
  router.post(
    '/stores/:storeId/utang',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'sales.create'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const body = req.body || {}
        const opKey = body.operation_id || body.operationId || body.client_tx_id || null
        if (opKey && completedOperations.has(`${storeId}:utang:${opKey}`)) {
          return res.status(200).json({ data: completedOperations.get(`${storeId}:utang:${opKey}`).result, deduplicated: true })
        }
        const saleId = body.sale_id ?? body.saleId ?? null
        const customerName = String(body.customer_name || body.customerName || 'Customer').trim().slice(0, 120)
        const principalAmount = Number(body.principal_amount ?? body.amount ?? 0)
        const paidAmount = Number(body.paid_amount ?? 0)
        if (!customerName || !Number.isFinite(principalAmount) || principalAmount < 0 || !isSupportedEntityId(saleId)) {
          return res.status(400).json({ message: 'Valid sale_id, customer_name, and principal_amount are required.' })
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const existing = await client.from('utang').select('*').eq('sale_id', dbId(saleId)).limit(1).maybeSingle()
        if (!existing?.error && existing?.data) {
          return res.status(200).json({ data: sanitizeUtangRow(existing.data), deduplicated: true })
        }
        const contactCheck = validatePhMobileInput(body.contact_number ?? body.contactNumber, { required: false })
        if (!contactCheck.valid) {
          return res.status(400).json({ error: 'INVALID_CONTACT_NUMBER', message: contactCheck.error })
        }
        const nowIso = new Date().toISOString()
        const { data, error } = await client
          .from('utang')
          .insert({
            sale_id: dbId(saleId),
            customer_name: customerName,
            contact_number: contactCheck.value,
            address: String(body.address || '').trim().slice(0, 300),
            credit_limit: body.credit_limit != null ? Number(body.credit_limit) : null,
            principal_amount: principalAmount,
            paid_amount: Math.max(0, paidAmount),
            payment_amount: Math.max(0, paidAmount),
            payment_method: paidAmount > 0 ? (body.payment_method || 'cash') : null,
            reference_number: body.reference_number || null,
            paid_at: paidAmount > 0 ? nowIso : null,
            status: principalAmount <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid',
            due_date: body.due_date || null,
            notes: body.notes ? String(body.notes).slice(0, 300) : null,
            created_at: nowIso,
            updated_at: nowIso,
          })
          .select('*')
          .single()
        if (error || !data) {
          return res.status(503).json({ message: 'Could not save utang record.' })
        }
        await client.from('sync').insert({
          store_id: dbId(storeId),
          pos_id: null,
          entity_type: 'utang',
          status: 'synced',
          created_at: nowIso,
          synced_at: nowIso,
        }).catch(() => {})
        const cleanData = sanitizeUtangRow(data)
        if (opKey) completedOperations.set(`${storeId}:utang:${opKey}`, { status: 'applied', result: cleanData })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'utang' }).catch(() => {})
        return res.status(201).json({ data: cleanData })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  // POST /stores/:storeId/utang/:utangId/pay -> updates `utang` and records `sync`
  router.post(
    '/stores/:storeId/utang/:utangId/pay',
    authStack.requireSupabaseAuth,
    authStack.requireStorePermission(store, 'credit.collect'),
    async (req, res, next) => {
      try {
        const storeId = req.storeAuthorization.storeId
        const { utangId } = req.params
        if (!isSupportedEntityId(utangId)) {
          return res.status(400).json({ message: 'Invalid utang ID.' })
        }
        const paymentAmount = Number(req.body?.payment_amount ?? req.body?.amount ?? 0)
        const paymentMethod = String(req.body?.payment_method ?? req.body?.method ?? 'cash').toLowerCase()
        if (!Number.isFinite(paymentAmount) || paymentAmount <= 0 || !['cash', 'gcash'].includes(paymentMethod)) {
          return res.status(400).json({ message: 'Valid payment amount and method are required.' })
        }
        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        if (client?.isMysql10Table) {
          const runMysql = () => recordMysqlUtangPayment(client.pool, {
            storeId,
            utangId,
            paymentAmount,
            paymentMethod,
            referenceNumber: req.body?.reference_number ?? req.body?.reference ?? null,
            syncStatus: client.defaultSyncStatus || 'pending',
          })
          try {
            const saved = writeQueue
              ? await writeQueue.enqueue(`store:${storeId}`, runMysql)
              : await runMysql()
            readCache?.invalidatePrefix(`store:${storeId}:`)
            return res.json({ data: saved })
          } catch (mysqlErr) {
            if (mysqlErr?.statusCode === 404 || mysqlErr?.statusCode === 400) {
              return res.status(mysqlErr.statusCode).json({ message: mysqlErr.message })
            }
            return res.status(503).json({ message: 'Could not record utang payment.' })
          }
        }

        const uid = dbId(utangId)

        const existing = await client
          .from('utang')
          .select('utang_id,sale_id,principal_amount,paid_amount,status,sales!inner(pos!inner(store_id))')
          .eq('utang_id', uid)
          .eq('sales.pos.store_id', dbId(storeId))
          .maybeSingle()

        if (existing.error || !existing.data) {
          return res.status(existing.error ? 503 : 404).json({ message: 'Utang record not found.' })
        }
        const principal = Number(existing.data.principal_amount || 0)
        const prevPaid = Number(existing.data.paid_amount || 0)
        const remaining = Math.max(0, principal - prevPaid)
        if (paymentAmount > remaining + 0.001) {
          return res.status(400).json({ message: 'Payment amount exceeds outstanding balance.' })
        }
        const nextPaid = Math.round((prevPaid + paymentAmount) * 100) / 100
        const nextStatus = nextPaid >= principal - 0.001 ? 'paid' : 'partial'
        const nowIso = new Date().toISOString()

        const runUpdate = () => client
          .from('utang')
          .update({
            paid_amount: nextPaid,
            payment_amount: paymentAmount,
            payment_method: paymentMethod,
            reference_number: paymentMethod === 'gcash' ? (req.body?.reference_number ?? req.body?.reference ?? null) : null,
            paid_at: nowIso,
            status: nextStatus,
            updated_at: nowIso,
          })
          .eq('utang_id', uid)
          .select('*')
          .single()

        const { data, error } = writeQueue
          ? await writeQueue.enqueue(`store:${storeId}`, runUpdate)
          : await runUpdate()

        if (error || !data) {
          return res.status(503).json({ message: 'Could not record utang payment.' })
        }
        await client.from('sync').insert({
          store_id: dbId(storeId),
          pos_id: null,
          entity_type: 'utang',
          status: 'synced',
          created_at: nowIso,
          synced_at: nowIso,
        })
        readCache?.invalidatePrefix(`store:${storeId}:`)
        await dualDbSync?.mirrorStoreActivity({ storeId, entityType: 'utang' }).catch(() => {})
        return res.json({ data: sanitizeUtangRow(data) })
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    },
  )

  return router
}
