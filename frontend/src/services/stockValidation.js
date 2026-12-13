export function toMilli(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return NaN
  return Math.round(parsed * 1000)
}

export function fromMilli(milli) {
  if (!Number.isFinite(milli)) return 0
  return Math.round(milli) / 1000
}

export function formatStockQuantity(quantity) {
  const rounded = Math.round(Number(quantity || 0) * 1000) / 1000
  if (!Number.isFinite(rounded)) return '0'
  return String(rounded)
}

export function getLowStockThreshold(product) {
  if (product?.reorderLevel === null || product?.reorderLevel === undefined || product?.reorderLevel === '') {
    return null
  }
  const productReorder = Number(product.reorderLevel)
  if (Number.isFinite(productReorder) && productReorder > 0) return productReorder
  return null
}

export function getAvailableBaseMilli(product) {
  if (!product) return 0
  const milli = toMilli(product.stockBase ?? product.stock ?? 0)
  if (!Number.isFinite(milli) || milli <= 0) return 0
  return milli
}

export function getCartProductBaseMilli(cart, productId, excludeKey = null) {
  if (!productId || !Array.isArray(cart?.items)) return 0
  return cart.items.reduce((sum, line) => {
    if (line.productId !== productId) return sum
    if (excludeKey && line.key === excludeKey) return sum
    const factor = Number(line.conversionFactor || 1)
    const qty = Number(line.quantity || 0)
    const lineMilli = toMilli(qty * factor)
    return sum + (Number.isFinite(lineMilli) && lineMilli > 0 ? lineMilli : 0)
  }, 0)
}

export function getRemainingBaseMilli(product, cart, excludeKey = null) {
  return Math.max(0, getAvailableBaseMilli(product) - getCartProductBaseMilli(cart, product?.id, excludeKey))
}

export function getMaxUnitQuantityForCart(product, unit, cart, excludeKey = null) {
  const factorMilli = toMilli(unit?.factor ?? 1)
  if (!product || !unit || !Number.isFinite(factorMilli) || factorMilli <= 0) return 0
  const remainingBaseMilli = getRemainingBaseMilli(product, cart, excludeKey)
  if (remainingBaseMilli <= 0) return 0
  if (!unit.allowFraction) {
    return Math.floor(remainingBaseMilli / factorMilli)
  }
  return Math.floor((remainingBaseMilli * 1000) / factorMilli) / 1000
}

function unitNoun(count) {
  return Number(count) === 1 ? 'unit' : 'units'
}

export function validateCartAddition({ product, unit, addQuantity = 1, cart }) {
  if (!product) {
    return { ok: false, code: 'PRODUCT_NOT_FOUND', message: 'Product not found.', maxAllowed: 0 }
  }
  if (!unit || !Number.isFinite(Number(unit.factor)) || Number(unit.factor) <= 0) {
    return {
      ok: false,
      code: 'INVALID_UNIT',
      message: `A valid unit conversion is not available for ${product.name}.`,
      maxAllowed: 0,
    }
  }

  const parsedAdd = Number(addQuantity)
  if (!Number.isFinite(parsedAdd) || parsedAdd <= 0) {
    return { ok: false, code: 'INVALID_QUANTITY', message: 'Quantity must be greater than zero.', maxAllowed: 0 }
  }
  if (!unit.allowFraction && !Number.isInteger(parsedAdd)) {
    return { ok: false, code: 'FRACTION_NOT_ALLOWED', message: `${unit.label} must use a whole quantity.`, maxAllowed: 0 }
  }

  const normalizedAdd = Math.round(parsedAdd * 1000) / 1000
  const availableBaseMilli = getAvailableBaseMilli(product)
  if (availableBaseMilli <= 0) {
    return {
      ok: false,
      code: 'OUT_OF_STOCK',
      message: `Out of stock. ${product.name} has 0 units available.`,
      availableInUnit: 0,
      remainingInUnit: 0,
      maxAllowed: 0,
    }
  }

  const factorMilli = toMilli(unit.factor)
  const inCartBaseMilli = getCartProductBaseMilli(cart, product.id)
  const remainingBaseMilli = Math.max(0, availableBaseMilli - inCartBaseMilli)
  const availableInUnit = !unit.allowFraction
    ? Math.floor(availableBaseMilli / factorMilli)
    : Math.floor((availableBaseMilli * 1000) / factorMilli) / 1000
  const remainingInUnit = getMaxUnitQuantityForCart(product, unit, cart)
  const addBaseMilli = toMilli(normalizedAdd * Number(unit.factor))

  if (addBaseMilli > remainingBaseMilli) {
    if (remainingBaseMilli <= 0) {
      return {
        ok: false,
        code: 'MAX_IN_CART',
        message: `Insufficient stock. Only ${formatStockQuantity(availableInUnit)} ${unitNoun(availableInUnit)} ${availableInUnit === 1 ? 'is' : 'are'} available, and all ${formatStockQuantity(availableInUnit)} ${availableInUnit === 1 ? 'is' : 'are'} already in your cart.`,
        availableInUnit,
        remainingInUnit: 0,
        maxAllowed: 0,
      }
    }
    if (remainingInUnit <= 0) {
      return {
        ok: false,
        code: 'INSUFFICIENT_STOCK',
        message: `Insufficient stock. Only ${formatStockQuantity(fromMilli(remainingBaseMilli))} ${product.baseUnit || 'unit'} remaining after items already in cart.`,
        availableInUnit,
        remainingInUnit: 0,
        maxAllowed: 0,
      }
    }
    return {
      ok: false,
      code: 'INSUFFICIENT_STOCK',
      message: `Only ${formatStockQuantity(remainingInUnit)} more ${unitNoun(remainingInUnit)} can be added.`,
      availableInUnit,
      remainingInUnit,
      maxAllowed: remainingInUnit,
    }
  }

  return {
    ok: true,
    code: 'OK',
    normalizedAdd,
    availableInUnit,
    remainingInUnit,
    remainingAfterAdd: Math.max(0, Math.round((remainingInUnit - normalizedAdd) * 1000) / 1000),
  }
}

