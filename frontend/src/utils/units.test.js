import { describe, expect, it } from 'vitest'
import { baseQuantity, lineSubtotal, normalizeProductUnit, normalizeQuantity } from './units'

describe('unit calculations', () => {
  it('deducts bundle conversion in base units', () => {
    expect(baseQuantity({ quantity: 2, conversionFactor: 12 })).toBe(24)
  })

  it('supports fractional quantities and centavo subtotals', () => {
    expect(normalizeQuantity(0.5, { allowFraction: true })).toBe(0.5)
    expect(lineSubtotal({ quantity: 0.5, unitPriceCentavos: 5500 })).toBe(2750)
  })

  it('supports fractional kilogram and liter amounts', () => {
    const fractionalUnit = { allowFraction: true, label: 'kg' }
    expect(normalizeQuantity(1.5, fractionalUnit)).toBe(1.5)
    expect(normalizeQuantity(0.25, { ...fractionalUnit, label: 'liter' })).toBe(0.25)
    expect(normalizeQuantity(0.5, { ...fractionalUnit, label: 'liter' })).toBe(0.5)
  })

  it('rejects fractional whole-unit quantities', () => {
    expect(() => normalizeQuantity(1.5, { allowFraction: false, label: 'piece' })).toThrow()
  })

  it('matches BigInt milli-unit rounding from syncMoney for fractional quantities', () => {
    expect(lineSubtotal({ quantity: 0.3, unitPriceCentavos: 115 })).toBe(35)
    expect(lineSubtotal({ quantity: 0.14, unitPriceCentavos: 1005 })).toBe(141)
    expect(lineSubtotal({ quantity: 0, unitPriceCentavos: 1000 })).toBe(0)
  })

  it('normalizes unit abbreviations, casing, custom labels, and missing values safely', () => {
    expect(normalizeProductUnit('pc')).toBe('piece')
    expect(normalizeProductUnit('PCS')).toBe('piece')
    expect(normalizeProductUnit('Piece')).toBe('piece')
    expect(normalizeProductUnit('pieces')).toBe('piece')
    expect(normalizeProductUnit('btl')).toBe('bottle')
    expect(normalizeProductUnit('Bottles')).toBe('bottle')
    expect(normalizeProductUnit('Sachets')).toBe('sachet')
    expect(normalizeProductUnit('kilograms')).toBe('kg')
    expect(normalizeProductUnit('L')).toBe('liter')
    expect(normalizeProductUnit('  Roll ')).toBe('roll')
    expect(normalizeProductUnit('Tub')).toBe('tub')
    expect(normalizeProductUnit(null, 'bottle')).toBe('bottle')
    expect(normalizeProductUnit('', '')).toBe('piece')
    expect(normalizeProductUnit(undefined)).toBe('piece')
  })
})
