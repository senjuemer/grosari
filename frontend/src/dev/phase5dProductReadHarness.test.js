import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPhase5DProductReadHarness, EXPECTED_TEST_URL, PRODUCT_COLUMNS } from './phase5dProductReadHarness'

const storeId = '33333333-3333-4333-8333-333333333333'

function client({ userId = '11111111-1111-4111-8111-111111111111', role = 'owner', products = [], membershipError = null, membershipRows } = {}) {
  const calls = []
  return {
    supabaseUrl: EXPECTED_TEST_URL,
    calls,
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: userId } }, error: null }) },
    from(table) {
      const filters = []
      const builder = {
        select: vi.fn((columns) => { builder.columns = columns; return builder }),
        eq: vi.fn((column, value) => { filters.push([column, value]); return builder }),
        is: vi.fn((column, value) => { filters.push([column, value]); return builder }),
        then(resolve) {
          calls.push({ table, columns: builder.columns, filters: [...filters] })
          if (table === 'store_memberships') return Promise.resolve({ data: membershipError ? null : (membershipRows || [{ store_id: storeId, role, status: 'active' }]), error: membershipError }).then(resolve)
          if (table === 'stores') return Promise.resolve({ data: [{ id: storeId, status: 'active' }], error: null }).then(resolve)
          return Promise.resolve({ data: products, error: null }).then(resolve)
        },
      }
      return builder
    },
  }
}

