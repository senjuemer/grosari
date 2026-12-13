const businessDateFormatter = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Manila',
})

function dateKey(date) {
  const parts = businessDateFormatter.formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function addDaysToKey(key, days) {
  const date = new Date(`${key}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function buildDailyReportSeries(sales, expenses, days, today = new Date()) {
  const startKey = addDaysToKey(dateKey(today), 1 - days)

  const seriesByDate = new Map()
  for (let offset = 0; offset < days; offset += 1) {
    const key = addDaysToKey(startKey, offset)
    seriesByDate.set(key, {
      date: new Date(`${key}T12:00:00+08:00`),
      sales: 0,
      discounts: 0,
      expenses: 0,
    })
  }

  sales.forEach((sale) => {
    const date = new Date(sale.createdAt)
    if (Number.isNaN(date.getTime())) return
    const day = seriesByDate.get(dateKey(date))
    if (!day) return
    day.sales += Number(sale.totalCentavos) || 0
    day.discounts += Number(sale.discountCentavos) || 0
  })

  expenses.forEach((expense) => {
    const date = new Date(expense.createdAt)
    if (Number.isNaN(date.getTime())) return
    const day = seriesByDate.get(dateKey(date))
    if (day) day.expenses += Number(expense.amountCentavos) || 0
  })

  return [...seriesByDate.values()]
}

export function buildPaymentBreakdown(sales) {
  return [
    { label: 'Cash', value: sales.filter((sale) => sale.paymentMethod === 'cash').reduce((total, sale) => total + (Number(sale.totalCentavos) || 0), 0), color: '#047857' },
    { label: 'GCash', value: sales.filter((sale) => sale.paymentMethod === 'gcash').reduce((total, sale) => total + (Number(sale.totalCentavos) || 0), 0), color: '#0ea5e9' },
  ].filter((item) => item.value > 0)
}
