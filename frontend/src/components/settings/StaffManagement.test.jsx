// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const services = vi.hoisted(() => ({
  listStaff: vi.fn(),
  createMobileCashier: vi.fn(),
  resetCashierPin: vi.fn(),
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

describe('Staff settings', () => {
  it('shows local-only staff status and removes cashier invitation UI', async () => {
    services.listStaff.mockResolvedValue({ memberships: [], transportEnabled: false, localOnly: true })
    render(<StaffManagement />)
    expect(await screen.findByText('No cashiers are registered on this device.')).toBeTruthy()
    expect(screen.getByText(/no staff data is synchronized to another device/i)).toBeTruthy()
    expect(screen.queryByLabelText(/cashier email/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /invite cashier|copy link/i })).toBeNull()
  })

  it('requires PIN confirmation, saves a local cashier, and never shows the saved PIN', async () => {
    services.listStaff
      .mockResolvedValueOnce({ memberships: [], transportEnabled: false, localOnly: true })
      .mockResolvedValueOnce({
        memberships: [{ user_id: 'cashier-1', role: 'cashier', status: 'active', first_name: 'Maria', last_name: 'Santos', display_name: 'Maria Santos', mobile_number: '+639175550102' }],
        transportEnabled: false,
        localOnly: true,
      })
    services.createMobileCashier.mockResolvedValue({ user_id: 'cashier-1' })
    render(<StaffManagement />)

    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Maria' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Santos' } })
    fireEvent.change(screen.getByLabelText('Philippine mobile number'), { target: { value: '09175550102' } })
    fireEvent.change(screen.getByLabelText('Six-digit PIN'), { target: { value: '482910' } })
    fireEvent.change(screen.getByLabelText('Confirm PIN'), { target: { value: '482910' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add cashier' }))

    expect((await screen.findByRole('status')).textContent).toMatch(/saved on this device/i)
    expect(services.createMobileCashier).toHaveBeenCalledWith(expect.objectContaining({
      firstName: 'Maria',
      lastName: 'Santos',
      mobileNumber: '09175550102',
      pin: '482910',
      confirmPin: '482910',
      user,
    }))
    expect(screen.queryByText('482910')).toBeNull()
    expect(await screen.findByText('Maria Santos')).toBeTruthy()
  })

  it('surfaces local staff service errors without a success notice', async () => {
    services.listStaff.mockResolvedValue({ memberships: [], transportEnabled: false, localOnly: true })
    services.createMobileCashier.mockRejectedValue(new Error('mobile number already exists'))
    render(<StaffManagement />)
    await screen.findByText('No cashiers are registered on this device.')
    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Cashier' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Tester' } })
    fireEvent.change(screen.getByLabelText('Philippine mobile number'), { target: { value: '09175550102' } })
    fireEvent.change(screen.getByLabelText('Six-digit PIN'), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('Confirm PIN'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add cashier' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/already exists/)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
