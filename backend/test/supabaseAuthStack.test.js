import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

process.env.DOTENV_CONFIG_PATH = 'nonexistent-test.env'
process.env.NODE_ENV = 'test'
process.env.BACKEND_MODE = 'supabase'
process.env.SUPABASE_URL = 'https://vxwhzjvgeymgvzmfpgyg.supabase.co'

const [{ readBackendConfig }, { createSupabaseAuthStack }] = await Promise.all([
  import('../src/config.js'),
  import('../src/supabaseAuthStack.js'),
])

const config = readBackendConfig({ BACKEND_MODE: 'supabase', SUPABASE_URL: 'https://vxwhzjvgeymgvzmfpgyg.supabase.co' })

function queryClient() {
  return { from: () => { throw new Error('query must not execute during factory construction') } }
}

describe('detached Supabase auth stack factory', () => {
  test('composes verifier, auth middleware and authorization services without network calls', () => {
    let resolverCalls = 0
    const stack = createSupabaseAuthStack({
      runtimeConfig: config,
      keyResolver: async () => { resolverCalls += 1; return null },
      queryClientFactory: async () => queryClient(),
    })
    assert.equal(typeof stack.verifyAccessToken, 'function')
    assert.equal(typeof stack.requireSupabaseAuth, 'function')
    assert.equal(typeof stack.requireStoreMembership, 'function')
    assert.equal(typeof stack.requireStorePermission, 'function')
    assert.equal(resolverCalls, 0)
  })

  test('rejects invalid issuer, audience, JWKS endpoint and missing dependencies', () => {
    assert.throws(() => createSupabaseAuthStack({ runtimeConfig: { ...config, supabase: { ...config.supabase, issuer: 'https://attacker.example/auth/v1' } }, keyResolver: async () => null, queryClientFactory: async () => queryClient() }))
    assert.throws(() => createSupabaseAuthStack({ runtimeConfig: { ...config, supabase: { ...config.supabase, audience: 'anon' } }, keyResolver: async () => null, queryClientFactory: async () => queryClient() }))
    assert.throws(() => createSupabaseAuthStack({ runtimeConfig: { ...config, supabase: { ...config.supabase, jwksUrl: 'https://attacker.example/keys' } }, keyResolver: async () => null, queryClientFactory: async () => queryClient() }))
    assert.throws(() => createSupabaseAuthStack({ runtimeConfig: config }), /JWKS key resolver/)
    assert.throws(() => createSupabaseAuthStack({ runtimeConfig: config, keyResolver: async () => null }), /query client factory/)
  })
})

