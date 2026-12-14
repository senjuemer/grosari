import { buildApiUrl } from './apiBaseUrl'
import { createExpressSyncClient, shouldUseExpressSyncClient } from './expressSyncClient'
import { getApiSessionToken } from './mobilePinAuth'
import { isLocalOnlyMode, supabase } from './supabase'
import { normalizeProductUnit } from '../utils/units'

function normalizeSessionError(message) {
  if (/valid Supabase access token|Auth session missing|JWT expired/i.test(String(message || ''))) {
    return 'Your session has expired. Please sign out and sign in again.'
  }
  return message
}

async function resolveInventoryClient(client, user) {
  if (shouldUseExpressSyncClient(client, supabase)) {
    return createExpressSyncClient({ user })
  }
  if (client === supabase && !isLocalOnlyMode()) {
    if (getApiSessionToken()) {
      return createExpressSyncClient({ user })
    }
    try {
      const { data } = await supabase.auth.getSession()
      if (data?.session?.access_token) return supabase
    } catch {
      /* ignore */
    }
    throw new Error('Your session has expired. Please sign out and sign in again.')
  }
  return client
}

const OWNER_PRODUCT_COLUMNS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const CASHIER_PRODUCT_COLUMNS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const INVENTORY_COLUMNS = 'inventory_id,product_id,store_id,quantity,reorder_level,updated_at'

function toDbId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : value.trim()
  }
  return value
}

function assertStoreRows(rows, storeId, table) {
  const target = String(storeId)
  if (rows.some((row) => String(row.store_id) !== target)) {
    throw new Error(`Supabase returned ${table} records outside the active store.`)
  }
  return rows
}

async function loadTable(client, table, columns, storeId) {
  const { data, error } = await client.from(table).select(columns).eq('store_id', toDbId(storeId))
  if (error) {
    throw new Error(`Could not load inventory ${table}: ${error.message}`)
  }
  if (!Array.isArray(data)) {
    throw new Error(`Supabase returned an invalid result for inventory ${table}.`)
  }
  return assertStoreRows(data, storeId, table)
}

function requiredNumber(value, field, { minimum = -Infinity, exclusive = false } = {}) {
  if (value === null || value === undefined || value === '') {
    throw new Error(`Invalid ${field} value in the Supabase inventory catalog.`)
  }
  const number = Number(value)
  if (!Number.isFinite(number) || (exclusive ? number <= minimum : number < minimum)) {
    throw new Error(`Invalid ${field} value in the Supabase inventory catalog.`)
  }
  return number
}

function toCentavos(value, field) {
  return Math.round(requiredNumber(value, field, { minimum: 0 }) * 100)
}

