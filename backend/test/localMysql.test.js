import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { once } from 'node:events'
import { readLocalMysqlConfig, createLocalMysql } from '../src/localMysql.js'

const env = { LOCAL_MYSQL_ENABLED: 'true', BACKEND_MODE: 'supabase', SUPABASE_URL: 'https://local-supabase.invalid',
  LOCAL_MYSQL_HOST: '127.0.0.1', LOCAL_MYSQL_PORT: '53306', LOCAL_MYSQL_PASSWORD_FILE: path.resolve('test-placeholder') }
test('MySQL local configuration rejects remote, worker and legacy auto-DDL modes', () => {
  assert.equal(readLocalMysqlConfig({}), null)
  assert.equal(readLocalMysqlConfig(env).user, 'grosari_app')
  for (const change of [{ LOCAL_MYSQL_ENABLED: '1' }, { LOCAL_MYSQL_HOST: 'example.com' }, { LOCAL_MYSQL_PORT: '3306' },
    { LOCAL_MYSQL_PASSWORD_FILE: 'relative' }, { BACKEND_MODE: 'mysql' }, { PROCESS_ROLE: 'worker' }, { SUPABASE_URL: 'https://example.com' }]) {
    assert.throws(() => readLocalMysqlConfig({ ...env, ...change }))
  }
  assert.throws(() => createLocalMysql({ ...readLocalMysqlConfig(env), user: 'root' }))
})
function fixture({ error, secret = 'a'.repeat(96), row = { db: 'grosari_offline', actor: 'grosari_app@%', version: '8.4.8' } } = {}) {
  const state = { queries: [] }
  const db = createLocalMysql(readLocalMysqlConfig(env), {
    readSecret: async () => { if (secret === null) throw new Error('PRIVATE FILE'); return secret },
    createPool: options => {
      state.options = options
      return { getConnection: async () => {
        if (error) throw Object.assign(new Error('PRIVATE DRIVER DETAILS'), { code: error })
        return { query: async query => { state.queries.push(query); return [[row]] }, release: () => { state.released = true }, destroy() {} }
      }, end: async () => { state.closed = true } }
    },
  })
  return { db, state }
}
test('connection is lazy, secret-file based, bounded and never business ready', async () => {
  const { db, state } = fixture()
  assert.equal(state.options, undefined)
  const [a, b] = await Promise.all([db.check(), db.check()])
  assert.equal(a.status, 'connected'); assert.deepEqual(a, b); assert.equal(a.businessReady, false)
  assert.equal(state.queries.length, 1); assert.match(state.queries[0].sql, /^SELECT/)
  assert.equal(state.options.user, 'grosari_app'); assert.equal(state.options.multipleStatements, false)
  assert.equal(state.options.connectionLimit, 2); assert.equal(state.released, true)
  await db.close(); assert.equal(state.closed, true); assert.equal((await db.check()).status, 'unavailable')
})

test('repository composition requires verified identity and does not eagerly connect', async () => {
  const { db, state } = fixture()
  assert.throws(() => db.repositories({}), /verified session identity/)
  const repositories = db.repositories({ verifyIdentity: async () => null })
  assert.deepEqual(Object.keys(repositories).sort(), ['products', 'sales'])
  assert.equal(state.options, undefined)
  await assert.rejects(repositories.products.listProducts({}), { code: 'AUTH_REQUIRED' })
  assert.equal(state.options, undefined)
  await db.close()
})
for (const [error, status] of [['ER_ACCESS_DENIED_ERROR', 'authentication_failed'], ['ECONNREFUSED', 'unavailable'], ['ETIMEDOUT', 'unavailable']]) {
  test(`MySQL diagnostic sanitizes ${error}`, async () => {
    const { db } = fixture({ error })
    assert.deepEqual(await db.check(), { status, businessReady: false }); await db.close()
  })
}
test('missing/malformed secrets and wrong server identity fail closed', async () => {
  for (const secret of [null, '', 'bad']) {
    const { db } = fixture({ secret }); assert.equal((await db.check()).status, 'secret_unavailable'); await db.close()
  }
  const { db } = fixture({ row: { db: 'other', actor: 'root@localhost', version: '9.0' } })
  assert.equal((await db.check()).status, 'identity_mismatch'); await db.close()
})
test('Express retains 503 for connected local MySQL and no business/auth activation', async () => {
  process.env.DOTENV_CONFIG_PATH = 'nonexistent-test.env'
  process.env.NODE_ENV = 'test'
  process.env.BACKEND_MODE = 'supabase'
  process.env.SUPABASE_URL = 'https://local-supabase.invalid'
  const { createApp } = await import('../src/app.js')
  const app = createApp({ backendMode: 'supabase', nodeEnv: 'test', clientOrigins: [], localMysql: readLocalMysqlConfig(env) })
  app.locals.localMysql = { check: async () => ({ status: 'connected', businessReady: false }) }
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    assert.equal((await fetch(`${origin}/api/health`)).status, 200)
    const ready = await fetch(`${origin}/api/ready`)
    assert.equal(ready.status, 503); assert.equal((await ready.json()).localMysql.businessReady, false)
    assert.equal((await fetch(`${origin}/api/auth/me`)).status, 503)
    assert.equal((await fetch(`${origin}/api/sales`, { method: 'POST' })).status, 404)
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})
