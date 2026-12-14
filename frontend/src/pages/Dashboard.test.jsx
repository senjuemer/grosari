// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  loadStoreAnalyticsDataset: vi.fn(),
  sync: vi.fn(),
}))
const user = { id: 'dashboard-owner', storeId: 'dashboard-store', storeRole: 'owner', role: 'admin', storeName: 'Local Store' }
const dataset = {
  isOwner: true,
  hosted: false,
  online: true,
  pendingCount: 0,
  lastSyncedAt: null,
  store: { id: user.storeId, name: user.storeName },
  products: [{ id: 'product-1', name: 'Rice', category: 'Grocery', costCentavos: 10000, stockBase: 8, reorderLevel: 3, baseUnit: 'kg', units: [{ priceCentavos: 12000 }] }],
  sales: [],
  customers: [],
  gcash: [],
  eload: [],
  expenses: [],
  creditDebts: [],
  creditPayments: [],
  stockMovements: [],
  memberships: [],
}

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user }) }))
vi.mock('../services/storeProfile', () => ({ useStoreProfile: () => ({ storeName: user.storeName }) }))
vi.mock('../services/analyticsData', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    loadStoreAnalyticsDataset: mocks.loadStoreAnalyticsDataset,
  }
})
vi.mock('../services/sync', () => ({
  isHostedSyncEnabled: () => false,
  syncService: { sync: mocks.sync, pendingCount: vi.fn().mockResolvedValue(0) },
}))
vi.mock('../components/analytics/DashboardAnalytics', () => ({
  default: ({ snapshot }) => <p>Sales overview for {snapshot.range.label}</p>,
}))

import Dashboard from './Dashboard'

function renderDashboard() {
  return render(<MemoryRouter><Dashboard /></MemoryRouter>)
}

describe('Dashboard summary presentation', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('uses a concise set of supported metrics, defaults Date Range to Today without Asia/Manila text, and exposes all 6 dropdown options', async () => {
    mocks.loadStoreAnalyticsDataset.mockResolvedValue(dataset)
    const { container } = renderDashboard()

    expect(await screen.findByText('Total Sales')).toBeTruthy()
    expect(screen.getByText('Transactions')).toBeTruthy()
    expect(screen.getByText('Average Sale')).toBeTruthy()
    expect(screen.getByText('Total Expenses')).toBeTruthy()
    expect(screen.getByText('Inventory')).toBeTruthy()
    expect(screen.getByText('Low-Stock Products')).toBeTruthy()
    expect(screen.queryByText('Gross Profit')).toBeNull()
    expect(screen.getByText(/No completed sales in this date range/i)).toBeTruthy()
    expect(await screen.findByText(/Sales overview for/i)).toBeTruthy()

    expect(container.textContent).not.toMatch(/Asia\/Manila/i)

    const dropdownBtn = screen.getByRole('button', { name: 'Date range: Today' })
    expect(dropdownBtn).toBeTruthy()
    fireEvent.click(dropdownBtn)

    const optionLabels = screen.getAllByRole('menuitemradio').map((el) => el.textContent.trim())
    expect(optionLabels).toEqual(['Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days', 'This Month', 'Custom Range'])

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Custom Range' }))
    expect(screen.getByLabelText('Custom start date')).toBeTruthy()
    expect(screen.getByLabelText('Custom end date')).toBeTruthy()
  })

  it('surfaces data-loading failures and retries without showing fabricated zero metrics', async () => {
    mocks.loadStoreAnalyticsDataset
      .mockRejectedValueOnce(new Error('local database unavailable'))
      .mockResolvedValueOnce(dataset)
    renderDashboard()

    expect((await screen.findByRole('alert')).textContent).toMatch(/local database unavailable/i)
    expect(screen.queryByText('Total Sales')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByText('Total Sales')).toBeTruthy())
  })
})
