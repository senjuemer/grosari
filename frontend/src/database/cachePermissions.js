// Cache reads enforce the same own-sale and cost visibility as the SQL policies.
// IndexedDB itself is not a security boundary against access to a browser profile.
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]))
const productFields = ['id', 'storeId', 'variantId', 'serverVariantId', 'catalogProductId', 'sku', 'barcode', 'name', 'description', 'category', 'stockBase', 'stockVersion', 'version', 'baseUnit', 'unit', 'unitCode', 'supplier', 'reorderLevel', 'expirationDate', 'image', 'imageUrl', 'image_url', 'imagePath', 'emoji', 'updatedAt', 'archivedAt', 'deleted', 'authoritativeStockBase', 'pendingDeductionMilli', 'stockConflict']
const unitFields = ['id', 'serverUnitId', 'serverVariantId', 'label', 'factor', 'priceCentavos', 'allowFraction', 'step', 'unitId', 'unitCode']
const saleFields = ['id', 'storeId', 'userId', 'actorId', 'eventId', 'operationId', 'serverSaleId', 'createdAt', 'receiptNumber', 'serverReceiptNumber', 'subtotalCentavos', 'discountCentavos', 'totalCentavos', 'paymentMethod', 'amountReceivedCentavos', 'changeCentavos', 'customerId', 'customerName', 'initialPaymentCentavos', 'initialPaymentMethod', 'creditPrincipalCentavos', 'dueOn', 'syncStatus', 'stockWarning', 'externalPaymentStatus']
const itemFields = ['key', 'productId', 'name', 'emoji', 'unitId', 'unit', 'unitLabel', 'unitPriceCentavos', 'conversionFactor', 'quantity', 'subtotalCentavos', 'allowFraction', 'step', 'quantityStep', 'baseQuantity']

export function visibleProduct(record, role) {
  if (role === 'owner') return record
  return { ...pick(record, [...productFields, 'defaultUnitId', 'barcodes']), ...(Array.isArray(record.units) ? { units: record.units.map(unit => pick(unit, unitFields)) } : {}) }
}

export function visibleSale(record, scope) {
  if (scope.storeRole === 'owner') return record
  if ((record.actorId || record.userId) !== scope.userId) return null
  return {
    ...pick(record, saleFields),
    ...(record.store ? { store: pick(record.store, ['id', 'name', 'address', 'contact', 'message']) } : {}),
    ...(record.cashier ? { cashier: pick(record.cashier, ['id', 'name']) } : {}),
    ...(Array.isArray(record.items) ? { items: record.items.map(item => pick(item, itemFields)) } : {}),
  }
}

export function requireOwner(scope) {
  if (scope.storeRole !== 'owner') throw new Error('Owner permission required.')
}
