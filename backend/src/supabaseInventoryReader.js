import { isSupportedEntityId, toBigIntId } from './supabaseClient.js'

const OWNER_PRODUCT_COLUMNS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,purchase_cost,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const CASHIER_PRODUCT_COLUMNS = 'product_id,store_id,category,sku,name,description,unit_code,unit_label,conversion_factor,selling_price,barcode,is_default,image_path,supplier,expiration_date,created_at,updated_at'
const INVENTORY_COLUMNS = 'inventory_id,product_id,store_id,quantity,reorder_level,updated_at'

const fields = Object.freeze({
  productsOwner: OWNER_PRODUCT_COLUMNS,
  productsCashier: CASHIER_PRODUCT_COLUMNS,
  inventory: INVENTORY_COLUMNS,
})

function assertStoreId(value, label = 'storeId') {
  if (!isSupportedEntityId(value)) {
    throw new TypeError(`${label} must be a valid ID.`)
  }
}

function toDbId(value) {
  const numeric = toBigIntId(value)
  return numeric !== null ? numeric : value
}

function uniqueRows(rows, key, label, storeId) {
  if (!Array.isArray(rows)) throw new Error(`Supabase returned invalid ${label} data.`)
  const expectedStoreId = String(storeId)
  const seen = new Set()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || String(row.store_id) !== expectedStoreId) {
      throw new Error(`Supabase returned ${label} data outside the requested store.`)
    }
    const value = row[key]
    const valueKey = value != null ? String(value) : ''
    if (!valueKey || seen.has(valueKey)) {
      throw new Error(`Supabase returned duplicate or invalid ${label} records.`)
    }
    seen.add(valueKey)
  }
  return rows
}

async function readTable(client, table, select, storeId) {
  const result = await client.from(table).select(select).eq('store_id', toDbId(storeId))
  if (result?.error) throw new Error(`Could not load inventory ${table}.`)
  return result?.data ?? []
}

function number(value, label, { minimum = -Infinity } = {}) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new Error(`Invalid ${label} in inventory data.`)
  }
  return parsed
}

function cents(value, label) {
  return Math.round(number(value, label, { minimum: 0 }) * 100)
}

function ensureRole(role) {
  if (role !== 'owner' && role !== 'cashier') throw new TypeError('A valid store role is required.')
}

/**
 * Creates a reader mapped strictly to the `products` and `inventory` tables
 * in the 10-table Supabase schema. Strips `purchase_cost` whenever role !== 'owner'.
 */
export function createSupabaseInventoryReader({ clientFactory } = {}) {
  if (typeof clientFactory !== 'function') throw new TypeError('A request-scoped Supabase client factory is required.')

  return async function readInventory({ storeId, role, accessToken } = {}) {
    assertStoreId(storeId, 'storeId')
    ensureRole(role)
    if (typeof accessToken !== 'string' || !accessToken.trim()) throw new TypeError('A verified access token is required.')
    const client = await clientFactory({ accessToken })
    if (!client || typeof client.from !== 'function' || client.serviceRole === true) {
      throw new TypeError('A user-scoped Supabase client is required.')
    }

    const productColumns = role === 'owner' ? fields.productsOwner : fields.productsCashier
    const [products, inventory] = await Promise.all([
      readTable(client, 'products', productColumns, storeId),
      readTable(client, 'inventory', fields.inventory, storeId),
    ])

    const productRows = uniqueRows(products, 'product_id', 'product', storeId)
    const inventoryRows = uniqueRows(inventory, 'product_id', 'inventory', storeId)
    const inventoryByProductId = new Map(inventoryRows.map((row) => [String(row.product_id), row]))
    const categories = [...new Set(productRows.map((row) => row.category).filter(Boolean))]

    const mapped = productRows.map((product) => {
      const inv = inventoryByProductId.get(String(product.product_id))
      const factor = number(product.conversion_factor ?? 1, 'unit conversion', { minimum: 0.0001 })
      const unitCode = product.unit_code || 'pc'
      const unitLabel = product.unit_label || unitCode
      const sellingPriceCentavos = cents(product.selling_price ?? 0, 'selling price')
      const idStr = String(product.product_id)

      const output = {
        id: idStr,
        productId: product.product_id,
        catalogProductId: product.product_id,
        storeId: product.store_id,
        sku: product.sku || '',
        barcode: product.barcode || '',
        name: product.name,
        description: product.description || '',
        category: product.category || 'Others',
        stockBase: inv ? number(inv.quantity, 'stock quantity', { minimum: 0 }) : 0,
        stockVersion: inv ? number(inv.reorder_level ?? 0, 'reorder level', { minimum: 0 }) : 0,
        baseUnit: unitLabel,
        unitCode,
        reorderLevel: inv ? number(inv.reorder_level ?? 0, 'reorder level', { minimum: 0 }) : 0,
        isDefault: Boolean(product.is_default),
        supplier: product.supplier || '',
        expirationDate: product.expiration_date || null,
        imagePath: product.image_path || null,
        updatedAt: product.updated_at,
        units: [
          {
            id: idStr,
            label: unitLabel,
            factor,
            priceCentavos: sellingPriceCentavos,
            allowFraction: ['kg', 'liter', 'g', 'ml'].includes(unitCode),
            unitId: idStr,
            unitCode,
          },
        ],
      }
      if (role === 'owner') {
        output.costCentavos = product.purchase_cost != null ? cents(product.purchase_cost, 'purchase cost') : null
      }
      return output
    })

    return {
      products: mapped,
      categories,
      canReadCost: role === 'owner',
    }
  }
}

export function createUserScopedSupabaseClientFactory({ createClient, projectUrl, publishableKey } = {}) {
  if (typeof createClient !== 'function') throw new TypeError('A Supabase createClient function is required.')
  if (typeof projectUrl !== 'string' || !projectUrl.startsWith('https://')) throw new TypeError('A trusted HTTPS Supabase project URL is required.')
  if (typeof publishableKey !== 'string' || !publishableKey.trim()) throw new TypeError('A Supabase publishable key is required.')
  if (/service[_-]?role|secret/i.test(publishableKey)) throw new TypeError('A publishable key is required; service-role keys are not allowed.')
  return ({ accessToken } = {}) => {
    if (typeof accessToken !== 'string' || !accessToken.trim()) throw new TypeError('A verified access token is required.')
    return createClient(projectUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        headers: { Authorization: `Bearer ${accessToken}` },
        fetch(input, init = {}) {
          const deadline = AbortSignal.timeout(8000)
          const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
          return fetch(input, { ...init, signal, redirect: 'error' })
        },
      },
    })
  }
}

export { fields as SUPABASE_INVENTORY_FIELDS }
