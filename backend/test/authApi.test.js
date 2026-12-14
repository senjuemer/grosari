import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'test'
process.env.BACKEND_MODE = 'local'
process.env.OTP_DEV_ECHO = 'true'
process.env.OTP_TOKEN_SECRET = 'test-only-local-otp-token-secret-32-bytes'
process.env.CLIENT_ORIGINS = 'http://localhost:5173,https://192.168.1.10:5174'

const { app } = await import('../src/app.js')
let server
let baseUrl

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
})

test('health and readiness report local-only operation without a database', async () => {
  const health = await fetch(`${baseUrl}/api/health`)
  assert.equal(health.status, 200)
  const healthBody = await health.json()
  assert.equal(healthBody.status, 'ok')
  assert.equal(typeof healthBody.uptimeSeconds, 'number')
  assert.equal(typeof healthBody.memory?.rssBytes, 'number')
  assert.equal(typeof healthBody.memory?.heapUsedBytes, 'number')

  const ready = await fetch(`${baseUrl}/api/ready`)
  assert.equal(ready.status, 200)
  assert.deepEqual(await ready.json(), {
    status: 'ready',
    backend: 'local',
    database: 'local_only',
    capabilities: { authentication: true, otp: true, cloudSync: false },
  })
})

test('allows the configured desktop and mobile development origins only', async () => {
  const desktop = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'http://localhost:5173' },
  })
  assert.equal(desktop.status, 200)
  assert.equal(desktop.headers.get('access-control-allow-origin'), 'http://localhost:5173')

  const mobile = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://192.168.1.10:5174' },
  })
  assert.equal(mobile.status, 200)
  assert.equal(mobile.headers.get('access-control-allow-origin'), 'https://192.168.1.10:5174')

  const denied = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://untrusted.example' },
  })
  assert.equal(denied.status, 403)
})

test('disables legacy email and password authentication routes', async () => {
  for (const [path, body] of [
    ['/api/auth/register', { email: 'user@example.test', password: 'legacy-password' }],
    ['/api/auth/forgot-password', { email: 'user@example.test' }],
  ]) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 503)
    assert.match((await response.json()).message, /email\/password authentication routes are unavailable and disabled/i)
  }

  const emailLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@example.test', password: 'legacy-password' }),
  })
  assert.equal(emailLogin.status, 400)
})

test('rejects legacy authentication endpoints from untrusted browser origins', async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://untrusted.example',
    },
    body: JSON.stringify({ email: 'user@example.test', password: 'legacy-password' }),
  })
  assert.equal(response.status, 403)
})
