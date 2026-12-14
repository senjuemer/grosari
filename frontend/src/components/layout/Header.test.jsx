// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Header from './Header'
import { db } from '../../database/localDb'
import { evaluateCatalogNotifications, getNotifications } from '../../services/notifications'

const ownerUser = {
  id: 'owner-hdr-1',
  storeId: 'store-hdr-1',
  storeRole: 'owner',
  role: 'admin',
  email: 'owner@example.com',
  storeName: "Emer's Store",
}

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: ownerUser, logout: vi.fn() }),
}))

vi.mock('../../services/storeProfile', () => ({
  useStoreProfile: () => ({ storeName: "Emer's Store" }),
}))

describe('Header notifications panel Clear action', () => {
  beforeEach(async () => {
    localStorage.clear()
    await db.open()
  })

  afterEach(async () => {
    cleanup()
    localStorage.clear()
    await db.delete()
  })

  it('hides the local-mode badge and hosted-sync controls from the global header', () => {
    const { container } = render(
      <MemoryRouter>
        <Header
          title="Dashboard"
          now={new Date()}
          online
          pending={3}
          syncState="idle"
          syncEnabled={false}
          onSyncNow={vi.fn()}
        />
      </MemoryRouter>,
    )

    expect(screen.queryByText(/local mode/i)).toBeNull()
    expect(container.querySelector('.lucide-cloud-off')).toBeNull()
    expect(screen.queryByRole('button', { name: /synchronize now/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open synchronization center' })).toBeNull()
    expect(screen.getByLabelText('Notifications (0 unread)')).toBeTruthy()
  })

  it('updates the global Philippine clock every second and cleans up its interval', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T15:59:59.000Z'))
    const { unmount } = render(
      <MemoryRouter>
        <Header title="Dashboard" pending={0} syncState="idle" syncEnabled={false} />
      </MemoryRouter>,
    )
    const clock = screen.getByRole('group', { name: 'Philippine date and time' })

    expect(clock.textContent).toContain('Thursday, December 31, 2026')
    expect(clock.textContent).toContain('11:59:59 PM')
    act(() => vi.advanceTimersByTime(1000))
    expect(clock.textContent).toContain('Friday, January 1, 2027')
    expect(clock.textContent).toContain('12:00:00 AM')

    unmount()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('clears all visible notifications when clicking Clear and automatically closes the popover', async () => {
    await evaluateCatalogNotifications({
      user: ownerUser,
      products: [
        { id: 'p-1', name: 'Coffee', baseUnit: 'pc', stockBase: 1, reorderLevel: 5 },
        { id: 'p-2', name: 'Sugar', baseUnit: 'kg', stockBase: 0, reorderLevel: 2 },
      ],
    })

    render(
      <MemoryRouter>
        <Header title="Dashboard" now={new Date()} online pending={0} syncState="idle" />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByLabelText(/Notifications \(2 unread\)/i)).toBeTruthy())
    fireEvent.click(screen.getByLabelText(/Notifications \(2 unread\)/i))

    expect(screen.getByText('Low stock alert')).toBeTruthy()
    expect(screen.getByText('Out of stock alert')).toBeTruthy()

    const clearBtn = screen.getByRole('button', { name: /Clear notifications/i })
    fireEvent.click(clearBtn)

    await waitFor(() => expect(screen.queryByRole('button', { name: /Clear notifications/i })).toBeNull())
    expect(screen.queryByText('Low stock alert')).toBeNull()
    expect(await getNotifications(ownerUser)).toHaveLength(0)

    // Reopening shows the empty state
    fireEvent.click(screen.getByLabelText('Notifications (0 unread)'))
    expect(await screen.findByText(/All caught up — no active store alerts/i)).toBeTruthy()
  })
})
