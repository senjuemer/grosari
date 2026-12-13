import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  createSupabaseAuthorizationQueries,
  SupabaseAuthorizationQueryError,
} from '../src/supabaseAuthorizationQueries.js'

const ownerId = '11111111-1111-4111-8111-111111111111'
const storeId = '33333333-3333-4333-8333-333333333333'

function mockClient(results, calls = []) {
  return {
    from(table) {
      const state = { table, filters: [], selection: null }
      calls.push(state)
      const builder = {
        select(selection) { state.selection = selection; return builder },
        eq(column, value) { state.filters.push([column, value]); return builder },
        maybeSingle() { return Promise.resolve(results[table] ?? { data: null, error: null }) },
        then(resolve, reject) { return Promise.resolve(results[table] ?? { data: [], error: null }).then(resolve, reject) },
      }
      return builder
    },
  }
}

describe('detached Supabase authorization query adapter', () => {
  test('queries membership with verified user and requested store filters', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ store_memberships: { data: { role: 'owner', status: 'active' }, error: null } }, calls),
    })
    assert.deepEqual(await queries.getMembership({ userId: ownerId, storeId }), { role: 'owner', status: 'active' })
    assert.deepEqual(calls[0], {
      table: 'store_memberships',
      selection: 'role,status',
      filters: [['user_id', ownerId], ['store_id', storeId]],
    })
  })

  test('queries store status with exact store filter', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ stores: { data: { status: 'active' }, error: null } }, calls),
    })
    assert.deepEqual(await queries.getStore({ storeId }), { status: 'active' })
    assert.deepEqual(calls[0].filters, [['id', storeId]])
  })

  test('queries role-permission relationships using exact role and table names', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ role_permissions: { data: [
        { roles: { code: 'owner' }, permissions: { code: 'catalog.read' } },
        { roles: { code: 'owner' }, permissions: { code: 'catalog.write' } },
      ], error: null } }, calls),
    })
    assert.deepEqual(await queries.getRolePermissions({ role: 'owner' }), ['catalog.read', 'catalog.write'])
    assert.equal(calls[0].selection, 'roles!inner(code),permissions!inner(code)')
    assert.deepEqual(calls[0].filters, [['roles.code', 'owner']])
  })

  test('treats missing or RLS-hidden rows as no authorization data', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({
        store_memberships: { data: null, error: null },
        stores: { data: null, error: null },
        role_permissions: { data: [], error: null },
      }),
    })
    assert.equal(await queries.getMembership({ userId: ownerId, storeId }), null)
    assert.equal(await queries.getStore({ storeId }), null)
    assert.deepEqual(await queries.getRolePermissions({ role: 'cashier' }), [])
  })

  test('returns inactive states without converting them to active', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({
        store_memberships: { data: { role: 'cashier', status: 'disabled' }, error: null },
        stores: { data: { status: 'disabled' }, error: null },
      }),
    })
    assert.deepEqual(await queries.getMembership({ userId: ownerId, storeId }), { role: 'cashier', status: 'disabled' })
    assert.deepEqual(await queries.getStore({ storeId }), { status: 'disabled' })
  })

  test('normalizes query failures as non-auth-granting errors', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ store_memberships: { data: null, error: { code: '42501', message: 'RLS denied' } } }),
    })
    await assert.rejects(queries.getMembership({ userId: ownerId, storeId }), (error) => {
      assert.ok(error instanceof SupabaseAuthorizationQueryError)
      assert.equal(error.kind, 'membership_query_failed')
      return true
    })
  })

  test('rejects incomplete role-permission rows conservatively', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ role_permissions: { data: [{ roles: { code: 'owner' }, permissions: null }], error: null } }),
    })
    await assert.rejects(queries.getRolePermissions({ role: 'owner' }), /Role-permission data is incomplete/)
  })

  test('rejects invalid UUIDs and unknown roles without querying', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({ client: mockClient({}, calls) })
    await assert.rejects(queries.getMembership({ userId: 'not-a-uuid', storeId }), /userId must be a valid UUID/)
    await assert.rejects(queries.getStore({ storeId: 'not-a-uuid' }), /storeId must be a valid UUID/)
    await assert.rejects(queries.getRolePermissions({ role: 'admin' }), /existing store role/)
    assert.equal(calls.length, 0)
  })

  test('does not retain cross-request state or credentials', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ stores: { data: { status: 'active' }, error: null } }, calls),
    })
    await queries.getStore({ storeId })
    await queries.getStore({ storeId: '44444444-4444-4444-8444-444444444444' })
    assert.equal(calls.length, 2)
    assert.equal('service_role' in queries, false)
  })
})

