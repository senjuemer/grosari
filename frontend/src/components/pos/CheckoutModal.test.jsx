// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CheckoutModal from './CheckoutModal'
import * as salesService from '../../services/sales'

const mockState = vi.hoisted(() => ({
  clearCart: vi.fn(),
  refreshProducts: vi.fn(),
  setNotice: vi.fn(),
  callOrder: [],
  cart: {
    items: [
      {
        key: 'p1:u1',
        productId: 'p1',
        unitId: 'u1',
        name: 'Coffee',
        unitLabel: 'pc',
        unitPriceCentavos: 1500,
        conversionFactor: 1,
        quantity: 1,
      },
    ],
    discount: { type: 'fixed', value: 0 },
  },
  products: [
    {
      id: 'p1',
      name: 'Coffee',
      baseUnit: 'pc',
      stockBase: 5,
      units: [{ id: 'u1', label: 'pc', factor: 1, priceCentavos: 1500, allowFraction: false }],
    },
  ],
}))

vi.mock('../../context/POSContext', () => ({
  usePOS: () => ({
    cart: mockState.cart,
    products: mockState.products,
    total: 1500,
    clearCart: (...args) => {
      mockState.callOrder.push('clearCart')
      return mockState.clearCart(...args)
    },
    refreshProducts: (...args) => {
      mockState.callOrder.push('refreshProducts')
      return mockState.refreshProducts(...args)
    },
    setNotice: mockState.setNotice,
  }),
}))

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-1', storeId: 'store-1', storeRole: 'cashier', role: 'cashier', email: 'c@store.ph' },
  }),
}))

vi.mock('../../services/storeProfile', () => ({
  getCachedStoreProfile: vi.fn().mockResolvedValue(null),
  readCachedStoreProfileSync: vi.fn(() => ({ storeName: 'Test Store', owner: 'Owner', contact: '', address: '', receiptMessage: 'Thanks!', timezone: 'Asia/Manila' })),
  resolveCashierDisplayName: vi.fn(() => 'Cashier'),
}))

describe('CheckoutModal state cleanup & cart clearing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.callOrder = []
    mockState.refreshProducts.mockResolvedValue([])
  })

  afterEach(() => {
    cleanup()
  })

  it('calls clearCart() and resets amount immediately after finalizeSale before refreshProducts() without GCash QR option', async () => {
    vi.spyOn(salesService, 'getLocalStockShortages').mockReturnValue([])
    vi.spyOn(salesService, 'finalizeSale').mockResolvedValue({
      id: 'sale-1',
      receiptNumber: 'R-001',
      totalCentavos: 1500,
    })

    const onSuccess = vi.fn()
    render(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={onSuccess} />)

    expect(screen.queryByRole('button', { name: /GCash QR/i })).toBeNull()

    const input = screen.getByPlaceholderText('0.00')
    fireEvent.change(input, { target: { value: '20' } })
    expect(input.value).toBe('20')

    fireEvent.click(screen.getByRole('button', { name: /Complete cash sale/i }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(mockState.clearCart).toHaveBeenCalledTimes(1)
    expect(input.value).toBe('')
    const clearIndex = mockState.callOrder.indexOf('clearCart')
    const lastRefreshIndex = mockState.callOrder.lastIndexOf('refreshProducts')
    expect(clearIndex).toBeGreaterThan(-1)
    expect(clearIndex).toBeLessThan(lastRefreshIndex)
  })

  it('resets amount, stockWarning, and error when the modal closes', async () => {
    vi.spyOn(salesService, 'getLocalStockShortages').mockReturnValue([])
    vi.spyOn(salesService, 'finalizeSale').mockRejectedValue(new Error('Sale failed test'))

    const { rerender } = render(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={vi.fn()} />)
    const input = screen.getByPlaceholderText('0.00')
    fireEvent.change(input, { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /Complete cash sale/i }))

    await waitFor(() => expect(screen.getByText('Sale failed test')).toBeTruthy())

    rerender(<CheckoutModal open={false} onClose={vi.fn()} onSuccess={vi.fn()} />)
    rerender(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={vi.fn()} />)

    expect(screen.getByPlaceholderText('0.00').value).toBe('')
    expect(screen.queryByText('Sale failed test')).toBeNull()
  })
})
