const invalid = () => { throw Object.assign(new Error('INVALID_PAYLOAD'), { code: 'INVALID_PAYLOAD' }) }
export function decimalPesos(centavos) {
  if (!Number.isSafeInteger(centavos) || centavos < 0 || centavos >= 100_000_000_000_000) invalid()
  const cents = BigInt(centavos)
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}
export function pesoCentavos(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d{1,12}(?:\.\d{1,2})?$/.test(String(value))) invalid()
  const [whole, fraction = ''] = String(value).split('.')
  const cents = Number(BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')))
  decimalPesos(cents)
  return cents
}
// PostgreSQL rounds each aggregated unit line to two decimal pesos.
export function validateSaleMoney(sale) {
  for (const field of ['subtotalCentavos', 'discountCentavos', 'totalCentavos', 'amountReceivedCentavos', 'changeCentavos']) decimalPesos(sale[field])
  const grouped = new Map()
  for (const line of sale.items) {
    decimalPesos(line.unitPriceCentavos)
    const milli = Math.round(line.quantity * 1000)
    if (!Number.isSafeInteger(milli) || milli <= 0 || Math.abs(milli / 1000 - line.quantity) > 1e-9) invalid()
    const prior = grouped.get(line.unitId)
    if (prior && prior.price !== line.unitPriceCentavos) invalid()
    grouped.set(line.unitId, { price: line.unitPriceCentavos, milli: (prior?.milli || 0n) + BigInt(milli) })
  }
  const subtotal = [...grouped.values()].reduce((sum, line) => sum + (BigInt(line.price) * line.milli + 500n) / 1000n, 0n)
  if (subtotal !== BigInt(sale.subtotalCentavos) || sale.totalCentavos !== sale.subtotalCentavos - sale.discountCentavos || sale.amountReceivedCentavos - sale.totalCentavos !== sale.changeCentavos) invalid()
}
