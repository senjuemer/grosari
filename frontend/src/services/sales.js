import { completeLocalSale, db } from '../database/localDb'
import { createSecureUuid, getLocalScope } from '../database/localScope'
import { calculateDiscount } from '../utils/currency'
import { lineSubtotal, normalizeProductUnit } from '../utils/units'
import { DUPLICATE_GCASH_REFERENCE_MESSAGE, normalizeGcashReference } from './cloudLedgers'
import { emitLocalMutation } from './expressSyncClient'
import { supabase } from './supabase'

function decimalMilli(value, label, { positive = false, allowZero = true } = {}) {
  const number = Number(value)
  const milli = Math.round(number * 1000)
  if (
    !Number.isFinite(number) ||
    !Number.isSafeInteger(milli) ||
    Math.abs(number - milli / 1000) > 1e-9 ||
    (positive && (milli < 0 || (!allowZero && milli === 0)))
  ) {
    throw new Error(`Sale contains an invalid ${label}.`)
  }
  return milli
}

function resolveSaleLines(cart, products) {
  if (!Array.isArray(cart?.items) || !cart.items.length) throw new Error('Add at least one item before checkout.')
  const productsById = new Map(products.map((product) => [product.id, product]))
  const deductions = new Map()
  const items = cart.items.map((item) => {
    if (!item?.productId || !item.unitId) throw new Error('Sale contains an unknown product unit.')
    const product = productsById.get(item.productId)
    const unit = product?.units?.find((candidate) => candidate.id === item.unitId)
    if (!product || !unit) throw new Error(`Sale contains an unknown unit for ${item.name || 'a product'}.`)
    const quantityMilli = decimalMilli(item.quantity, 'quantity', { positive: true, allowZero: false })
    const factorMilli = decimalMilli(unit.factor, 'unit conversion factor', { positive: true, allowZero: false })
    if (!unit.allowFraction && quantityMilli % 1000 !== 0) {
      throw new Error(`${unit.label} must use a whole quantity.`)
    }
    if (item.conversionFactor != null && decimalMilli(item.conversionFactor, 'unit conversion factor', { positive: true, allowZero: false }) !== factorMilli) {
      throw new Error(`The unit conversion for ${item.name || 'a product'} has changed. Review the cart and try again.`)
    }
    const baseProduct = quantityMilli * factorMilli
    if (!Number.isSafeInteger(baseProduct) || baseProduct % 1000 !== 0) {
      throw new Error(`The unit conversion for ${item.name || 'a product'} exceeds local stock precision.`)
    }
    const baseQuantityMilli = baseProduct / 1000
    const previous = deductions.get(product.id)
    deductions.set(product.id, {
      productId: product.id,
      name: product.name,
      baseQuantityMilli: baseQuantityMilli + (previous?.baseQuantityMilli || 0),
    })
    const normalizedUnit = normalizeProductUnit(
      item.unit || item.unitLabel || unit.unitCode || unit.label || product.baseUnit,
      'piece',
    )
    return {
      ...item,
      unit: normalizedUnit,
      unitLabel: item.unitLabel || unit.label || normalizedUnit,
      conversionFactor: factorMilli / 1000,
      baseQuantity: baseQuantityMilli / 1000,
      subtotalCentavos: lineSubtotal(item),
    }
  })
  return { items, deductions: [...deductions.values()] }
}

export function getLocalStockShortages({ cart, products }) {
  const { deductions } = resolveSaleLines(cart, products)
  const productsById = new Map(products.map((product) => [product.id, product]))
  return deductions.flatMap((deduction) => {
    const product = productsById.get(deduction.productId)
    const availableMilli = decimalMilli(product.stockBase, 'local stock quantity')
    return deduction.baseQuantityMilli > availableMilli
      ? [{
          productId: product.id,
          name: deduction.name,
          baseUnit: product.baseUnit,
          requestedMilli: deduction.baseQuantityMilli,
          availableMilli,
          shortfallMilli: deduction.baseQuantityMilli - availableMilli,
        }]
      : []
  })
}

export function createSaleAttempt(now = new Date()) {
  const createdAt = now.toISOString()
  const clientSaleId = createSecureUuid()
  const eventId = createSecureUuid()
  return {
    clientSaleId,
    eventId,
    createdAt,
    receiptNumber: `R-${createdAt.slice(0, 10).replaceAll('-', '')}-${clientSaleId.slice(-6).toUpperCase()}`,
  }
}

