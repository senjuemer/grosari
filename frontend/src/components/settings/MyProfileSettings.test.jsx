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
  email: 'maria@grosari.ph',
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
      email: 'maria@grosari.ph',
    }
  })

  it('displays @username and email instead of mobile number and saves updated name and email', async () => {
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Maria Cruz',
      username: user.username,
      email: user.email,
      initials: 'MC',
      refresh: vi.fn(),
    })
    mocks.updateLocalOwnerProfile.mockResolvedValue({
      ...user,
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
      email: 'elena@grosari.ph',
    })
    render(<MyProfileSettings />)

    expect(screen.getByText('@mariacru1')).toBeTruthy()
    expect(screen.getByText('maria@grosari.ph')).toBeTruthy()
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: '  Maria   Elena ' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: " O'Neil-Santos " } })
    fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'elena@grosari.ph' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocks.updateLocalOwnerProfile).toHaveBeenCalledWith({
      user,
      firstName: '  Maria   Elena ',
      lastName: " O'Neil-Santos ",
      username: 'mariacru1',
      email: 'elena@grosari.ph',
    }))
    expect(mocks.updateOfflineUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
      email: 'elena@grosari.ph',
    }))
    expect(await screen.findByRole('status')).toBeTruthy()
  })
})
