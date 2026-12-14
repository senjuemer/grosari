// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  sendForgotPasswordCode: vi.fn(),
  verifyForgotPasswordCode: vi.fn(),
  resetPasswordWithEmailCode: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => mocks,
}))

import ForgotPassword from './ForgotPassword'

describe('ForgotPassword 3-step Gmail verification reset page', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('walks through Step 1 (email) -> Step 2 (6-digit code) -> Step 3 (new password) without recovery codes', async () => {
    mocks.sendForgotPasswordCode.mockResolvedValue({ sent: true, email: 'elena@gmail.com', cooldownSeconds: 60 })
    mocks.verifyForgotPasswordCode.mockResolvedValue({ verified: true, email: 'elena@gmail.com', resetToken: 'reset-tok-1' })
    mocks.resetPasswordWithEmailCode.mockResolvedValue({ ok: true, reset: true, email: 'elena@gmail.com' })

    const { container } = render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <Routes>
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/login" element={<p>Login destination</p>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(container.textContent).not.toMatch(/recovery code/i)
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(screen.getByLabelText('Email Address').className).toContain('text-base')

    fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: '  Elena@Gmail.COM ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }))

    expect(await screen.findByText('Step 2 of 3')).toBeTruthy()
    expect(mocks.sendForgotPasswordCode).toHaveBeenCalledWith(expect.objectContaining({ email: 'elena@gmail.com' }))
    expect(screen.getByRole('button', { name: /Resend Code/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change Email' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText('6-Digit Verification Code'), { target: { value: '482910' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Code' }))

    expect(await screen.findByText('Step 3 of 3')).toBeTruthy()
    expect(mocks.verifyForgotPasswordCode).toHaveBeenCalledWith(expect.objectContaining({
      email: 'elena@gmail.com',
      code: '482910',
    }))

    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewPass12' } })
    fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'NewPass12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }))

    expect(await screen.findByText('Login destination')).toBeTruthy()
    expect(mocks.resetPasswordWithEmailCode).toHaveBeenCalledWith(expect.objectContaining({
      email: 'elena@gmail.com',
      code: '482910',
      resetToken: 'reset-tok-1',
      newPassword: 'NewPass12',
    }))
  })
})
