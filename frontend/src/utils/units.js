import { toMilli } from '../services/stockValidation'

export const findUnit = (product, unitId) => product.units.find((unit) => unit.id === unitId)
export const lineSubtotal = (line) => {
  const unitPrice = Number(line?.unitPriceCentavos)
  const qtyMilli = toMilli(line?.quantity ?? 0)
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 0 || !Number.isFinite(qtyMilli) || qtyMilli <= 0) return 0
  return Number((BigInt(unitPrice) * BigInt(qtyMilli) + 500n) / 1000n)
}
export const baseQuantity = (line) => line.quantity * line.conversionFactor
export const availableForUnit = (product, unitId) => product.stockBase / findUnit(product, unitId).factor
export const normalizeQuantity = (value, unit) => {
  const quantity = Number(value)
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Quantity must be greater than zero.')
  if (!unit.allowFraction && !Number.isInteger(quantity)) throw new Error(`${unit.label} must use a whole quantity.`)
  return Math.round(quantity * 1000) / 1000
}
