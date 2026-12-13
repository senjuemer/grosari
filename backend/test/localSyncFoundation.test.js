import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEVICE_REGISTRATION_VERSION,
  DEVICE_STATUS,
  SYNC_RESULT,
  authorizeDevice,
  createDeviceRegistration,
  createLocalSyncAuthorizationServer,
  createSyncRequest,
  revokeDevice,
} from '../src/localSyncFoundation.js'

const ownerId = '11111111-1111-4111-8111-111111111111'
const cashierId = '22222222-2222-4222-8222-222222222222'
const storeId = '33333333-3333-4333-8333-333333333333'
const otherStoreId = '44444444-4444-4444-8444-444444444444'
const deviceId = 'device-test-a'
const operationId = '55555555-5555-4555-8555-555555555555'
const saleId = '66666666-6666-4666-8666-666666666666'

const salePayload = (overrides = {}) => ({ storeId, saleId, totalCentavos: 100, items: [{ productId: 'product-1', quantity: 1 }], ...overrides })
const request = (overrides = {}) => createSyncRequest({ operationId, storeId, deviceId, saleId, payload: salePayload(), createdAt: '2026-11-10T00:00:00.000Z', ...overrides })

function setup(overrides = {}) {
  const registration = createDeviceRegistration({ deviceId, userId: cashierId, storeId, role: 'cashier', registeredAt: '2026-11-10T00:00:00.000Z' })
  const state = { device: registration, membership: { status: 'active', storeStatus: 'active', role: 'cashier', permissions: ['sales.create'] }, calls: 0 }
  const server = createLocalSyncAuthorizationServer({
    verifyAccessToken: async (token) => {
      if (token === 'cashier-token') return { userId: cashierId, role: 'authenticated' }
      if (token === 'owner-token') return { userId: ownerId, role: 'authenticated' }
      throw new Error('invalid token')
    },
    deviceRepository: {
      getDevice: async () => state.device,
      getMembership: async (userId, requestedStore) => userId === cashierId && requestedStore === storeId ? state.membership : null,
    },
    processSale: async () => { state.calls += 1; return { status: SYNC_RESULT.ACCEPTED, serverSaleId: 'server-sale-1', acknowledgedAt: '2026-11-10T00:01:00.000Z' } },
    ...overrides,
  })
  return { server, state, registration }
}

