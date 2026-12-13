import assert from 'node:assert/strict'
import { test, describe, before } from 'node:test'
import { generateKeyPair, SignJWT, exportJWK } from 'jose'
import {
  createSupabaseTokenVerifier,
  extractBearerToken,
  SupabaseTokenError,
} from '../src/supabaseTokenVerifier.js'

const issuer = 'https://example.supabase.co/auth/v1'
const audience = 'authenticated'
const userId = '11111111-1111-4111-8111-111111111111'
let privateKey
let publicJwk

before(async () => {
  const keyPair = await generateKeyPair('ES256')
  privateKey = keyPair.privateKey
  publicJwk = await exportJWK(keyPair.publicKey)
  publicJwk.alg = 'ES256'
  publicJwk.use = 'sig'
  publicJwk.kid = 'test-key'
})

function verifier(overrides = {}) {
  return createSupabaseTokenVerifier({
    issuer,
    audience,
    keyResolver: async (header) => {
      assert.equal(header.kid, 'test-key')
      return publicJwk
    },
    ...overrides,
  })
}

async function token(overrides = {}, key = privateKey) {
  const { sub = userId, exp = '1h', ...claims } = overrides
  const builder = new SignJWT({ role: 'authenticated', email: 'owner@example.test', ...claims })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(sub)
    .setIssuedAt()
  if (exp !== null) builder.setExpirationTime(exp)
  return builder.sign(key)
}

describe('Supabase access-token verifier', () => {
  test('accepts a valid authenticated ES256 token', async () => {
    const claims = await verifier()(await token({ nbf: Math.floor(Date.now() / 1000) - 1 }))
    assert.deepEqual(claims, {
      userId,
      role: 'authenticated',
      email: 'owner@example.test',
      issuer,
      audience,
      expiresAt: claims.expiresAt,
      notBefore: claims.notBefore,
    })
  })

  test('extracts only a bearer token', () => {
    assert.equal(extractBearerToken(`Bearer abc.def.ghi`), 'abc.def.ghi')
    assert.equal(extractBearerToken('Basic abc'), null)
    assert.equal(extractBearerToken(undefined), null)
  })

  const rejectionCases = [
    ['missing token', () => verifier()(null)],
    ['malformed token', () => verifier()('not-a-jwt')],
    ['expired token', async () => verifier()(await token({ exp: Math.floor(Date.now() / 1000) - 60 }))],
    ['not-before token', async () => verifier()(await token({ nbf: Math.floor(Date.now() / 1000) + 3600 }))],
    ['incorrect issuer', async () => verifier()(await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'test-key' }).setIssuer('https://wrong.example/auth/v1').setAudience(audience).setSubject(userId).setExpirationTime('1h').sign(privateKey))],
    ['incorrect audience', async () => verifier()(await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'test-key' }).setIssuer(issuer).setAudience('wrong').setSubject(userId).setExpirationTime('1h').sign(privateKey))],
    ['invalid signature', async () => {
      const other = await generateKeyPair('ES256')
      return verifier()(await token({}, other.privateKey))
    }],
    ['unsupported algorithm', async () => {
      const hsKey = new TextEncoder().encode('test-only-secret')
      const hsToken = await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256', kid: 'test-key' }).setIssuer(issuer).setAudience(audience).setSubject(userId).setExpirationTime('1h').sign(hsKey)
      return verifier()(hsToken)
    }],
    ['RS256 algorithm', async () => {
      const rsa = await generateKeyPair('RS256')
      const rsaToken = await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer(issuer).setAudience(audience).setSubject(userId).setExpirationTime('1h').sign(rsa.privateKey)
      return verifier()(rsaToken)
    }],
    ['alg none', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
      const payload = Buffer.from(JSON.stringify({ role: 'authenticated', sub: userId, iss: issuer, aud: audience, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
      return verifier()(`${header}.${payload}.`)
    }],
    ['wrong P-384 curve', async () => {
      const p384 = await generateKeyPair('ES384')
      const p384Jwk = await exportJWK(p384.publicKey)
      return createSupabaseTokenVerifier({ issuer, audience, keyResolver: async () => p384Jwk })(await token())
    }],
    ['invalid subject', async () => verifier()(await token({ sub: 'not-a-uuid' }))],
    ['anonymous role', async () => verifier()(await token({ role: 'anon' }))],
    ['service role', async () => verifier()(await token({ role: 'service_role' }))],
    ['missing expiration', async () => verifier()(await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'test-key' }).setIssuer(issuer).setAudience(audience).setSubject(userId).sign(privateKey))],
  ]

  for (const [name, run] of rejectionCases) {
    test(`rejects ${name}`, async () => {
      await assert.rejects(run, (error) => error instanceof SupabaseTokenError)
    })
  }
})

