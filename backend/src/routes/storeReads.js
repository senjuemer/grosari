import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { clearSupabaseRequestContext, getSupabaseRequestContext } from '../supabaseRequestContext.js'
import { isSupportedEntityId } from '../supabaseClient.js'
import { createTtlCache } from '../utils/ttlCache.js'
import {
  attachProductImageUrls,
  createSignedStorageUrl,
  dbId,
  GCASH_QR_BUCKET,
  resolveManilaDateBounds,
  sanitizeEloadRow,
  sanitizeGcashRow,
  sanitizeProductRow,
  sanitizeSaleRow,
  sanitizeStoreRow,
  sanitizeUserRow,
  sanitizeUtangRow,
} from '../supabase10TableService.js'

const OWNER_PRODUCT_FIELDS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const CASHIER_PRODUCT_FIELDS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const INVENTORY_FIELDS = 'inventory_id,product_id,store_id,quantity,reorder_level,updated_at'
const OWNER_SALE_FIELDS = 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,base_unit_cost_snapshot,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,gcash_reference,status,created_at,pos!inner(pos_id,store_id,user_id,product_id)'
const CASHIER_SALE_FIELDS = 'sale_id,pos_id,receipt_number,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,base_quantity,unit_price,line_total,subtotal,discount_type,discount_amount,total_amount,amount_tendered,change_amount,payment_method,gcash_reference,status,created_at,pos!inner(pos_id,store_id,user_id,product_id)'

function parsePagination(query) {
  const { limit = '50', after } = query
  const allowed = new Set(['limit', 'after', 'preset', 'startDate', 'endDate'])
  if (
    Object.keys(query).some((key) => !allowed.has(key))
    || typeof limit !== 'string'
    || !/^(?:[1-9]\d?|100)$/.test(limit)
    || (after !== undefined && (typeof after !== 'string' || !isSupportedEntityId(after)))
  ) {
    return null
  }
  return { size: Number(limit), after }
}

function rowStoreId(row) {
  if (row?.store_id != null) return String(row.store_id)
  if (row?.pos?.store_id != null) return String(row.pos.store_id)
  if (row?.sales?.pos?.store_id != null) return String(row.sales.pos.store_id)
  return null
}

function rowUserId(row) {
  if (row?.user_id != null) return String(row.user_id)
  if (row?.pos?.user_id != null) return String(row.pos.user_id)
  return null
}

