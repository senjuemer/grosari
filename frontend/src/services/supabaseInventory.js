import { supabase } from './supabase'

const tables = {
  categories: ['product_categories', 'id,name,store_id,archived_at'],
  products: ['products', 'id,store_id,category_id,name,description,image_path,updated_at,archived_at'],
  variants: ['product_variants', 'id,store_id,product_id,base_unit_id,sku,name,reorder_level,archived_at'],
  units: ['units_of_measure', 'id,store_id,code,name,fractional'],
  productUnits: ['product_units', 'id,store_id,variant_id,unit_id,factor,selling_price,archived_at'],
  barcodes: ['product_barcodes', 'store_id,product_unit_id,barcode'],
  costs: ['product_costs', 'store_id,variant_id,purchase_cost'],
  balances: ['inventory_balances', 'store_id,variant_id,quantity,version'],
}

function assertStoreRows(rows, storeId, table) {
  if (rows.some((row) => row.store_id !== storeId)) {
    throw new Error(`Supabase returned ${table} records outside the active store.`)
  }
  return rows
}

async function loadTable(client, table, columns, storeId, { activeOnly = false } = {}) {
  let query = client.from(table).select(columns).eq('store_id', storeId)
  if (activeOnly) query = query.is('archived_at', null)

  const { data, error } = await query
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
  categories,
  products,
  variants,
  units,
  productUnits,
  barcodes,
  costs,
  balances,
  canReadCost,
}) {
  const activeCategories = categories.filter((category) => !category.archived_at)
  const categoryById = new Map(categories.map((category) => [category.id, category]))
  const productById = new Map(products.filter((product) => !product.archived_at).map((product) => [product.id, product]))
  const unitById = new Map(units.map((unit) => [unit.id, unit]))
  const unitsByVariant = new Map()
  const barcodeByProductUnit = new Map()
  const costByVariant = new Map(costs.map((cost) => [cost.variant_id, cost]))
  const balanceByVariant = new Map(balances.map((balance) => [balance.variant_id, balance]))

  for (const productUnit of productUnits.filter((item) => !item.archived_at)) {
    const list = unitsByVariant.get(productUnit.variant_id) || []
    list.push(productUnit)
    unitsByVariant.set(productUnit.variant_id, list)
  }
  for (const barcode of barcodes) {
    if (!barcodeByProductUnit.has(barcode.product_unit_id)) {
      barcodeByProductUnit.set(barcode.product_unit_id, barcode.barcode)
    }
  }

  const inventoryProducts = variants
    .filter((variant) => !variant.archived_at)
    .map((variant) => {
      const product = productById.get(variant.product_id)
      if (!product) {
        throw new Error('An active Supabase inventory variant has no active product.')
      }
      if (product.category_id && !categoryById.has(product.category_id)) {
        throw new Error(`Product "${product.name}" references a missing category.`)
      }

      const variantUnits = (unitsByVariant.get(variant.id) || [])
        .map((productUnit) => {
          const unit = unitById.get(productUnit.unit_id)
          if (!unit) throw new Error(`Product "${product.name}" references a missing unit.`)
          return {
            id: productUnit.id,
            label: unit.name || unit.code,
            factor: requiredNumber(productUnit.factor, 'unit conversion', { minimum: 0, exclusive: true }),
            priceCentavos: toCentavos(productUnit.selling_price, 'selling price'),
            allowFraction: Boolean(unit.fractional),
            unitId: unit.id,
            unitCode: unit.code,
          }
        })
        .sort((left, right) => Number(right.unitId === variant.base_unit_id) - Number(left.unitId === variant.base_unit_id))

      const baseUnit = unitById.get(variant.base_unit_id)
      if (!baseUnit || !variantUnits.some((unit) => unit.unitId === variant.base_unit_id)) {
        throw new Error(`Product "${product.name}" is missing its base selling unit.`)
      }

      const balance = balanceByVariant.get(variant.id)
      const category = product.category_id ? categoryById.get(product.category_id) : null
      const baseProductUnit = variantUnits.find((unit) => unit.unitId === variant.base_unit_id)
      const cost = costByVariant.get(variant.id)
      if (canReadCost && !cost) {
        throw new Error(`Product "${product.name}" is missing its purchase cost.`)
      }

      return {
        id: variant.id,
        variantId: variant.id,
        catalogProductId: product.id,
        storeId,
        sku: variant.sku,
        barcode: barcodeByProductUnit.get(baseProductUnit.id) || '',
        name: variant.name && variant.name !== 'Default' ? `${product.name} - ${variant.name}` : product.name,
        description: product.description || '',
        category: category?.name || 'Uncategorized',
        costCentavos: canReadCost ? toCentavos(cost.purchase_cost, 'purchase cost') : null,
        stockBase: balance ? requiredNumber(balance.quantity, 'stock quantity', { minimum: 0 }) : 0,
        stockVersion: balance ? requiredNumber(balance.version, 'stock version', { minimum: 0 }) : 0,
        baseUnit: baseUnit.name || baseUnit.code,
        supplier: '',
        reorderLevel: requiredNumber(variant.reorder_level, 'reorder level', { minimum: 0 }),
        expirationDate: null,
        image: null,
        imagePath: product.image_path || null,
        emoji: '📦',
        units: variantUnits,
        updatedAt: product.updated_at,
      }
    })

  return {
    products: inventoryProducts,
    categories: activeCategories.map((category) => category.name),
    canReadCost,
  }
}

