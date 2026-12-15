// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const user = vi.hoisted(() => ({
  id: 'local-ledger-owner',
  storeId: 'local-ledger-store',
  storeRole: 'owner',
  role: 'admin',
}))
const loadMergedLedgerRecords = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user }) }))
vi.mock('../services/cloudLedgers', () => ({
  loadMergedLedgerRecords,
  removeLocalUnsyncedRecord: vi.fn(),
  saveStoreExpense: vi.fn(),
  saveStoreEload: vi.fn(),
}))
vi.mock('../services/sync', () => ({ isHostedSyncEnabled: () => false }))

import LocalLedger from './LocalLedger'

describe('LocalLedger local-only labels', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('identifies expense records as browser-local instead of implying cross-device sharing or pending sync', async () => {
    loadMergedLedgerRecords.mockResolvedValue([{
      id: 1,
      name: 'Electric bill',
      kind: 'Utilities',
      amountCentavos: 150000,
      createdAt: '2026-12-13T10:00:00.000Z',
      source: 'local',
      syncStatus: 'PENDING_SYNC',
    }])

    render(
      <MemoryRouter>
        <LocalLedger type="expense" />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Electric bill')).toBeTruthy()
    expect(screen.getByText('Expense records are stored in this browser profile and are not shared with other devices.')).toBeTruthy()
    expect(screen.getByText('Local only')).toBeTruthy()
    expect(screen.queryByText('Pending sync')).toBeNull()
  })

  it('renders dedicated e-Load Services screen for type="eload"', async () => {
    loadMergedLedgerRecords.mockResolvedValue([])
    render(
      <MemoryRouter>
        <LocalLedger type="eload" />
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'e-Load Services' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Record e-Load' })).toBeTruthy()
  })
})
