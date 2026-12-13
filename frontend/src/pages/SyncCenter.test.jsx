// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SyncCenter from './SyncCenter'

const mockUser = vi.hoisted(() => ({ id: 'sync-user', storeId: 'sync-store', storeRole: 'owner', role: 'admin' }))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser }),
}))

vi.mock('../services/sync', async () => {
  const actual = await vi.importActual('../services/sync')
  return {
    ...actual,
    isHostedSyncEnabled: () => true,
  }
})

vi.mock('../database/reconciliation', () => ({
  getScopedReconciliationEvents: vi.fn(async () => []),
  getReconciliationNotes: vi.fn(async () => []),
  addReconciliationNote: vi.fn(async () => {}),
}))

afterEach(() => {
  localStorage.clear()
  cleanup()
  vi.restoreAllMocks()
})

describe('SyncCenter', () => {
  it('removes Download export button and displays Up to date when synced cleanly', async () => {
    localStorage.setItem(
      'grosari:sync-meta:v1:sync-store:sync-user',
      JSON.stringify({
        lastSyncedAt: '2026-11-23T14:00:00.000Z',
        lastErrorCode: null,
        phases: { upload: 'ok', download: 'ok', reconcile: 'ok', settings: 'ok' },
      }),
    )

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Sync Center' })).toBeTruthy()
    expect(screen.queryByTitle('Export reconciliation metadata')).toBeNull()
    expect(screen.queryByRole('button', { name: /download/i })).toBeNull()
    expect(screen.getByText('Review synchronization status and local reconciliation details.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Up to date — No sync needed' })).toBeTruthy()
  })

  it('shows cloud refresh failed when pending=0 and SNAPSHOT_CONTENT_CONFLICT occurred', async () => {
    localStorage.setItem(
      'grosari:sync-meta:v1:sync-store:sync-user',
      JSON.stringify({
        lastSyncedAt: '2026-11-23T14:25:08.000Z',
        lastErrorCode: 'SNAPSHOT_CONTENT_CONFLICT',
        lastErrorPhase: 'reconcile',
        phases: { upload: 'ok', download: 'ok', reconcile: 'failed', settings: 'skipped' },
      }),
    )

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'No local changes pending — Cloud refresh failed.' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /Up to date/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Retry synchronization/i })).toBeTruthy()
  })
})
