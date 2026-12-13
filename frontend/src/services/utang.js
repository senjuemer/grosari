import { db, getStoreCatalog } from '../database/localDb'
import { isUuid } from '../database/deviceIdentity'
import { belongsToScope, createSecureUuid, getLocalScope, scopedFields } from '../database/localScope'
import { calculateDiscount } from '../utils/currency'
import { lineSubtotal } from '../utils/units'
import { getLocalStockShortages } from './sales'
import { supabase } from './supabase'
import { ensureRegisteredStoreDevice, isHostedSyncEnabled } from './sync'
import { DUPLICATE_GCASH_REFERENCE_MESSAGE, saveStoreCustomer } from './cloudLedgers'

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

function pesosNumber(centavos) {
  return Number((Number(centavos || 0) / 100).toFixed(2))
}

function pesosText(centavos) {
  return (Number(centavos || 0) / 100).toFixed(2)
}

function toCentavosSafe(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0
}

function resolveCatalogItems(items, products) {
  if (!Array.isArray(items) || !items.length) {
    throw new Error('Add at least one product before saving an utang.')
  }
  const productsById = new Map((products || []).map((product) => [product.id, product]))
  const resolved = []
  const deductions = new Map()

  for (const item of items) {
    const product = productsById.get(item?.productId)
    const unit = product?.units?.find((candidate) => candidate.id === item?.unitId)
    if (!product || !unit) {
      throw new Error(`Product unit unavailable for ${item?.name || 'selected item'}. Refresh inventory and try again.`)
    }
    const serverVariantId = product.serverVariantId || (isUuid(product.variantId) ? product.variantId : isUuid(product.id) ? product.id : null)
    const serverUnitId = unit.serverUnitId || (isUuid(unit.id) ? unit.id : null)
    if (!isUuid(serverVariantId) || !isUuid(serverUnitId)) {
      throw new Error(`${product.name} is still syncing with the store catalog. Sync once and try again.`)
    }
    const qty = Number(item.quantity)
    const factor = Number(unit.factor)
    if (!Number.isFinite(qty) || qty <= 0) throw new Error(`Invalid quantity for ${product.name}.`)
    if (!unit.allowFraction && !Number.isInteger(qty)) {
      throw new Error(`${unit.label} must use a whole quantity.`)
    }
    const baseMilli = Math.round(qty * factor * 1000)
    const prev = deductions.get(product.id)
    deductions.set(product.id, {
      productId: product.id,
      name: product.name,
      baseQuantityMilli: baseMilli + (prev?.baseQuantityMilli || 0),
    })

    const unitPriceCentavos = unit.priceCentavos ?? item.unitPriceCentavos
    resolved.push({
      key: item.key || `${product.id}:${unit.id}`,
      productId: product.id,
      name: product.name,
      unitId: unit.id,
      unitLabel: unit.label,
      serverUnitId,
      serverVariantId,
      conversionFactor: factor,
      quantity: Math.round(qty * 1000) / 1000,
      unitPriceCentavos,
      subtotalCentavos: lineSubtotal({ quantity: qty, unitPriceCentavos }),
    })
  }

  return { resolvedItems: resolved, deductions: [...deductions.values()] }
}

function mapCreditSaleError(error) {
  const message = String(error?.message || error || '')
  if (/credit limit exceeded/i.test(message)) {
    return new Error('This credit purchase exceeds the customer’s credit limit.')
  }
  if (/STOCK_CONFLICT|EXPIRY_OR_LOT_CONFLICT/i.test(message)) {
    return new Error('Insufficient live store stock. Refresh inventory and try again.')
  }
  if (/PRICE_CONFLICT/i.test(message)) {
    return new Error('Product prices changed on the server. Refresh products and review the cart before saving.')
  }
  if (/UNIT_MAPPING_CONFLICT|Product unit unavailable/i.test(message)) {
    return new Error('Catalog units changed on the server. Sync once and try again.')
  }
  if (/Full payment must use cash or gcash/i.test(message)) {
    return new Error('Full payment is already settled; record full cash or GCash sales in POS Checkout.')
  }
  if (/23505|duplicate key|payment_reference_unique|gcash_reference_claims/i.test(String(error?.code || '') + message)) {
    return new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }
  if (/Confirm GCash/i.test(message)) {
    return new Error('Enter and confirm the GCash reference number for the initial payment.')
  }
  if (/Customer unavailable/i.test(message)) {
    return new Error('Customer record could not be found in this store.')
  }
  if (/Access denied|42501/i.test(String(error?.code || '') + message)) {
    return new Error('Your account or device no longer has permission to record credit sales.')
  }
  return new Error(message || 'Could not save this credit sale. Please try again.')
}

