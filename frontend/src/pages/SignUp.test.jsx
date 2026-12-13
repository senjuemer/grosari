// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const { registerWithMobilePin, sendOtpCode, verifyOtpCode } = vi.hoisted(() => ({
  registerWithMobilePin: vi.fn(),
  sendOtpCode: vi.fn(),
  verifyOtpCode: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, registerWithMobilePin }),
}))
vi.mock('../services/mobilePinAuth', () => ({ sendOtpCode, verifyOtpCode }))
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

function fillPin(groupName, value) {
  const fields = screen.getByRole('group', { name: groupName }).querySelectorAll('input')
  value.split('').forEach((digit, index) => fireEvent.change(fields[index], { target: { value: digit } }))
}

describe('mobile/PIN owner sign-up page', () => {
  beforeEach(() => {
    registerWithMobilePin.mockReset()
    registerWithMobilePin.mockResolvedValue({ id: 'local-owner', storeId: 'local-store' })
    sendOtpCode.mockReset().mockResolvedValue({
      provider: 'dev_echo',
      devOtp: '123456',
      cooldownSeconds: 60,
    })
    verifyOtpCode.mockReset().mockResolvedValue({
      verified: true,
      verificationToken: 'signed-local-otp-token',
    })
  })
  afterEach(cleanup)

  it('offers local OTP and six-digit PIN setup without email registration', async () => {
    renderSignUp()
    expect(screen.getByLabelText('Store Name')).toBeTruthy()
    expect(screen.getByLabelText('First Name')).toBeTruthy()
    expect(screen.getByLabelText('Last Name')).toBeTruthy()
    expect(screen.getByLabelText('Mobile Number')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Philippines' })).toBeTruthy()
    expect(screen.getByText('+63')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Enter your PIN' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Confirm your PIN' })).toBeTruthy()
    expect([...screen.getByRole('group', { name: 'Enter your PIN' }).querySelectorAll('input'),
      ...screen.getByRole('group', { name: 'Confirm your PIN' }).querySelectorAll('input')]
      .every((input) => input.type === 'password')).toBe(true)
    expect(screen.queryByRole('button', { name: /show.*pin/i })).toBeNull()
    expect(screen.queryByText('Show PIN')).toBeNull()
    expect(screen.queryByText('Use 09XXXXXXXXX, 9XXXXXXXXX, or +639XXXXXXXXX.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Create Store & Sign In' }).querySelector('svg')).toBeNull()
    expect(screen.queryByLabelText(/email/i)).toBeNull()
    expect(screen.queryByLabelText(/password/i)).toBeNull()

    fireEvent.change(screen.getByLabelText('Store Name'), { target: { value: 'Tindahan Local' } })
    fireEvent.change(screen.getByLabelText('First Name'), { target: { value: 'Maria' } })
    fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Cruz' } })
    fireEvent.change(screen.getByLabelText('Mobile Number'), { target: { value: '9171234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }))
    expect(await screen.findByText(/Development-only code generated.*No SMS was sent/i)).toBeTruthy()
    expect(screen.getByText('123456')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/6-Digit One-Time Verification Code/i), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Code' }))
    expect(await screen.findByText(/Mobile number verified/i)).toBeTruthy()

    fillPin('Enter your PIN', '135790')
    fillPin('Confirm your PIN', '135791')
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/PIN confirmation does not match/i)
    expect(registerWithMobilePin).not.toHaveBeenCalled()

    fillPin('Confirm your PIN', '135790')
    fireEvent.click(screen.getByRole('button', { name: 'Create Store & Sign In' }))
    await screen.findByText('Dashboard destination')
    expect(registerWithMobilePin).toHaveBeenCalledWith(expect.objectContaining({
      storeName: 'Tindahan Local',
      firstName: 'Maria',
      lastName: 'Cruz',
      mobileNumber: '+639171234567',
      pin: '135790',
      verificationToken: 'signed-local-otp-token',
    }))
  })

  it('does not claim OTP verification without a signed token', async () => {
    verifyOtpCode.mockResolvedValue({ verified: true })
    renderSignUp()
    fireEvent.change(screen.getByLabelText('Mobile Number'), { target: { value: '9171234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }))
    await screen.findByText(/Development-only code generated.*No SMS was sent/i)
    fireEvent.change(screen.getByLabelText(/6-Digit One-Time Verification Code/i), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify Code' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not return a signed confirmation/i)
    expect(screen.queryByText(/Mobile number verified/i)).toBeNull()
  })
})
