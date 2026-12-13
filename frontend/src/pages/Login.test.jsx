// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '../context/AuthContext'
import { db } from '../database/localDb'
import {
  getPinLockoutStatus,
  saveOfflinePinCredential,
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

async function enterMobileAndPin(container, mobileNational, pin) {
  const mobileInput = container.querySelector('#login-mobile')
  fireEvent.change(mobileInput, { target: { value: mobileNational } })

  const pinInputs = Array.from(container.querySelectorAll('input[inputmode="numeric"]:not(#login-mobile)'))
  expect(pinInputs).toHaveLength(6)
  for (let i = 0; i < 6; i += 1) {
    fireEvent.change(pinInputs[i], { target: { value: pin[i] } })
  }
}

describe('Login 5-attempt 3-minute PIN lockout', () => {
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    await db.delete()
    await db.open()
    await saveOfflinePinCredential({
      mobileNumber: '+639171234567',
      pin: '112233',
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

  it('tracks 4 failed attempts, locks on the 5th for 03:00, ticks down, and auto-unlocks at 00:00', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const t0 = new Date('2026-06-01T08:00:00.000Z').getTime()
    vi.setSystemTime(t0)

    const { container } = renderLogin()

    const submitWrongPin = async (expectedRegex) => {
      await enterMobileAndPin(container, '9171234567', '999999')
      const submitBtn = container.querySelector('button[type="submit"]')
      fireEvent.submit(submitBtn.closest('form'))
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toMatch(expectedRegex)
      })
    }

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const expectedRemaining = 5 - attempt
      await submitWrongPin(new RegExp(`Invalid PIN\\. ${expectedRemaining} attempt`, 'i'))
    }

    // 5th consecutive failed attempt locks inputs and starts 03:00 countdown
    await submitWrongPin(/Too many failed PIN attempts/i)

    expect(screen.getByTestId('pin-lockout-alert').textContent).toMatch(/Too many failed PIN attempts/i)
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('03:00')

    const pinInputsWhileLocked = Array.from(container.querySelectorAll('input[inputmode="numeric"]:not(#login-mobile)'))
    pinInputsWhileLocked.forEach((input) => expect(input.disabled).toBe(true))
    expect(container.querySelector('button[type="submit"]').disabled).toBe(true)

    // Ticks down second-by-second
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:59')

    await act(async () => {
      vi.advanceTimersByTime(59_000)
    })
    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:00')

    // Complete remaining 120 seconds down to 00:00
    await act(async () => {
      vi.advanceTimersByTime(120_000)
    })

    await waitFor(() => {
      expect(screen.queryByTestId('pin-lockout-alert')).toBeNull()
    })
    const pinInputsAfterUnlock = Array.from(container.querySelectorAll('input[inputmode="numeric"]:not(#login-mobile)'))
    pinInputsAfterUnlock.forEach((input) => expect(input.disabled).toBe(false))
    expect(container.querySelector('button[type="submit"]').disabled).toBe(false)

    const statusAfterUnlock = await getPinLockoutStatus({ mobileNumber: '+639171234567' })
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
      await enterMobileAndPin(firstRender.container, '9171234567', '999999')
      const form = firstRender.container.querySelector('button[type="submit"]').closest('form')
      fireEvent.submit(form)
      await waitFor(() => {
        const alertText = screen.getByRole('alert').textContent
        if (attempt < 5) {
          expect(alertText).toMatch(new RegExp(`Invalid PIN\\. ${5 - attempt} attempt`, 'i'))
        } else {
          expect(alertText).toMatch(/Too many failed PIN attempts/i)
        }
      })
    }

    expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('03:00')

    // Unmount and verify interval cleanup
    firstRender.unmount()
    expect(clearIntervalSpy).toHaveBeenCalled()

    // Simulate 45 seconds passing while tab was closed/reloaded
    await act(async () => {
      vi.advanceTimersByTime(45_000)
    })

    renderLogin()
    await waitFor(() => {
      expect(screen.getByTestId('pin-lockout-countdown').textContent).toBe('02:15')
    })
  })
})
