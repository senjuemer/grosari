export const formatPeso = (centavos = 0) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(centavos / 100)

export const pesosToCentavos = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) throw new Error('Enter a valid amount.')
  return Math.round((number + Number.EPSILON) * 100)
}

export const calculateDiscount = (subtotal, discount = { type: 'fixed', value: 0 }) => {
  const safeSubtotal = Math.max(0, Number.isFinite(Number(subtotal)) ? Number(subtotal) : 0)
  const numericValue = Number(discount?.value)
  if (!Number.isFinite(numericValue) || numericValue <= 0) return 0
  const raw = discount?.type === 'percent'
    ? Math.round((safeSubtotal * Math.min(numericValue, 100)) / 100)
    : pesosToCentavos(numericValue)
  return Math.min(raw, safeSubtotal)
}
