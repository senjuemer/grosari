import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { once } from 'node:events'
import path from 'node:path'
import { createLocalPostgres, readLocalPostgresConfig } from '../src/localPostgres.js'

const config = { host: '127.0.0.1', port: 55432, database: 'grosari_dev', user: 'grosari_local', passwordFile: path.resolve('test-only-secret') }
const env = { LOCAL_POSTGRES_ENABLED: 'true', BACKEND_MODE: 'supabase', SUPABASE_URL: 'https://local-supabase.invalid',
  LOCAL_POSTGRES_HOST: config.host, LOCAL_POSTGRES_PORT: String(config.port), LOCAL_POSTGRES_DATABASE: config.database,
  LOCAL_POSTGRES_USER: config.user, LOCAL_POSTGRES_PASSWORD_FILE: config.passwordFile }
const row = { database: config.database, actor: config.user, version: 170012, read_only: 'on', privileged: true, missing_dependencies: true }
function fixture({ code, values = row, secret, queryFailure, rollbackFailure } = {}) {
  let instance
  class FakePool extends EventEmitter {
    constructor(options) { super(); this.options = options; this.queries = []; this.connections = 0; instance = this }
    async connect() {
      this.connections++
      await this.options.password()
      if (code) throw Object.assign(new Error('SECRET DATABASE DIAGNOSTIC'), { code })
      return { query: async (sql, params) => {
        this.queries.push({ sql, params })
        if ((queryFailure && sql.startsWith('SELECT')) || (rollbackFailure && sql === 'ROLLBACK')) throw new Error('PRIVATE QUERY DETAIL')
        return { rows: [values] }
      }, release: destroy => { this.destroyed = destroy; this.released = true } }
    }
    async end() { this.closed = true }
  }
  const db = createLocalPostgres(config, { PoolClass: FakePool, readSecret: secret || (async () => 'test-only-placeholder-password-32-bytes') })
  return { db, pool: instance }
}

test('local configuration is opt-in and rejects remote targets, mode changes and workers', () => {
  assert.equal(readLocalPostgresConfig({}), null)
  assert.deepEqual(readLocalPostgresConfig(env), config)
  for (const changes of [{ LOCAL_POSTGRES_ENABLED: '1' }, { LOCAL_POSTGRES_HOST: 'example.supabase.co' },
    { LOCAL_POSTGRES_PORT: '5432' }, { LOCAL_POSTGRES_DATABASE: 'postgres' }, { LOCAL_POSTGRES_USER: 'postgres' },
    { LOCAL_POSTGRES_PASSWORD_FILE: 'relative.txt' }, { PROCESS_ROLE: 'worker' }, { BACKEND_MODE: 'mysql' },
    { SUPABASE_URL: 'https://example.supabase.co' }]) assert.throws(() => readLocalPostgresConfig({ ...env, ...changes }))
  assert.throws(() => createLocalPostgres({ ...config, host: 'example.supabase.co' }))
})
test('connectivity is read-only, parameterized, bounded and never business ready', async () => {
  const { db, pool } = fixture()
  assert.deepEqual(await db.check(), { status: 'connected', schema: 'missing_dependencies', role: 'privileged_not_for_business', businessReady: false })
  assert.equal(pool.queries[0].sql, 'BEGIN READ ONLY')
  assert.equal(pool.queries.at(-1).sql, 'ROLLBACK')
  assert.ok(Array.isArray(pool.queries[1].params[0]))
  assert.equal(pool.options.max, 2)
  assert.equal(pool.options.connectionTimeoutMillis, 2000)
  assert.match(pool.options.options, /default_transaction_read_only=on/)
  assert.equal(pool.released, true)
  assert.equal(Object.hasOwn(db, 'query'), false)
  await db.close(); assert.equal(pool.closed, true)
})
for (const [code, status] of [['28P01', 'authentication_failed'], ['ECONNREFUSED', 'unavailable'], ['ETIMEDOUT', 'unavailable']]) {
  test(`sanitizes database failure ${code}`, async () => {
    const { db } = fixture({ code })
    assert.deepEqual(await db.check(), { status, businessReady: false })
    await db.close()
  })
}
test('missing secret never exposes file errors or falls back to environment credentials', async () => {
  const { db } = fixture({ secret: async () => { throw new Error('PRIVATE PATH / PASSWORD') } })
  assert.deepEqual(await db.check(), { status: 'secret_unavailable', businessReady: false }); await db.close()
})
test('empty secret fails closed', async () => {
  const { db } = fixture({ secret: async () => '' })
  assert.equal((await db.check()).status, 'secret_unavailable'); await db.close()
})
test('wrong identity or read-write session is rejected', async () => {
  for (const change of [{ database: 'other' }, { actor: 'other' }, { version: 160000 }, { read_only: 'off' }]) {
    const { db } = fixture({ values: { ...row, ...change } })
    assert.equal((await db.check()).status, 'identity_mismatch'); await db.close()
  }
})
test('object presence is explicitly insufficient for business readiness', async () => {
  const { db } = fixture({ values: { ...row, missing_dependencies: false, privileged: false } })
  const result = await db.check()
  assert.equal(result.schema, 'presence_only_not_verified'); assert.equal(result.businessReady, false); await db.close()
})
test('query and rollback errors discard the client and never report connected', async () => {
  for (const options of [{ queryFailure: true }, { rollbackFailure: true }]) {
    const { db, pool } = fixture(options)
    assert.equal((await db.check()).status, 'unavailable'); assert.equal(pool.destroyed, true); await db.close()
  }
})
test('concurrent probes share work and closed diagnostics cannot reconnect', async () => {
  const { db, pool } = fixture()
  await Promise.all([db.check(), db.check(), db.check()]); assert.equal(pool.connections, 1)
  pool.emit('error', new Error('PRIVATE IDLE ERROR'))
  await db.close(); assert.equal((await db.check()).status, 'unavailable'); assert.equal(pool.connections, 1)
})
test('API liveness stays 200 and readiness stays 503 across successful/failed local checks', async () => {
  process.env.DOTENV_CONFIG_PATH = 'nonexistent-test.env'
  process.env.BACKEND_MODE = 'supabase'
  process.env.SUPABASE_URL = 'https://local-supabase.invalid'
  const { createApp } = await import('../src/app.js')
  const app = createApp({ backendMode: 'supabase', clientOrigins: [], localPostgres: config })
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    for (const status of ['connected', 'authentication_failed', 'unavailable']) {
      app.locals.localPostgres = { check: async () => ({ status, businessReady: false }) }
      assert.equal((await fetch(`${base}/api/health`)).status, 200)
      const response = await fetch(`${base}/api/ready`)
      assert.equal(response.status, 503)
      const body = await response.json()
      assert.equal(body.localDatabase.status, status)
      assert.equal(body.database, 'supabase_not_integrated')
      assert.deepEqual(body.capabilities, { authentication: false, business: false })
    }
    assert.equal((await fetch(`${base}/api/auth/register`, { method: 'POST' })).status, 503)
    assert.equal((await fetch(`${base}/api/stores/example/sync/complete_sale`, { method: 'POST' })).status, 404)
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})
