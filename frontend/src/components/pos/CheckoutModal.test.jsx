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

vi.mock('../../services/sync', () => ({
  isHostedSyncEnabled: () => false,
  syncService: { sync: vi.fn() },
}))

vi.mock('../../services/gcashQrStorage', () => ({
  useStoreGcashQr: () => ({
    accountName: 'NANAY NENA STORE',
    qrPath: 'store-1/gcash-qr/qr.png',
    qrUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    loading: false,
  }),
}))

vi.mock('../ledger/GcashReceiptScanner', () => ({
  default: ({ onDetected, onClose }) => (
    <div data-testid="mock-gcash-scanner">
      <button
        type="button"
        onClick={() =>
          onDetected({
            name: 'MA*** A.',
            senderName: 'MA*** A.',
            reference: '9012345678901',
            amount: '15.00',
            transactionAt: '2026-12-13T10:18',
            text: 'Express Send\nMA*** A.\n₱ 15.00\nRef. No. 9012 3456 78901\nDec 13, 2026 10:18 AM',
          })
        }
      >
        Simulate Valid Scan
      </button>
      <button
        type="button"
        onClick={() =>
          onDetected({
            name: 'JU*** D.',
            senderName: 'JU*** D.',
            reference: '1111222233334',
            amount: '10.00',
            transactionAt: '2026-12-13T10:20',
            text: 'Ref. No. 1111 2222 33334\n₱ 10.00\nDec 13, 2026 10:20 AM',
          })
        }
      >
        Simulate Mismatch Scan
      </button>
      <button type="button" onClick={onClose}>Close Mock</button>
    </div>
  ),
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

  it('calls clearCart() and resets amount immediately after finalizeSale before refreshProducts()', async () => {
    vi.spyOn(salesService, 'getLocalStockShortages').mockReturnValue([])
    vi.spyOn(salesService, 'finalizeSale').mockResolvedValue({
      id: 'sale-1',
      receiptNumber: 'R-001',
      totalCentavos: 1500,
    })

    const onSuccess = vi.fn()
    render(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={onSuccess} />)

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

  it('displays store GCash QR, auto-fills scanned receipt, flags amount mismatch, and blocks duplicate references', async () => {
    vi.spyOn(salesService, 'getLocalStockShortages').mockReturnValue([])
    vi.spyOn(salesService, 'checkDuplicateGcashReference').mockResolvedValueOnce({ duplicate: false })
    const finalizeSpy = vi.spyOn(salesService, 'finalizeSale').mockResolvedValue({
      id: 'sale-gcash-1',
      receiptNumber: 'R-GCASH-1',
      totalCentavos: 1500,
      paymentMethod: 'gcash',
    })

    const onSuccess = vi.fn()
    render(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={onSuccess} />)

    fireEvent.click(screen.getByRole('button', { name: /GCash QR/i }))
    expect(screen.getByText('NANAY NENA STORE')).toBeTruthy()
    expect(screen.getByAltText('Store GCash QR')).toBeTruthy()

    // Open receipt scanner and simulate mismatched scan (₱10.00 vs ₱15.00 due)
    fireEvent.click(screen.getByRole('button', { name: /Scan GCash Receipt/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Simulate Mismatch Scan' }))
    expect(screen.getByText(/differs from total due/i)).toBeTruthy()

    // Scan matching receipt
    fireEvent.click(screen.getByRole('button', { name: /Scan GCash Receipt/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Simulate Valid Scan' }))
    expect(screen.getByLabelText(/Reference Number/i).value).toBe('9012345678901')
    expect(screen.getByText('13-digit Ref Valid')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Complete GCash sale/i }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(finalizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        payment: expect.objectContaining({
          method: 'gcash',
          confirmed: true,
          reference: '9012345678901',
          senderName: 'MA*** A.',
        }),
      }),
    )

    // Now test duplicate reference block
    vi.spyOn(salesService, 'checkDuplicateGcashReference').mockResolvedValueOnce({
      duplicate: true,
      message: 'This GCash reference number has already been recorded. Please review the existing transaction.',
    })
    render(<CheckoutModal open={true} onClose={vi.fn()} onSuccess={vi.fn()} />)
    fireEvent.click(screen.getAllByRole('button', { name: /GCash QR/i })[0])
    const refInput = screen.getByLabelText(/Reference Number/i)
    fireEvent.change(refInput, { target: { value: '9012345678901' } })
    fireEvent.click(screen.getByRole('button', { name: /Complete GCash sale/i }))
    await waitFor(() => expect(screen.getByText(/already been recorded/i)).toBeTruthy())
  })
})
