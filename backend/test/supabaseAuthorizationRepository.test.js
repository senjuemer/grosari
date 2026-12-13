import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createSupabaseAuthorizationRepository } from '../src/supabaseAuthorizationRepository.js'

const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'

function queriesFor({ membership, store, permissions = [], error, calls = [] } = {}) {
  return {
    async getMembership(input) {
      calls.push(['membership', input])
      if (error) throw error
      return membership
    },
    async getStore(input) {
      calls.push(['store', input])
      if (error) throw error
      return store
    },
    async getRolePermissions(input) {
      calls.push(['permissions', input])
      if (error) throw error
      return permissions
    },
  }
}

describe('detached Supabase authorization repository', () => {
  test('returns active Owner access with exact permissions', async () => {
    const calls = []
    const repository = createSupabaseAuthorizationRepository({
      queries: queriesFor({
        membership: { role: 'owner', status: 'active' },
        store: { status: 'active' },
        permissions: ['catalog.read', 'catalog.write', 'staff.manage', 'invented.permission'],
        calls,
      }),
    })
    const access = await repository.getStoreAccess({ userId: ownerId, storeId })
    assert.deepEqual(access, {
      membership: { role: 'owner', status: 'active' },
      store: { status: 'active' },
      permissions: ['catalog.read', 'catalog.write', 'staff.manage'],
    })
    assert.deepEqual(calls[0], ['membership', { userId: ownerId, storeId }])
    assert.deepEqual(calls[1], ['store', { storeId }])
  })

  test('returns active Cashier access without Owner-only permissions', async () => {
    const repository = createSupabaseAuthorizationRepository({
      queries: queriesFor({
        membership: { role: 'cashier', status: 'active' },
        store: { status: 'active' },
        permissions: ['catalog.read', 'catalog.write', 'staff.manage'],
      }),
    })
    const access = await repository.getStoreAccess({ userId: cashierId, storeId })
    assert.deepEqual(access.permissions, ['catalog.read'])
    assert.equal(await repository.hasPermission({ userId: cashierId, storeId, permission: 'catalog.write' }), false)
  })

  test('scopes membership lookup to the verified user and requested store', async () => {
    const calls = []
    const repository = createSupabaseAuthorizationRepository({
      queries: queriesFor({ membership: null, store: { status: 'active' }, calls }),
    })
    await repository.getStoreAccess({ userId: ownerId, storeId: otherStoreId })
    assert.deepEqual(calls[0], ['membership', { userId: ownerId, storeId: otherStoreId }])
    assert.deepEqual(calls[1], ['store', { storeId: otherStoreId }])
  })

  test('handles missing and inactive membership/store without granting permissions', async () => {
    const cases = [
      { membership: null, store: { status: 'active' } },
      { membership: { role: 'owner', status: 'disabled' }, store: { status: 'active' }, permissions: ['staff.manage'] },
      { membership: { role: 'owner', status: 'active' }, store: { status: 'disabled' }, permissions: ['staff.manage'] },
    ]
    for (const input of cases) {
      const repository = createSupabaseAuthorizationRepository({ queries: queriesFor(input) })
      const access = await repository.getStoreAccess({ userId: ownerId, storeId })
      assert.equal(await repository.hasPermission({ userId: ownerId, storeId, permission: 'staff.manage' }), false)
      if (input.membership) assert.equal(access.membership.status, input.membership.status)
    }
  })

  test('returns granted and denied exact permissions', async () => {
    const repository = createSupabaseAuthorizationRepository({
      queries: queriesFor({ membership: { role: 'owner', status: 'active' }, store: { status: 'active' }, permissions: ['catalog.read'] }),
    })
    assert.equal(await repository.hasPermission({ userId: ownerId, storeId, permission: 'catalog.read' }), true)
    assert.equal(await repository.hasPermission({ userId: ownerId, storeId, permission: 'catalog.write' }), false)
  })

  test('rejects invalid identity, store and invented permission codes', async () => {
    const repository = createSupabaseAuthorizationRepository({ queries: queriesFor() })
    await assert.rejects(repository.getStoreAccess({ userId: 'not-a-uuid', storeId }), /userId must be a valid UUID/)
    await assert.rejects(repository.getStoreAccess({ userId: ownerId, storeId: 'not-a-uuid' }), /storeId must be a valid UUID/)
    await assert.rejects(repository.hasPermission({ userId: ownerId, storeId, permission: 'root.all' }), /existing permission code/)
  })

  test('does not trust a client-supplied role', async () => {
    const queries = queriesFor({ membership: { role: 'cashier', status: 'active' }, store: { status: 'active' }, permissions: ['staff.manage'] })
    const repository = createSupabaseAuthorizationRepository({ queries })
    const access = await repository.getStoreAccess({ userId: ownerId, storeId })
    assert.equal(access.membership.role, 'cashier')
    assert.deepEqual(access.permissions, [])
  })

  test('propagates unexpected database errors without rewriting details', async () => {
    const failure = new Error('database connection detail')
    const repository = createSupabaseAuthorizationRepository({ queries: queriesFor({ error: failure }) })
    await assert.rejects(repository.getStoreAccess({ userId: ownerId, storeId }), (error) => error === failure)
  })

  test('does not cache decisions; each lookup queries current state', async () => {
    let calls = 0
    const queries = queriesFor({ membership: { role: 'owner', status: 'active' }, store: { status: 'active' }, permissions: ['catalog.read'] })
    const original = queries.getMembership
    queries.getMembership = async (input) => { calls += 1; return original(input) }
    const repository = createSupabaseAuthorizationRepository({ queries })
    await repository.hasPermission({ userId: ownerId, storeId, permission: 'catalog.read' })
    await repository.hasPermission({ userId: ownerId, storeId, permission: 'catalog.read' })
    assert.equal(calls, 2)
  })
})

