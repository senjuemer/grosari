// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { POSProvider, usePOS } from './POSContext'
import ProductCard from '../components/pos/ProductCard'
import CartSheet from '../components/pos/CartSheet'
import POS from '../pages/POS'
import { db, loadCart, putStoreCatalogRecord } from '../database/localDb'

const testUser = vi.hoisted(() => ({
  id: 'pos-owner-1',
  storeId: 'pos-store-1',
  storeRole: 'owner',
  role: 'admin',
  email: 'owner@grosari.test',
}))

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ user: testUser, loading: false }),
}))

const sampleProducts = [
  {
    id: 'p-kopiko',
    name: 'KOPIKO Blanca',
    sku: 'KPK-1',
    barcode: '4800001',
    category: 'Beverages',
    baseUnit: 'pack',
    stockBase: 2,
    reorderLevel: 5,
    units: [{ id: 'u-1', label: 'Pack', factor: 1, allowFraction: false, priceCentavos: 1500 }],
  },
  {
    id: 'p-empty',
    name: 'Zero Stock Noodle',
    sku: 'NDL-0',
    barcode: '4800002',
    category: 'Noodles',
    baseUnit: 'pc',
    stockBase: 0,
    reorderLevel: 5,
    units: [{ id: 'u-2', label: 'Piece', factor: 1, allowFraction: false, priceCentavos: 1200 }],
  },
  {
    id: 'p-rice',
    name: 'Rice',
    sku: 'RIC-1',
    barcode: '4800003',
    category: 'Rice & Grains',
    baseUnit: 'Kilogram',
    stockBase: 44,
    reorderLevel: 5,
    units: [
      { id: 'u-kg', label: 'Kilogram', factor: 1, allowFraction: true, step: 0.25, priceCentavos: 5000 },
      { id: 'u-sack', label: 'Sack', factor: 25, allowFraction: false, priceCentavos: 120000 },
    ],
  },
  {
    id: 'p-sugar-half',
    name: 'Brown Sugar',
    sku: 'SGR-HALF',
    barcode: '4800004',
    category: 'Baking & Cooking',
    baseUnit: 'Kilogram',
    stockBase: 0.5,
    reorderLevel: 1,
    units: [{ id: 'u-sugar-kg', label: 'Kilogram', factor: 1, allowFraction: true, step: 0.25, priceCentavos: 6000 }],
  },
]

function Harness() {
  const { products, cart, addItem, notice, cartValidation } = usePOS()
  const lineKopiko = cart.items.find((i) => i.productId === 'p-kopiko')
  return (
    <div>
      {notice && <div role="status">{notice.text}</div>}
      <div data-testid="kopiko-qty">{lineKopiko?.quantity || 0}</div>
      <div data-testid="cart-valid">{String(cartValidation.valid)}</div>
      <button type="button" onClick={() => addItem(products.find((p) => p.id === 'p-kopiko'))}>
        Rapid Add
      </button>
      {products.map((product) => (
        <ProductCard
          key={product.id}
          product={product}
          inCartBaseMilli={Math.round((cart.items.find((l) => l.productId === product.id)?.quantity || 0) * 1000)}
          onAdd={addItem}
        />
      ))}
      <CartSheet open={true} onClose={() => {}} onCheckout={() => {}} />
    </div>
  )
}

beforeEach(async () => {
  localStorage.clear()
  await db.open()
  for (const product of sampleProducts) {
    await putStoreCatalogRecord(product, testUser)
  }
})

afterEach(async () => {
  cleanup()
  localStorage.clear()
  await db.delete()
})

