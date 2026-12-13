import { describe, expect, it } from 'vitest'
import { baseQuantity, lineSubtotal, normalizeQuantity } from './units'

describe('unit calculations', () => {
  it('deducts bundle conversion in base units', () => { expect(baseQuantity({ quantity: 2, conversionFactor: 12 })).toBe(24) })
  it('supports fractional quantities and centavo subtotals', () => { expect(normalizeQuantity(.5, { allowFraction: true })).toBe(.5); expect(lineSubtotal({ quantity: .5, unitPriceCentavos: 5500 })).toBe(2750) })
  it('supports fractional kilogram and liter amounts', () => {
    const fractionalUnit = { allowFraction: true, label: 'kg' }
    expect(normalizeQuantity(1.5, fractionalUnit)).toBe(1.5)
    expect(normalizeQuantity(0.25, { ...fractionalUnit, label: 'liter' })).toBe(0.25)
    expect(normalizeQuantity(0.5, { ...fractionalUnit, label: 'liter' })).toBe(0.5)
  })
  it('rejects fractional whole-unit quantities', () => { expect(() => normalizeQuantity(1.5, { allowFraction: false, label: 'piece' })).toThrow() })
  it('matches BigInt milli-unit rounding from syncMoney for fractional quantities', () => {
    expect(lineSubtotal({ quantity: 0.3, unitPriceCentavos: 115 })).toBe(35)
    expect(lineSubtotal({ quantity: 0.14, unitPriceCentavos: 1005 })).toBe(141)
    expect(lineSubtotal({ quantity: 0, unitPriceCentavos: 1000 })).toBe(0)
  })
})
