// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import CartSheet from './CartSheet'

const mockItems = [
  { key: '1:u1', productId: '1', unitId: 'u1', name: 'NESCAFE Original', unitLabel: 'Sachet', unitPriceCentavos: 1500, conversionFactor: 1, quantity: 3, allowFraction: false },
  { key: '2:u2', productId: '2', unitId: 'u2', name: 'Downy', unitLabel: 'Sachet', unitPriceCentavos: 1000, conversionFactor: 1, quantity: 2, allowFraction: false },
  { key: '3:u3', productId: '3', unitId: 'u3', name: 'Rexona', unitLabel: 'Sachet', unitPriceCentavos: 1200, conversionFactor: 1, quantity: 1, allowFraction: false },
]

const mockProducts = [
  { id: '1', name: 'NESCAFE Original', baseUnit: 'Sachet', stockBase: 20, units: [{ id: 'u1', label: 'Sachet', factor: 1, priceCentavos: 1500, allowFraction: false }] },
  { id: '2', name: 'Downy', baseUnit: 'Sachet', stockBase: 20, units: [{ id: 'u2', label: 'Sachet', factor: 1, priceCentavos: 1000, allowFraction: false }] },
  { id: '3', name: 'Rexona', baseUnit: 'Sachet', stockBase: 20, units: [{ id: 'u3', label: 'Sachet', factor: 1, priceCentavos: 1200, allowFraction: false }] },
]

vi.mock('../../context/POSContext', () => ({
  usePOS: () => ({
    products: mockProducts,
    cart: { items: mockItems, discount: { type: 'fixed', value: 0 } },
    setQuantity: vi.fn(),
    changeUnit: vi.fn(),
    removeItem: vi.fn(),
    clearCart: vi.fn(),
    setDiscount: vi.fn(),
    cartValidation: { valid: true, issues: [], byKey: {} },
    subtotal: 7700,
    discount: 0,
    total: 7700,
  }),
}))

describe('CartSheet mobile layering and pinned checkout footer', () => {
  afterEach(cleanup)

  it('layers at z-50 above the mobile bottom navigation and keeps Proceed to payment visible and clickable with multiple items', () => {
    const onCheckout = vi.fn()
    render(<CartSheet open={true} onClose={vi.fn()} onCheckout={onCheckout} />)

    const backdrop = screen.getByTestId('cart-sheet-backdrop')
    expect(backdrop.className).toContain('z-50')

    expect(screen.getByText('NESCAFE Original')).toBeTruthy()
    expect(screen.getByText('Downy')).toBeTruthy()
    expect(screen.getByText('Rexona')).toBeTruthy()

    const proceedBtn = screen.getByRole('button', { name: /Proceed to payment · ₱77\.00/i })
    expect(proceedBtn.disabled).toBe(false)
    fireEvent.click(proceedBtn)
    expect(onCheckout).toHaveBeenCalledTimes(1)
  })
})
