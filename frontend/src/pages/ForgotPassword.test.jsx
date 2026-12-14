// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const { resetPassword } = vi.hoisted(() => ({
  resetPassword: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ resetPassword }),
}))

import ForgotPassword from './ForgotPassword'

describe('ForgotPassword recovery code reset page', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('validates inputs, resets password with recovery code, and shows replacement recovery code', async () => {
    resetPassword.mockResolvedValue({
      reset: true,
      username: 'elenastore1',
      recoveryCode: 'W3N8-Q5T6',
    })

    render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <ForgotPassword />
      </MemoryRouter>,
    )

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ElenaStore1' } })
    fireEvent.change(screen.getByLabelText('Recovery Code'), { target: { value: 'k7m9-p4r2' } })
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewPass12' } })
    fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'NewPass12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save New Password' }))

    expect(await screen.findByText('Password Updated')).toBeTruthy()
    expect(screen.getByTestId('reset-replacement-code').textContent).toBe('W3N8-Q5T6')
    expect(resetPassword).toHaveBeenCalledWith({
      username: 'elenastore1',
      recoveryCode: 'K7M9P4R2',
      newPassword: 'NewPass12',
    })
  })
})
