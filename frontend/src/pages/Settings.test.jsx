// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import SettingsPage from './Settings'

const user = {
  id: 'owner-ui-1',
  storeId: 'store-ui-1',
  storeRole: 'owner',
  role: 'admin',
  storeName: 'Store UI',
  offlineAuthenticated: true,
}
const storeProfile = {
  storeId: user.storeId,
  storeName: 'Initial Store',
  owner: 'Owner Name',
  address: 'Manila',
  contact: '09171234567',
  receiptMessage: 'Salamat!',
  source: 'local',
  pendingSync: false,
}
const saveStoreProfile = vi.hoisted(() => vi.fn())
const updateLocalOwnerProfile = vi.hoisted(() => vi.fn())
const updateOfflineUserProfile = vi.hoisted(() => vi.fn())
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user, updateOfflineUserProfile }) }))
vi.mock('../services/mobilePinAuth', () => ({ updateLocalOwnerProfile }))
vi.mock('../services/storeProfile', () => ({
  extractProfileFields: (profile = {}) => ({
    storeName: profile.storeName || '',
    owner: profile.owner || '',
    address: profile.address || '',
    contact: profile.contact || '',
    receiptMessage: profile.receiptMessage || 'Maraming salamat po!',
  }),
  saveStoreProfile,
  useStoreProfile: () => storeProfile,
}))
vi.mock('../components/settings/MyProfileSettings', () => ({ default: () => <div>Owner profile section</div> }))
vi.mock('../components/settings/StaffManagement', () => ({ default: () => <div>Local staff section</div> }))
vi.mock('./SyncCenter', () => ({ default: () => <div>Local sync status section</div> }))

function renderSettings(initialPath = '/settings') {
  return render(<MemoryRouter initialEntries={[initialPath]}><SettingsPage /></MemoryRouter>)
}

describe('Settings sections', () => {
  beforeEach(() => {
    localStorage.clear()
    user.firstName = undefined
    user.lastName = undefined
    user.username = undefined
    saveStoreProfile.mockReset()
    updateLocalOwnerProfile.mockReset()
    saveStoreProfile.mockResolvedValue({
      status: 'local',
      message: 'Changes saved locally.',
      profile: storeProfile,
    })
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    user.firstName = undefined
    user.lastName = undefined
    user.username = undefined
  })

  it('organizes Settings into the four requested sections and defaults to Profile', () => {
    renderSettings()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Profile',
      'Store',
      'Staff',
      'Sync Center',
    ])
    expect(screen.getByRole('tablist', { name: 'Settings sections' }).getAttribute('aria-orientation')).toBe('vertical')
    expect(screen.getByRole('tablist', { name: 'Settings sections' }).className).toContain('flex-col')
    expect(screen.getByText('Owner profile section')).toBeTruthy()
    expect(screen.queryByText('Terminal device')).toBeNull()
  })

  it('saves store details and terminal receipt layout locally without claiming cross-device sync', async () => {
    renderSettings('/settings?section=store')
    const storeName = await screen.findByLabelText('Store name')
    expect(storeName.value).toBe('Initial Store')
    fireEvent.change(storeName, { target: { value: 'Updated Store' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(saveStoreProfile).toHaveBeenCalledWith({
      user,
      values: expect.objectContaining({ storeName: 'Updated Store' }),
    }))
    expect((await screen.findByRole('status')).textContent).toMatch(/not shared with other devices/i)
    expect(screen.getByLabelText('Terminal Receipt Layout')).toBeTruthy()
  })

  it('uses separate owner name fields and preserves the store name as a separate value', async () => {
    user.firstName = 'Ana'
    user.lastName = 'Santos'
    user.username = 'anasantos1'
    updateLocalOwnerProfile.mockResolvedValue({
      ...user,
      firstName: 'Maria Elena',
      lastName: "O'Neil",
      displayName: "Maria Elena O'Neil",
    })
    renderSettings('/settings?section=store')

    expect(screen.getByLabelText('Store name').value).toBe('Initial Store')
    expect(screen.getByLabelText('Owner first name').value).toBe('Ana')
    expect(screen.getByLabelText('Owner last name').value).toBe('Santos')
    fireEvent.change(screen.getByLabelText('Owner first name'), { target: { value: 'Maria Elena' } })
    fireEvent.change(screen.getByLabelText('Owner last name'), { target: { value: "O'Neil" } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(saveStoreProfile).toHaveBeenCalledWith({
      user,
      values: expect.objectContaining({ owner: "Maria Elena O'Neil", storeName: 'Initial Store' }),
    }))
    expect(updateLocalOwnerProfile).toHaveBeenCalledWith({
      user,
      firstName: 'Maria Elena',
      lastName: "O'Neil",
      username: user.username,
    })
    expect(updateOfflineUserProfile).toHaveBeenCalled()
    user.firstName = undefined
    user.lastName = undefined
    user.username = undefined
  })

  it('provides local Staff and Sync Center content within Settings without Integration Guide', () => {
    renderSettings('/settings?section=staff')
    expect(screen.getByText('Local staff section')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Sync Center' }))
    expect(screen.getByText('Local sync status section')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Integration Guide' })).toBeNull()
  })

  it('exposes My Profile and Sync Center to cashiers while hiding owner-only Store and Staff tabs', () => {
    user.storeRole = 'cashier'
    user.role = 'cashier'
    try {
      renderSettings('/settings?section=store')
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['My Profile', 'Sync Center'])
      expect(screen.getByText('Owner profile section')).toBeTruthy()
      expect(screen.queryByRole('tab', { name: 'Store' })).toBeNull()
      expect(screen.queryByRole('tab', { name: 'Staff' })).toBeNull()
      fireEvent.click(screen.getByRole('tab', { name: 'Sync Center' }))
      expect(screen.getByText('Local sync status section')).toBeTruthy()
    } finally {
      user.storeRole = 'owner'
      user.role = 'admin'
    }
  })

  it('shows and switches Store and Staff navigation on desktop viewports even with mixed-case owner role', () => {
    const origWidth = window.innerWidth
    const origHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    window.dispatchEvent(new Event('resize'))
    user.role = 'Owner'
    user.storeRole = undefined
    try {
      renderSettings('/settings')
      const tablist = screen.getByRole('tablist', { name: 'Settings sections' })
      expect(tablist.className).toContain('md:sticky')
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'Profile',
        'Store',
        'Staff',
        'Sync Center',
      ])

      const storeTab = screen.getByRole('tab', { name: 'Store' })
      fireEvent.click(storeTab)
      expect(storeTab.getAttribute('aria-selected')).toBe('true')
      expect(screen.getByLabelText('Store name')).toBeTruthy()

      const staffTab = screen.getByRole('tab', { name: 'Staff' })
      fireEvent.click(staffTab)
      expect(staffTab.getAttribute('aria-selected')).toBe('true')
      expect(screen.getByText('Local staff section')).toBeTruthy()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight })
      user.storeRole = 'owner'
      user.role = 'admin'
    }
  })
})