export async function loadSupabaseInventory({ user, client = supabase }) {
  if (!user?.storeId || !['owner', 'cashier'].includes(user.storeRole)) {
    throw new Error('An active Owner or Cashier store membership is required to load inventory.')
  }

  const storeId = user.storeId
  const canReadCost = user.storeRole === 'owner'
  const entries = await Promise.all(
    Object.entries(tables)
      .filter(([key]) => canReadCost || key !== 'costs')
      .map(async ([key, [table, columns]]) => {
        const activeOnly = ['products', 'variants', 'productUnits'].includes(key)
        const rows = await loadTable(client, table, columns, storeId, { activeOnly })
        return [key, rows]
      })
  )

  return mapSupabaseInventory({
    storeId,
    canReadCost,
    costs: [],
    ...Object.fromEntries(entries),
  })
}

function assertOwner(user) {
  if (!user?.storeId || user.storeRole !== 'owner') {
    throw new Error('An active Owner membership is required for this inventory operation.')
  }
}

async function callInventoryRpc(client, name, args) {
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(`Inventory ${name} failed: ${error.message}`)
  return data
}

export async function createSupabaseProduct({ user, product, client = supabase }) {
  assertOwner(user)
  return callInventoryRpc(client, 'create_product', {
    target_store: user.storeId,
    payload: product,
  })
}

export async function updateSupabaseProduct({ user, productId, product, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required to update inventory.')
  if (!product?.variant_id) throw new Error('An explicit variant_id is required to update inventory.')
  return callInventoryRpc(client, 'update_product', {
    target_store: user.storeId,
    product: productId,
    payload: product,
  })
}

export async function archiveSupabaseProduct({ user, productId, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required to archive inventory.')
  return callInventoryRpc(client, 'archive_product', {
    target_store: user.storeId,
    product: productId,
  })
}

export async function adjustSupabaseStock({
  user,
  deviceId,
  operationId,
  variantId,
  quantityDelta,
  expectedVersion,
  reason,
  client = supabase,
}) {
  assertOwner(user)
  if (!deviceId || !operationId || !variantId) {
    throw new Error('Device, operation, and product variant IDs are required for stock adjustments.')
  }
  if (!Number.isFinite(quantityDelta) || quantityDelta === 0) {
    throw new Error('Stock adjustment quantity must be a non-zero number.')
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new Error('A valid stock version is required for this adjustment.')
  }
  if (typeof reason !== 'string' || reason.trim().length < 3) {
    throw new Error('Enter a stock adjustment reason of at least three characters.')
  }
  return callInventoryRpc(client, 'adjust_stock', {
    target_store: user.storeId,
    device: deviceId,
    operation: operationId,
    payload: {
      variant_id: variantId,
      quantity_delta: quantityDelta,
      expected_version: expectedVersion,
      reason: reason.trim(),
    },
  })
}

export async function setSupabaseProductExtraFields({ user, productId, supplier = null, expirationDate = null, client = supabase }) {
  assertOwner(user)
  if (!productId) throw new Error('A product ID is required.')
  return callInventoryRpc(client, 'set_product_extra_fields', {
    target_store: user.storeId,
    target_product: productId,
    p_supplier: supplier,
    p_expiration_date: expirationDate || null,
  })
}

export async function loadSupabaseStockMovements({
  user,
  variantId,
  limit = 100,
  client = supabase,
}) {
  assertOwner(user)
  if (!variantId) throw new Error('A product variant ID is required to load stock history.')
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('Stock history limit must be between 1 and 500.')
  }
  const primary = await client
    .from('stock')
    .select('id,store_id,product_id,variant_id,quantity_delta,balance_after,movement_type,reason,recorded_by,created_at')
    .eq('store_id', user.storeId)
    .eq('variant_id', variantId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (!primary.error && Array.isArray(primary.data)) {
    const rows = primary.data.map((r) => ({
      ...r,
      kind: r.kind || r.movement_type,
      actor_id: r.actor_id || r.recorded_by,
    }))
    return assertStoreRows(rows, user.storeId, 'stock')
  }
  const { data, error } = await client
    .from('stock_movements')
    .select('id,store_id,variant_id,quantity_delta,balance_after,kind,actor_id,created_at')
    .eq('store_id', user.storeId)
    .eq('variant_id', variantId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`Could not load stock movement history: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('Supabase returned invalid stock movement history.')
  return assertStoreRows(data, user.storeId, 'stock_movements')
}
