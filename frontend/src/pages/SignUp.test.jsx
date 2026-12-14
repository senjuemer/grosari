// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const { registerWithUsernamePassword } = vi.hoisted(() => ({
  registerWithUsernamePassword: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, registerWithUsernamePassword }),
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

describe('Email + username + password owner sign-up page', () => {
  beforeEach(() => {
    registerWithUsernamePassword.mockReset()
    registerWithUsernamePassword.mockResolvedValue({
      id: 'local-owner',
      storeId: 'local-store',
      username: 'mariacru1',
      email: 'maria@gmail.com',
    })
  })
  afterEach(cleanup)

  it('collects email, username, and password with mobile-friendly text-base inputs and redirects cleanly', async () => {
    const { container } = renderSignUp()
    expect(screen.getByLabelText('Store Name')).toBeTruthy()
    expect(screen.getByLabelText('First Name')).toBeTruthy()
    expect(screen.getByLabelText('Last Name')).toBeTruthy()
    expect(screen.getByLabelText(/^Email/i).type).toBe('email')
    expect(screen.getByLabelText(/^Email/i).className).toContain('text-base')
    expect(screen.getByLabelText(/^Username/i).maxLength).toBe(12)
    expect(screen.getByLabelText(/^Username/i).className).toContain('text-base')
    expect(screen.getByLabelText(/^Password/i).type).toBe('password')
    expect(screen.getByLabelText(/^Confirm Password/i).type).toBe('password')
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()
    expect(screen.queryByText(/recovery code/i)).toBeNull()

    fireEvent.change(screen.getByLabelText('Store Name'), { target: { value: 'Tindahan Local' } })
    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Maria' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Cruz' } })
    fireEvent.change(screen.getByLabelText(/^Email/i), { target: { value: '  Maria@Gmail.COM ' } })
    fireEvent.change(screen.getByLabelText(/^Username/i), { target: { value: 'MariaCru1_invalid!' } })
    expect(screen.getByLabelText(/^Username/i).value).toBe('MariaCru1inv')

    fireEvent.change(screen.getByLabelText(/^Username/i), { target: { value: 'MariaCru1' } })
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'onlyletters' } })
    fireEvent.change(screen.getByLabelText(/^Confirm Password/i), { target: { value: 'onlyletters' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/letters and numbers/i)
    expect(registerWithUsernamePassword).not.toHaveBeenCalled()

    // Exact server error message surfaced cleanly on failure
    registerWithUsernamePassword.mockRejectedValueOnce(new Error('Email address is already registered.'))
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'StorePass1' } })
    fireEvent.change(screen.getByLabelText(/^Confirm Password/i), { target: { value: 'StorePass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Email address is already registered.')

    // Succeeds and goes straight into dashboard (no recovery-code modal)
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    expect(await screen.findByText('Dashboard destination')).toBeTruthy()
    expect(container.textContent).not.toMatch(/recovery code/i)
    expect(registerWithUsernamePassword).toHaveBeenCalledWith(expect.objectContaining({
      storeName: 'Tindahan Local',
      firstName: 'Maria',
      lastName: 'Cruz',
      email: 'maria@gmail.com',
      username: 'mariacru1',
      password: 'StorePass1',
    }))
  })
})
