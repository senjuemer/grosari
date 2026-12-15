// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import Sidebar from './Sidebar'

describe('main navigation', () => {
  afterEach(cleanup)

  it('renders the ten owner modules in the requested order without feature subgroups', () => {
    render(
      <MemoryRouter>
        <Sidebar collapsed={false} onToggle={() => {}} role="admin" />
      </MemoryRouter>,
    )
    const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(navigation.getAllByRole('link').map((link) => link.textContent.trim())).toEqual([
      'POS',
      'Inventory',
      'Reports',
      'Dashboard',
      'Sales & Transactions',
      'Utang',
      'GCash Services',
      'e-Load',
      'Expenses',
      'Settings',
    ])
    expect(navigation.queryByText('Customers')).toBeNull()
    expect(navigation.queryByText('Features')).toBeNull()
    expect(navigation.queryByText('Terminal Devices')).toBeNull()
    expect(navigation.queryByText('Sync Center')).toBeNull()
    expect(navigation.queryByText('Integration Guide')).toBeNull()
  })

  it('exposes Settings (My Profile) and e-Load to cashiers while keeping admin-only modules hidden', () => {
    render(
      <MemoryRouter>
        <Sidebar collapsed={false} onToggle={() => {}} role="cashier" user={{ username: 'cash1' }} />
      </MemoryRouter>,
    )
    const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(navigation.getAllByRole('link').map((link) => link.textContent.trim())).toEqual([
      'POS',
      'Dashboard',
      'Sales & Transactions',
      'Utang',
      'GCash Services',
      'e-Load',
      'Settings',
    ])
    expect(navigation.queryByText('Customers')).toBeNull()
    expect(screen.getByText(/@cash1 · Cashier/)).toBeTruthy()
  })
})
