// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '../context/AuthContext'
import { db } from '../database/localDb'
import {
  getLoginLockoutStatus,
  saveOfflineUserCredential,
} from '../services/mobilePinAuth'
import Login from './Login'

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <AuthProvider>
        <Login />
      </AuthProvider>
    </MemoryRouter>,
  )
}

function enterUsernameAndPassword(container, username, password) {
  const userInput = container.querySelector('#login-username')
  const pwInput = container.querySelector('#login-password')
  fireEvent.change(userInput, { target: { value: username } })
  fireEvent.change(pwInput, { target: { value: password } })
}

describe('Login 5-attempt 3-minute password lockout', () => {
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    await db.delete()
    await db.open()
    await saveOfflineUserCredential({
      username: 'anacruz1',
      email: 'ana@grosari.ph',
      password: 'CashierPass1',
      userProfile: {
        id: 'cashier-1',
        storeId: 'store-login-1',
        storeName: 'Grosari Test Store',
        storeRole: 'cashier',
        role: 'cashier',
        firstName: 'Ana',
        lastName: 'Cruz',
        displayName: 'Ana Cruz',
      },
    })
  })

  afterEach(async () => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    await db.delete()
  })

  it('tracks 4 failed attempts, locks on the 5th for 03:00, ticks down, and auto-unlocks at 00:00 with 16px mobile inputs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const t0 = new Date('2026-06-01T08:00:00.000Z').getTime()
    vi.setSystemTime(t0)

    const { container } = renderLogin()
    expect(container.textContent).not.toMatch(/Verify with email code/i)
    expect(screen.getByRole('link', { name: 'Forgot password?' })).toBeTruthy()
    expect(container.querySelector('#login-username').className).toContain('text-base')
    expect(container.querySelector('#login-password').className).toContain('text-base')

    const submitWrongPassword = async (expectedRegex) => {
      enterUsernameAndPassword(container, 'AnaCruz1', 'WrongPass9')
      const submitBtn = container.querySelector('button[type="submit"]')
      fireEvent.submit(submitBtn.closest('form'))
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toMatch(expectedRegex)
      })
    }

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const expectedRemaining = 5 - attempt
      await submitWrongPassword(new RegExp(`Invalid username or password\\. ${expectedRemaining} attempt`, 'i'))
    }

    await submitWrongPassword(/Too many failed login attempts/i)

    expect(screen.getByTestId('pin-lockout-alert').textContent).toMatch(/Too many failed login attempts/i)
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('03:00')
    expect(container.querySelector('#login-password').disabled).toBe(true)
    expect(container.querySelector('button[type="submit"]').disabled).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:59')

    await act(async () => {
      vi.advanceTimersByTime(59_000)
    })
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:00')

    await act(async () => {
      vi.advanceTimersByTime(120_000)
    })

    await waitFor(() => {
      expect(screen.queryByTestId('pin-lockout-alert')).toBeNull()
    })
    expect(container.querySelector('#login-password').disabled).toBe(false)
    expect(container.querySelector('button[type="submit"]').disabled).toBe(false)

    const statusAfterUnlock = await getLoginLockoutStatus({ username: 'anacruz1' })
    expect(statusAfterUnlock.locked).toBe(false)
    expect(statusAfterUnlock.failedAttempts).toBe(0)
  })

  it('resumes the remaining countdown accurately after reload/remount and clears interval on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const t0 = new Date('2026-06-01T09:00:00.000Z').getTime()
    vi.setSystemTime(t0)

    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const firstRender = renderLogin()
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      enterUsernameAndPassword(firstRender.container, 'anacruz1', 'WrongPass9')
      const form = firstRender.container.querySelector('button[type="submit"]').closest('form')
      fireEvent.submit(form)
      await waitFor(() => {
        const alertText = screen.getByRole('alert').textContent
        if (attempt < 5) {
          expect(alertText).toMatch(new RegExp(`Invalid username or password\\. ${5 - attempt} attempt`, 'i'))
        } else {
          expect(alertText).toMatch(/Too many failed login attempts/i)
        }
      })
    }

    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('03:00')
    firstRender.unmount()
    expect(clearIntervalSpy).toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })

    renderLogin()
    await waitFor(() => {
      expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:30')
    })
  })
})
