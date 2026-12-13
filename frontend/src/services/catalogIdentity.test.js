import { expect, it } from 'vitest'
import { defaultSellingUnit, lookupSellingUnit } from './catalogIdentity'
import { findUnit } from '../utils/units'
import { db, getStoreCatalog } from '../database/localDb'
import { finalizeSale } from './sales'

const product = { id: 'rice', storeId: 'A', sku: 'rice', defaultUnitId: 'kg', units: [{ id: 'sack', factor: 50 }, { id: 'kg', factor: 1, allowFraction: true }], barcodes: [{ barcode: 'sack-code', unitId: 'sack' }, { barcode: 'kg-code', unitId: 'kg' }] }
it('uses an explicit default and scans sacks and kilograms independently of array order', () => {
  expect(defaultSellingUnit(product).id).toBe('kg')
  expect(lookupSellingUnit([product], 'A', 'sack-code').unit.factor).toBe(50)
  expect(lookupSellingUnit([product], 'A', 'kg-code').unit.factor).toBe(1)
  expect(findUnit(product, 'nonexistent')).toBeUndefined()
})
it('scans piece and bundle aliases, retaining exact selling unit IDs', () => {
  const pieces = { ...product, units: [{ id: 'bundle', factor: 12 }, { id: 'piece', factor: 1 }], defaultUnitId: 'piece', barcodes: [{ barcode: 'bundle-code', unitId: 'bundle' }, { barcode: 'piece-code', unitId: 'piece' }] }
  expect(lookupSellingUnit([pieces], 'A', 'bundle-code').unit.factor).toBe(12)
  expect(lookupSellingUnit([pieces], 'A', 'piece-code').unit.id).toBe('piece')
})
it('rejects ambiguous, unknown, archived and cross-store mappings', () => {
  expect(() => lookupSellingUnit([product, { ...product, id: 'duplicate' }], 'A', 'kg-code')).toThrow()
  expect(() => lookupSellingUnit([product], 'B', 'kg-code')).toThrow()
  expect(() => lookupSellingUnit([{ ...product, archivedAt: 'now' }], 'A', 'kg-code')).toThrow()
  expect(() => lookupSellingUnit([product], 'A', 'unknown')).toThrow()
  expect(defaultSellingUnit({ units: [{ id: 'x', factor: 12 }] })).toBeUndefined()
})
it('preserves a scanned sack unit through offline checkout and deducts the exact base quantity', async () => {
  const user = { id: 'owner', storeId: 'A', storeRole: 'owner' }
  await db.delete(); await db.open()
  try {
    await db.storeProducts.put({ ...product, stockBase: 100, units: product.units.map(unit => ({ ...unit, label: unit.id, priceCentavos: unit.factor * 1000 })) })
    const products = await getStoreCatalog(user)
    const { product: selected, unit } = lookupSellingUnit(products, user.storeId, 'sack-code')
    const receipt = await finalizeSale({ user, products, cart: { items: [{ key: 'rice:sack', productId: selected.id, unitId: unit.id, name: 'Rice', quantity: 1, conversionFactor: unit.factor, unitPriceCentavos: unit.priceCentavos }], discount: { type: 'fixed', value: 0 } }, payment: { method: 'cash', amountReceivedCentavos: 50000 } })
    expect(receipt.items[0]).toMatchObject({ unitId: 'sack', conversionFactor: 50 })
    expect(receipt.totalCentavos).toBe(50000)
    expect((await db.storeProducts.get(['A', 'rice'])).stockBase).toBe(50)
    expect((await db.pendingSync.toArray())[0].payload.items[0].unitId).toBe('sack')
  } finally { await db.delete() }
})
