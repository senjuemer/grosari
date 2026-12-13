import { Router } from 'express'
import { storeIdSourceFromPaths } from '../storeAuthorization.js'
import { clearSupabaseRequestContext, getSupabaseRequestContext } from '../supabaseRequestContext.js'

const PRODUCT_FIELDS = Object.freeze([
  'id', 'variantId', 'catalogProductId', 'storeId', 'sku', 'barcode', 'name',
  'description', 'stockBase', 'stockVersion', 'baseUnit', 'reorderLevel',
  'imagePath', 'updatedAt', 'units',
])
const OWNER_PRODUCT_FIELDS = Object.freeze([...PRODUCT_FIELDS, 'costCentavos'])
const UNIT_FIELDS = Object.freeze(['id', 'label', 'factor', 'priceCentavos', 'allowFraction', 'unitId', 'unitCode'])

function pickFields(value, fields) {
  return Object.fromEntries(fields.filter((field) => Object.prototype.hasOwnProperty.call(value, field)).map((field) => [field, value[field]]))
}

function sanitizeProduct(product, role) {
  if (!product || typeof product !== 'object') throw new Error('Inventory reader returned an invalid product.')
  const safeProduct = pickFields(product, role === 'owner' ? OWNER_PRODUCT_FIELDS : PRODUCT_FIELDS)
  if (Array.isArray(safeProduct.units)) safeProduct.units = safeProduct.units.map((unit) => pickFields(unit, UNIT_FIELDS))
  return safeProduct
}

function normalizeResult(result, storeId, role) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.products) || !Array.isArray(result.categories)) {
    throw new Error('Inventory reader returned an invalid result.')
  }
  return {
    storeId,
    products: result.products.map((product) => sanitizeProduct(product, role)),
    categories: result.categories,
    canReadCost: role === 'owner' && result.canReadCost === true,
  }
}

/**
 * Detached, read-only inventory router. The reader must use a user-scoped
 * Supabase client and enforce store_id filters; this module never creates an
 * elevated client or changes the active application routes.
 */
export function createInventoryReadRouter({ authStack, inventoryReader } = {}) {
  if (!authStack || typeof authStack.requireSupabaseAuth !== 'function' || typeof authStack.requireStorePermission !== 'function') {
    throw new TypeError('A composed Supabase auth stack is required.')
  }
  if (typeof inventoryReader !== 'function') throw new TypeError('An inventory reader is required.')

  const router = Router()
  const storeIdSource = storeIdSourceFromPaths('params.storeId')
  const auth = authStack.requireSupabaseAuth
  const catalogRead = authStack.requireStorePermission(storeIdSource, 'catalog.read')

  router.get('/stores/:storeId/inventory', auth, catalogRead, async (request, response, next) => {
    const storeId = request.storeAuthorization.storeId
    const role = request.storeAuthorization.role
    const accessToken = getSupabaseRequestContext(request)?.accessToken
    try {
      const result = await inventoryReader({
        storeId,
        userId: request.supabaseAuth.userId,
        role,
        accessToken,
      })
      return response.json(normalizeResult(result, storeId, role))
    } catch (error) {
      return next(error)
    } finally {
      clearSupabaseRequestContext(request)
    }
  })

  return router
}
