import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUSINESS_TYPES, checkOnboardingEligibility, createBusiness, getBusinessRecovery, validateBusinessDetails } from './businessCreation'
const approvedRequest = '11111111-1111-4111-8111-111111111111'
const owner = { id: 'owner-test' }

describe('business creation contract', () => {
  beforeEach(() => localStorage.clear())
  it('reuses durable identity after a lost response and rejects changed details', async () => {
    const user = { id: 'owner-recovery', needsOnboarding: true }
    const client = { rpc: vi.fn().mockRejectedValueOnce(new Error('Network unavailable')).mockResolvedValue({ data: 'a3d059db-5370-455e-9b42-e63dd5d62406', error: null }) }
    const details = { name: 'Nena Store', type: 'Grocery' }
    await expect(createBusiness(details, { user, client, approvedRequest })).rejects.toThrow()
    await createBusiness(details, { user, client, approvedRequest })
    expect(client.rpc.mock.calls[0][1].request_id).toBe(client.rpc.mock.calls[1][1].request_id)
    await expect(createBusiness({ ...details, name: 'Changed' }, { user, client, approvedRequest })).rejects.toThrow(/pending|details|recovery/i)
  })
  it('restores a request from storage after the service module is reloaded', async () => {
    const client = { rpc: vi.fn().mockRejectedValueOnce(new Error('lost response')).mockResolvedValue({ data: 'a3d059db-5370-455e-9b42-e63dd5d62406', error: null }) }
    const details = { name: 'Persistent Store', type: 'Other' }
    await expect(createBusiness(details, { user: owner, client, approvedRequest })).rejects.toThrow()
    const saved = getBusinessRecovery(owner)
    vi.resetModules()
    const reloaded = await import('./businessCreation')
    await reloaded.createBusiness(saved.payload, { user: owner, client, approvedRequest })
    expect(client.rpc.mock.calls[1][1].request_id).toBe(saved.requestId)
    expect(reloaded.getBusinessRecovery(owner)).toMatchObject({ status: 'confirmed', storeId: 'a3d059db-5370-455e-9b42-e63dd5d62406' })
  })
  it('isolates recovery by user and preserves corrupt evidence', async () => {
    const client = { rpc: vi.fn().mockRejectedValue(new Error('lost')) }
    await expect(createBusiness({ name: 'Private', type: 'Other' }, { user: owner, client, approvedRequest })).rejects.toThrow()
    expect(getBusinessRecovery({ id: 'another-owner' })).toBeNull()
    const key = `grosari:onboarding:v1:${owner.id}`
    localStorage.setItem(key, 'corrupt evidence')
    expect(() => getBusinessRecovery(owner)).toThrow(/review/i)
    expect(localStorage.getItem(key)).toBe('corrupt evidence')
  })
  it('does not send a request when durable storage is unavailable', async () => {
    const client = { rpc: vi.fn() }
    const storage = { getItem: () => null, setItem: () => { throw new Error('storage unavailable') } }
    await expect(createBusiness({ name: 'Store', type: 'Other' }, { user: owner, storage, client, approvedRequest })).rejects.toThrow('storage unavailable')
    expect(client.rpc).not.toHaveBeenCalled()
  })
  it('validates the onboarding fields and defaults optional values', () => {
    expect(validateBusinessDetails({ name: '  Nena Store  ', type: BUSINESS_TYPES[0] })).toEqual({ name: 'Nena Store', type: BUSINESS_TYPES[0], address: '', contact: '' })
    expect(() => validateBusinessDetails({ name: '', type: BUSINESS_TYPES[0] })).toThrow(/business name/i)
    expect(() => validateBusinessDetails({ name: 'Store', type: 'Invalid' })).toThrow(/valid business type/i)
    expect(() => validateBusinessDetails({ name: 'Store', type: BUSINESS_TYPES[0], contact: 'abc' })).toThrow(/valid contact/i)
  })

  it('does not invoke hosted business creation while the safety gate is disabled', async () => {
    const client = { rpc: vi.fn() }
    await expect(createBusiness({ name: 'Nena Store', type: BUSINESS_TYPES[0] }, { client, approvedRequest: null })).rejects.toThrow(/requires authorization/i)
    expect(client.rpc).not.toHaveBeenCalled()
  })

  it('checks server-side multi-store onboarding eligibility for verified authenticated users', async () => {
    const client = {
      rpc: vi.fn().mockResolvedValueOnce({
        data: { eligible: true, reason: 'eligible', request_id: approvedRequest, expires_at: '2026-11-23T05:00:00.000Z' },
        error: null,
      }),
    }
    await expect(checkOnboardingEligibility(client)).resolves.toEqual({
      id: approvedRequest,
      expiresAt: Date.parse('2026-11-23T05:00:00.000Z'),
    })
    expect(client.rpc).toHaveBeenCalledWith('check_onboarding_eligibility')
  })

  it('uses the existing secure create_store RPC only when explicitly enabled', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: 'fe967ca0-1fb4-42e3-a6bb-9caa32ade31f', error: null }) }
    await expect(createBusiness({ name: 'Nena Store', type: BUSINESS_TYPES[1], address: 'Manila', contact: '09171234567', requestId: '11111111-1111-4111-8111-111111111111' }, { user: owner, client, approvedRequest })).resolves.toMatchObject({ name: 'Nena Store', type: BUSINESS_TYPES[1], storeId: 'fe967ca0-1fb4-42e3-a6bb-9caa32ade31f' })
    expect(client.rpc).toHaveBeenCalledWith('create_store_with_details', {
      store_name: 'Nena Store', business_type: 'Grocery', store_address: 'Manila', contact_number: '09171234567', request_id: '11111111-1111-4111-8111-111111111111',
    })
  })

  it('surfaces RPC errors without fabricating a membership', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'denied' } }) }
    await expect(createBusiness({ name: 'Nena Store', type: BUSINESS_TYPES[0], requestId: '11111111-1111-4111-8111-111111111111' }, { user: owner, client, approvedRequest })).rejects.toThrow('Business setup could not be confirmed.')
  })

  it('allows correction after a definitive rejection of a new request', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'denied' } }) }
    await expect(createBusiness({ name: 'Wrong', type: 'Grocery' }, { user: owner, client, approvedRequest })).rejects.toThrow()
    expect(getBusinessRecovery(owner)).toBeNull()
  })

  it('turns expired sessions into a retryable sign-in message', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: null, error: { status: 401, message: 'JWT expired' } }) }
    await expect(createBusiness({ name: 'Nena Store', type: BUSINESS_TYPES[0], requestId: '11111111-1111-4111-8111-111111111111' }, { user: owner, client, approvedRequest })).rejects.toThrow(/session expired/i)
  })
})
