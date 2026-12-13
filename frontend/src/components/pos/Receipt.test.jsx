// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Receipt from './Receipt'
import { formatPeso } from '../../utils/currency'

const transaction = Object.freeze({
  id: 'sale-123', receiptNumber: 'R-20261112-ABC123', createdAt: '2026-11-12T02:30:00Z',
  store: Object.freeze({
    name: 'Aling Nena Grocery',
    ownerName: 'Nena Santos',
    address: '123 Manila',
    contact: '09123456789',
    message: 'Thank you for shopping with us!',
    timezone: 'Asia/Manila',
  }),
  cashier: Object.freeze({ id: 'cashier-1', name: 'Noemi Esmenda' }),
  paymentMethod: 'cash',
  items: Object.freeze([Object.freeze({ key: 'rice', name: 'Rice', quantity: 2, unitLabel: 'kg', unitPriceCentavos: 5500, subtotalCentavos: 11000 })]),
  subtotalCentavos: 11000, discountCentavos: 1000, totalCentavos: 10000,
  amountReceivedCentavos: 15000, changeCentavos: 5000,
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('receipt preview and browser printing', () => {
  it('renders nothing without a transaction', () => {
    render(<Receipt transaction={null}/> )
    expect(screen.queryByRole('article')).toBeNull()
  })

  it('centers the official thermal logo above the business name and preserves transaction details without outdated sync text', () => {
    render(<Receipt transaction={transaction}/> )
    const receipt = screen.getByRole('article', { name: 'Receipt' })
    const logo = within(receipt).getByRole('img', { name: 'Grosari POS' })
    expect(logo.getAttribute('src')).toBe('/receipt-logo.svg')
    expect(logo.parentElement.tagName).toBe('HEADER')
    expect(logo.nextElementSibling.textContent).toBe(transaction.store.name)
    for (const value of [
      `Owner: ${transaction.store.ownerName}`,
      transaction.store.address,
      transaction.store.contact,
      `Receipt: ${transaction.receiptNumber}`,
      `Transaction: ${transaction.id}`,
      `Cashier: ${transaction.cashier.name}`,
      'Rice',
      transaction.store.message,
      'Powered by Grosari POS',
    ]) {
      expect(within(receipt).getByText(value)).toBeTruthy()
    }
    expect(within(receipt).getByText(`Date: ${new Date(transaction.createdAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`)).toBeTruthy()
    expect(within(receipt).getByText(`2 × kg @ ${formatPeso(5500)}`)).toBeTruthy()
    expect(within(receipt).queryByText(/Saved on this device/i)).toBeNull()
    expect(within(receipt).queryByText(/Cloud synchronization is disabled/i)).toBeNull()
    for (const [label, amount] of [['Subtotal', 11000], ['Discount', 1000], ['TOTAL', 10000], ['Received', 15000], ['Change', 5000]]) {
      const row = within(receipt).getByText(label).parentElement
      expect(row.lastElementChild.textContent).toBe(`${label === 'Discount' ? '-' : ''}${formatPeso(amount)}`)
    }
    expect(receipt.parentElement.parentElement.parentElement).toBe(document.body)
  })

  it('never displays a raw email address as the Cashier name', () => {
    const emailTx = {
      ...transaction,
      cashier: { id: 'unknown-cashier', name: 'cashier@example.com' },
    }
    render(<Receipt transaction={emailTx} />)
    const receipt = screen.getByRole('article', { name: 'Receipt' })
    expect(within(receipt).queryByText(/cashier@example\.com/i)).toBeNull()
    expect(within(receipt).getByText('Cashier: Cashier')).toBeTruthy()
  })

  it('uses the selected printable width for both preview and print without changing the sale', () => {
    const before = JSON.stringify(transaction)
    render(<Receipt transaction={transaction}/> )
    const receipt = screen.getByRole('article')
    expect(receipt.style.getPropertyValue('--receipt-width')).toBe('74mm')
    fireEvent.change(screen.getByLabelText('Paper width'), { target: { value: '58' } })
    expect(receipt.style.getPropertyValue('--receipt-width')).toBe('52mm')
    expect(receipt.dataset.paperWidth).toBe('58')
    expect(JSON.stringify(transaction)).toBe(before)
  })

  it('waits for the logo before invoking the existing browser print workflow', () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    render(<Receipt transaction={transaction}/> )
    expect(screen.getByRole('button', { name: 'Loading logo…' }).disabled).toBe(true)
    fireEvent.load(screen.getByRole('img'))
    fireEvent.click(screen.getByRole('button', { name: 'Print / PDF' }))
    expect(print).toHaveBeenCalledOnce()
  })

  it('automatically falls back to readable text if the image fails', () => {
    render(<Receipt transaction={transaction}/> )
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(within(screen.getByRole('article')).getByText('Grosari POS')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Print / PDF' }).disabled).toBe(false)
  })

  it('allows text-only printing when the printer silently omits images', () => {
    render(<Receipt transaction={transaction}/> )
    fireEvent.click(screen.getByLabelText('Text-only receipt'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('heading', { name: transaction.store.name })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Print / PDF' }).disabled).toBe(false)
    fireEvent.click(screen.getByLabelText('Text-only receipt'))
    expect(screen.getByRole('img')).toBeTruthy()
  })

  it('supports a future store logo while retaining the Grosari footer and resetting image readiness', () => {
    const { rerender } = render(<Receipt transaction={transaction}/> )
    fireEvent.load(screen.getByRole('img'))
    rerender(<Receipt transaction={transaction} logoSrc="/store-logo.svg" logoAlt="Aling Nena logo"/> )
    expect(screen.getByRole('img').getAttribute('src')).toBe('/store-logo.svg')
    expect(screen.getByRole('button', { name: 'Loading logo…' }).disabled).toBe(true)
    expect(screen.getByText('Powered by Grosari POS')).toBeTruthy()
  })

  it('preserves close and new-transaction actions', () => {
    const onClose = vi.fn(), onNew = vi.fn()
    render(<Receipt transaction={transaction} onClose={onClose} onNew={onNew}/> )
    fireEvent.click(screen.getByRole('button', { name: 'Close receipt' }))
    fireEvent.click(screen.getByRole('button', { name: 'New transaction' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onNew).toHaveBeenCalledOnce()
  })
})
