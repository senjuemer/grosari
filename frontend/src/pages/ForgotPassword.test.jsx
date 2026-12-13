// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const { resetPin, sendOtpCode, verifyOtpCode } = vi.hoisted(() => ({
  resetPin: vi.fn(),
  sendOtpCode: vi.fn(),
  verifyOtpCode: vi.fn(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ resetPin }),
}))
vi.mock('../services/mobilePinAuth', () => ({ sendOtpCode, verifyOtpCode }))

import ForgotPassword from './ForgotPassword'

describe('ForgotPassword page', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('uses the shared flag and fixed-prefix input and normalizes recovery numbers', async () => {
    sendOtpCode.mockResolvedValue({
      provider: 'dev_echo',
      devOtp: '123456',
      cooldownSeconds: 60,
    })
    const { container } = render(
      <MemoryRouter initialEntries={['/forgot-pin']}>
        <ForgotPassword />
      </MemoryRouter>,
    )
    const input = screen.getByLabelText('Registered Mobile Number')

    expect(screen.getByRole('img', { name: 'Philippines' })).toBeTruthy()
    expect(container.querySelector('svg[data-testid="philippines-flag"]')).toBeTruthy()
    expect(container.textContent).not.toContain('PH')
    expect(screen.getByText('+63')).toBeTruthy()
    expect(input.placeholder).toBe('9XXXXXXXXX')

    fireEvent.change(input, { target: { value: '9171234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send OTP' }))
    expect(await screen.findByText(/Development-only code generated.*No SMS was sent/i)).toBeTruthy()
    expect(sendOtpCode).toHaveBeenCalledWith({
      mobileNumber: '+639171234567',
      purpose: 'reset_pin',
    })
  })
})
