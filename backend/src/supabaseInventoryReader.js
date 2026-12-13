const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const fields = Object.freeze({
  products: 'id,store_id,category_id,name,description,image_path,updated_at,archived_at',
  variants: 'id,store_id,product_id,base_unit_id,sku,name,reorder_level,archived_at',
  units: 'id,store_id,code,name,fractional',
  productUnits: 'id,store_id,variant_id,unit_id,factor,selling_price,archived_at',
  barcodes: 'store_id,product_unit_id,barcode',
  balances: 'store_id,variant_id,quantity,version',
  costs: 'store_id,variant_id,purchase_cost',
})

function assertUuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new TypeError(`${label} must be a valid UUID.`)
}

function uniqueRows(rows, key, label, storeId) {
  if (!Array.isArray(rows)) throw new Error(`Supabase returned invalid ${label} data.`)
  const seen = new Set()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.store_id !== storeId) throw new Error(`Supabase returned ${label} data outside the requested store.`)
    const value = row[key]
    if (typeof value !== 'string' || seen.has(value)) throw new Error(`Supabase returned duplicate or invalid ${label} records.`)
    seen.add(value)
  }
  return rows
}

async function readTable(client, table, select, storeId, { activeOnly = false } = {}) {
  let query = client.from(table).select(select).eq('store_id', storeId)
  if (activeOnly) query = query.is('archived_at', null)
  const result = await query
  if (result?.error) throw new Error(`Could not load inventory ${table}.`)
  return result?.data ?? []
}

function number(value, label, { minimum = -Infinity, integer = false } = {}) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < minimum || (integer && !Number.isInteger(parsed))) throw new Error(`Invalid ${label} in inventory data.`)
  return parsed
}

function cents(value, label) {
  return Math.round(number(value, label, { minimum: 0 }) * 100)
}

function ensureRole(role) {
  if (role !== 'owner' && role !== 'cashier') throw new TypeError('A valid store role is required.')
}

/**
 * Creates a reader whose clientFactory must return a user-scoped Supabase
 * client for each invocation. The adapter never accepts or creates a
 * service-role client and never mutates shared authorization headers.
 */
export function createSupabaseInventoryReader({ clientFactory } = {}) {
  if (typeof clientFactory !== 'function') throw new TypeError('A request-scoped Supabase client factory is required.')

  return async function readInventory({ storeId, role, accessToken } = {}) {
    assertUuid(storeId, 'storeId')
    ensureRole(role)
    if (typeof accessToken !== 'string' || !accessToken.trim()) throw new TypeError('A verified access token is required.')
    const client = await clientFactory({ accessToken })
    if (!client || typeof client.from !== 'function' || client.serviceRole === true) throw new TypeError('A user-scoped Supabase client is required.')

    const [products, variants, units, productUnits, barcodes, balances, costs] = await Promise.all([
      readTable(client, 'products', fields.products, storeId, { activeOnly: true }),
      readTable(client, 'product_variants', fields.variants, storeId, { activeOnly: true }),
      readTable(client, 'units_of_measure', fields.units, storeId),
      readTable(client, 'product_units', fields.productUnits, storeId, { activeOnly: true }),
      readTable(client, 'product_barcodes', fields.barcodes, storeId),
      readTable(client, 'inventory_balances', fields.balances, storeId),
      role === 'owner' ? readTable(client, 'product_costs', fields.costs, storeId) : Promise.resolve([]),
    ])

    const productRows = uniqueRows(products, 'id', 'product', storeId)
    const variantRows = uniqueRows(variants, 'id', 'variant', storeId)
    const unitRows = uniqueRows(units, 'id', 'unit', storeId)
    const productUnitRows = uniqueRows(productUnits, 'id', 'product unit', storeId)
    const balanceRows = uniqueRows(balances, 'variant_id', 'balance', storeId)
    const costRows = role === 'owner' ? uniqueRows(costs, 'variant_id', 'cost', storeId) : []

    const productsById = new Map(productRows.map((row) => [row.id, row]))
    const unitsById = new Map(unitRows.map((row) => [row.id, row]))
    const unitsByVariant = new Map()
    const barcodeByProductUnit = new Map()
    for (const row of productUnitRows) {
      if (!unitsByVariant.has(row.variant_id)) unitsByVariant.set(row.variant_id, [])
      unitsByVariant.get(row.variant_id).push(row)
    }
    for (const row of barcodes) {
      if (row.store_id !== storeId) throw new Error('Supabase returned barcode data outside the requested store.')
      if (barcodeByProductUnit.has(row.product_unit_id)) throw new Error('Supabase returned duplicate barcode records.')
      barcodeByProductUnit.set(row.product_unit_id, row.barcode)
    }
    const balancesByVariant = new Map(balanceRows.map((row) => [row.variant_id, row]))
    const costsByVariant = new Map(costRows.map((row) => [row.variant_id, row]))
    const categories = [...new Set(productRows.map((row) => row.category_id).filter(Boolean))]

    const mapped = variantRows.map((variant) => {
      const product = productsById.get(variant.product_id)
      if (!product) throw new Error('An active inventory variant references a missing product.')
      const variantUnits = (unitsByVariant.get(variant.id) || []).map((item) => {
        const unit = unitsById.get(item.unit_id)
        if (!unit) throw new Error('An active inventory product unit references a missing unit.')
        return {
          id: item.id,
          label: unit.name || unit.code,
          factor: number(item.factor, 'unit factor', { minimum: 0 }),
          priceCentavos: cents(item.selling_price, 'selling price'),
          allowFraction: Boolean(unit.fractional),
          unitId: unit.id,
          unitCode: unit.code,
        }
      })
      if (!variantUnits.length) throw new Error('An active inventory variant has no selling unit.')
      const baseUnit = unitsById.get(variant.base_unit_id)
      if (!baseUnit || !variantUnits.some((item) => item.unitId === variant.base_unit_id)) throw new Error('An active inventory variant has no valid base unit.')
      const balance = balancesByVariant.get(variant.id)
      const cost = costsByVariant.get(variant.id)
      const output = {
        id: variant.id,
        variantId: variant.id,
        catalogProductId: product.id,
        storeId,
        sku: variant.sku,
        barcode: barcodeByProductUnit.get(variantUnits.find((item) => item.unitId === variant.base_unit_id).id) || '',
        name: variant.name && variant.name !== 'Default' ? `${product.name} - ${variant.name}` : product.name,
        description: product.description || '',
        stockBase: balance ? number(balance.quantity, 'stock quantity', { minimum: 0 }) : 0,
        stockVersion: balance ? number(balance.version, 'stock version', { minimum: 0, integer: true }) : 0,
        baseUnit: baseUnit.name || baseUnit.code,
        reorderLevel: number(variant.reorder_level, 'reorder level', { minimum: 0 }),
        imagePath: product.image_path || null,
        updatedAt: product.updated_at,
        units: variantUnits,
      }
      if (role === 'owner') output.costCentavos = cost ? cents(cost.purchase_cost, 'purchase cost') : null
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
