import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { SupabaseTokenError } from '../src/supabaseTokenVerifier.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { getSupabaseRequestContext } from '../src/supabaseRequestContext.js'

const identity = {
  userId: '11111111-1111-4111-8111-111111111111',
  role: 'authenticated',
  email: 'owner@example.test',
  issuer: 'https://example.supabase.co/auth/v1',
  audience: 'authenticated',
  expiresAt: 2000000000,
}

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(value) {
      this.body = value
      return this
    },
  }
}

function requestWithAuthorization(value) {
  return {
    headers: value === undefined ? {} : { authorization: value },
    get(name) {
      return name.toLowerCase() === 'authorization' ? this.headers.authorization : undefined
    },
  }
}

describe('requireSupabaseAuth middleware', () => {
  test('attaches minimal verified identity and calls next', async () => {
    let receivedToken
    let nextCalls = 0
    const request = requestWithAuthorization('Bearer test-token')
    const response = responseRecorder()
    const middleware = requireSupabaseAuth({
      verifyAccessToken: async (token) => {
        receivedToken = token
        return identity
      },
    })

    await middleware(request, response, () => { nextCalls += 1 })

    assert.equal(receivedToken, 'test-token')
    assert.equal(nextCalls, 1)
    assert.deepEqual(request.supabaseAuth, {
      userId: identity.userId,
      role: 'authenticated',
      email: identity.email,
    })
    assert.equal(getSupabaseRequestContext(request).accessToken, 'test-token')
    assert.equal(Object.keys(request).includes('supabaseRequestContext'), false)
    assert.doesNotMatch(JSON.stringify(request.supabaseAuth), /test-token/)
    assert.equal(response.statusCode, null)
  })

  for (const [name, authorization] of [
    ['missing header', undefined],
    ['malformed header', 'Bearer'],
    ['wrong scheme', 'Basic test-token'],
    ['multiple token parts', 'Bearer first second'],
  ]) {
    test(`returns 401 for ${name}`, async () => {
      let nextCalls = 0
      const response = responseRecorder()
      const request = requestWithAuthorization(authorization)
      await requireSupabaseAuth({ verifyAccessToken: async () => identity })(
        request,
        response,
        () => { nextCalls += 1 },
      )
      assert.equal(response.statusCode, 401)
      assert.deepEqual(response.body, { message: 'A valid Supabase access token is required.' })
      assert.equal(nextCalls, 0)
      assert.equal(getSupabaseRequestContext(request), null)
    })
  }

  test('returns 401 for verifier rejection without leaking details', async () => {
    const response = responseRecorder()
    await requireSupabaseAuth({
      verifyAccessToken: async () => {
        throw new SupabaseTokenError('invalid signature: secret-key-details')
      },
    })(requestWithAuthorization('Bearer invalid'), response, () => assert.fail('next must not run'))

    assert.equal(response.statusCode, 401)
    assert.deepEqual(response.body, { message: 'A valid Supabase access token is required.' })
    assert.doesNotMatch(JSON.stringify(response.body), /secret|signature|invalid/i)
  })

  test('returns 401 when verifier returns an incomplete identity', async () => {
    const response = responseRecorder()
    await requireSupabaseAuth({ verifyAccessToken: async () => ({ userId: identity.userId, role: 'anon' }) })(
      requestWithAuthorization('Bearer token'),
      response,
      () => assert.fail('next must not run'),
    )
    assert.equal(response.statusCode, 401)
  })

  test('passes unexpected verifier errors to Express error handling', async () => {
    const internalError = new Error('JWKS provider unavailable: private network detail')
    let forwarded
    const response = responseRecorder()
    await requireSupabaseAuth({ verifyAccessToken: async () => { throw internalError } })(
      requestWithAuthorization('Bearer token'),
      response,
      (error) => { forwarded = error },
    )
    assert.equal(forwarded, internalError)
    assert.equal(response.statusCode, null)
    assert.equal(response.body, null)
  })

  test('does not trust client-supplied identity fields', async () => {
    const request = requestWithAuthorization('Bearer token')
    request.userId = 'attacker-supplied-id'
    request.role = 'owner'
    const response = responseRecorder()
    await requireSupabaseAuth({ verifyAccessToken: async () => identity })(request, response, () => {})
    assert.equal(request.supabaseAuth.userId, identity.userId)
    assert.equal(request.supabaseAuth.role, 'authenticated')
    assert.notEqual(request.supabaseAuth.userId, request.userId)
  })
})

