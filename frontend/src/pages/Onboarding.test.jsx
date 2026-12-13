// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const { createBusiness, refreshSession, logout, recoveryRead } = vi.hoisted(() => ({ createBusiness: vi.fn(), refreshSession: vi.fn(), logout: vi.fn(), recoveryRead: vi.fn(() => null) }))
vi.mock('../services/businessCreation', () => ({ BUSINESS_TYPES: ['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other'], createBusiness, getBusinessRecovery: recoveryRead, getFirstBusinessRequest: vi.fn(async () => ({ id:'11111111-1111-4111-8111-111111111111', expiresAt:Date.now()+60000 })) }))
const user = { id: 'owner-ui', email: 'owner@example.test' }
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user, refreshSession, logout }) }))
import { getFirstBusinessRequest } from '../services/businessCreation'
import Onboarding from './Onboarding'

afterEach(() => { cleanup(); vi.clearAllMocks(); recoveryRead.mockReturnValue(null) })
const renderPage = () => render(<MemoryRouter><Onboarding/></MemoryRouter>)

describe('business onboarding', () => {
  it('keeps submission disabled when the database has no open approval', async () => {
    getFirstBusinessRequest.mockResolvedValueOnce(null)
    renderPage()
    await waitFor(() => expect(getFirstBusinessRequest).toHaveBeenCalled())
    expect(await screen.findByText('Business setup is awaiting Owner authorization.')).toBeTruthy()
    expect(screen.getByText(/authorized Owner approval is required before you can enter store details or create a business/i)).toBeTruthy()
    expect(screen.getByText(/You are signed in as Store Owner/i)).toBeTruthy()
    expect(screen.queryByText('Your business setup is approved. You can now create your store.')).toBeNull()
    const button = screen.getByRole('button', { name: /create business/i })
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('type')).toBe('button')
    const nameInput = screen.getByLabelText('Business name')
    expect(nameInput.required).toBe(false)
    expect(nameInput.closest('fieldset').disabled).toBe(true)
    fireEvent.click(button)
    fireEvent.submit(button.closest('form'))
    expect(createBusiness).not.toHaveBeenCalled()
  })
  it('disables submission and shows an expired message when the approval window elapses', async () => {
    getFirstBusinessRequest.mockResolvedValueOnce({ id: '11111111-1111-4111-8111-111111111111', expiresAt: Date.now() - 1000 })
    renderPage()
    expect(await screen.findByText('Your business setup approval has expired. Please request a new authorization.')).toBeTruthy()
    expect(screen.queryByText('Your business setup is approved. You can now create your store.')).toBeNull()
    const button = screen.getByRole('button', { name: /create business/i })
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('type')).toBe('button')
    expect(screen.getByLabelText('Business name').required).toBe(false)
    expect(screen.getByLabelText('Business name').closest('fieldset').disabled).toBe(true)
  })
  it('allows re-checking authorization status without reloading the browser', async () => {
    getFirstBusinessRequest.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: '11111111-1111-4111-8111-111111111111', expiresAt: Date.now() + 60000 })
    refreshSession.mockResolvedValueOnce({ id: user.id, email: user.email, needsOnboarding: true })
    renderPage()
    expect(await screen.findByText('Business setup is awaiting Owner authorization.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /check authorization status/i }))
    expect(await screen.findByText('Your business setup is approved. You can now create your store.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(false)
    expect(refreshSession).toHaveBeenCalledOnce()
  })
  it('shows a loading state while checking authorization and surfaces authorization RPC errors', async () => {
    let rejectCheck
    getFirstBusinessRequest.mockReturnValueOnce(new Promise((_, reject) => { rejectCheck = reject }))
    renderPage()
    expect(screen.getByText('Checking business setup authorization…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(true)
    rejectCheck(new Error('Could not verify business setup authorization. Refresh to try again.'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not verify business setup authorization/i)
    expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(true)
  })
  it('restores immutable original details and reuses the saved request after refresh', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111'
    recoveryRead.mockReturnValue({ requestId, status: 'pending', payload: { name: 'Recovered Store', type: 'Grocery', address: 'Manila', contact: '' } })
    createBusiness.mockResolvedValue({ name: 'Recovered Store', storeId: 'store-123' })
    refreshSession.mockResolvedValue({ storeId: 'store-123', storeRole: 'owner' })
    renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(false))
    expect(screen.getByLabelText('Business name').value).toBe('Recovered Store')
    expect(screen.getByLabelText('Business name').closest('fieldset').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /create business/i }))
    await screen.findByRole('button', { name: /create business/i })
    expect(createBusiness).toHaveBeenCalledWith(expect.objectContaining({ requestId, name: 'Recovered Store' }), { user, approvedRequest: '11111111-1111-4111-8111-111111111111' })
  })
  it('keeps recovery visible when membership verification fails after creation', async () => {
    createBusiness.mockResolvedValue({ name: 'Store', storeId: 'store-123' })
    refreshSession.mockResolvedValue(undefined)
    renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Store' } })
    fireEvent.click(screen.getByRole('button', { name: /create business/i }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/verify your Owner membership/i)
  })
  it('collects business details and shows validation/API errors', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(false))
    expect(screen.getByText(/signed in as Store Owner/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /create business/i }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(createBusiness).not.toHaveBeenCalled()
  })

  it('creates the business, refreshes the authenticated membership, and redirects', async () => {
    createBusiness.mockResolvedValue({ name: 'Nena Store', storeId: 'store-123' })
    refreshSession.mockResolvedValue({ storeId: 'store-123', storeRole: 'owner' })
    renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: /create business/i }).disabled).toBe(false))
    expect(screen.getByText('Your business setup is approved. You can now create your store.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Nena Store' } })
    fireEvent.change(screen.getByLabelText('Business type'), { target: { value: 'Grocery' } })
    fireEvent.change(screen.getByLabelText(/Address/), { target: { value: 'Manila' } })
    fireEvent.click(screen.getByRole('button', { name: /create business/i }))
    expect(await screen.findByText('Your business has been created successfully.')).toBeTruthy()
    expect(createBusiness).toHaveBeenCalledWith(expect.objectContaining({ name: 'Nena Store', type: 'Grocery', address: 'Manila', contact: '' }), { user, approvedRequest: '11111111-1111-4111-8111-111111111111' })
    expect(refreshSession).toHaveBeenCalledOnce()
  })
})
