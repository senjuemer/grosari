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
  displayName: 'Maria Elena de la Cruz',
  mobileNumber: '+639171234567',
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
      displayName: 'Maria Elena de la Cruz',
      mobileNumber: '+639171234567',
    }
  })

  it('keeps an ambiguous legacy name intact until the owner enters both name parts', () => {
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Maria Elena de la Cruz',
      mobileNumber: user.mobileNumber,
      initials: 'MD',
      refresh: vi.fn(),
    })
    render(<MyProfileSettings />)

    expect(screen.getByText(/Existing account name:/i)).toBeTruthy()
    expect(screen.getAllByText('Maria Elena de la Cruz')).toHaveLength(2)
    expect(screen.getByLabelText('First Name').value).toBe('')
    expect(screen.getByLabelText('Last Name').value).toBe('')
  })

  it('saves first and last names independently while preserving the mobile number', async () => {
    user = { ...user, firstName: 'Maria', lastName: 'Cruz' }
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Maria Cruz',
      mobileNumber: user.mobileNumber,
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

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: '  Maria   Elena ' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: " O'Neil-Santos " } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocks.updateLocalOwnerProfile).toHaveBeenCalledWith({
      user,
      firstName: '  Maria   Elena ',
      lastName: " O'Neil-Santos ",
      mobileNumber: user.mobileNumber,
    }))
    expect(mocks.updateOfflineUserProfile).toHaveBeenCalledWith(expect.objectContaining({
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
    }))
    expect(await screen.findByRole('status')).toBeTruthy()
  })
})