export function validateCartQuantityUpdate({ product, unit, nextQuantity, cart, lineKey }) {
  if (!product) {
    return { ok: false, code: 'PRODUCT_NOT_FOUND', message: 'Product not found.', maxAllowed: 0 }
  }
  const effectiveUnit = unit || {
    label: 'unit',
    factor: 1,
    allowFraction: false,
  }
  if (!Number.isFinite(Number(effectiveUnit.factor)) || Number(effectiveUnit.factor) <= 0) {
    return {
      ok: false,
      code: 'INVALID_UNIT',
      message: `A valid unit conversion is not available for ${product.name}.`,
      maxAllowed: 0,
    }
  }

  const parsedNext = Number(nextQuantity)
  if (!Number.isFinite(parsedNext) || parsedNext <= 0) {
    return { ok: false, code: 'INVALID_QUANTITY', message: 'Quantity must be greater than zero.', maxAllowed: 0 }
  }
  if (!effectiveUnit.allowFraction && !Number.isInteger(parsedNext)) {
    return {
      ok: false,
      code: 'FRACTION_NOT_ALLOWED',
      message: `${effectiveUnit.label || 'This unit'} must use a whole quantity.`,
      maxAllowed: 0,
    }
  }

  const normalizedNext = Math.round(parsedNext * 1000) / 1000
  const availableBaseMilli = getAvailableBaseMilli(product)
  const maxAllowed = getMaxUnitQuantityForCart(product, effectiveUnit, cart, lineKey)

  if (availableBaseMilli <= 0) {
    return {
      ok: false,
      code: 'OUT_OF_STOCK',
      message: `Out of stock. ${product.name} has 0 units available.`,
      maxAllowed: 0,
    }
  }

  const nextBaseMilli = toMilli(normalizedNext * Number(effectiveUnit.factor))
  const remainingBaseMilli = getRemainingBaseMilli(product, cart, lineKey)

  if (nextBaseMilli > remainingBaseMilli) {
    const otherCartBaseMilli = getCartProductBaseMilli(cart, product.id, lineKey)
    if (otherCartBaseMilli > 0) {
      return {
        ok: false,
        code: 'INSUFFICIENT_STOCK',
        message: `Insufficient stock. Only ${formatStockQuantity(maxAllowed)} ${unitNoun(maxAllowed)} available for this line (${formatStockQuantity(fromMilli(otherCartBaseMilli))} ${product.baseUnit || 'unit'} already in cart).`,
        maxAllowed,
      }
    }
    return {
      ok: false,
      code: 'INSUFFICIENT_STOCK',
      message: `Insufficient stock. Only ${formatStockQuantity(maxAllowed)} ${unitNoun(maxAllowed)} ${maxAllowed === 1 ? 'is' : 'are'} available.`,
      maxAllowed,
    }
  }

  return {
    ok: true,
    code: 'OK',
    normalizedQuantity: normalizedNext,
    maxAllowed,
  }
}

