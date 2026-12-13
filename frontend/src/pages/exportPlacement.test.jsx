// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db } from '../database/localDb'
import Dashboard from './Dashboard'
import Sales from './Sales'
import Inventory from './Inventory'

const owner = vi.hoisted(() => ({ id: 'owner-1', storeId: 'store-1', storeRole: 'owner', storeName: 'Test Store' }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: owner, loading: false }) }))
vi.mock('../context/POSContext', () => ({ usePOS: () => ({ refreshProducts: vi.fn(), updateCatalogItem: vi.fn(), syncCatalogFromDb: vi.fn() }) }))
vi.mock('../components/analytics/DashboardAnalytics', () => ({ default: () => <div data-testid="dash-analytics" /> }))

afterEach(async () => {
  cleanup()
  await db.delete()
})

describe('Export centralization and CSV removal across pages', () => {
  it('renders Dashboard without Export PDF or CSV buttons', async () => {
    await db.open()
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Business Dashboard')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /export pdf/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /csv/i })).toBeNull()
  })

  it('renders Sales & Transactions without Export PDF or CSV buttons', async () => {
    await db.open()
    render(
      <MemoryRouter>
        <Sales />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Sales & Transactions')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /export pdf/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /csv/i })).toBeNull()
  })

  it('renders Inventory without CSV download or Export PDF buttons', async () => {
    await db.open()
    render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Inventory')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /csv/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /export pdf/i })).toBeNull()
  })
})
