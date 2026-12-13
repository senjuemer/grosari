// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import PhilippineMobileInput from './PhilippineMobileInput'

function MobileInputHarness() {
  const [mobileNumber, setMobileNumber] = useState('')
  return (
    <PhilippineMobileInput
      id="mobile-number"
      value={mobileNumber}
      onChange={setMobileNumber}
    />
  )
}

describe('PhilippineMobileInput', () => {
  it('renders a local flag graphic, keeps +63 fixed, and formats the ten-digit national number', () => {
    const { container } = render(<MobileInputHarness />)
    const input = screen.getByLabelText('Mobile Number')

    expect(screen.getByRole('img', { name: 'Philippines' })).toBeTruthy()
    expect(container.querySelector('svg[data-testid="philippines-flag"]')).toBeTruthy()
    expect(container.textContent).not.toContain('PH')
    expect(screen.getByText('+63')).toBeTruthy()
    expect(input.placeholder).toBe('9XXXXXXXXX')
    fireEvent.change(input, { target: { value: '9171234567' } })
    expect(input.value).toBe('917 123 4567')
  })

  it('rejects letters, an eleven-digit trunk-prefixed number, and overflow', () => {
    render(<MobileInputHarness />)
    const input = screen.getByLabelText('Mobile Number')

    fireEvent.change(input, { target: { value: '9171234567' } })
    fireEvent.change(input, { target: { value: '917123456a' } })
    expect(input.value).toBe('917 123 4567')

    fireEvent.change(input, { target: { value: '09171234567' } })
    expect(input.value).toBe('917 123 4567')

    fireEvent.change(input, { target: { value: '91712345678' } })
    expect(input.value).toBe('917 123 4567')
  })
})
