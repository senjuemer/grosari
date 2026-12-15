import { toMilli } from '../services/stockValidation'

const UNIT_SYNONYMS = Object.freeze({
  pc: 'piece',
  pcs: 'piece',
  piece: 'piece',
  pieces: 'piece',
  ea: 'piece',
  each: 'piece',
  unit: 'piece',
  units: 'piece',
  pack: 'pack',
  packs: 'pack',
  pkt: 'pack',
  pkts: 'pack',
  packet: 'pack',
  packets: 'pack',
  box: 'box',
  boxes: 'box',
  bx: 'box',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  l: 'liter',
  liter: 'liter',
  liters: 'liter',
  litre: 'liter',
  litres: 'liter',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  bottle: 'bottle',
  bottles: 'bottle',
  btl: 'bottle',
  btls: 'bottle',
  can: 'can',
  cans: 'can',
  sachet: 'sachet',
  sachets: 'sachet',
  tray: 'tray',
  trays: 'tray',
  sack: 'sack',
  sacks: 'sack',
  bundle: 'bundle',
  bundles: 'bundle',
  dozen: 'dozen',
  dozens: 'dozen',
  doz: 'dozen',
})

/**
 * Normalizes unit strings across POS checkout, outbox repair, and backend sync.
 * Maps common variants to canonical unit names, preserves custom non-empty labels,
 * and falls back cleanly instead of rejecting items with UNMAPPED_PRODUCT_UNIT.
 */
export function normalizeProductUnit(rawUnit, fallbackUnit = 'piece', _depth = 0) {
  const cleaned = typeof rawUnit === 'string'
    ? rawUnit.trim().toLowerCase().replace(/\s+/g, ' ')
    : ''
  if (!cleaned) {
    if (_depth >= 1) return 'piece'
    return normalizeProductUnit(fallbackUnit, 'piece', _depth + 1)
  }
  return UNIT_SYNONYMS[cleaned] || cleaned
}

export const findUnit = (product, unitId) => product.units.find((unit) => unit.id === unitId)
export const lineSubtotal = (line) => {
  const rawUnitPrice = Number(
    line?.unitPriceCentavos
    ?? line?.priceCentavos
    ?? (line?.unitPrice != null ? Math.round(Number(line.unitPrice) * 100) : NaN),
  )
  const unitPrice = Number.isFinite(rawUnitPrice) ? Math.round(rawUnitPrice) : NaN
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
