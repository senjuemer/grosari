// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateOfflineUserProfile: vi.fn(),
  updateSecurityQuestion: vi.fn(),
  updateLocalOwnerProfile: vi.fn(),
  useUserProfile: vi.fn(),
}))
let user = {
  id: 'owner-profile',
  storeId: 'store-profile',
  storeRole: 'owner',
  offlineAuthenticated: true,
  displayName: 'Maria Cruz',
  firstName: 'Maria',
  lastName: 'Cruz',
  username: 'mariacru1',
  securityQuestion: 'What was the name of your first pet?',
}

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user,
    updateOfflineUserProfile: mocks.updateOfflineUserProfile,
    updateSecurityQuestion: mocks.updateSecurityQuestion,
  }),
}))
vi.mock('../../services/mobilePinAuth', () => ({
  updateLocalOwnerProfile: mocks.updateLocalOwnerProfile,
}))
vi.mock('../../services/avatarStorage', () => ({
  deleteUserAvatar: vi.fn(),
  uploadUserAvatar: vi.fn(),
  useUserProfile: mocks.useUserProfile,
}))

import MyProfileSettings from './MyProfileSettings'

describe('owner personal information and security question settings', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    user = {
      id: 'owner-profile',
      storeId: 'store-profile',
      storeRole: 'owner',
      offlineAuthenticated: true,
      displayName: 'Maria Cruz',
      firstName: 'Maria',
      lastName: 'Cruz',
      username: 'mariacru1',
      securityQuestion: 'What was the name of your first pet?',
    }
  })

  it('displays @username without email or mobile number and updates personal details plus recovery question', async () => {
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Maria Cruz',
      username: user.username,
      initials: 'MC',
      refresh: vi.fn(),
    })
    mocks.updateLocalOwnerProfile.mockResolvedValue({
      ...user,
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
    })
    mocks.updateSecurityQuestion.mockResolvedValue({
      ok: true,
      securityQuestion: 'What city or municipality were you born in?',
    })
    render(<MyProfileSettings />)

    expect(screen.getByText('@mariacru1')).toBeTruthy()
    expect(screen.queryByLabelText(/email/i)).toBeNull()
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()
    expect(screen.getByText('What was the name of your first pet?')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: '  Maria   Elena ' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: " O'Neil-Santos " } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocks.updateLocalOwnerProfile).toHaveBeenCalledWith({
      user,
      firstName: '  Maria   Elena ',
      lastName: " O'Neil-Santos ",
      username: 'mariacru1',
    }))
    expect(mocks.updateOfflineUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
    }))
    expect(await screen.findByRole('status')).toBeTruthy()

    // Update security question & answer in Password Recovery Question card
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'StorePass1' } })
    fireEvent.change(screen.getByLabelText('Security Question'), { target: { value: 'What city or municipality were you born in?' } })
    fireEvent.change(screen.getByLabelText('New Security Answer'), { target: { value: '  Manila  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update Security Question' }))

    await waitFor(() => expect(mocks.updateSecurityQuestion).toHaveBeenCalledWith({
      currentPassword: 'StorePass1',
      securityQuestion: 'What city or municipality were you born in?',
      securityAnswer: 'manila',
    }))
    expect(await screen.findByText('Password recovery question updated.')).toBeTruthy()
  })
})
