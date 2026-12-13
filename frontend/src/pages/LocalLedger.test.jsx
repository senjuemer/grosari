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
  saveStoreCustomer: vi.fn(),
  saveStoreExpense: vi.fn(),
}))
vi.mock('../services/sync', () => ({ isHostedSyncEnabled: () => false }))

import LocalLedger from './LocalLedger'

describe('LocalLedger local-only labels', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('identifies customer records as browser-local instead of implying cross-device sharing or pending sync', async () => {
    loadMergedLedgerRecords.mockResolvedValue([{
      id: 1,
      name: 'Test customer',
      contact: '09171234567',
      createdAt: '2026-12-13T10:00:00.000Z',
      source: 'local',
      syncStatus: 'PENDING_SYNC',
    }])

    render(
      <MemoryRouter>
        <LocalLedger type="customer" />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Test customer')).toBeTruthy()
    expect(screen.getByText('Customer records are stored in this browser profile and are not shared with other devices.')).toBeTruthy()
    expect(screen.getByText('Local only')).toBeTruthy()
    expect(screen.queryByText('Pending sync')).toBeNull()
  })
})
