// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import UtangLedger from './UtangLedger'
import * as cloudLedgers from '../../services/cloudLedgers'
import * as utangService from '../../services/utang'

const STORE_ID = '22222222-2222-4222-8222-222222222222'
const USER_ID = '33333333-3333-4333-8333-333333333333'
const CUSTOMER_ID = '55555555-5555-4555-8555-555555555555'
const COFFEE_VAR = '66666666-6666-4666-8666-666666666666'
const COFFEE_UNIT = '77777777-7777-4777-8777-777777777777'

const mockUser = {
  id: USER_ID,
  storeId: STORE_ID,
  storeRole: 'cashier',
  role: 'cashier',
  storeName: "Emer's Grocery",
  name: 'Noemi Esmenda',
}

const mockProducts = [
  {
    id: COFFEE_VAR,
    serverVariantId: COFFEE_VAR,
    storeId: STORE_ID,
    name: 'Coffee',
    category: 'Beverages',
    baseUnit: 'Piece',
    stockBase: 5,
    units: [{ id: COFFEE_UNIT, serverUnitId: COFFEE_UNIT, label: 'Piece', factor: 1, priceCentavos: 1500, allowFraction: false }],
  },
]

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser }),
}))

vi.mock('../../context/POSContext', () => ({
  usePOS: () => ({
    products: mockProducts,
    refreshProducts: vi.fn().mockResolvedValue(mockProducts),
  }),
}))

vi.mock('../../services/storeProfile', () => ({
  useStoreProfile: () => ({
    storeId: STORE_ID,
    storeName: "Emer's Grocery",
    owner: 'Emer Doro',
    address: 'San Roque',
    contact: '09171234567',
    receiptMessage: 'Maraming salamat po!',
    timezone: 'Asia/Manila',
  }),
  resolveCashierDisplayName: ({ rawName }) => rawName || 'Noemi Esmenda',
}))

describe('UtangLedger UI integration: partial initial payments, repayments, receipts & statements (no Export PDF)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('shows local Utang records but disables credit sales and payments without a shared database', async () => {
    const createUtangSpy = vi.spyOn(utangService, 'createUtang')
    const recordUtangPaymentSpy = vi.spyOn(utangService, 'recordUtangPayment')
    const ledgerState = {
      customers: [{ id: CUSTOMER_ID, serverId: CUSTOMER_ID, name: 'Ana Cruz', contact: '09170001111', address: 'Purok 1' }],
      records: [{
        id: 'local-debt-1',
        type: 'utang',
        kind: 'debt',
        customerId: CUSTOMER_ID,
        name: 'Ana Cruz',
        amountCentavos: 500,
        saleTotalCentavos: 1500,
        initialPaymentCentavos: 1000,
        createdAt: '2026-11-23T08:00:00+08:00',
        source: 'local',
      }],
    }
    vi.spyOn(cloudLedgers, 'loadMergedUtangRecords').mockImplementation(async () => ({
      customers: ledgerState.customers,
      records: [...ledgerState.records],
    }))

    render(
      <MemoryRouter>
        <UtangLedger />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByText('Ana Cruz')).toBeTruthy())
    expect(screen.getByRole('status').textContent).toMatch(/Local-only mode/)
    expect(screen.getByRole('status').textContent).toMatch(/not shared with your phone or other devices/)
    expect(screen.queryByRole('button', { name: /Export PDF/i })).toBeNull()
    expect(screen.getByRole('button', { name: /New Credit \/ Utang/i }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: /Add Utang/i }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: /Record Payment/i }).disabled).toBe(true)
    expect(createUtangSpy).not.toHaveBeenCalled()
    expect(recordUtangPaymentSpy).not.toHaveBeenCalled()
  }, 15000)
})