describe('POSContext + ProductCard + CartSheet stock enforcement', () => {
  it('enforces stock limit of 2 on rapid adds, disables zero-stock product, and rejects direct input of 10', async () => {
    render(
      <POSProvider>
        <Harness />
      </POSProvider>,
    )

    await waitFor(() => expect(screen.getByText('KOPIKO Blanca')).toBeTruthy())

    // Both card image button and + button are disabled and show Out of stock
    const zeroButtons = screen.getAllByRole('button', { name: 'Zero Stock Noodle out of stock' })
    expect(zeroButtons).toHaveLength(2)
    zeroButtons.forEach((btn) => expect(btn.disabled).toBe(true))
    expect(screen.getAllByText('Out of stock').length).toBeGreaterThan(0)

    // Add 3 times in rapid succession -> capped at 2
    const rapidBtn = screen.getByRole('button', { name: 'Rapid Add' })
    fireEvent.click(rapidBtn)
    fireEvent.click(rapidBtn)
    fireEvent.click(rapidBtn)

    await waitFor(() => expect(screen.getByTestId('kopiko-qty').textContent).toBe('2'))
    expect(screen.getByRole('status').textContent).toBe(
      'Insufficient stock. Only 2 units are available, and all 2 are already in your cart.',
    )

    // ProductCard add button and CartSheet + button are now disabled at limit 2
    const incBtn = screen.getByRole('button', { name: 'Increase KOPIKO Blanca' })
    expect(incBtn.disabled).toBe(true)

    // Direct numeric input of 10 in CartSheet is rejected and reverted to 2
    const qtyInput = screen.getByLabelText('KOPIKO Blanca quantity')
    fireEvent.change(qtyInput, { target: { value: '10' } })
    fireEvent.blur(qtyInput)

    await waitFor(() => expect(qtyInput.value).toBe('2'))
    expect(screen.getByTestId('kopiko-qty').textContent).toBe('2')
    expect(screen.getByTestId('cart-valid').textContent).toBe('true')
  })

  it('adds 1 full unit on fractional product +, supports steppers and manual decimal entry, and clamps < 1 stock cleanly', async () => {
    render(
      <POSProvider>
        <Harness />
      </POSProvider>,
    )

    await waitFor(() => expect(screen.getByText('Rice')).toBeTruthy())

    const addRiceBtn = screen.getByRole('button', { name: 'Add Rice to cart' })
    fireEvent.click(addRiceBtn)

    const riceQtyInput = await screen.findByLabelText('Rice quantity')
    expect(riceQtyInput.value).toBe('1')
    expect(screen.getByText('1 in cart')).toBeTruthy()
    expect(screen.getAllByText('₱50.00').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Increase Rice' }))
    await waitFor(() => expect(riceQtyInput.value).toBe('2'))
    expect(screen.getByText('2 in cart')).toBeTruthy()
    expect(screen.getAllByText('₱100.00').length).toBeGreaterThan(0)

    fireEvent.change(riceQtyInput, { target: { value: '0.5' } })
    fireEvent.blur(riceQtyInput)
    await waitFor(() => expect(riceQtyInput.value).toBe('0.5'))
    expect(screen.getAllByText('₱25.00').length).toBeGreaterThan(0)

    fireEvent.change(riceQtyInput, { target: { value: '1.5' } })
    fireEvent.blur(riceQtyInput)
    await waitFor(() => expect(riceQtyInput.value).toBe('1.5'))
    expect(screen.getAllByText('₱75.00').length).toBeGreaterThan(0)

    // Decrement by 1 from 1.5 -> 0.5, then decrement again removes the line
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Rice' }))
    await waitFor(() => expect(riceQtyInput.value).toBe('0.5'))
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Rice' }))
    await waitFor(() => expect(screen.queryByLabelText('Rice quantity')).toBeNull())

    // Low-stock < 1 fractional product (0.5 kg left) clamps cleanly to 0.5
    fireEvent.click(screen.getByRole('button', { name: 'Add Brown Sugar to cart' }))
    const sugarQtyInput = await screen.findByLabelText('Brown Sugar quantity')
    expect(sugarQtyInput.value).toBe('0.5')
    expect(screen.getByText('0.5 in cart')).toBeTruthy()
    expect(screen.getAllByText('₱30.00').length).toBeGreaterThan(0)
  })

  it('clears the cart and persisted IndexedDB draft immediately upon transaction completion and receipt dismissal', async () => {
    render(
      <MemoryRouter>
        <POSProvider>
          <POS />
        </POSProvider>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Add Rice to cart' }, { timeout: 4000 }))
    await waitFor(() => expect(screen.getByText('1 in cart')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /View cart/i }))
    fireEvent.click(await screen.findByRole('button', { name: /Proceed to payment/i }))

    const amountInput = await screen.findByPlaceholderText('0.00')
    fireEvent.change(amountInput, { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: /Complete cash sale/i }))

    const receiptDialog = await screen.findByRole('article', { name: 'Receipt' })
    expect(within(receiptDialog).getByText('1 × Kilogram @ ₱50.00')).toBeTruthy()

    // Cart bar and persisted cart must already be cleared before dismissing receipt
    expect(screen.queryByText('1 in cart')).toBeNull()
    expect((await loadCart(testUser)).items).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: /New transaction/i }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Receipt' })).toBeNull())
    expect(screen.queryByText('1 in cart')).toBeNull()
    expect((await loadCart(testUser)).items).toEqual([])

    // Also verify closing receipt via Escape after a second transaction leaves cart cleared
    fireEvent.click(screen.getByRole('button', { name: 'Add Rice to cart' }))
    await waitFor(() => expect(screen.getByText('1 in cart')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /View cart/i }))
    fireEvent.click(await screen.findByRole('button', { name: /Proceed to payment/i }))
    fireEvent.change(await screen.findByPlaceholderText('0.00'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /Complete cash sale/i }))
    await screen.findByRole('article', { name: 'Receipt' })

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Receipt' })).toBeNull())
    expect(screen.queryByText('1 in cart')).toBeNull()
    expect((await loadCart(testUser)).items).toEqual([])
  }, 15000)

  it('updates mobile floating cart bar count and peso total immediately (5 x ₱15.00 = ₱75.00)', async () => {
    await putStoreCatalogRecord({
      id: 'p-kopiko',
      name: 'KOPIKO Blanca',
      description: 'Creamy 3-in-1 coffee twin pack',
      sku: 'KPK-1',
      barcode: '4800001',
      category: 'Beverages',
      baseUnit: 'pack',
      stockBase: 10,
      reorderLevel: 5,
      units: [{ id: 'u-1', label: 'Pack', factor: 1, allowFraction: false, priceCentavos: 1500 }],
    }, testUser)

    render(
      <MemoryRouter>
        <POSProvider>
          <POS />
        </POSProvider>
      </MemoryRouter>,
    )

    const addBtn = await screen.findByRole('button', { name: 'Add KOPIKO Blanca to cart' }, { timeout: 4000 })
    expect(screen.getByText('Creamy 3-in-1 coffee twin pack')).toBeTruthy()
    const mobileBar = screen.getByTestId('mobile-cart-bar')
    expect(within(mobileBar).getByTestId('mobile-cart-total').textContent).toBe('₱0.00')

    for (let i = 0; i < 5; i++) {
      fireEvent.click(addBtn)
    }

    await waitFor(() => {
      expect(within(mobileBar).getByTestId('mobile-cart-total').textContent).toBe('₱75.00')
    })
    expect(within(mobileBar).getByText('5 Items')).toBeTruthy()
    expect(mobileBar.getAttribute('aria-label')).toBe('View cart (5 items, ₱75.00)')
    expect(screen.getByRole('button', { name: /COMPLETE SALE · ₱75\.00/i })).toBeTruthy()
  }, 15000)
})
