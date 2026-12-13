// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import AnalyticsCharts from './AnalyticsCharts'

afterEach(cleanup)

describe('report analytics charts', () => {
  it('shows a clear empty state instead of zero-value sales charts', () => {
    render(<AnalyticsCharts snapshot={{
      range: { label: 'Today' },
      charts: { dailySeries: [], weeklySeries: [], paymentBreakdown: [] },
      kpis: {},
    }} />)

    expect(screen.getAllByText(/No sales in this date range/i)).toHaveLength(2)
    expect(screen.queryByRole('img', { name: /sales line chart/i })).toBeNull()
    expect(screen.queryByRole('img', { name: /sales and discounts bar chart/i })).toBeNull()
  })

  it('exposes interactive points with peso-formatted values for report records', () => {
    render(<AnalyticsCharts snapshot={{
      range: { label: 'November 9, 2026' },
      charts: {
        dailySeries: [{
          dateKey: '2026-11-09',
          label: 'Nov 9',
          salesCentavos: 12500,
          discountsCentavos: 0,
          expensesCentavos: 0,
        }],
        weeklySeries: [{ label: 'Nov 9', salesCentavos: 12500, discountsCentavos: 0 }],
        paymentBreakdown: [{ label: 'Cash', count: 1, valueCentavos: 12500 }],
      },
      kpis: { totalDiscountsCentavos: 0, gcashServiceFeesCentavos: 0 },
    }} />)

    fireEvent.click(screen.getByRole('button', { name: /2026/i }))
    expect(screen.getByRole('status').textContent).toContain('₱125.00')
  })
})
