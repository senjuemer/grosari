// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

vi.mock('../../services/storeProfile', () => ({
  useStoreProfile: () => ({ storeName: 'Test Store' }),
}))

vi.mock('../../services/avatarStorage', () => ({
  useUserProfile: () => ({ firstName: 'Ana', lastName: 'Santos', avatarUrl: null }),
}))

vi.mock('../../services/notifications', () => ({
  getNotifications: vi.fn(async () => []),
  markAllNotificationsRead: vi.fn(async () => {}),
  markNotificationRead: vi.fn(async () => {}),
  dismissNotification: vi.fn(async () => {}),
  clearAllNotifications: vi.fn(async () => {}),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AppShell manual sync and fixed navigation layout', () => {
  it('runs synchronization only on manual click, renders fixed desktop sidebar without profile/collapse footer, and centers POS in 5-slot mobile nav', async () => {
    const remoteSyncEvents = []
    const onRemote = (ev) => remoteSyncEvents.push(ev.detail)
    window.addEventListener('grosari:remote-sync', onRemote)

    try {
      const { container } = render(
        <MemoryRouter initialEntries={['/pos']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/pos" element={<div>POS View</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      const desktopNav = container.querySelector('aside')
      expect(desktopNav.className).toContain('lg:fixed')
      expect(desktopNav.className).toContain('lg:w-[248px]')
      expect(screen.queryByRole('button', { name: /Collapse sidebar/i })).toBeNull()

      const mobileNav = screen.getByRole('navigation', { name: 'Mobile navigation' })
      expect(Array.from(mobileNav.children).map((el) => el.textContent.trim())).toEqual([
        'Dashboard',
        'Inventory',
        'POS',
        'Utang',
        'More',
      ])

      window.dispatchEvent(new CustomEvent('grosari:local-mutation'))
      window.dispatchEvent(new CustomEvent('grosari:sale-completed'))
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(mockSync).toHaveBeenCalledTimes(0)
      expect(remoteSyncEvents.length).toBe(0)

      fireEvent.click(screen.getByRole('button', { name: /Synchronize now/i }))
      await waitFor(() => expect(mockSync).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(remoteSyncEvents.length).toBe(1))
    } finally {
      window.removeEventListener('grosari:remote-sync', onRemote)
    }
  })
})
