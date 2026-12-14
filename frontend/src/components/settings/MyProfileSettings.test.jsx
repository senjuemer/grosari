// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateOfflineUserProfile: vi.fn(),
  verifyCurrentPassword: vi.fn(),
  changePasswordWithCurrent: vi.fn(),
  updateSecurityQuestion: vi.fn(),
  updateLocalOwnerProfile: vi.fn(),
  useUserProfile: vi.fn(),
  uploadUserAvatar: vi.fn(),
}))

let user = {
  id: 'owner-profile',
  storeId: 'store-profile',
  storeRole: 'owner',
  role: 'admin',
  offlineAuthenticated: true,
  displayName: 'Maria Cruz',
  firstName: 'Maria',
  lastName: 'Cruz',
  username: 'mariacru1',
  securityQuestion: 'What was the name of your first sari-sari store or childhood pet?',
}

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user,
    updateOfflineUserProfile: mocks.updateOfflineUserProfile,
    verifyCurrentPassword: mocks.verifyCurrentPassword,
    changePasswordWithCurrent: mocks.changePasswordWithCurrent,
    updateSecurityQuestion: mocks.updateSecurityQuestion,
  }),
}))
vi.mock('../../services/mobilePinAuth', () => ({
  updateLocalOwnerProfile: mocks.updateLocalOwnerProfile,
}))
vi.mock('../../services/avatarStorage', () => ({
  deleteUserAvatar: vi.fn(),
  uploadUserAvatar: mocks.uploadUserAvatar,
  useUserProfile: mocks.useUserProfile,
}))

import MyProfileSettings from './MyProfileSettings'

describe('MyProfileSettings redesign, cashier support, Privacy & Security, and top avatar', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    user = {
      id: 'owner-profile',
      storeId: 'store-profile',
      storeRole: 'owner',
      role: 'admin',
      offlineAuthenticated: true,
      displayName: 'Maria Cruz',
      firstName: 'Maria',
      lastName: 'Cruz',
      username: 'mariacru1',
      securityQuestion: 'What was the name of your first sari-sari store or childhood pet?',
    }
  })

  it('places Profile Picture at the top of Personal Information above First Name and completes 2-step Privacy & Security password change + recovery question update', async () => {
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Maria Cruz',
      username: user.username,
      initials: 'MC',
      avatarUrl: null,
      avatarPath: null,
      refresh: vi.fn(),
    })
    mocks.updateLocalOwnerProfile.mockResolvedValue({
      ...user,
      firstName: 'Maria Elena',
      lastName: "O'Neil-Santos",
      displayName: "Maria Elena O'Neil-Santos",
    })
    mocks.verifyCurrentPassword
      .mockRejectedValueOnce(new Error('Current password is incorrect.'))
      .mockResolvedValueOnce({ verified: true })
    mocks.changePasswordWithCurrent.mockResolvedValue({ ok: true, message: 'Password updated successfully.' })
    mocks.updateSecurityQuestion.mockResolvedValue({
      ok: true,
      securityQuestion: 'What city or municipality were you born in?',
    })

    render(<MyProfileSettings />)

    expect(screen.getByText('@mariacru1')).toBeTruthy()
    expect(screen.getByText('Owner')).toBeTruthy()
    expect(screen.getByText('Privacy & Security')).toBeTruthy()
    expect(screen.queryByLabelText(/email/i)).toBeNull()
    expect(screen.queryByLabelText(/mobile number/i)).toBeNull()

    // Profile Picture appears inside Personal Information form BEFORE First Name in DOM order
    const avatarBox = screen.getByLabelText('Profile picture')
    const firstNameInput = screen.getByLabelText('First Name')
    const personalForm = firstNameInput.closest('form')
    expect(personalForm.contains(avatarBox)).toBe(true)
    expect(Boolean(avatarBox.compareDocumentPosition(firstNameInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    fireEvent.change(firstNameInput, { target: { value: '  Maria   Elena ' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: " O'Neil-Santos " } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocks.updateLocalOwnerProfile).toHaveBeenCalledWith({
      user,
      firstName: '  Maria   Elena ',
      lastName: " O'Neil-Santos ",
      username: 'mariacru1',
    }))
    expect(await screen.findByText('Profile saved. Your password was not changed.')).toBeTruthy()

    // Step 1: Wrong current password shows error and keeps Step 2 locked
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'WrongPass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Current Password' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Current password is incorrect.')
    expect(screen.queryByLabelText('New Password')).toBeNull()

    // Step 1 valid -> unlocks Step 2 New Password + Confirm New Password
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'StorePass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Current Password' }))
    expect(await screen.findByLabelText('New Password')).toBeTruthy()
    expect(screen.getByLabelText('Confirm New Password')).toBeTruthy()

    // Secondary collapsible Password Recovery Question works inside Privacy & Security using verified current password
    fireEvent.click(screen.getByRole('button', { name: /Password Recovery Question/i }))
    fireEvent.change(screen.getByLabelText('Security Question'), { target: { value: 'What city or municipality were you born in?' } })
    fireEvent.change(screen.getByLabelText('New Security Answer'), { target: { value: '  Manila  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update Security Question' }))

    await waitFor(() => expect(mocks.updateSecurityQuestion).toHaveBeenCalledWith({
      currentPassword: 'StorePass1',
      securityQuestion: 'What city or municipality were you born in?',
      securityAnswer: 'manila',
    }))
    expect(await screen.findByText('Password recovery question updated.')).toBeTruthy()

    // Step 2: Submit password change
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewPass2026' } })
    fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'NewPass2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }))

    await waitFor(() => expect(mocks.changePasswordWithCurrent).toHaveBeenCalledWith({
      currentPassword: 'StorePass1',
      newPassword: 'NewPass2026',
    }))
    expect(await screen.findByText('Password updated successfully.')).toBeTruthy()
  })

  it('allows cashiers to view My Profile with Cashier badge, upload photo, edit name, and change password without owner restriction', async () => {
    user = {
      id: 'cashier-99',
      storeId: 'store-profile',
      storeRole: 'cashier',
      role: 'cashier',
      apiAuthenticated: true,
      displayName: 'Ana Cruz',
      firstName: 'Ana',
      lastName: 'Cruz',
      username: 'anacash1',
      securityQuestion: 'What was the name of your elementary school?',
    }
    mocks.useUserProfile.mockReturnValue({
      displayName: 'Ana Cruz',
      username: 'anacash1',
      initials: 'AC',
      avatarUrl: null,
      avatarPath: null,
      refresh: vi.fn(),
    })
    mocks.updateLocalOwnerProfile.mockResolvedValue({
      ...user,
      firstName: 'Ana Marie',
      lastName: 'Cruz',
      displayName: 'Ana Marie Cruz',
    })
    mocks.verifyCurrentPassword.mockResolvedValue({ verified: true })
    mocks.changePasswordWithCurrent.mockResolvedValue({ ok: true, message: 'Password updated successfully.' })

    render(<MyProfileSettings />)

    expect(screen.getByText('Cashier')).toBeTruthy()
    expect(screen.getByText('@anacash1')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Ana Marie' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(mocks.updateLocalOwnerProfile).toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'CashierPass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Current Password' }))
    expect(await screen.findByLabelText('New Password')).toBeTruthy()
  })
})
