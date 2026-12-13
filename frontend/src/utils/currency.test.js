import { describe, expect, it } from 'vitest'
import { calculateDiscount, pesosToCentavos } from './currency'

describe('money helpers', () => {
  it('converts pesos without floating-point drift', () => { expect(pesosToCentavos(27.5)).toBe(2750); expect(pesosToCentavos(0.1 + 0.2)).toBe(30) })
  it('caps percent and fixed discounts at subtotal', () => { expect(calculateDiscount(10000, { type: 'percent', value: 10 })).toBe(1000); expect(calculateDiscount(1000, { type: 'fixed', value: 20 })).toBe(1000) })
  it('guards calculateDiscount against negative, empty, null, or non-finite inputs', () => {
    expect(calculateDiscount(10000, { type: 'fixed', value: '-5' })).toBe(0)
    expect(calculateDiscount(10000, { type: 'fixed', value: -5 })).toBe(0)
    expect(calculateDiscount(10000, { type: 'percent', value: '-10' })).toBe(0)
    expect(calculateDiscount(10000, { type: 'fixed', value: 'NaN' })).toBe(0)
    expect(calculateDiscount(10000, { type: 'fixed', value: Infinity })).toBe(0)
    expect(calculateDiscount(10000, { type: 'fixed', value: '' })).toBe(0)
    expect(calculateDiscount(10000, null)).toBe(0)
    expect(calculateDiscount(10000, undefined)).toBe(0)
  })
})
