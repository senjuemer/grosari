import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  requireStoreMembership,
  requireStorePermission,
  storeIdSourceFromPaths,
} from '../src/storeAuthorization.js'

const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(value) { this.body = value; return this },
  }
}

function request(userId, params = { storeId }) {
  return { supabaseAuth: userId ? { userId, role: 'authenticated' } : undefined, params }
}

function serviceFor(access, error) {
  return {
    async getStoreAccess(input) {
      if (error) throw error
      assert.equal(input.storeId, storeId)
      return access
    },
  }
}

const activeOwner = { membership: { status: 'active', role: 'owner' }, store: { status: 'active' }, permissions: ['catalog.read', 'catalog.write', 'staff.manage'] }
const activeCashier = { membership: { status: 'active', role: 'cashier' }, store: { status: 'active' }, permissions: ['catalog.read'] }

describe('detached store authorization middleware', () => {
  const source = storeIdSourceFromPaths('params.storeId')

  test('allows active Owner membership', async () => {
    const req = request(ownerId); const res = responseRecorder(); let called = 0
    await requireStoreMembership({ authorizationService: serviceFor(activeOwner), storeIdSource: source })(req, res, () => { called += 1 })
    assert.equal(called, 1); assert.deepEqual(req.storeAuthorization, { storeId, role: 'owner' })
  })

  test('allows active Cashier membership', async () => {
    const req = request(cashierId); const res = responseRecorder(); let called = 0
    await requireStoreMembership({ authorizationService: serviceFor(activeCashier), storeIdSource: source })(req, res, () => { called += 1 })
    assert.equal(called, 1); assert.equal(req.storeAuthorization.role, 'cashier')
  })

  for (const [name, access] of [
    ['missing membership', null],
    ['inactive membership', { membership: { status: 'disabled', role: 'owner' }, store: { status: 'active' }, permissions: ['staff.manage'] }],
    ['inactive store', { membership: { status: 'active', role: 'owner' }, store: { status: 'disabled' }, permissions: ['staff.manage'] }],
    ['wrong store', null],
  ]) {
    test(`denies ${name}`, async () => {
      const req = request(ownerId); if (name === 'wrong store') req.params.storeId = otherStoreId
      const res = responseRecorder(); let called = 0
      const authorizationService = name === 'wrong store'
        ? { getStoreAccess: async () => null }
        : serviceFor(access)
      await requireStoreMembership({ authorizationService, storeIdSource: source })(req, res, () => { called += 1 })
      assert.equal(res.statusCode, 403); assert.equal(called, 0)
    })
  }

  test('denies missing permission', async () => {
    const res = responseRecorder(); let called = 0
    await requireStorePermission({ authorizationService: serviceFor(activeCashier), storeIdSource: source, permission: 'catalog.write' })(request(cashierId), res, () => { called += 1 })
    assert.equal(res.statusCode, 403); assert.equal(called, 0)
  })

  test('denies Owner-only permission to Cashier even if service over-grants it', async () => {
    const res = responseRecorder(); let called = 0
    const overGranted = { ...activeCashier, permissions: ['catalog.read', 'staff.manage'] }
    await requireStorePermission({ authorizationService: serviceFor(overGranted), storeIdSource: source, permission: 'staff.manage' })(request(cashierId), res, () => { called += 1 })
    assert.equal(res.statusCode, 403); assert.equal(called, 0)
  })

  for (const [name, req] of [
    ['invalid UUID', request(ownerId, { storeId: 'not-a-uuid' })],
    ['missing store ID', request(ownerId, {})],
    ['conflicting store IDs', { ...request(ownerId, { storeId }), query: { store_id: otherStoreId } }],
    ['missing authentication identity', request(null)],
  ]) {
    test(`returns 400/401 for ${name}`, async () => {
      const res = responseRecorder(); let called = 0
      const sourceForTest = name === 'conflicting store IDs'
        ? storeIdSourceFromPaths('params.storeId', 'query.store_id')
        : source
      await requireStoreMembership({ authorizationService: serviceFor(activeOwner), storeIdSource: sourceForTest })(req, res, () => { called += 1 })
      assert.equal(res.statusCode, name === 'missing authentication identity' ? 401 : 400)
      assert.equal(called, 0)
    })
  }

  test('forwards unexpected authorization-service failures', async () => {
    const failure = new Error('database connection details must not reach clients')
    const res = responseRecorder(); let forwarded
    await requireStoreMembership({ authorizationService: serviceFor(null, failure), storeIdSource: source })(request(ownerId), res, (error) => { forwarded = error })
    assert.equal(forwarded, failure); assert.equal(res.statusCode, null); assert.equal(res.body, null)
  })

  test('allows exact Cashier catalog.read permission', async () => {
    const res = responseRecorder(); let called = 0
    await requireStorePermission({ authorizationService: serviceFor(activeCashier), storeIdSource: source, permission: 'catalog.read' })(request(cashierId), res, () => { called += 1 })
    assert.equal(called, 1); assert.equal(res.statusCode, null)
  })
})

