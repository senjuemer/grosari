// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { db, putStoreSale } from '../database/localDb'
import Reports from './Reports'

const owner = vi.hoisted(() => ({ id: 'report-owner', storeId: 'report-store', storeRole: 'owner' }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: owner }) }))
vi.mock('../components/reports/AnalyticsCharts', () => ({ default: () => null }))
afterEach(async () => { cleanup(); await db.delete() })

it('defaults Date Range to Today without Asia/Manila text, switches range, removes CSV export, and provides Export PDF with all report types', async () => {
  await db.open()
  await putStoreSale({ id: 'cashier-sale', storeId: owner.storeId, userId: 'cashier', syncStatus: 'SYNCED', createdAt: '2026-11-19T01:00:00Z', totalCentavos: 1250, subtotalCentavos: 1250, discountCentavos: 0, paymentMethod: 'cash', items: [{ name: 'Cashier sold rice', quantity: 1 }] }, { id: 'cashier', storeId: owner.storeId, storeRole: 'cashier' })
  const { container } = render(<Reports />)

  const dropdownBtn = await screen.findByRole('button', { name: 'Date range: Today' })
  expect(container.textContent).not.toMatch(/Asia\/Manila/i)

  fireEvent.click(dropdownBtn)
  const optionLabels = screen.getAllByRole('menuitemradio').map((el) => el.textContent.trim())
  expect(optionLabels).toEqual(['Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days', 'This Month', 'Custom Range'])

  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Last 30 Days' }))
  expect(await screen.findByText('Cashier sold rice')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /csv/i })).toBeNull()

  const exportPdfButton = screen.getByRole('button', { name: /Export PDF/i })
  fireEvent.click(exportPdfButton)

  expect(await screen.findByText('Complete Business Report', {}, { timeout: 4000 })).toBeTruthy()
  expect(container.textContent).not.toMatch(/Asia\/Manila/i)
  expect(screen.getByText('Sales Report')).toBeTruthy()
  expect(screen.getByText('Inventory Report')).toBeTruthy()
  expect(screen.getByText('Utang Report')).toBeTruthy()
  expect(screen.getByText('GCash Report')).toBeTruthy()
  expect(screen.queryByText('E-Load Report')).toBeNull()
  expect(screen.getByText('Expense Report')).toBeTruthy()
  expect(screen.getByText('Employee Sales Report')).toBeTruthy()
})
