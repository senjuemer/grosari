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
      client: mockClient({ users: { data: { user_id: ownerId, store_id: storeId, role: 'owner', status: 'active' }, error: null } }, calls),
    })
    assert.deepEqual(await queries.getMembership({ userId: ownerId, storeId }), { role: 'owner', status: 'active' })
    assert.deepEqual(calls[0], {
      table: 'users',
      selection: 'user_id,store_id,role,status',
      filters: [['user_id', ownerId], ['store_id', storeId]],
    })
  })

  test('queries store status with exact store filter', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ store: { data: { store_id: storeId }, error: null } }, calls),
    })
    assert.deepEqual(await queries.getStore({ storeId }), { status: 'active' })
    assert.deepEqual(calls[0].filters, [['store_id', storeId]])
  })

  test('returns controlled static permissions per role without querying missing tables', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({}, calls),
    })
    const ownerPerms = await queries.getRolePermissions({ role: 'owner' })
    const cashierPerms = await queries.getRolePermissions({ role: 'cashier' })
    assert.ok(ownerPerms.includes('catalog.read'))
    assert.ok(ownerPerms.includes('catalog.write'))
    assert.ok(ownerPerms.includes('staff.manage'))
    assert.ok(cashierPerms.includes('catalog.read'))
    assert.equal(cashierPerms.includes('catalog.write'), false)
    assert.equal(calls.length, 0)
  })

  test('treats missing or RLS-hidden rows as no authorization data', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({
        users: { data: null, error: null },
        store: { data: null, error: null },
      }),
    })
    assert.equal(await queries.getMembership({ userId: ownerId, storeId }), null)
    assert.equal(await queries.getStore({ storeId }), null)
  })

  test('returns inactive states without converting them to active', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({
        users: { data: { user_id: ownerId, store_id: storeId, role: 'cashier', status: 'disabled' }, error: null },
        store: { data: { store_id: storeId }, error: null },
      }),
    })
    assert.deepEqual(await queries.getMembership({ userId: ownerId, storeId }), { role: 'cashier', status: 'disabled' })
    assert.deepEqual(await queries.getStore({ storeId }), { status: 'active' })
  })

  test('normalizes query failures as non-auth-granting errors', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ users: { data: null, error: { code: '42501', message: 'RLS denied' } } }),
    })
    await assert.rejects(queries.getMembership({ userId: ownerId, storeId }), (error) => {
      assert.ok(error instanceof SupabaseAuthorizationQueryError)
      assert.equal(error.kind, 'membership_query_failed')
      return true
    })
  })

  test('rejects incomplete membership rows conservatively', async () => {
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ users: { data: { user_id: ownerId, role: null, status: 'active' }, error: null } }),
    })
    await assert.rejects(queries.getMembership({ userId: ownerId, storeId }), /Membership data is incomplete/)
  })

  test('rejects invalid IDs and unknown roles without querying (supports BIGINT and UUID)', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({
        users: { data: { user_id: 1, store_id: 2, role: 'owner', status: 'active' }, error: null },
        store: { data: { store_id: 2 }, error: null },
      }, calls),
    })
    await assert.rejects(queries.getMembership({ userId: 'not-a-valid-id!', storeId }), /userId must be a valid ID/)
    await assert.rejects(queries.getStore({ storeId: 'not-a-valid-id!' }), /storeId must be a valid ID/)
    await assert.rejects(queries.getRolePermissions({ role: 'admin' }), /existing store role/)
    assert.equal(calls.length, 0)
    assert.deepEqual(await queries.getMembership({ userId: '1', storeId: '2' }), { role: 'owner', status: 'active' })
    assert.equal(calls[0].filters[0][1], 1)
    assert.equal(calls[0].filters[1][1], 2)
  })

  test('does not retain cross-request state or credentials', async () => {
    const calls = []
    const queries = createSupabaseAuthorizationQueries({
      client: mockClient({ store: { data: { store_id: storeId }, error: null } }, calls),
    })
    await queries.getStore({ storeId })
    await queries.getStore({ storeId: '44444444-4444-4444-8444-444444444444' })
    assert.equal(calls.length, 2)
    assert.equal('service_role' in queries, false)
  })
})