function mapCollectCreditError(error) {
  const message = String(error?.message || error || '')
  if (/exceeds outstanding balance/i.test(message)) {
    return new Error('Payment amount cannot exceed the customer’s outstanding balance.')
  }
  if (/23505|duplicate key|credit_gcash_reference|gcash_reference_claims/i.test(String(error?.code || '') + message)) {
    return new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }
  if (/Confirm GCash/i.test(message)) {
    return new Error('Enter and confirm the GCash reference number before collecting payment.')
  }
  if (/Customer unavailable/i.test(message)) {
    return new Error('Customer record is not available in this store.')
  }
  if (/Access denied|42501/i.test(String(error?.code || '') + message)) {
    return new Error('Your account or device does not have permission to collect Utang payments.')
  }
  return new Error(message || 'Could not record this Utang payment. Please try again.')
}

async function applyLocalSaleMirror({ scope, saleRecord, deductions }) {
  try {
    await db.transaction('rw', db.storeProducts, db.products, db.transactions, db.storeTransactions, async () => {
      for (const deduction of deductions) {
        const shared = await db.storeProducts.get([scope.storeId, deduction.productId])
        if (shared) {
          const nextMilli = Math.max(0, Math.round(Number(shared.stockBase || 0) * 1000) - deduction.baseQuantityMilli)
          await db.storeProducts.update([scope.storeId, deduction.productId], {
            stockBase: nextMilli / 1000,
            updatedAt: saleRecord.createdAt,
          })
        }
        const localProduct = await db.products.get(deduction.productId)
        if (belongsToScope(localProduct, scope)) {
          const nextMilli = Math.max(0, Math.round(Number(localProduct.stockBase || 0) * 1000) - deduction.baseQuantityMilli)
          await db.products.update(deduction.productId, {
            stockBase: nextMilli / 1000,
            updatedAt: saleRecord.createdAt,
          })
        }
      }
      await db.transactions.put({ ...saleRecord, ...scopedFields(scope) })
      await db.storeTransactions.put({ ...saleRecord, storeId: scope.storeId, actorId: scope.userId })
    })
  } catch {
    /* server truth will reconcile on next snapshot sync */
  }
}

