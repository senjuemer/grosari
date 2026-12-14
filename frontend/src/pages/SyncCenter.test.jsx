// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  removeScopedReconciliationEvent: vi.fn(async () => true),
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

  it('hides Local MySQL Mirror Sync in hosted cloud mode and validates 10m to 24h Scheduled Auto-Sync intervals', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com')
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('/api/sync/status')) {
        return {
          ok: true,
          json: async () => ({ isLocalDesktopMysqlEnv: false, mysqlMirrorEnabled: false }),
        }
      }
      return {
        ok: true,
        json: async () => ({ enabled: true, intervalMinutes: 10 }),
      }
    }))

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: /Scheduled Auto-Sync/i })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /Local MySQL Mirror Sync/i })).toBeNull()

    const valInput = screen.getByLabelText('Sync interval value')
    const unitSelect = screen.getByLabelText('Sync interval unit')
    fireEvent.change(unitSelect, { target: { value: 'minutes' } })
    fireEvent.change(valInput, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Schedule' }))
    expect(await screen.findByRole('alert')).toBeTruthy()

    fireEvent.change(unitSelect, { target: { value: 'hours' } })
    fireEvent.change(valInput, { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Schedule' }))
    await waitFor(() => expect(screen.getByText(/Every 6 hours/i)).toBeTruthy())
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('shows Local MySQL Mirror Sync only when connected to local desktop localhost backend with MySQL enabled', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:4000')
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('/api/sync/status')) {
        return {
          ok: true,
          json: async () => ({
            isLocalDesktopMysqlEnv: true,
            mysqlMirrorEnabled: true,
            supabaseAvailable: true,
            mysqlAvailable: true,
          }),
        }
      }
      if (String(url).includes('/sync/clients')) {
        return { ok: true, json: async () => ({ clients: [] }) }
      }
      return { ok: true, json: async () => ({ enabled: true, intervalMinutes: 10 }) }
    }))

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: /Local MySQL Mirror Sync/i })).toBeTruthy()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('displays plain-English messages without raw UNMAPPED_PRODUCT_UNIT or FAILED_REVIEW codes until Technical Details is opened', async () => {
    const recon = await import('../database/reconciliation')
    vi.mocked(recon.getScopedReconciliationEvents).mockResolvedValueOnce([
      {
        operationId: '47fd4c64-1111-4111-8111-111111111111',
        saleId: '2f99bb2e-1111-4111-8111-111111111111',
        createdAt: '2026-12-14T11:51:00.000Z',
        status: 'FAILED_REVIEW',
        attempts: 3,
        lastErrorClass: 'permanent',
        lastErrorCode: 'UNMAPPED_PRODUCT_UNIT',
        manualReviewRequired: true,
        payload: { totalCentavos: 12500, items: [{ name: 'Rice', quantity: 2 }] },
      },
    ])

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByText(/POS Sale/i)).toBeTruthy()
    expect(screen.getByText('Needs review')).toBeTruthy()
    expect(screen.getAllByText(/Some sale items had an unrecognized unit label/i).length).toBeGreaterThan(0)
    expect(screen.queryByText(/UNMAPPED_PRODUCT_UNIT/)).toBeNull()
    expect(screen.queryByText(/FAILED_REVIEW/)).toBeNull()
    expect(screen.queryByText(/Error class permanent/i)).toBeNull()

    const detailsButtons = screen.getAllByRole('button', { name: 'Technical Details' })
    fireEvent.click(detailsButtons[detailsButtons.length - 1])
    expect(await screen.findByText(/Code: UNMAPPED_PRODUCT_UNIT/i)).toBeTruthy()
  })

  it('shows specific session/server guidance and lets users remove a stuck item under Technical Details', async () => {
    const recon = await import('../database/reconciliation')
    let queueEvents = [
      {
        operationId: 'stuck-op-1',
        saleId: 'stuck-sale-1',
        createdAt: '2026-12-14T12:20:00.000Z',
        status: 'FAILED_REVIEW',
        attempts: 1,
        lastErrorClass: 'unknown_outcome',
        lastErrorCode: 'AUTH_REQUIRED',
        manualReviewRequired: true,
        payload: { totalCentavos: 5000, items: [{ name: 'Coffee', quantity: 1 }] },
      },
    ]
    vi.mocked(recon.getScopedReconciliationEvents).mockImplementation(async () => queueEvents)
    vi.mocked(recon.removeScopedReconciliationEvent).mockImplementation(async ({ eventId }) => {
      queueEvents = queueEvents.filter((item) => item.operationId !== eventId)
      return true
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(
      <MemoryRouter>
        <SyncCenter />
      </MemoryRouter>,
    )

    expect(await screen.findByText(/Your login session expired\. Please sign out and sign in again to finish syncing\./i)).toBeTruthy()

    const detailsButtons = screen.getAllByRole('button', { name: 'Technical Details' })
    fireEvent.click(detailsButtons[detailsButtons.length - 1])

    const removeBtn = await screen.findByRole('button', { name: 'Remove Stuck Item' })
    fireEvent.click(removeBtn)

    await waitFor(() => expect(recon.removeScopedReconciliationEvent).toHaveBeenCalledWith({ user: mockUser, eventId: 'stuck-op-1' }))
    expect(await screen.findByText('No local sales waiting in the synchronization queue.')).toBeTruthy()
  })
})
