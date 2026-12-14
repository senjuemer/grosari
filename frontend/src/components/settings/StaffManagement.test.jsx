// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const services = vi.hoisted(() => ({
  listStaff: vi.fn(),
  createStaffCashier: vi.fn(),
  resetCashierPassword: vi.fn(),
  updateCashierInformation: vi.fn(),
  updateCashierAvatar: vi.fn(),
  disableCashier: vi.fn(),
  enableCashier: vi.fn(),
  deleteCashier: vi.fn(),
}))
const user = { id: 'owner', storeId: 'store-1', storeRole: 'owner', offlineAuthenticated: true }
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user }) }))
vi.mock('../../services/staffManagement', () => services)
import StaffManagement from './StaffManagement'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Staff settings (username + password)', () => {
  it('shows username-based staff controls without email invitations', async () => {
    services.listStaff.mockResolvedValue({ memberships: [], transportEnabled: false, localOnly: true })
    render(<StaffManagement />)
    expect(await screen.findByText(/No cashier accounts yet/i)).toBeTruthy()
    expect(screen.queryByLabelText(/cashier email/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /invite cashier|copy link/i })).toBeNull()
  })

  it('requires password confirmation, saves a cashier by username, and displays @username without exposing password', async () => {
    services.listStaff
      .mockResolvedValueOnce({ memberships: [], transportEnabled: false, localOnly: true })
      .mockResolvedValueOnce({
        memberships: [{ user_id: 'cashier-1', role: 'cashier', status: 'active', first_name: 'Maria', last_name: 'Santos', display_name: 'Maria Santos', username: 'mariacash1' }],
        transportEnabled: false,
        localOnly: true,
      })
    services.createStaffCashier.mockResolvedValue({ user_id: 'cashier-1' })
    render(<StaffManagement />)

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Maria' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Santos' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'MariaCash1' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'CashPass1' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'CashPass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add cashier' }))

    expect((await screen.findByRole('status')).textContent).toMatch(/@mariacash1 saved/i)
    expect(services.createStaffCashier).toHaveBeenCalledWith(expect.objectContaining({
      firstName: 'Maria',
      lastName: 'Santos',
      username: 'mariacash1',
      password: 'CashPass1',
      confirmPassword: 'CashPass1',
      user,
    }))
    expect(screen.queryByText('CashPass1')).toBeNull()
    expect(await screen.findByText('Maria Santos')).toBeTruthy()
    expect(screen.getByText('@mariacash1')).toBeTruthy()
  })

  it('surfaces staff service errors without a success notice', async () => {
    services.listStaff.mockResolvedValue({ memberships: [], transportEnabled: false, localOnly: true })
    services.createStaffCashier.mockRejectedValue(new Error('username already exists'))
    render(<StaffManagement />)
    await screen.findByText(/No cashier accounts yet/i)
    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Cashier' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Tester' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'tester01' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'CashPass1' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'CashPass1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add cashier' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/already exists/)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