export async function createUtang({
  user,
  cashier = null,
  store = null,
  customerId = null,
  customerName = '',
  customerContact = '',
  customerAddress = '',
  items = [],
  products = null,
  discount = null,
  initialPaymentCentavos = 0,
  initialPaymentMethod = 'cash',
  initialPaymentReference = '',
  initialPaymentConfirmed = false,
  amountTenderedCentavos = null,
  dueOn = null,
  operationId = createSecureUuid(),
  client = supabase,
  allowHosted,
  now = new Date(),
}) {
  const scope = getLocalScope(user)
  if (!isHostedSyncEnabled({ allowHosted })) {
    throw new Error('Utang sales require an online connection and an active shared database service. Local-only mode cannot keep balances and stock consistent across devices.')
  }
  if (!isOnline() || !client?.rpc) {
    throw new Error('Utang sales require an active internet connection and server confirmation so balances and stock remain consistent across devices.')
  }

  const catalog = Array.isArray(products) && products.length ? products : await getStoreCatalog(scope)
  const { resolvedItems, deductions } = resolveCatalogItems(items, catalog)
  const shortages = getLocalStockShortages({ cart: { items: resolvedItems }, products: catalog })
  if (shortages.length > 0) {
    const first = shortages[0]
    throw new Error(`Insufficient stock for ${first.name}. Refresh inventory and reduce quantity.`)
  }

  const subtotalCentavos = resolvedItems.reduce((sum, item) => sum + item.subtotalCentavos, 0)
  const discountCentavos = discount ? calculateDiscount(subtotalCentavos, discount) : 0
  const totalCentavos = subtotalCentavos - discountCentavos
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos <= 0) {
    throw new Error('Credit sale total must be greater than zero.')
  }

  const cleanInitialCentavos = Number(initialPaymentCentavos || 0)
  if (!Number.isSafeInteger(cleanInitialCentavos) || cleanInitialCentavos < 0) {
    throw new Error('Enter a valid initial payment amount.')
  }
  if (cleanInitialCentavos >= totalCentavos) {
    throw new Error('Full payment is already settled. Use POS Checkout for Cash or GCash sales.')
  }

  const cleanMethod = cleanInitialCentavos > 0 ? String(initialPaymentMethod || 'cash').toLowerCase() : 'cash'
  if (!['cash', 'gcash'].includes(cleanMethod)) {
    throw new Error('Initial payment method must be Cash or GCash.')
  }
  const cleanRef = String(initialPaymentReference || '').trim()
  if (cleanInitialCentavos > 0 && cleanMethod === 'gcash' && (!cleanRef || !initialPaymentConfirmed)) {
    throw new Error('Enter and confirm the GCash reference number for the initial payment.')
  }

  const effectiveTenderedCentavos = cleanInitialCentavos > 0 && cleanMethod === 'cash'
    ? (amountTenderedCentavos != null ? Number(amountTenderedCentavos) : cleanInitialCentavos)
    : cleanInitialCentavos
  if (
    !Number.isSafeInteger(effectiveTenderedCentavos) ||
    (cleanInitialCentavos > 0 && cleanMethod === 'cash' && effectiveTenderedCentavos < cleanInitialCentavos)
  ) {
    throw new Error('Initial cash tendered must be at least the initial payment amount.')
  }

  let resolvedCustomerId = isUuid(customerId) ? customerId : null
  let resolvedCustomerName = String(customerName || '').trim()
  if (!resolvedCustomerId) {
    if (!resolvedCustomerName) throw new Error('Select a customer or create a new customer profile.')
    const savedCustomer = await saveStoreCustomer({
      user,
      name: resolvedCustomerName,
      contact: customerContact,
      address: customerAddress,
      client,
      allowHosted: true,
    })
    resolvedCustomerId = savedCustomer.serverId || (isUuid(savedCustomer.id) ? savedCustomer.id : null)
    resolvedCustomerName = savedCustomer.name
    if (!isUuid(resolvedCustomerId)) {
      throw new Error('Could not verify the customer profile in the cloud. Check your connection and try again.')
    }
  }

  const device = await ensureRegisteredStoreDevice({ user, client, allowHosted: true })
  const deviceId = device?.deviceId
  if (!isUuid(deviceId)) {
    throw new Error('Register this device in Store Settings or Sync Center before recording credit sales.')
  }

  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString()
  const payload = {
    items: resolvedItems.map((line) => ({
      unit_id: line.serverUnitId,
      expected_variant_id: line.serverVariantId,
      expected_factor: String(line.conversionFactor),
      quantity: line.quantity,
      expected_price: pesosText(line.unitPriceCentavos),
    })),
    payment_method: 'credit',
    customer_id: resolvedCustomerId,
    initial_payment: pesosText(cleanInitialCentavos),
    initial_payment_method: cleanMethod,
    ...(cleanInitialCentavos > 0 && cleanMethod === 'cash' ? { tendered: pesosText(effectiveTenderedCentavos) } : {}),
    ...(cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? { reference: cleanRef, confirmed: 'true' } : {}),
    ...(dueOn ? { due_on: dueOn } : {}),
    discount: pesosText(discountCentavos),
    occurred_at: createdAt,
  }

  const { data, error } = await client.rpc('complete_sale', {
    target_store: scope.storeId,
    device: deviceId,
    operation: operationId,
    payload,
  })
  if (error || data?.status !== 'applied' || !isUuid(data?.sale_id)) {
    throw mapCreditSaleError(error || new Error('Credit sale could not be confirmed by the server.'))
  }

  const creditPrincipalCentavos = totalCentavos - cleanInitialCentavos
  const changeCentavos = cleanInitialCentavos > 0 && cleanMethod === 'cash'
    ? effectiveTenderedCentavos - cleanInitialCentavos
    : 0

  const saleRecord = {
    id: data.sale_id,
    serverSaleId: data.sale_id,
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    operationId,
    createdAt,
    receiptNumber: data.receipt_number || `R-${data.sale_id}`,
    serverReceiptNumber: data.receipt_number || `R-${data.sale_id}`,
    subtotalCentavos,
    discountCentavos,
    totalCentavos,
    paymentMethod: 'credit',
    amountReceivedCentavos: effectiveTenderedCentavos,
    changeCentavos,
    customerId: resolvedCustomerId,
    customerName: resolvedCustomerName || 'Customer',
    initialPaymentCentavos: cleanInitialCentavos,
    initialPaymentMethod: cleanInitialCentavos > 0 ? cleanMethod : null,
    initialPaymentReference: cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? cleanRef : '',
    creditPrincipalCentavos,
    dueOn: dueOn || null,
    cashier: { ...(cashier || {}), id: scope.userId },
    store: { ...(store || {}), id: scope.storeId },
    items: resolvedItems,
    syncStatus: 'SYNCED',
  }

  await applyLocalSaleMirror({ scope, saleRecord, deductions })
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
  }
  return saleRecord
}

