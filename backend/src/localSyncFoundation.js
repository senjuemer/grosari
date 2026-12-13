import crypto from 'node:crypto'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const DEVICE_REGISTRATION_VERSION = 1
export const SYNC_REQUEST_VERSION = 2

export const DEVICE_STATUS = Object.freeze({ ACTIVE: 'active', REVOKED: 'revoked' })
export const SYNC_RESULT = Object.freeze({ ACCEPTED: 'accepted', REJECTED: 'rejected', CONFLICT: 'conflict', NEEDS_REVIEW: 'needs_review' })

function uuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new TypeError(`${label} must be a valid UUID.`)
  return value
}

function nonEmpty(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} is required.`)
  return value
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

function fingerprint(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function createDeviceRegistration({ deviceId, userId, storeId, role, registeredAt = new Date().toISOString(), authorizationVersion = 1 } = {}) {
  nonEmpty(deviceId, 'deviceId')
  uuid(userId, 'userId')
  uuid(storeId, 'storeId')
  if (role !== 'owner' && role !== 'cashier') throw new TypeError('role must be an existing store role.')
  if (Number.isSafeInteger(authorizationVersion) === false || authorizationVersion < 1) throw new TypeError('authorizationVersion must be a positive integer.')
  if (Number.isNaN(Date.parse(registeredAt))) throw new TypeError('registeredAt must be a valid timestamp.')
  return Object.freeze({
    schemaVersion: DEVICE_REGISTRATION_VERSION,
    deviceId,
    userId,
    storeId,
    role,
    status: DEVICE_STATUS.ACTIVE,
    registeredAt,
    revokedAt: null,
    authorizationVersion,
  })
}

export function revokeDevice(registration, revokedAt = new Date().toISOString()) {
  if (!registration || registration.schemaVersion !== DEVICE_REGISTRATION_VERSION) throw new TypeError('A versioned device registration is required.')
  if (Number.isNaN(Date.parse(revokedAt))) throw new TypeError('revokedAt must be a valid timestamp.')
  return Object.freeze({ ...registration, status: DEVICE_STATUS.REVOKED, revokedAt })
}

export function authorizeDevice({ registration, userId, storeId, requiredPermission = 'sales.create' } = {}) {
  if (!registration || registration.schemaVersion !== DEVICE_REGISTRATION_VERSION) return { allowed: false, code: 'DEVICE_UNKNOWN' }
  if (registration.status !== DEVICE_STATUS.ACTIVE) return { allowed: false, code: 'DEVICE_REVOKED' }
  if (registration.userId !== userId || registration.storeId !== storeId) return { allowed: false, code: 'DEVICE_SCOPE_MISMATCH' }
  if (registration.role !== 'owner' && registration.role !== 'cashier') return { allowed: false, code: 'ROLE_DENIED' }
  return { allowed: true, code: 'AUTHORIZED', permission: requiredPermission }
}

function validateRequest(request) {
  if (!request || request.schemaVersion !== SYNC_REQUEST_VERSION) throw Object.assign(new Error('Unsupported synchronization payload.'), { code: 'INVALID_PAYLOAD' })
  uuid(request.operationId, 'operationId')
  uuid(request.storeId, 'storeId')
  nonEmpty(request.deviceId, 'deviceId')
  nonEmpty(request.saleId, 'saleId')
  if (!request.payload || typeof request.payload !== 'object') throw Object.assign(new Error('Immutable sale payload is required.'), { code: 'INVALID_PAYLOAD' })
  if (request.payloadFingerprint !== fingerprint(request.payload)) throw Object.assign(new Error('Sale payload fingerprint does not match.'), { code: 'INVALID_PAYLOAD' })
  if (request.payload.storeId !== request.storeId) throw Object.assign(new Error('Sale payload store scope does not match.'), { code: 'INVALID_PAYLOAD' })
  return request
}

export function createSyncRequest({ operationId, storeId, deviceId, saleId, payload, createdAt = new Date().toISOString() } = {}) {
  uuid(operationId, 'operationId')
  uuid(storeId, 'storeId')
  nonEmpty(deviceId, 'deviceId')
  nonEmpty(saleId, 'saleId')
  if (!payload || typeof payload !== 'object') throw new TypeError('payload is required.')
  return Object.freeze({
    schemaVersion: SYNC_REQUEST_VERSION,
    operationId,
    storeId,
    deviceId,
    saleId,
    createdAt,
    payload: clone(payload),
    payloadFingerprint: fingerprint(payload),
  })
}

export function createLocalSyncAuthorizationServer({ verifyAccessToken, deviceRepository, processSale } = {}) {
  if (typeof verifyAccessToken !== 'function') throw new TypeError('verifyAccessToken is required.')
  if (!deviceRepository || typeof deviceRepository.getDevice !== 'function' || typeof deviceRepository.getMembership !== 'function') throw new TypeError('A device authorization repository is required.')
  if (typeof processSale !== 'function') throw new TypeError('processSale is required.')
  const operations = new Map()
  const inFlight = new Map()

  async function currentAccess(identity, request) {
    const [device, membership] = await Promise.all([
      deviceRepository.getDevice(request.deviceId),
      deviceRepository.getMembership(identity.userId, request.storeId),
    ])
    if (!membership || membership.status !== 'active' || membership.storeStatus !== 'active') return 'STORE_ACCESS_DENIED'
    if (!['owner', 'cashier'].includes(membership.role) || !Array.isArray(membership.permissions) || !membership.permissions.includes('sales.create')) return 'PERMISSION_DENIED'
    const access = authorizeDevice({ registration: device, userId: identity.userId, storeId: request.storeId })
    if (!access.allowed) return access.code
    if (device.deviceId !== request.deviceId) return 'DEVICE_SCOPE_MISMATCH'
    return null
  }

  async function submit(request, { accessToken, simulateTransportError = false } = {}) {
    let identity
    try { identity = await verifyAccessToken(accessToken) } catch { return { status: SYNC_RESULT.REJECTED, code: 'AUTH_REQUIRED' } }
    if (!identity?.userId || identity.role !== 'authenticated') return { status: SYNC_RESULT.REJECTED, code: 'AUTH_REQUIRED' }

    let valid
    try { valid = clone(validateRequest(request)) } catch (error) { return { status: SYNC_RESULT.REJECTED, code: error.code || 'INVALID_PAYLOAD' } }
    if ((valid.payload.userId && valid.payload.userId !== identity.userId) || (valid.payload.actorId && valid.payload.actorId !== identity.userId) || (valid.payload.deviceId && valid.payload.deviceId !== valid.deviceId) || (valid.payload.saleId && valid.payload.saleId !== valid.saleId)) return { status: SYNC_RESULT.REJECTED, code: 'OPERATION_ACCESS_DENIED' }
    const denied = await currentAccess(identity, valid)
    if (denied) return { status: SYNC_RESULT.REJECTED, code: denied }
    const operationKey = `${valid.storeId}:${valid.operationId}`
    const binding = { actorId: identity.userId, deviceId: valid.deviceId, saleId: valid.saleId, payloadFingerprint: valid.payloadFingerprint }
    const matchesIdentity = (entry) => entry.actorId === binding.actorId && entry.deviceId === binding.deviceId
    const existing = operations.get(operationKey)
    if (existing) {
      if (!matchesIdentity(existing)) return { status: SYNC_RESULT.REJECTED, code: 'OPERATION_ACCESS_DENIED' }
      if (existing.saleId !== valid.saleId || existing.payloadFingerprint !== valid.payloadFingerprint) return { status: SYNC_RESULT.CONFLICT, code: 'OPERATION_PAYLOAD_CONFLICT', operationId: valid.operationId }
      return { ...clone(existing.response), duplicate: true }
    }

    const pending = inFlight.get(operationKey)
    if (pending) {
      if (!matchesIdentity(pending)) return { status: SYNC_RESULT.REJECTED, code: 'OPERATION_ACCESS_DENIED' }
      if (pending.saleId !== valid.saleId || pending.payloadFingerprint !== valid.payloadFingerprint) return { status: SYNC_RESULT.CONFLICT, code: 'OPERATION_PAYLOAD_CONFLICT', operationId: valid.operationId }
      const response = await pending.promise
      const retryDenied = await currentAccess(identity, valid)
      if (retryDenied) return { status: SYNC_RESULT.REJECTED, code: retryDenied }
      return { ...clone(response), duplicate: true }
    }

    let resolveProcess
    let rejectProcess
    const processPromise = new Promise((resolve, reject) => { resolveProcess = resolve; rejectProcess = reject })
    inFlight.set(operationKey, { ...binding, promise: processPromise })
    ;(async () => {
      try {
        const [device, membership] = await Promise.all([
          deviceRepository.getDevice(valid.deviceId),
          deviceRepository.getMembership(identity.userId, valid.storeId),
        ])
        if (!membership || membership.status !== 'active' || membership.storeStatus !== 'active') {
          resolveProcess({ status: SYNC_RESULT.REJECTED, code: 'STORE_ACCESS_DENIED' })
          return
        }
        if (!Array.isArray(membership.permissions) || !membership.permissions.includes('sales.create')) {
          resolveProcess({ status: SYNC_RESULT.REJECTED, code: 'PERMISSION_DENIED' })
          return
        }
        const deviceAccess = authorizeDevice({ registration: device, userId: identity.userId, storeId: valid.storeId })
        if (!deviceAccess.allowed) {
          resolveProcess({ status: SYNC_RESULT.REJECTED, code: deviceAccess.code })
          return
        }
        const result = await processSale({ request: clone(valid), identity: { userId: identity.userId, role: membership.role } })
        const response = result?.status === SYNC_RESULT.ACCEPTED
          ? { status: SYNC_RESULT.ACCEPTED, code: 'APPLIED', operationId: valid.operationId, serverSaleId: result.serverSaleId || valid.saleId, acknowledgedAt: result.acknowledgedAt || new Date().toISOString() }
          : { status: result?.status === SYNC_RESULT.CONFLICT ? SYNC_RESULT.CONFLICT : SYNC_RESULT.REJECTED, code: result?.code || 'SALE_REJECTED', operationId: valid.operationId }
        operations.set(operationKey, { ...binding, response: clone(response) })
        resolveProcess(response)
      } catch (error) {
        rejectProcess(error)
      } finally {
        inFlight.delete(operationKey)
      }
    })()
    const response = await processPromise
    const responseDenied = await currentAccess(identity, valid)
    if (responseDenied) return { status: SYNC_RESULT.REJECTED, code: responseDenied }
    if (simulateTransportError && response.status === SYNC_RESULT.ACCEPTED) throw Object.assign(new Error('Outcome is unknown to the client.'), { code: 'UNKNOWN_OUTCOME' })
    return response
  }

  return Object.freeze({ submit, operationCount: () => operations.size })
}

export { fingerprint as syncPayloadFingerprint }
