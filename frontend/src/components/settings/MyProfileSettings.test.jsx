// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateOfflineUserProfile: vi.fn(),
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
}

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user, updateOfflineUserProfile: mocks.updateOfflineUserProfile }),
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

describe('owner personal information', () => {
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
    }
  })

  it('displays @username instead of mobile number and saves updated name fields', async () => {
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
    render(<MyProfileSettings />)

    expect(screen.getByText('@mariacru1')).toBeTruthy()
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()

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
  })
})