export function mapSupabaseInventory({
  storeId,
  products = [],
  inventory = [],
  canReadCost = false,
}) {
  const inventoryByProductId = new Map(inventory.map((row) => [String(row.product_id), row]))
  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))]

  const mappedProducts = products.map((product) => {
    const idStr = String(product.product_id)
    const inv = inventoryByProductId.get(idStr)
    const rawUnitCode = product.unit_code || 'pc'
    const unitLabel = product.unit_label || rawUnitCode
    const canonicalUnit = normalizeProductUnit(unitLabel, normalizeProductUnit(rawUnitCode, 'piece'))
    const factor = requiredNumber(product.conversion_factor ?? 1, 'unit conversion', { minimum: 0, exclusive: true })
    const sellingCentavos = toCentavos(product.selling_price ?? 0, 'selling price')
    const costCentavos = canReadCost && product.purchase_cost != null
      ? toCentavos(product.purchase_cost, 'purchase cost')
      : null

    const resolvedImageUrl = product.imageUrl
      || product.image_url
      || (typeof product.image_path === 'string' && /^(?:https?:\/\/|data:image\/)/i.test(product.image_path) ? product.image_path : null)
      || null

    return {
      id: idStr,
      variantId: idStr,
      serverVariantId: idStr,
      productId: product.product_id,
      catalogProductId: product.product_id,
      storeId: String(storeId),
      sku: product.sku || '',
      barcode: product.barcode || '',
      name: product.name,
      description: product.description || '',
      category: product.category || 'Others',
      costCentavos,
      stockBase: inv ? requiredNumber(inv.quantity, 'stock quantity', { minimum: 0 }) : 0,
      stockVersion: inv ? requiredNumber(inv.reorder_level ?? 0, 'reorder level', { minimum: 0 }) : 0,
      baseUnit: unitLabel,
      unit: canonicalUnit,
      unitCode: rawUnitCode,
      supplier: product.supplier || '',
      reorderLevel: inv ? requiredNumber(inv.reorder_level ?? 0, 'reorder level', { minimum: 0 }) : 0,
      expirationDate: product.expiration_date || null,
      image: resolvedImageUrl,
      imageUrl: resolvedImageUrl,
      image_url: resolvedImageUrl,
      imagePath: product.image_path || null,
      emoji: '📦',
      units: [
        {
          id: idStr,
          serverUnitId: idStr,
          serverVariantId: idStr,
          label: unitLabel,
          factor,
          priceCentavos: sellingCentavos,
          allowFraction: ['kg', 'liter', 'g', 'ml'].includes(canonicalUnit),
          unitId: idStr,
          unitCode: rawUnitCode,
        },
      ],
      updatedAt: product.updated_at,
    }
  })

  return {
    products: mappedProducts,
    categories,
    canReadCost,
  }
}

export async function loadSupabaseInventory({ user, client = supabase } = {}) {
  if (!user?.storeId || !['owner', 'cashier'].includes(user.storeRole)) {
    throw new Error('An active Owner or Cashier store membership is required to load inventory.')
  }

  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const storeId = user.storeId
  const canReadCost = user.storeRole === 'owner'
  const productColumns = canReadCost ? OWNER_PRODUCT_COLUMNS : CASHIER_PRODUCT_COLUMNS

  const [products, inventory] = await Promise.all([
    loadTable(activeClient, 'products', productColumns, storeId),
    loadTable(activeClient, 'inventory', INVENTORY_COLUMNS, storeId),
  ])

  return mapSupabaseInventory({
    storeId,
    products,
    inventory,
    canReadCost,
  })
}

function assertOwner(user) {
  if (!user?.storeId || user.storeRole !== 'owner') {
    throw new Error('An active Owner membership is required for this inventory operation.')
  }
}