export async function checkDuplicateGcashReference({
  storeId,
  reference,
  excludeSaleId = null,
  client = supabase,
  checkCloud = false,
} = {}) {
  const normalizedRef = normalizeGcashReference(reference)
  if (!storeId || !normalizedRef) return { duplicate: false, normalizedReference: normalizedRef }

  try {
    const [txRows, storeTxRows, appRows] = await Promise.all([
      db.transactions.where('storeId').equals(storeId).toArray().catch(() => []),
      db.storeTransactions.where('storeId').equals(storeId).toArray().catch(() => []),
      db.appRecords.where('storeId').equals(storeId).toArray().catch(() => []),
    ])

    const conflictInSales = [...txRows, ...storeTxRows].some((row) => {
      if (excludeSaleId && row.id === excludeSaleId) return false
      const rowRef = normalizeGcashReference(row.gcashNormalizedReference || row.gcashReference || row.reference)
      return Boolean(rowRef && rowRef === normalizedRef)
    })
    if (conflictInSales) {
      return { duplicate: true, source: 'local_sales', normalizedReference: normalizedRef, message: DUPLICATE_GCASH_REFERENCE_MESSAGE }
    }

    const conflictInGcash = appRows.some((row) => {
      if (row.type !== 'gcash') return false
      const rowRef = normalizeGcashReference(row.reference || row.initialPaymentReference)
      return Boolean(rowRef && rowRef === normalizedRef)
    })
    if (conflictInGcash) {
      return { duplicate: true, source: 'local_gcash', normalizedReference: normalizedRef, message: DUPLICATE_GCASH_REFERENCE_MESSAGE }
    }
  } catch {
    /* proceed to cloud check if Dexie check fails */
  }

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (checkCloud && isOnline && typeof client?.rpc === 'function') {
    try {
      const { data, error } = await client.rpc('check_gcash_reference_used', {
        target_store: storeId,
        raw_reference: normalizedRef,
      })
      if (!error && data?.used === true) {
        return { duplicate: true, source: 'cloud', normalizedReference: normalizedRef, message: DUPLICATE_GCASH_REFERENCE_MESSAGE }
      }
    } catch {
      /* offline or RPC unavailable */
    }
  }

  return { duplicate: false, normalizedReference: normalizedRef }
}

export async function finalizeSale({
  cart,
  products,
  payment,
  user,
  cashier,
  store,
  attempt = createSaleAttempt(),
  preserveActiveCart = false,
}) {
  const scope = getLocalScope(user)
  const method = payment?.method
  if (method !== 'cash' && method !== 'gcash') {
    throw new Error('Only cash sales and reference-verified GCash sales are available.')
  }
  const gcashRefRaw = method === 'gcash' ? String(payment?.reference || '').trim() : ''
  const gcashNormalizedRef = method === 'gcash' ? normalizeGcashReference(gcashRefRaw) : ''
  if (method === 'gcash' && (!gcashNormalizedRef || payment?.confirmed !== true)) {
    throw new Error('Only cash sales are available without a verified GCash reference number.')
  }

  if (method === 'cash' && (!Number.isSafeInteger(payment.amountReceivedCentavos) || payment.amountReceivedCentavos < 0)) {
    throw new Error('Enter a valid cash amount in whole centavos.')
  }
  if (
    method === 'gcash' &&
    payment.amountReceivedCentavos != null &&
    (!Number.isSafeInteger(payment.amountReceivedCentavos) || payment.amountReceivedCentavos < 0)
  ) {
    throw new Error('Enter a valid GCash amount in whole centavos.')
  }

  const { items, deductions } = resolveSaleLines(cart, products)
  const subtotalCentavos = items.reduce((sum, item) => sum + item.subtotalCentavos, 0)
  const discountCentavos = calculateDiscount(subtotalCentavos, cart.discount)
  const totalCentavos = subtotalCentavos - discountCentavos
  if (method === 'cash' && payment.amountReceivedCentavos < totalCentavos) {
    throw new Error('Amount received is insufficient.')
  }
  if (method === 'gcash' && payment.amountReceivedCentavos != null && payment.amountReceivedCentavos < totalCentavos) {
    throw new Error('GCash amount paid is insufficient for the sale total.')
  }

  if (method === 'gcash') {
    const dup = await checkDuplicateGcashReference({
      storeId: scope.storeId,
      reference: gcashNormalizedRef,
      excludeSaleId: attempt.clientSaleId,
    })
    if (dup.duplicate) {
      throw new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
    }
  }

  const transaction = {
    id: attempt.clientSaleId,
    eventId: attempt.eventId,
    createdAt: attempt.createdAt,
    receiptNumber: attempt.receiptNumber,
    storeId: scope.storeId,
    userId: scope.userId,
    cashier: { ...cashier, id: scope.userId },
    store: { ...store, id: scope.storeId },
    subtotalCentavos, discountCentavos, totalCentavos,
    paymentMethod: method,
    amountReceivedCentavos: method === 'cash' ? payment.amountReceivedCentavos : totalCentavos,
    changeCentavos: method === 'cash' ? payment.amountReceivedCentavos - totalCentavos : 0,
    externalPaymentStatus: method === 'gcash' ? 'verified' : null,
    ...(method === 'gcash'
      ? {
          gcashReference: gcashNormalizedRef,
          gcashNormalizedReference: gcashNormalizedRef,
          gcashSenderName: String(payment.senderName || '').trim(),
          gcashReceiptAt: payment.receiptAt ? String(payment.receiptAt).trim() : null,
        }
      : {}),
    items,
  }
  const completed = await completeLocalSale(transaction, deductions, user, {
    clearActiveCart: !preserveActiveCart,
  })
  emitLocalMutation('sale')
  return completed
}