describe('local device registration and synchronization foundation', () => {
  test('rechecks membership and device before returning a cached acknowledgement', async () => {
    const { server, state, registration } = setup()
    await server.submit(request(), { accessToken: 'cashier-token' })
    state.membership.status = 'disabled'
    assert.equal((await server.submit(request(), { accessToken: 'cashier-token' })).code, 'STORE_ACCESS_DENIED')
    state.membership.status = 'active'
    state.device = revokeDevice(registration)
    assert.equal((await server.submit(request(), { accessToken: 'cashier-token' })).code, 'DEVICE_REVOKED')
    state.device = registration
    assert.equal((await server.submit(request(), { accessToken: 'owner-token' })).status, SYNC_RESULT.REJECTED)
    state.device = createDeviceRegistration({ deviceId: 'second-device', userId: cashierId, storeId, role: 'cashier' })
    assert.equal((await server.submit(request({ deviceId: 'second-device' }), { accessToken: 'cashier-token' })).code, 'OPERATION_ACCESS_DENIED')
    assert.equal(state.calls, 1)
  })

  test('creates and revokes versioned device registrations', () => {
    const registration = createDeviceRegistration({ deviceId, userId: ownerId, storeId, role: 'owner', registeredAt: '2026-11-10T00:00:00.000Z' })
    assert.deepEqual(registration, { schemaVersion: DEVICE_REGISTRATION_VERSION, deviceId, userId: ownerId, storeId, role: 'owner', status: DEVICE_STATUS.ACTIVE, registeredAt: '2026-11-10T00:00:00.000Z', revokedAt: null, authorizationVersion: 1 })
    const revoked = revokeDevice(registration, '2026-11-10T01:00:00.000Z')
    assert.equal(authorizeDevice({ registration: revoked, userId: ownerId, storeId }).code, 'DEVICE_REVOKED')
  })

  test('binds cached operations even when another actor has valid store and device access', async () => {
    let actor = cashierId
    const { server } = setup({
      verifyAccessToken: async () => ({ userId: actor, role: 'authenticated' }),
      deviceRepository: {
        getDevice: async () => createDeviceRegistration({ deviceId, userId: actor, storeId, role: 'cashier' }),
        getMembership: async () => ({ status: 'active', storeStatus: 'active', role: 'cashier', permissions: ['sales.create'] }),
      },
    })
    await server.submit(request(), { accessToken: 'local' })
    actor = ownerId
    assert.equal((await server.submit(request(), { accessToken: 'local' })).code, 'OPERATION_ACCESS_DENIED')
  })

  test('rejects manipulated actor and device fields in the immutable payload', async () => {
    const { server, state } = setup()
    for (const extra of [{ actorId: ownerId }, { userId: ownerId }, { deviceId: 'wrong' }, { saleId: 'wrong-sale' }]) {
      const result = await server.submit(request({ payload: salePayload(extra) }), { accessToken: 'cashier-token' })
      assert.equal(result.code, 'OPERATION_ACCESS_DENIED')
    }
    assert.equal(state.calls, 0)
  })

  test('rechecks authorization after waiting for an in-flight duplicate', async () => {
    let release, started
    const gate = new Promise(resolve => { release = resolve })
    const entered = new Promise(resolve => { started = resolve })
    const { server, state } = setup({ processSale: async () => { started(); await gate; return { status: SYNC_RESULT.ACCEPTED, serverSaleId: 'accepted-before-revocation' } } })
    const first = server.submit(request(), { accessToken: 'cashier-token' })
    await entered
    const duplicate = server.submit(request(), { accessToken: 'cashier-token' })
    state.membership.status = 'disabled'
    release()
    for (const response of await Promise.all([first, duplicate])) assert.equal(response.status, SYNC_RESULT.REJECTED)
  })

  test('fails closed for unknown, cross-store, and wrong-user devices', () => {
    const registration = createDeviceRegistration({ deviceId, userId: ownerId, storeId, role: 'owner' })
    assert.equal(authorizeDevice({ registration, userId: ownerId, storeId }).allowed, true)
    assert.equal(authorizeDevice({ registration, userId: ownerId, storeId: otherStoreId }).code, 'DEVICE_SCOPE_MISMATCH')
    assert.equal(authorizeDevice({ registration, userId: cashierId, storeId }).code, 'DEVICE_SCOPE_MISMATCH')
    assert.equal(authorizeDevice({ registration: null, userId: ownerId, storeId }).code, 'DEVICE_UNKNOWN')
  })

  test('accepts an authorized submission and returns an idempotent duplicate', async () => {
    const { server, state } = setup()
    const first = await server.submit(request(), { accessToken: 'cashier-token' })
    const duplicate = await server.submit(request(), { accessToken: 'cashier-token' })
    assert.equal(first.status, SYNC_RESULT.ACCEPTED)
    assert.equal(duplicate.duplicate, true)
    assert.equal(state.calls, 1)
    assert.equal(server.operationCount(), 1)
  })

  test('serializes concurrent duplicate submissions and scopes operation IDs by store', async () => {
    let calls = 0
    let startedResolve
    const started = new Promise((resolve) => { startedResolve = resolve })
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const { server } = setup({
      processSale: async () => { calls += 1; startedResolve(); await gate; return { status: SYNC_RESULT.ACCEPTED, serverSaleId: 'server-sale-concurrent' } },
    })
    const first = server.submit(request(), { accessToken: 'cashier-token' })
    const second = server.submit(request(), { accessToken: 'cashier-token' })
    await started
    assert.equal(calls, 1)
    release()
    const [accepted, duplicate] = await Promise.all([first, second])
    assert.equal(accepted.status, SYNC_RESULT.ACCEPTED)
    assert.equal(duplicate.duplicate, true)
    assert.equal(calls, 1)

    const otherRegistration = createDeviceRegistration({ deviceId, userId: cashierId, storeId: otherStoreId, role: 'cashier' })
    const otherServer = createLocalSyncAuthorizationServer({
      verifyAccessToken: async () => ({ userId: cashierId, role: 'authenticated' }),
      deviceRepository: {
        getDevice: async () => otherRegistration,
        getMembership: async () => ({ status: 'active', storeStatus: 'active', role: 'cashier', permissions: ['sales.create'] }),
      },
      processSale: async () => ({ status: SYNC_RESULT.ACCEPTED, serverSaleId: 'server-sale-other-store' }),
    })
    const otherStoreRequest = request({ storeId: otherStoreId, payload: salePayload({ storeId: otherStoreId }) })
    const other = await otherServer.submit(otherStoreRequest, { accessToken: 'cashier-token' })
    assert.equal(other.status, SYNC_RESULT.ACCEPTED)
    assert.equal(server.operationCount(), 1)
    assert.equal(otherServer.operationCount(), 1)
  })

  test('rejects same operation ID with a changed immutable payload', async () => {
    const { server, state } = setup()
    await server.submit(request(), { accessToken: 'cashier-token' })
    const changed = request({ payload: { ...salePayload(), totalCentavos: 200 } })
    const result = await server.submit(changed, { accessToken: 'cashier-token' })
    assert.deepEqual(result, { status: SYNC_RESULT.CONFLICT, code: 'OPERATION_PAYLOAD_CONFLICT', operationId })
    assert.equal(state.calls, 1)
  })

  test('preserves accepted operation after a simulated timeout and resolves it on retry', async () => {
    const { server, state } = setup()
    await assert.rejects(server.submit(request(), { accessToken: 'cashier-token', simulateTransportError: true }), { code: 'UNKNOWN_OUTCOME' })
    const retry = await server.submit(request(), { accessToken: 'cashier-token' })
    assert.equal(retry.status, SYNC_RESULT.ACCEPTED)
    assert.equal(retry.duplicate, true)
    assert.equal(state.calls, 1)
  })

  test('rejects invalid authentication, expired sessions, revoked/cross-store devices, and missing permissions', async () => {
    const { server, state } = setup()
    assert.equal((await server.submit(request(), { accessToken: 'expired-token' })).code, 'AUTH_REQUIRED')
    state.device = revokeDevice(state.device)
    assert.equal((await server.submit(request(), { accessToken: 'cashier-token' })).code, 'DEVICE_REVOKED')
    state.device = createDeviceRegistration({ deviceId, userId: cashierId, storeId: otherStoreId, role: 'cashier' })
    assert.equal((await server.submit(request(), { accessToken: 'cashier-token' })).code, 'DEVICE_SCOPE_MISMATCH')
    state.device = createDeviceRegistration({ deviceId, userId: cashierId, storeId, role: 'cashier' })
    state.membership.permissions = []
    assert.equal((await server.submit(request(), { accessToken: 'cashier-token' })).code, 'PERMISSION_DENIED')
  })

  test('rejects invalid payloads and preserves permanent rejection/conflict for review', async () => {
    const { server } = setup({ processSale: async () => ({ status: SYNC_RESULT.REJECTED, code: 'STOCK_CONFLICT' }) })
    const malformed = { ...request(), payloadFingerprint: 'wrong' }
    assert.equal((await server.submit(malformed, { accessToken: 'cashier-token' })).code, 'INVALID_PAYLOAD')
    const rejected = await server.submit(request(), { accessToken: 'cashier-token' })
    const repeated = await server.submit(request(), { accessToken: 'cashier-token' })
    assert.equal(rejected.status, SYNC_RESULT.REJECTED)
    assert.equal(repeated.duplicate, true)
  })
})
