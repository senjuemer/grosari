// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppShell from './AppShell'

const mockUser = vi.hoisted(() => ({
  id: 'app-shell-user-1',
  storeId: 'app-shell-store-1',
  storeRole: 'owner',
  role: 'admin',
  firstName: 'Ana',
  lastName: 'Santos',
}))

const mockSync = vi.hoisted(() => vi.fn(async () => ({
  state: 'synced',
  synced: 1,
  downloaded: { products: 1, transactions: 0 },
  lastSyncedAt: '2026-12-14T12:00:00.000Z',
})))

const mockPendingCount = vi.hoisted(() => vi.fn(async () => 0))

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser, logout: vi.fn() }),
}))

vi.mock('../../services/sync', () => ({
  isHostedSyncEnabled: () => true,
  getSyncDiagnostics: () => ({ lastSyncedAt: '2026-12-14T12:00:00.000Z', lastErrorCode: null, lastErrorMessage: null }),
  repairAndRecoverOutboxOperations: vi.fn(async () => 0),
  syncService: {
    pendingCount: mockPendingCount,
    sync: mockSync,
  },
}))

vi.mock('../../services/syncSchedule', () => ({
  getStoreSyncSchedule: () => ({ enabled: true, intervalMinutes: 10 }),
  fetchStoreSyncSchedule: vi.fn(async () => ({ enabled: true, intervalMinutes: 10 })),
}))

vi.mock('../../services/avatarStorage', () => ({
  useUserProfile: () => ({ firstName: 'Ana', lastName: 'Santos', avatarUrl: null }),
}))

vi.mock('../../services/storeProfile', () => ({
  useStoreProfile: () => ({ storeName: 'Test Store' }),
  applyRealtimeStoreProfileUpdate: vi.fn(async () => {}),
  fetchAndCacheActorProfile: vi.fn(async () => {}),
  fetchAndCacheCloudStoreProfile: vi.fn(async () => {}),
}))

vi.mock('../../services/notifications', () => ({
  getNotifications: vi.fn(async () => []),
  markAllNotificationsRead: vi.fn(async () => {}),
  markNotificationRead: vi.fn(async () => {}),
  dismissNotification: vi.fn(async () => {}),
  clearAllNotifications: vi.fn(async () => {}),
}))

vi.mock('../../services/supabase', () => ({
  supabase: { isLocalStub: true },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AppShell sync loop and re-entrancy guard', () => {
  it('throttles grosari:remote-sync dispatches and avoids cascading loops on rapid local mutations', async () => {
    const remoteSyncEvents = []
    const onRemote = (ev) => remoteSyncEvents.push(ev.detail)
    window.addEventListener('grosari:remote-sync', onRemote)

    try {
      render(
        <MemoryRouter initialEntries={['/pos']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/pos" element={<div>POS View</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      await waitFor(() => expect(mockSync).toHaveBeenCalledTimes(1))
      const countAfterMount = remoteSyncEvents.length
      expect(countAfterMount).toBeLessThanOrEqual(1)

      // Burst local mutations within cooldown should coalesce without triggering sync cascade
      window.dispatchEvent(new CustomEvent('grosari:local-mutation'))
      window.dispatchEvent(new CustomEvent('grosari:local-mutation'))
      window.dispatchEvent(new CustomEvent('grosari:local-mutation'))

      await new Promise((resolve) => setTimeout(resolve, 1400))
      expect(mockSync).toHaveBeenCalledTimes(1)
      expect(remoteSyncEvents.length).toBeLessThanOrEqual(1)
    } finally {
      window.removeEventListener('grosari:remote-sync', onRemote)
    }
  })
})
