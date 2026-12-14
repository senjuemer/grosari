import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { describe, test } from 'node:test'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-that-is-at-least-32-bytes'
process.env.DB_HOST = process.env.DB_HOST || '127.0.0.1'
process.env.DB_USER = process.env.DB_USER || 'test'
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test'
process.env.DB_NAME = process.env.DB_NAME || 'test'
process.env.CLIENT_ORIGINS = process.env.CLIENT_ORIGINS || 'http://localhost:5173'

const [{ readBackendConfig }, { createApp }, { createDatabaseResources }] = await Promise.all([
  import('../src/config.js'),
  import('../src/app.js'),
  import('../src/db.js'),
])

async function requestJson(server, path, options) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : '' }
}

describe('backend mode configuration', () => {
  test('local mode starts without MySQL or Supabase variables and reports ready on /api/health and /api/ready', async () => {
    const localConfig = readBackendConfig({
      BACKEND_MODE: 'local',
      NODE_ENV: 'development',
      CLIENT_ORIGINS: 'http://localhost:5173',
    })
    test('local development accepts only private IPv4 HTTPS phone origins on port 5174', async () => {
      const runtimeConfig = readBackendConfig({
        BACKEND_MODE: 'local',
        NODE_ENV: 'development',
        CLIENT_ORIGINS: 'http://localhost:5173',
      })
      const server = http.createServer(createApp(runtimeConfig)).listen(0, '127.0.0.1')
      await once(server, 'listening')
      try {
        const phoneResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/health`, {
          headers: { Origin: 'https://10.0.0.42:5174' },
        })
        assert.equal(phoneResponse.status, 200)
        assert.equal(phoneResponse.headers.get('access-control-allow-origin'), 'https://10.0.0.42:5174')

        for (const origin of [
          'https://8.8.8.8:5174',
          'http://10.0.0.42:5174',
          'https://10.0.0.42:5173',
        ]) {
          const denied = await fetch(`http://127.0.0.1:${server.address().port}/api/health`, {
            headers: { Origin: origin },
          })
          assert.equal(denied.status, 403, `${origin} should not be allowed`)
        }
      } finally {
        server.close()
        await once(server, 'close')
      }
    })
    const resources = createDatabaseResources(localConfig)
    const app = createApp(localConfig)
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      assert.equal(localConfig.backendMode, 'local')
      assert.equal(localConfig.port, 5000)
      assert.equal(resources.pool, null)
      assert.deepEqual(await resources.initializeDatabase(), { status: 'not_applicable' })
      const healthRes = await requestJson(server, '/api/health')
      assert.equal(healthRes.status, 200)
      assert.equal(healthRes.body.status, 'ok')
      assert.equal(typeof healthRes.body.uptimeSeconds, 'number')
      assert.equal(typeof healthRes.body.memory?.rssBytes, 'number')
      const ready = await requestJson(server, '/api/ready')
      assert.equal(ready.status, 200)
      assert.deepEqual(ready.body, {
        status: 'ready',
        backend: 'local',
        database: 'local_only',
        capabilities: { authentication: true, otp: true, cloudSync: false },
      })
      const legacy = await requestJson(server, '/api/auth/register', { method: 'POST' })
      assert.equal(legacy.status, 503)
      assert.match(legacy.body.message, /unavailable/i)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
  test('production diagnostic requires authentication while legacy auth and business readiness stay disabled', async () => {
    const config = readBackendConfig({
      BACKEND_MODE: 'supabase', NODE_ENV: 'production', CLIENT_ORIGINS: 'https://frontend.invalid',
      SUPABASE_URL: 'https://project.invalid', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    })
    const server = createApp(config).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      assert.equal((await requestJson(server, '/api/auth/diagnostic')).status, 401)
      assert.equal((await requestJson(server, '/api/auth/register', { method: 'POST' })).status, 503)
      const ready = await requestJson(server, '/api/ready')
      assert.equal(ready.status, 503)
      assert.deepEqual(ready.body.capabilities, { authentication: false, business: false })
      assert.equal(ready.body.database, 'unverified')
      assert.equal(ready.body.components.workers, 'disabled')
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('returns 200 ready on /api/ready when Supabase JWKS and database checks both succeed', async () => {
    const config = readBackendConfig({
      BACKEND_MODE: 'supabase', NODE_ENV: 'production', CLIENT_ORIGINS: 'https://frontend.invalid',
      SUPABASE_URL: 'https://project.invalid', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    })
    config.readinessCheck = async () => ({ jwks: true, database: true })
    const server = createApp(config).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const ready = await requestJson(server, '/api/ready')
      assert.equal(ready.status, 200)
      assert.equal(ready.body.status, 'ready')
      assert.equal(ready.body.database, 'reachable')
      assert.deepEqual(ready.body.capabilities, { authentication: true, business: false })
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('Supabase mode starts without MySQL variables or pool initialization', async () => {
    const supabaseConfig = readBackendConfig({
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://vxwhzjvgeymgvzmfpgyg.supabase.co',
      NODE_ENV: 'test',
    })
    const resources = createDatabaseResources(supabaseConfig)
    const app = createApp(supabaseConfig)
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      assert.equal(resources.pool, null)
      assert.deepEqual(await resources.initializeDatabase(), { status: 'not_applicable' })
      const healthRes = await requestJson(server, '/api/health')
      assert.equal(healthRes.status, 200)
      assert.equal(healthRes.body.status, 'ok')
      assert.equal(typeof healthRes.body.uptimeSeconds, 'number')
      assert.equal(typeof healthRes.body.memory?.rssBytes, 'number')
      assert.deepEqual(await requestJson(server, '/api/ready'), {
        status: 503,
        body: {
          status: 'not_ready',
          backend: 'supabase',
          database: 'supabase_not_integrated',
          capabilities: { authentication: false, business: false },
        },
      })
      const legacy = await requestJson(server, '/api/auth/forgot-password', { method: 'POST' })
      assert.equal(legacy.status, 503)
      assert.match(legacy.body.message, /unavailable/i)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('MySQL mode remains the backward-compatible default when mode is omitted', () => {
    const config = readBackendConfig({ JWT_SECRET: 'x'.repeat(32), DB_HOST: 'localhost', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'db' })
    assert.equal(config.backendMode, 'mysql')
    assert.equal(config.database.host, 'localhost')
  })

  test('invalid mode is rejected', () => {
    assert.throws(() => readBackendConfig({ BACKEND_MODE: 'sqlite' }), /BACKEND_MODE must be/)
  })

  test('Supabase mode requires a valid HTTPS project URL', () => {
    assert.throws(() => readBackendConfig({ BACKEND_MODE: 'supabase' }), /SUPABASE_URL/)
    assert.throws(() => readBackendConfig({ BACKEND_MODE: 'supabase', SUPABASE_URL: 'http://example.test' }), /HTTPS URL/)
  })

  test('allows strict CORS preflight only for configured origins and headers', async () => {
    const runtimeConfig = readBackendConfig({
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://vxwhzjvgeymgvzmfpgyg.supabase.co',
      CLIENT_ORIGINS: 'https://staging.example.test',
    })
    const server = http.createServer(createApp(runtimeConfig)).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const allowed = await requestJson(server, '/api/ready', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://staging.example.test',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type',
        },
      })
      assert.equal(allowed.status, 204)
      assert.equal(allowed.body, '')

      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`, { headers: { Origin: 'https://staging.example.test' } })
      assert.equal(response.headers.get('access-control-allow-origin'), 'https://staging.example.test')
      assert.equal(response.headers.get('access-control-allow-credentials'), 'true')
      assert.notEqual(response.headers.get('access-control-allow-origin'), '*')

      const denied = await requestJson(server, '/api/ready', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.test', 'Access-Control-Request-Method': 'POST' } })
      assert.equal(denied.status, 403)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('Render production Supabase mode starts cleanly without CLIENT_ORIGINS, JWT_SECRET, or DB_HOST and skips MySQL pool', async () => {
    const renderConfig = readBackendConfig({
      NODE_ENV: 'production',
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://project.invalid',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
      PUBLIC_APP_URL: 'https://grosari.vercel.app/login',
      PORT: '10000',
    })
    assert.equal(renderConfig.port, 10000)
    assert.equal(renderConfig.database.host, '')
    assert.deepEqual(renderConfig.clientOrigins, ['https://grosari.vercel.app'])

    const bareConfig = readBackendConfig({
      NODE_ENV: 'production',
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://project.invalid',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
      PORT: '10000',
    })
    assert.deepEqual(bareConfig.clientOrigins, [])

    const renderApp = createApp(bareConfig)
    assert.equal(renderApp.locals.mysql10TablePool, null)
    const server = renderApp.listen(0, '0.0.0.0')
    await once(server, 'listening')
    try {
      const health = await requestJson(server, '/api/health')
      assert.equal(health.status, 200)
      assert.equal(health.body.status, 'ok')
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})