export function validateCartAgainstCatalog(cart, products) {
  const items = Array.isArray(cart?.items) ? cart.items : []
  const productById = new Map((products || []).map((item) => [item.id, item]))
  const requestedBaseByProduct = new Map()
  const issues = []
  const byKey = {}

  for (const line of items) {
    const lineBaseMilli = toMilli(Number(line.quantity || 0) * Number(line.conversionFactor || 1))
    requestedBaseByProduct.set(
      line.productId,
      (requestedBaseByProduct.get(line.productId) || 0) + (Number.isFinite(lineBaseMilli) ? lineBaseMilli : 0),
    )
  }

  for (const line of items) {
    const product = productById.get(line.productId)
    if (!product) {
      const issue = {
        key: line.key,
        productId: line.productId,
        name: line.name,
        reason: 'missing',
        message: `${line.name} is no longer available in the store catalog.`,
      }
      issues.push(issue)
      byKey[line.key] = issue
      continue
    }

    const availableBaseMilli = getAvailableBaseMilli(product)
    const totalRequestedMilli = requestedBaseByProduct.get(line.productId) || 0
    if (totalRequestedMilli > availableBaseMilli) {
      const unitObj = {
        factor: line.conversionFactor || 1,
        allowFraction: Boolean(line.allowFraction),
        label: line.unitLabel || product.baseUnit || 'unit',
      }
      const maxAllowed = getMaxUnitQuantityForCart(product, unitObj, cart, line.key)
      const reason = availableBaseMilli <= 0 ? 'out_of_stock' : 'insufficient_stock'
      const message = availableBaseMilli <= 0
        ? `Out of stock: ${line.name} has 0 units available. Remove it before checkout.`
        : `Insufficient stock for ${line.name}: ${formatStockQuantity(fromMilli(totalRequestedMilli))} ${product.baseUnit || 'units'} in cart, only ${formatStockQuantity(fromMilli(availableBaseMilli))} available.`
      const issue = {
        key: line.key,
        productId: line.productId,
        name: line.name,
        reason,
        availableBase: fromMilli(availableBaseMilli),
        requestedBase: fromMilli(totalRequestedMilli),
        maxAllowed,
        message,
      }
      issues.push(issue)
      byKey[line.key] = issue
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    byKey,
  }
}

export function getProductStockStatus(product, cart, unit = null) {
  const availableBaseMilli = getAvailableBaseMilli(product)
  const inCartBaseMilli = getCartProductBaseMilli(cart, product?.id)
  const remainingBaseMilli = Math.max(0, availableBaseMilli - inCartBaseMilli)
  const effectiveUnit = unit || product?.units?.[0] || { factor: 1, allowFraction: false, label: product?.baseUnit || 'unit' }
  const factorMilli = toMilli(effectiveUnit.factor ?? 1)
  const safeFactorMilli = Number.isFinite(factorMilli) && factorMilli > 0 ? factorMilli : 1000
  const maxUnitQty = getMaxUnitQuantityForCart(product, effectiveUnit, cart)
  const inCartInUnit = Math.round(((inCartBaseMilli * 1000) / safeFactorMilli)) / 1000
  const threshold = getLowStockThreshold(product)
  const outOfStock = availableBaseMilli <= 0
  const maxedOutInCart = !outOfStock && maxUnitQty <= 0 && inCartBaseMilli > 0
  const lowStock = !outOfStock && threshold !== null && fromMilli(availableBaseMilli) <= threshold

  return {
    availableBase: fromMilli(availableBaseMilli),
    inCartBase: fromMilli(inCartBaseMilli),
    remainingBase: fromMilli(remainingBaseMilli),
    inCartInUnit,
    remainingInUnit: maxUnitQty,
    maxUnitQty,
    outOfStock,
    maxedOutInCart,
    lowStock,
    threshold,
    canAddDefault: !outOfStock && maxUnitQty > 0,
  }
}
