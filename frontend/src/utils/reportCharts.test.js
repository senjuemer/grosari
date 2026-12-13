import { describe, expect, it } from 'vitest'
import { buildDailyReportSeries, buildPaymentBreakdown } from './reportCharts'

describe('report chart data', () => {
  it('builds a complete daily series with sales, discounts, and expenses', () => {
    const today = new Date(2026, 10, 9, 12)
    const yesterday = new Date(2026, 10, 8, 12)
    const series = buildDailyReportSeries(
      [
        { createdAt: yesterday.toISOString(), totalCentavos: 12500, discountCentavos: 500 },
        { createdAt: today.toISOString(), totalCentavos: 30000, discountCentavos: 0 },
      ],
      [{ createdAt: yesterday.toISOString(), amountCentavos: 2500 }],
      3,
      today,
    )

    expect(series).toHaveLength(3)
    expect(series[1]).toMatchObject({ sales: 12500, discounts: 500, expenses: 2500 })
    expect(series[2]).toMatchObject({ sales: 30000, discounts: 0, expenses: 0 })
  })

  it('excludes invalid and out-of-range dates', () => {
    const today = new Date(2026, 10, 9, 12)
    const series = buildDailyReportSeries([
      { createdAt: 'invalid', totalCentavos: 5000 },
      { createdAt: new Date(2026, 10, 1).toISOString(), totalCentavos: 7000 },
    ], [], 7, today)

    expect(series.reduce((sum, day) => sum + day.sales, 0)).toBe(0)
  })

  it('uses Philippine calendar days when report records cross UTC midnight', () => {
    const series = buildDailyReportSeries(
      [
        { createdAt: '2026-11-08T15:59:59.000Z', totalCentavos: 10000 },
        { createdAt: '2026-11-08T16:00:00.000Z', totalCentavos: 25000 },
      ],
      [],
      1,
      new Date('2026-11-08T16:30:00.000Z'),
    )

    expect(series).toHaveLength(1)
    expect(series[0].sales).toBe(25000)
  })

  it('summarizes payment methods and omits empty ones', () => {
    expect(buildPaymentBreakdown([
      { paymentMethod: 'cash', totalCentavos: 10000 },
      { paymentMethod: 'gcash', totalCentavos: 2500 },
      { paymentMethod: 'cash', totalCentavos: 5000 },
    ])).toMatchObject([
      { label: 'Cash', value: 15000 },
      { label: 'GCash', value: 2500 },
    ])
    expect(buildPaymentBreakdown([])).toEqual([])
  })
})