function normalizeCursorValue(row, pkColumn) {
  const val = row?.[pkColumn] ?? row?.id
  return val != null ? String(val) : null
}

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

  router.get('/stores/:storeId/store', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:store`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('store')
        .select('store_id,user_id,store_name,owner_name,business_type,address,contact_number,receipt_message,gcash_account_name,gcash_qr_path,timezone,currency,created_at,updated_at')
        .eq('store_id', dbId(storeId))
        .maybeSingle()

      if (error || !data) {
        return res.status(error ? 503 : 404).json({ message: 'Store profile is unavailable.' })
      }
      const payload = { store: sanitizeStoreRow(data) }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/gcash-qr', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('store')
        .select('gcash_account_name,gcash_qr_path')
        .eq('store_id', dbId(storeId))
        .maybeSingle()

      if (error || !data) {
        return res.status(error ? 503 : 404).json({ message: 'GCash QR settings unavailable.' })
      }
      const qrPath = data.gcash_qr_path || null
      const qrUrl = qrPath
        ? await createSignedStorageUrl(client, { bucket: GCASH_QR_BUCKET, path: qrPath }).catch(() => null)
        : null
      return res.json({
        accountName: data.gcash_account_name || '',
        qrPath,
        qrUrl,
      })
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/staff', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'staff.manage'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:staff`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('users')
        .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at')
        .eq('store_id', dbId(storeId))
        .order('user_id')

      if (error || !Array.isArray(data) || data.some((row) => String(row.store_id) !== String(storeId))) {
        return res.status(503).json({ message: 'Store staff records are unavailable.' })
      }
      const payload = { rows: data.map(sanitizeUserRow) }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/products', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query)
      if (!pagination) return res.status(400).json({ message: 'Invalid page limit or cursor.' })

      const { role, storeId } = req.storeAuthorization
      const { size, after } = pagination
      const cacheKey = `store:${storeId}:read:products:${role}:${size}:${after || ''}`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const columns = role === 'owner' ? OWNER_PRODUCT_FIELDS : CASHIER_PRODUCT_FIELDS
      let query = client.from('products').select(columns).eq('store_id', dbId(storeId))
      if (after) query = query.gt('product_id', dbId(after))
      const { data, error } = await query.order('product_id').limit(size + 1)

      if (error || !Array.isArray(data) || data.some((row) => rowStoreId(row) !== String(storeId))) {
        return res.status(503).json({ message: 'Store records are unavailable.' })
      }

      const baseRows = data.slice(0, size).map((row) => sanitizeProductRow(row, role))
      const rows = await attachProductImageUrls(client, baseRows)
      const last = rows.at(-1)
      const payload = { rows, nextCursor: data.length > size && last ? normalizeCursorValue(last, 'product_id') : null }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/inventory', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query)
      if (!pagination) return res.status(400).json({ message: 'Invalid page limit or cursor.' })

      const { role, storeId } = req.storeAuthorization
      const { size, after } = pagination
      const cacheKey = `store:${storeId}:read:inventory:${role}:${size}:${after || ''}`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const productColumns = role === 'owner' ? OWNER_PRODUCT_FIELDS : CASHIER_PRODUCT_FIELDS
      let productQuery = client.from('products').select(productColumns).eq('store_id', dbId(storeId))
      if (after) productQuery = productQuery.gt('product_id', dbId(after))

      const [productsRes, inventoryRes] = await Promise.all([
        productQuery.order('product_id').limit(size + 1),
        client.from('inventory').select(INVENTORY_FIELDS).eq('store_id', dbId(storeId)),
      ])

      if (
        productsRes.error
        || inventoryRes.error
        || !Array.isArray(productsRes.data)
        || !Array.isArray(inventoryRes.data)
        || productsRes.data.some((row) => rowStoreId(row) !== String(storeId))
        || inventoryRes.data.some((row) => rowStoreId(row) !== String(storeId))
      ) {
        return res.status(503).json({ message: 'Store records are unavailable.' })
      }

      const invByProductId = new Map(inventoryRes.data.map((inv) => [String(inv.product_id), inv]))
      const sliced = productsRes.data.slice(0, size)
      const baseRows = sliced.map((row) => sanitizeProductRow(row, role, invByProductId.get(String(row.product_id))))
      const rows = await attachProductImageUrls(client, baseRows)
      const last = rows.at(-1)
      const payload = {
        rows,
        nextCursor: productsRes.data.length > size && last ? normalizeCursorValue(last, 'product_id') : null,
      }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  function registerSalesRoute(route, permission, { completedOnly = false } = {}) {
    router.get('/stores/:storeId/' + route, authStack.requireSupabaseAuth, authStack.requireStorePermission(store, permission), async (req, res, next) => {
      try {
        const pagination = parsePagination(req.query)
        if (!pagination) return res.status(400).json({ message: 'Invalid page limit or cursor.' })

        const { role, storeId } = req.storeAuthorization
        const { size, after } = pagination
        const dateBounds = resolveManilaDateBounds({
          preset: typeof req.query.preset === 'string' ? req.query.preset : '',
          startDate: typeof req.query.startDate === 'string' ? req.query.startDate : '',
          endDate: typeof req.query.endDate === 'string' ? req.query.endDate : '',
        })
        const cacheKey = `store:${storeId}:read:${route}:${req.supabaseAuth.userId}:${role}:${size}:${after || ''}:${dateBounds?.startKey || ''}:${dateBounds?.endKey || ''}`
        const cached = readCache?.get(cacheKey)
        if (cached) return res.json(cached)

        const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
        const columns = role === 'owner' ? OWNER_SALE_FIELDS : CASHIER_SALE_FIELDS
        let query = client.from('sales').select(columns).eq('pos.store_id', dbId(storeId))
        if (completedOnly) query = query.eq('status', 'completed')
        if (role === 'cashier' && route === 'sales') query = query.eq('pos.user_id', dbId(req.supabaseAuth.userId))
        if (dateBounds) {
          query = query.gte('created_at', dateBounds.startIso).lte('created_at', dateBounds.endIso)
        }
        if (after) query = query.gt('sale_id', dbId(after))
        const { data, error } = await query.order('sale_id').limit(size + 1)

        if (
          error
          || !Array.isArray(data)
          || data.some((row) => rowStoreId(row) !== String(storeId) || (route === 'sales' && role === 'cashier' && rowUserId(row) !== String(req.supabaseAuth.userId)))
        ) {
          return res.status(503).json({ message: 'Store records are unavailable.' })
        }

        const rows = data.slice(0, size).map((row) => sanitizeSaleRow(row, role))
        const last = rows.at(-1)
        const payload = {
          rows,
          nextCursor: data.length > size && last ? normalizeCursorValue(last, 'sale_id') : null,
        }
        readCache?.set(cacheKey, payload)
        return res.json(payload)
      } catch (error) {
        return next(error)
      } finally {
        clearSupabaseRequestContext(req)
      }
    })
  }

  registerSalesRoute('sales', 'sales.read_own', { completedOnly: false })
  registerSalesRoute('reports/sales', 'reports.read', { completedOnly: true })

  router.get('/stores/:storeId/reports/kpis', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'reports.read'), async (req, res, next) => {
    try {
      const { role, storeId } = req.storeAuthorization
      const bounds = resolveManilaDateBounds({
        preset: typeof req.query.preset === 'string' ? req.query.preset : 'last30',
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : '',
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : '',
      })
      const cacheKey = `store:${storeId}:read:kpis:${role}:${bounds?.startKey || ''}:${bounds?.endKey || ''}`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const saleColumns = role === 'owner' ? OWNER_SALE_FIELDS : CASHIER_SALE_FIELDS
      let salesQuery = client
        .from('sales')
        .select(saleColumns)
        .eq('pos.store_id', dbId(storeId))
        .eq('status', 'completed')
      if (bounds) {
        salesQuery = salesQuery.gte('created_at', bounds.startIso).lte('created_at', bounds.endIso)
      }

      const productCols = role === 'owner' ? OWNER_PRODUCT_FIELDS : CASHIER_PRODUCT_FIELDS
      const [salesRes, productsRes, inventoryRes] = await Promise.all([
        salesQuery,
        client.from('products').select(productCols).eq('store_id', dbId(storeId)),
        client.from('inventory').select(INVENTORY_FIELDS).eq('store_id', dbId(storeId)),
      ])

      if (salesRes.error || productsRes.error || inventoryRes.error) {
        return res.status(503).json({ message: 'Report KPIs are unavailable.' })
      }

      const completedSales = (salesRes.data || []).filter((s) => s.status === 'completed')
      const receiptTotals = new Map()
      let totalCost = 0
      let costCovered = true
      for (const row of completedSales) {
        if (!receiptTotals.has(row.receipt_number)) {
          receiptTotals.set(row.receipt_number, Number(row.total_amount || 0))
        }
        if (role === 'owner' && row.base_unit_cost_snapshot != null) {
          totalCost += Number(row.base_unit_cost_snapshot) * Number(row.base_quantity || 0)
        } else {
          costCovered = false
        }
      }
      const totalSales = [...receiptTotals.values()].reduce((sum, amt) => sum + amt, 0)
      const transactionCount = receiptTotals.size
      const avgSale = transactionCount > 0 ? Math.round((totalSales / transactionCount) * 100) / 100 : 0

      const invRows = inventoryRes.data || []
      const outOfStockCount = invRows.filter((i) => Number(i.quantity || 0) <= 0).length
      const lowStockCount = invRows.filter((i) => {
        const qty = Number(i.quantity || 0)
        const lvl = Number(i.reorder_level || 0)
        return qty <= 0 || (lvl > 0 && qty <= lvl)
      }).length

      const payload = {
        timezone: 'Asia/Manila',
        range: bounds,
        kpis: {
          totalSales,
          transactionCount,
          avgSale,
          totalProducts: (productsRes.data || []).length,
          lowStockCount,
          outOfStockCount,
          ...(role === 'owner' && costCovered && completedSales.length > 0
            ? { grossProfit: Math.round((totalSales - totalCost) * 100) / 100 }
            : {}),
        },
        sales: completedSales.map((row) => sanitizeSaleRow(row, role)),
      }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/utang', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'credit.collect'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:utang`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('utang')
        .select('utang_id,sale_id,customer_name,contact_number,address,credit_limit,principal_amount,paid_amount,payment_amount,payment_method,reference_number,paid_at,status,due_date,notes,created_at,updated_at,sales!inner(sale_id,receipt_number,pos!inner(store_id))')
        .eq('sales.pos.store_id', dbId(storeId))
        .order('utang_id', { ascending: false })

      if (error || !Array.isArray(data)) {
        return res.status(503).json({ message: 'Utang records are unavailable.' })
      }
      const payload = { rows: data.map(sanitizeUtangRow) }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/gcash', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'sales.read_own'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:gcash`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('gcash')
        .select('gcash_id,option,customer_name,mobile_number,principal_amount,service_fee,reference_number,occurred_at,created_at')
        .order('gcash_id', { ascending: false })

      if (error || !Array.isArray(data)) {
        return res.status(503).json({ message: 'GCash records are unavailable.' })
      }
      const payload = { rows: data.map(sanitizeGcashRow) }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/eload', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'sales.read_own'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:eload`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('eload')
        .select('eload_id,network,mobile_number,promo_name,load_amount,cost,service_fee,reference_number,created_at')
        .order('eload_id', { ascending: false })

      if (error || !Array.isArray(data)) {
        return res.status(503).json({ message: 'E-Load records are unavailable.' })
      }
      const payload = { rows: data.map(sanitizeEloadRow) }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/bootstrap', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const { role, storeId } = req.storeAuthorization
      const uid = req.supabaseAuth.userId
      const cacheKey = `store:${storeId}:read:bootstrap:${uid}:${role}`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const sid = dbId(storeId)
      const productCols = role === 'owner' ? OWNER_PRODUCT_FIELDS : CASHIER_PRODUCT_FIELDS
      const saleCols = role === 'owner' ? OWNER_SALE_FIELDS : CASHIER_SALE_FIELDS
      const userCols = role === 'owner'
        ? 'user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question,created_at,updated_at'
        : 'user_id,store_id,username,first_name,last_name,profile_picture,role,status'

      let salesQuery = client.from('sales').select(saleCols).eq('pos.store_id', sid)
      if (role === 'cashier') {
        salesQuery = salesQuery.eq('pos.user_id', dbId(uid))
      }

      const [
        storeRes,
        usersRes,
        productsRes,
        inventoryRes,
        posRes,
        salesRes,
        utangRes,
        gcashRes,
        eloadRes,
        syncRes,
      ] = await Promise.all([
        client
          .from('store')
          .select('store_id,user_id,store_name,owner_name,business_type,address,contact_number,receipt_message,gcash_account_name,gcash_qr_path,timezone,currency,created_at,updated_at')
          .eq('store_id', sid)
          .maybeSingle(),
        client
          .from('users')
          .select(userCols)
          .eq('store_id', sid)
          .order('user_id'),
        client
          .from('products')
          .select(productCols)
          .eq('store_id', sid)
          .order('product_id'),
        client
          .from('inventory')
          .select(INVENTORY_FIELDS)
          .eq('store_id', sid),
        client
          .from('pos')
          .select('pos_id,store_id,user_id,product_id')
          .eq('store_id', sid),
        salesQuery.order('sale_id'),
        client
          .from('utang')
          .select('utang_id,sale_id,customer_name,contact_number,address,credit_limit,principal_amount,paid_amount,payment_amount,payment_method,reference_number,paid_at,status,due_date,notes,created_at,updated_at,sales!inner(sale_id,receipt_number,subtotal,discount_amount,total_amount,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,unit_price,line_total,status,created_at,pos!inner(store_id,user_id,product_id))')
          .eq('sales.pos.store_id', sid)
          .order('utang_id', { ascending: false }),
        client
          .from('gcash')
          .select('gcash_id,option,customer_name,mobile_number,principal_amount,service_fee,reference_number,occurred_at,created_at')
          .order('gcash_id', { ascending: false }),
        client
          .from('eload')
          .select('eload_id,network,mobile_number,promo_name,load_amount,cost,service_fee,reference_number,created_at')
          .order('eload_id', { ascending: false }),
        client
          .from('sync')
          .select('sync_id,store_id,pos_id,entity_type,status,created_at,synced_at')
          .eq('store_id', sid)
          .order('sync_id', { ascending: false })
          .limit(100),
      ])

      if (
        storeRes?.error
        || !storeRes?.data
        || productsRes?.error
        || inventoryRes?.error
        || salesRes?.error
      ) {
        return res.status(503).json({ message: 'Store bootstrap data is temporarily unavailable.' })
      }

      const rawProducts = Array.isArray(productsRes.data) ? productsRes.data : []
      const rawInventory = Array.isArray(inventoryRes.data) ? inventoryRes.data : []
      const rawSales = Array.isArray(salesRes.data) ? salesRes.data : []
      if (
        rawProducts.some((row) => rowStoreId(row) !== String(storeId))
        || rawInventory.some((row) => rowStoreId(row) !== String(storeId))
        || rawSales.some((row) => rowStoreId(row) !== String(storeId) || (role === 'cashier' && rowUserId(row) !== String(uid)))
      ) {
        return res.status(503).json({ message: 'Store bootstrap records failed store isolation verification.' })
      }

      const invByProductId = new Map(rawInventory.map((inv) => [String(inv.product_id), inv]))
      const gcashQrUrl = storeRes.data.gcash_qr_path
        ? await createSignedStorageUrl(client, { bucket: GCASH_QR_BUCKET, path: storeRes.data.gcash_qr_path }).catch(() => null)
        : null

      const payload = {
        storeId: String(storeId),
        timezone: storeRes.data.timezone || 'Asia/Manila',
        syncedAt: new Date().toISOString(),
        store: sanitizeStoreRow(storeRes.data),
        gcashQrUrl,
        users: (!usersRes?.error && Array.isArray(usersRes.data))
          ? usersRes.data.filter((row) => String(row.store_id) === String(storeId)).map(sanitizeUserRow)
          : [],
        products: await attachProductImageUrls(
          client,
          rawProducts.map((row) => sanitizeProductRow(row, role, invByProductId.get(String(row.product_id)))),
        ),
        inventory: rawInventory,
        pos: (!posRes?.error && Array.isArray(posRes.data))
          ? posRes.data.filter((row) => String(row.store_id) === String(storeId))
          : [],
        sales: rawSales.map((row) => sanitizeSaleRow(row, role)),
        utang: (!utangRes?.error && Array.isArray(utangRes.data)) ? utangRes.data.map(sanitizeUtangRow) : [],
        gcash: (!gcashRes?.error && Array.isArray(gcashRes.data)) ? gcashRes.data.map(sanitizeGcashRow) : [],
        eload: (!eloadRes?.error && Array.isArray(eloadRes.data)) ? eloadRes.data.map(sanitizeEloadRow) : [],
        sync: (!syncRes?.error && Array.isArray(syncRes.data)) ? syncRes.data : [],
      }

      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  router.get('/stores/:storeId/sync', authStack.requireSupabaseAuth, authStack.requireStorePermission(store, 'catalog.read'), async (req, res, next) => {
    try {
      const { storeId } = req.storeAuthorization
      const cacheKey = `store:${storeId}:read:sync`
      const cached = readCache?.get(cacheKey)
      if (cached) return res.json(cached)

      const client = await clientFactory({ accessToken: getSupabaseRequestContext(req)?.accessToken })
      const { data, error } = await client
        .from('sync')
        .select('sync_id,store_id,pos_id,entity_type,status,created_at,synced_at')
        .eq('store_id', dbId(storeId))
        .order('sync_id', { ascending: false })
        .limit(100)

      if (error || !Array.isArray(data)) {
        return res.status(503).json({ message: 'Sync history is unavailable.' })
      }
      const payload = { rows: data }
      readCache?.set(cacheKey, payload)
      return res.json(payload)
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(req)
    }
  })

  return router
}
