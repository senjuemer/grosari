// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  fetchForgotPasswordQuestion: vi.fn(),
  verifyForgotPasswordAnswer: vi.fn(),
  resetPasswordWithSecurityAnswer: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => mocks,
}))

import ForgotPassword from './ForgotPassword'

describe('ForgotPassword 3-step security question reset page', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('walks through Step 1 (username) -> Step 2 (security question & answer) -> Step 3 (new password) without email', async () => {
    mocks.fetchForgotPasswordQuestion.mockResolvedValue({
      username: 'elenastore1',
      securityQuestion: 'What was the name of your first pet?',
    })
    mocks.verifyForgotPasswordAnswer.mockResolvedValue({
      verified: true,
      username: 'elenastore1',
      resetToken: 'reset-tok-1',
    })
    mocks.resetPasswordWithSecurityAnswer.mockResolvedValue({ ok: true, reset: true, username: 'elenastore1' })

    const { container } = render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <Routes>
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/login" element={<p>Login destination</p>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(container.textContent).not.toMatch(/email/i)
    expect(container.textContent).not.toMatch(/recovery code/i)
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(screen.getByLabelText('Username').className).toContain('text-base')

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ElenaStore1!' } })
    expect(screen.getByLabelText('Username').value).toBe('ElenaStore1')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText('Step 2 of 3')).toBeTruthy()
    expect(screen.getByText('What was the name of your first pet?')).toBeTruthy()
    expect(mocks.fetchForgotPasswordQuestion).toHaveBeenCalledWith(expect.objectContaining({ username: 'elenastore1' }))
    expect(screen.getByRole('button', { name: 'Change Username' })).toBeTruthy()

    // Lockout countdown displays cleanly after 5 wrong answers
    mocks.verifyForgotPasswordAnswer.mockRejectedValueOnce(Object.assign(
      new Error('Too many failed attempts. Try again in 03:00.'),
      { locked: true, lockedUntil: Date.now() + 180_000 },
    ))
    fireEvent.change(screen.getByLabelText('Security Answer'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Answer' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/03:00|02:59/)

    // Clicking Change Username resets cleanly and returns to Step 1
    fireEvent.click(screen.getByRole('button', { name: 'Change Username' }))
    expect(await screen.findByText('Step 1 of 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Step 2 of 3')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Security Answer'), { target: { value: '  Bantay  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Answer' }))

    expect(await screen.findByText('Step 3 of 3')).toBeTruthy()
    expect(mocks.verifyForgotPasswordAnswer).toHaveBeenCalledWith(expect.objectContaining({
      username: 'elenastore1',
      securityAnswer: 'bantay',
    }))

    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewPass12' } })
    fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'NewPass12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save New Password' }))

    expect(await screen.findByText('Login destination')).toBeTruthy()
    expect(mocks.resetPasswordWithSecurityAnswer).toHaveBeenCalledWith(expect.objectContaining({
      username: 'elenastore1',
      resetToken: 'reset-tok-1',
      newPassword: 'NewPass12',
    }))
  })
})