describe('disabled Phase 5D product-read harness', () => {
  beforeEach(() => vi.stubEnv('VITE_PHASE5D_PRODUCT_READ_HARNESS', 'true'))

  it('is disabled unless development mode and the explicit feature flag are enabled', async () => {
    vi.stubEnv('VITE_PHASE5D_PRODUCT_READ_HARNESS', 'false')
    const harness = createPhase5DProductReadHarness({ supabaseClient: client({ products: [{}] }), featureEnabled: true, confirmRequest: vi.fn() })
    expect(harness.isEnabled()).toBe(false)
    await expect(harness.run()).resolves.toEqual({ status: 0, rowCount: 0, accountRole: null, result: 'NOT_TESTED' })
  })

  it('requires confirmation and never queries without it', async () => {
    const supabase = client({ products: [{}] })
    const harness = createPhase5DProductReadHarness({ supabaseClient: supabase, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: vi.fn().mockResolvedValue(false) })
    await expect(harness.run()).resolves.toMatchObject({ result: 'NOT_TESTED' })
    expect(supabase.auth.getUser).not.toHaveBeenCalled()
  })

  it('sanitizes thrown/rejected confirmation and recovers for the next request', async () => {
    const supabase = client({ products: [{ id: 'p1', store_id: storeId, archived_at: null }] })
    const confirmRequest = vi.fn()
      .mockRejectedValueOnce(new Error('confirmation detail'))
      .mockResolvedValueOnce(true)
    const harness = createPhase5DProductReadHarness({ supabaseClient: supabase, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest })
    await expect(harness.run()).resolves.toEqual({ status: 0, rowCount: 0, accountRole: null, result: 'FAIL' })
    await expect(harness.run()).resolves.toEqual({ status: 200, rowCount: 1, accountRole: 'owner', result: 'PASS' })
    expect(confirmRequest).toHaveBeenCalledTimes(2)
  })

  it('returns sanitized Owner result and uses the approved projection', async () => {
    const supabase = client({ role: 'owner', products: [{ id: 'p1', store_id: storeId, archived_at: null }] })
    const confirmRequest = vi.fn(() => true)
    const harness = createPhase5DProductReadHarness({ supabaseClient: supabase, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest })
    await expect(harness.run()).resolves.toEqual({ status: 200, rowCount: 1, accountRole: 'owner', result: 'PASS' })
    expect(confirmRequest).toHaveBeenCalledTimes(1)
    expect(supabase.calls).toEqual([
      { table: 'store_memberships', columns: 'store_id,role,status', filters: [['user_id', '11111111-1111-4111-8111-111111111111'], ['status', 'active']] },
      { table: 'stores', columns: 'id,status', filters: [['id', storeId], ['status', 'active']] },
      { table: 'products', columns: PRODUCT_COLUMNS, filters: [['store_id', storeId], ['archived_at', null]] },
    ])
  })

  it('returns sanitized Cashier result without product records', async () => {
    const supabase = client({ userId: '22222222-2222-4222-8222-222222222222', role: 'cashier', products: [{ id: 'p1', store_id: storeId, archived_at: null, name: 'secret' }] })
    const harness = createPhase5DProductReadHarness({ supabaseClient: supabase, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    const output = await harness.run()
    expect(output).toEqual({ status: 200, rowCount: 1, accountRole: 'cashier', result: 'PASS' })
    expect(output).not.toHaveProperty('products')
  })

  it('fails closed for URL mismatch, ambiguous membership, query failure, and scope violations', async () => {
    const mismatch = createPhase5DProductReadHarness({ supabaseClient: client(), getConfiguredUrl: () => 'https://other.supabase.co', confirmRequest: async () => true })
    await expect(mismatch.run()).resolves.toMatchObject({ result: 'FAIL' })
    const clientMismatch = client(); clientMismatch.supabaseUrl = 'https://other.supabase.co'
    const clientMismatchHarness = createPhase5DProductReadHarness({ supabaseClient: clientMismatch, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(clientMismatchHarness.run()).resolves.toMatchObject({ result: 'FAIL' })
    const ambiguous = client(); ambiguous.from = () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [{ store_id: storeId, role: 'owner', status: 'active' }, { store_id: 'other', role: 'owner', status: 'active' }], error: null }) }) }) })
    const ambiguousHarness = createPhase5DProductReadHarness({ supabaseClient: ambiguous, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(ambiguousHarness.run()).resolves.toMatchObject({ result: 'NOT_TESTED' })
    const invalid = client({ products: [{ id: 'p1', store_id: 'other', archived_at: null }] })
    const invalidHarness = createPhase5DProductReadHarness({ supabaseClient: invalid, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(invalidHarness.run()).resolves.toMatchObject({ result: 'FAIL' })
    const queryFailure = createPhase5DProductReadHarness({ supabaseClient: client({ membershipError: { status: 403 } }), getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(queryFailure.run()).resolves.toMatchObject({ status: 403, result: 'FAIL' })
    const inactive = client({ membershipRows: [{ store_id: storeId, role: 'owner', status: 'disabled' }] })
    const inactiveHarness = createPhase5DProductReadHarness({ supabaseClient: inactive, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(inactiveHarness.run()).resolves.toMatchObject({ result: 'NOT_TESTED' })
    const missing = client({ membershipRows: [] })
    const missingHarness = createPhase5DProductReadHarness({ supabaseClient: missing, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    await expect(missingHarness.run()).resolves.toMatchObject({ result: 'NOT_TESTED' })
  })

  it('returns NOT_TESTED when no active products are visible and prevents duplicate runs', async () => {
    let release
    const supabase = client({ products: [] })
    supabase.auth.getUser.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const confirmRequest = vi.fn(() => true)
    const harness = createPhase5DProductReadHarness({ supabaseClient: supabase, getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest })
    const first = harness.run()
    await expect(harness.run()).resolves.toMatchObject({ result: 'NOT_TESTED' })
    release({ data: { user: { id: '11111111-1111-4111-8111-111111111111' } }, error: null })
    await expect(first).resolves.toEqual({ status: 200, rowCount: 0, accountRole: 'owner', result: 'NOT_TESTED' })
    expect(confirmRequest).toHaveBeenCalledTimes(1)
  })

  it('can be stopped and disabled after review', async () => {
    const harness = createPhase5DProductReadHarness({ supabaseClient: client(), getConfiguredUrl: () => EXPECTED_TEST_URL, confirmRequest: async () => true })
    harness.disable()
    expect(harness.isEnabled()).toBe(false)
    expect(PRODUCT_COLUMNS).toContain('archived_at')
  })
})