export async function createSupabaseProduct({ user, product, client = supabase }) {
  assertOwner(user)
  const activeClient = await resolveInventoryClient(client, user)
  const sid = toDbId(user.storeId)
  const nowIso = new Date().toISOString()

  const { data: createdProduct, error: productError } = await activeClient
    .from('products')
    .insert({
      store_id: sid,
      category: String(product.category || product.category_name || 'Others').trim().slice(0, 60) || 'Others',
      sku: product.sku || null,
      name: String(product.name || '').trim().slice(0, 160),
      description: product.description ?? null,
      unit_code: product.unit_code || product.unitCode || 'pc',
      unit_label: product.unit_label || product.unitLabel || 'Piece',
      conversion_factor: Number(product.conversion_factor ?? product.conversionFactor ?? 1) || 1,
      purchase_cost: product.purchase_cost ?? null,
      selling_price: Number(product.selling_price ?? 0),
      barcode: product.barcode || null,
      is_default: product.is_default !== undefined ? Boolean(product.is_default) : true,
      image_path: product.image_path ?? null,
      supplier: product.supplier || null,
      expiration_date: product.expiration_date ?? null,
      ...(activeClient.isExpressSyncClient
        ? {
            quantity: Number(product.initial_quantity ?? product.quantity ?? 0),
            reorder_level: Number(product.reorder_level ?? 0),
            ...(product.operation_id || product.operationId ? { operation_id: product.operation_id || product.operationId } : {}),
          }
        : {}),
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select('*')
    .single()

  if (productError || !createdProduct) {
    throw new Error(`Inventory create_product failed: ${normalizeSessionError(productError?.message || 'Insert failed')}`)
  }

  if (activeClient.isExpressSyncClient) {
    return {
      ...createdProduct,
      inventory_id: createdProduct.inventory_id ?? null,
      quantity: createdProduct.quantity ?? Number(product.initial_quantity ?? product.quantity ?? 0),
      reorder_level: createdProduct.reorder_level ?? Number(product.reorder_level ?? 0),
    }
  }

  const { data: createdInv, error: invError } = await activeClient
    .from('inventory')
    .insert({
      product_id: createdProduct.product_id,
      store_id: sid,
      quantity: Number(product.initial_quantity ?? product.quantity ?? 0),
      reorder_level: Number(product.reorder_level ?? 0),
      updated_at: nowIso,
    })
    .select('*')
    .single()

  if (invError) {
    throw new Error(`Inventory create_product failed: ${invError.message}`)
  }

  await activeClient.from('sync').insert({
    store_id: sid,
    pos_id: null,
    entity_type: 'product',
    status: 'synced',
    created_at: nowIso,
    synced_at: nowIso,
  }).catch(() => {})

  return {
    ...createdProduct,
    inventory_id: createdInv?.inventory_id ?? null,
    quantity: createdInv?.quantity ?? 0,
    reorder_level: createdInv?.reorder_level ?? 0,
  }
}

export async function updateSupabaseProduct({ user, productId, product, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required to update inventory.')
  const activeClient = await resolveInventoryClient(client, user)
  const sid = toDbId(user.storeId)
  const pid = toDbId(productId)
  const nowIso = new Date().toISOString()

  const patch = { updated_at: nowIso }
  if (product.name !== undefined) patch.name = product.name
  if (product.description !== undefined) patch.description = product.description
  if (product.category !== undefined || product.category_name !== undefined) {
    patch.category = product.category ?? product.category_name
  }
  if (product.sku !== undefined) patch.sku = product.sku
  if (product.barcode !== undefined) patch.barcode = product.barcode
  if (product.unit_code !== undefined) patch.unit_code = product.unit_code
  if (product.unit_label !== undefined) patch.unit_label = product.unit_label
  if (product.conversion_factor !== undefined) patch.conversion_factor = product.conversion_factor
  if (product.purchase_cost !== undefined) patch.purchase_cost = product.purchase_cost
  if (product.selling_price !== undefined) patch.selling_price = product.selling_price
  if (product.image_path !== undefined) patch.image_path = product.image_path
  if (product.supplier !== undefined) patch.supplier = product.supplier
  if (product.expiration_date !== undefined) patch.expiration_date = product.expiration_date
  if (activeClient.isExpressSyncClient) {
    if (product.reorder_level !== undefined) patch.reorder_level = Number(product.reorder_level)
    if (product.quantity !== undefined) patch.quantity = Number(product.quantity)
  }

  const { data, error } = await activeClient
    .from('products')
    .update(patch)
    .eq('store_id', sid)
    .eq('product_id', pid)
    .select('*')
    .single()

  if (error) throw new Error(`Inventory update_product failed: ${error.message}`)

  if (!activeClient.isExpressSyncClient && (product.reorder_level !== undefined || product.quantity !== undefined)) {
    const invPatch = { updated_at: nowIso }
    if (product.reorder_level !== undefined) invPatch.reorder_level = Number(product.reorder_level)
    if (product.quantity !== undefined) invPatch.quantity = Number(product.quantity)
    await activeClient.from('inventory').update(invPatch).eq('store_id', sid).eq('product_id', pid)
  }

  return data
}

export async function archiveSupabaseProduct({ user, productId, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required to archive inventory.')
  const activeClient = await resolveInventoryClient(client, user)
  const sid = toDbId(user.storeId)
  const pid = toDbId(productId)

  if (!activeClient.isExpressSyncClient) {
    const { error: invErr } = await activeClient.from('inventory').delete().eq('store_id', sid).eq('product_id', pid)
    if (invErr) throw new Error(`Inventory archive_product failed: ${invErr.message}`)
  }

  const { error: prodErr } = await activeClient.from('products').delete().eq('store_id', sid).eq('product_id', pid)
  if (prodErr) throw new Error(`Inventory archive_product failed: ${prodErr.message}`)

  return { deleted: true, product_id: pid }
}

export async function adjustSupabaseStock({
  user,
  productId,
  variantId,
  quantityDelta,
  operationId = null,
  deviceId = null,
  client = supabase,
  fetchImpl = globalThis.fetch,
}) {
  assertOwner(user)
  const targetId = productId ?? variantId
  if (!targetId) {
    throw new Error('A product ID is required for stock adjustments.')
  }
  if (!Number.isFinite(quantityDelta) || quantityDelta === 0) {
    throw new Error('Stock adjustment quantity must be a non-zero number.')
  }

  const activeClient = client === supabase && !isLocalOnlyMode() && !shouldUseExpressSyncClient(client, supabase)
    ? await resolveInventoryClient(client, user)
    : shouldUseExpressSyncClient(client, supabase)
      ? createExpressSyncClient({ user, fetchImpl })
      : client
  const sid = toDbId(user.storeId)
  const pid = toDbId(targetId)

  if (activeClient.isExpressSyncClient) {
    const fallbackUuid = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : '11111111-1111-4111-8111-111111111111'
    const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(user.storeId)}/stock-adjustments`), {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({
        device: deviceId || fallbackUuid,
        operation: operationId || fallbackUuid,
        payload: {
          product_id: pid,
          quantity_delta: Number(quantityDelta),
        },
      }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(`Inventory adjust_stock failed: ${normalizeSessionError(payload?.message || payload?.error?.message || response.status)}`)
    }
    return payload?.data || payload
  }

  const { data: current, error: readErr } = await activeClient
    .from('inventory')
    .select('inventory_id,quantity,reorder_level')
    .eq('store_id', sid)
    .eq('product_id', pid)
    .maybeSingle()

  if (readErr) throw new Error(`Inventory adjust_stock failed: ${readErr.message}`)
  const nextQuantity = Math.round(((Number(current?.quantity || 0)) + Number(quantityDelta)) * 1000) / 1000
  if (nextQuantity < 0) throw new Error('Inventory adjust_stock failed: STOCK_CONFLICT')

  const nowIso = new Date().toISOString()
  const { data, error } = current
    ? await activeClient
      .from('inventory')
      .update({ quantity: nextQuantity, updated_at: nowIso })
      .eq('inventory_id', current.inventory_id)
      .eq('store_id', sid)
      .select('*')
      .single()
    : await activeClient
      .from('inventory')
      .insert({ product_id: pid, store_id: sid, quantity: nextQuantity, reorder_level: 0, updated_at: nowIso })
      .select('*')
      .single()

  if (error) throw new Error(`Inventory adjust_stock failed: ${error.message}`)

  await activeClient.from('sync').insert({
    store_id: sid,
    pos_id: null,
    entity_type: 'inventory',
    status: 'synced',
    created_at: nowIso,
    synced_at: nowIso,
  }).catch(() => {})

  return data
}

export async function setSupabaseProductExtraFields({ user, productId, supplier = null, expirationDate = null, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required.')
  return updateSupabaseProduct({
    user,
    productId,
    product: { supplier, expiration_date: expirationDate || null },
    client,
  })
}

export async function loadSupabaseStockMovements({
  user,
  limit = 100,
  client = supabase,
}) {
  assertOwner(user)
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('Stock history limit must be between 1 and 500.')
  }
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const { data, error } = await activeClient
    .from('sync')
    .select('sync_id,store_id,pos_id,entity_type,status,created_at,synced_at')
    .eq('store_id', toDbId(user.storeId))
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`Could not load stock movement history: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('Supabase returned invalid stock movement history.')
  return assertStoreRows(data, user.storeId, 'sync')
}
