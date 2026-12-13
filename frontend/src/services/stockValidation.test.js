import { describe, expect, it } from 'vitest'
import {
  getMaxUnitQuantityForCart,
  getProductStockStatus,
  validateCartAddition,
  validateCartAgainstCatalog,
  validateCartQuantityUpdate,
} from './stockValidation'

const kopiko = {
  id: 'prod-kopiko',
  name: 'KOPIKO Blanca',
  baseUnit: 'pack',
  stockBase: 2,
  reorderLevel: 10,
  units: [
    { id: 'u-pack', label: 'Pack', factor: 1, allowFraction: false, priceCentavos: 1500 },
    { id: 'u-box', label: 'Box (10)', factor: 10, allowFraction: false, priceCentavos: 14000 },
  ],
}

const rice = {
  id: 'prod-rice',
  name: 'Sinandomeng Rice',
  baseUnit: 'kg',
  stockBase: 6,
  reorderLevel: 5,
  units: [
    { id: 'u-kg', label: 'Kilogram', factor: 1, allowFraction: true, step: 0.25, priceCentavos: 5500 },
    { id: 'u-sack5', label: '5 kg Sack', factor: 5, allowFraction: false, priceCentavos: 26500 },
  ],
}

describe('stockValidation', () => {
  it('enforces stock limit of 2 and emits exact message when all stock is in cart', () => {
    const emptyCart = { items: [] }
    const step1 = validateCartAddition({ product: kopiko, unit: kopiko.units[0], addQuantity: 1, cart: emptyCart })
    expect(step1.ok).toBe(true)
    expect(step1.remainingAfterAdd).toBe(1)

    const cartWith2 = {
      items: [{ key: 'prod-kopiko:u-pack', productId: 'prod-kopiko', unitId: 'u-pack', conversionFactor: 1, quantity: 2 }],
    }
    const step3 = validateCartAddition({ product: kopiko, unit: kopiko.units[0], addQuantity: 1, cart: cartWith2 })
    expect(step3.ok).toBe(false)
    expect(step3.code).toBe('MAX_IN_CART')
    expect(step3.message).toBe('Insufficient stock. Only 2 units are available, and all 2 are already in your cart.')
  })

  it('rejects partial excess additions with exact remaining count message', () => {
    const prod5 = { ...kopiko, stockBase: 5 }
    const cartWith3 = {
      items: [{ key: 'prod-kopiko:u-pack', productId: 'prod-kopiko', unitId: 'u-pack', conversionFactor: 1, quantity: 3 }],
    }
    const check = validateCartAddition({ product: prod5, unit: prod5.units[0], addQuantity: 3, cart: cartWith3 })
    expect(check.ok).toBe(false)
    expect(check.code).toBe('INSUFFICIENT_STOCK')
    expect(check.message).toBe('Only 2 more units can be added.')
  })

  it('blocks zero stock additions and reports out-of-stock status', () => {
    const emptyProduct = { ...kopiko, stockBase: 0 }
    const status = getProductStockStatus(emptyProduct, { items: [] }, emptyProduct.units[0])
    expect(status.outOfStock).toBe(true)
    expect(status.canAddDefault).toBe(false)

    const attempt = validateCartAddition({ product: emptyProduct, unit: emptyProduct.units[0], addQuantity: 1, cart: { items: [] } })
    expect(attempt.ok).toBe(false)
    expect(attempt.code).toBe('OUT_OF_STOCK')
    expect(attempt.message).toMatch(/Out of stock/i)
  })

  it('rejects direct cart quantity entry exceeding stock and preserves maxAllowed', () => {
    const cart = {
      items: [{ key: 'prod-kopiko:u-pack', productId: 'prod-kopiko', unitId: 'u-pack', conversionFactor: 1, quantity: 1 }],
    }
    const check = validateCartQuantityUpdate({
      product: kopiko,
      unit: kopiko.units[0],
      nextQuantity: 10,
      cart,
      lineKey: 'prod-kopiko:u-pack',
    })
    expect(check.ok).toBe(false)
    expect(check.maxAllowed).toBe(2)

    const negative = validateCartQuantityUpdate({
      product: kopiko,
      unit: kopiko.units[0],
      nextQuantity: -1,
      cart,
      lineKey: 'prod-kopiko:u-pack',
    })
    expect(negative.ok).toBe(false)

    const fractionWholeUnit = validateCartQuantityUpdate({
      product: kopiko,
      unit: kopiko.units[0],
      nextQuantity: 1.5,
      cart,
      lineKey: 'prod-kopiko:u-pack',
    })
    expect(fractionWholeUnit.ok).toBe(false)
  })

  it('combines converted units across cart lines for the same product', () => {
    const cart = {
      items: [{ key: 'prod-rice:u-sack5', productId: 'prod-rice', unitId: 'u-sack5', conversionFactor: 5, quantity: 1 }],
    }
    // 6 kg total, 5 kg already in cart as 1 sack => only 1 kg remaining!
    expect(getMaxUnitQuantityForCart(rice, rice.units[0], cart)).toBe(1)

    const add2Kg = validateCartAddition({ product: rice, unit: rice.units[0], addQuantity: 2, cart })
    expect(add2Kg.ok).toBe(false)
    expect(add2Kg.message).toBe('Only 1 more unit can be added.')

    const add1Kg = validateCartAddition({ product: rice, unit: rice.units[0], addQuantity: 1, cart })
    expect(add1Kg.ok).toBe(true)
  })

  it('flags cart lines when catalog stock decreases below cart quantity', () => {
    const cart = {
      items: [{ key: 'prod-kopiko:u-pack', productId: 'prod-kopiko', name: 'KOPIKO Blanca', unitId: 'u-pack', conversionFactor: 1, quantity: 2 }],
    }
    const droppedCatalog = [{ ...kopiko, stockBase: 1 }]
    const result = validateCartAgainstCatalog(cart, droppedCatalog)
    expect(result.valid).toBe(false)
    expect(result.issues).toHaveLength(1)
    expect(result.byKey['prod-kopiko:u-pack'].reason).toBe('insufficient_stock')

    const zeroCatalog = [{ ...kopiko, stockBase: 0 }]
    const zeroResult = validateCartAgainstCatalog(cart, zeroCatalog)
    expect(zeroResult.valid).toBe(false)
    expect(zeroResult.byKey['prod-kopiko:u-pack'].reason).toBe('out_of_stock')
  })

  it('uses only product-specific reorderLevel with zero global default fallback', () => {
    const noThreshold = { ...kopiko, stockBase: 3, reorderLevel: null }
    const noThresholdStatus = getProductStockStatus(noThreshold, { items: [] })
    expect(noThresholdStatus.threshold).toBeNull()
    expect(noThresholdStatus.lowStock).toBe(false)
    expect(noThresholdStatus.outOfStock).toBe(false)

    const customThreshold3 = { ...kopiko, stockBase: 2, reorderLevel: 3 }
    expect(getProductStockStatus(customThreshold3, { items: [] }).lowStock).toBe(true)

    const healthy8of5 = { ...kopiko, stockBase: 8, reorderLevel: 5 }
    expect(getProductStockStatus(healthy8of5, { items: [] }).lowStock).toBe(false)
  })
})