export async function recordUtangPayment({
  user,
  customerId,
  customerName = 'Customer',
  amountCentavos,
  method = 'cash',
  reference = '',
  confirmed = false,
  previousOutstandingCentavos = null,
  operationId = createSecureUuid(),
  client = supabase,
  allowHosted,
  now = new Date(),
}) {
  const scope = getLocalScope(user)
  if (!isHostedSyncEnabled({ allowHosted })) {
    throw new Error('Utang payments require an online connection and an active shared database service. Local-only mode cannot keep balances consistent across devices.')
  }
  if (!isOnline() || !client?.rpc) {
    throw new Error('Utang payments require an active internet connection and server confirmation so balances cannot diverge across devices.')
  }
  if (!isUuid(customerId)) {
    throw new Error('Select a valid synced customer before recording an Utang payment.')
  }
  if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) {
    throw new Error('Enter a valid payment amount greater than zero.')
  }
  const cleanMethod = String(method || 'cash').toLowerCase()
  if (!['cash', 'gcash'].includes(cleanMethod)) {
    throw new Error('Payment method must be Cash or GCash.')
  }
  const cleanRef = String(reference || '').trim()
  if (cleanMethod === 'gcash' && (!cleanRef || !confirmed)) {
    throw new Error('Enter and confirm the GCash reference number before collecting payment.')
  }

  const device = await ensureRegisteredStoreDevice({ user, client, allowHosted: true })
  const deviceId = device?.deviceId
  if (!isUuid(deviceId)) {
    throw new Error('Register this device before recording Utang payments.')
  }

  const { data, error } = await client.rpc('collect_credit', {
    target_store: scope.storeId,
    device: deviceId,
    operation: operationId,
    payload: {
      customer_id: customerId,
      amount: pesosNumber(amountCentavos),
      method: cleanMethod,
      ...(cleanMethod === 'gcash' ? { reference: cleanRef, confirmed: 'true' } : {}),
    },
  })
  if (error || data?.status !== 'applied' || !isUuid(data?.payment_id)) {
    throw mapCollectCreditError(error || new Error('Utang payment could not be confirmed by the server.'))
  }

  const remainingOutstandingCentavos = toCentavosSafe(data.outstanding)
  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString()

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
  }

  return {
    paymentId: data.payment_id,
    receiptNumber: `UP-${String(data.payment_id).slice(-6).toUpperCase()}`,
    operationId,
    customerId,
    customerName,
    amountCentavos,
    method: cleanMethod,
    reference: cleanMethod === 'gcash' ? cleanRef : '',
    previousOutstandingCentavos: Number.isSafeInteger(previousOutstandingCentavos)
      ? previousOutstandingCentavos
      : remainingOutstandingCentavos + amountCentavos,
    remainingOutstandingCentavos,
    createdAt,
  }
}
