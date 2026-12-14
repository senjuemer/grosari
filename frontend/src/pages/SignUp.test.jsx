// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const { registerWithUsernamePassword, activateUserSession } = vi.hoisted(() => ({
  registerWithUsernamePassword: vi.fn(),
  activateUserSession: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, registerWithUsernamePassword, activateUserSession }),
}))
vi.mock('../services/avatarStorage', () => ({
  fileToDataUrl: vi.fn(),
  uploadUserAvatar: vi.fn(),
  validateAvatarFile: vi.fn(),
}))

import SignUp from './SignUp'

function renderSignUp() {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <Routes>
        <Route path="/signup" element={<SignUp />} />
        <Route path="/dashboard" element={<p>Dashboard destination</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('Username and password owner sign-up page', () => {
  beforeEach(() => {
    registerWithUsernamePassword.mockReset()
    activateUserSession.mockReset()
    registerWithUsernamePassword.mockResolvedValue({
      user: { id: 'local-owner', storeId: 'local-store', username: 'mariacru1' },
      recoveryCode: 'K7M9-P4R2',
    })
  })
  afterEach(cleanup)

  it('collects username and password without mobile/OTP and shows the recovery code card before entering the dashboard', async () => {
    renderSignUp()
    expect(screen.getByLabelText('Store Name')).toBeTruthy()
    expect(screen.getByLabelText('First Name')).toBeTruthy()
    expect(screen.getByLabelText('Last Name')).toBeTruthy()
    expect(screen.getByLabelText(/^Username/i).maxLength).toBe(12)
    expect(screen.getByLabelText(/^Password/i).type).toBe('password')
    expect(screen.getByLabelText(/^Confirm Password/i).type).toBe('password')
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /send otp/i })).toBeNull()

    fireEvent.change(screen.getByLabelText('Store Name'), { target: { value: 'Tindahan Local' } })
    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Maria' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Cruz' } })
    fireEvent.change(screen.getByLabelText(/^Username/i), { target: { value: 'MariaCru1_invalid!' } })
    expect(screen.getByLabelText(/^Username/i).value).toBe('MariaCru1inv')

    fireEvent.change(screen.getByLabelText(/^Username/i), { target: { value: 'MariaCru1' } })
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'onlyletters' } })
    fireEvent.change(screen.getByLabelText(/^Confirm Password/i), { target: { value: 'onlyletters' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/letters and numbers/i)
    expect(registerWithUsernamePassword).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'StorePass1' } })
    fireEvent.change(screen.getByLabelText(/^Confirm Password/i), { target: { value: 'StorePass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))

    expect(await screen.findByText('Save Your Recovery Code')).toBeTruthy()
    expect(screen.getByTestId('signup-recovery-code').textContent).toBe('K7M9-P4R2')
    expect(activateUserSession).not.toHaveBeenCalled()
    expect(registerWithUsernamePassword).toHaveBeenCalledWith(expect.objectContaining({
      deferSessionActivation: true,
      storeName: 'Tindahan Local',
      firstName: 'Maria',
      lastName: 'Cruz',
      username: 'mariacru1',
      password: 'StorePass1',
    }))

    fireEvent.click(screen.getByRole('button', { name: /I have saved my recovery code/i }))
    expect(activateUserSession).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Dashboard destination')).toBeTruthy()
  })
})
