import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import express from 'express'
import { createOtpAuthRouter } from '../src/routes/otpAuthRouter.js'

async function postJson(server, path, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : {} }
}

describe('otpAuthRouter (PH mobile OTP + 6-digit PIN verification)', () => {
  test('enforces resend cooldown and verifies OTP codes with signed tokens', async () => {
    let nowMs = 1_700_000_000_000
    const app = express()
    app.use(express.json())
    app.use(
      '/api',
      createOtpAuthRouter(
        { nodeEnv: 'development', otp: { devEcho: true, tokenSecret: 'secret-for-test-signing-123456' } },
        { clock: () => nowMs },
      ),
    )

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      // Normalize 09171234567 -> +639171234567 and return devOtp in non-prod devEcho mode
      const send1 = await postJson(server, '/api/auth/otp/send', {
        mobileNumber: '09171234567',
        purpose: 'reset_pin',
      })
      assert.equal(send1.status, 200)
      assert.equal(send1.body.mobileNumber, '+639171234567')
      assert.equal(send1.body.cooldownSeconds, 60)
      assert.match(send1.body.devOtp, /^\d{6}$/)

      // Cooldown blocks immediate resend
      const resendBlocked = await postJson(server, '/api/auth/otp/send', {
        mobileNumber: '+639171234567',
        purpose: 'reset_pin',
      })
      assert.equal(resendBlocked.status, 429)

      // Wrong OTP fails with remaining attempts
      const wrongOtp = await postJson(server, '/api/auth/otp/verify', {
        mobileNumber: '9171234567',
        purpose: 'reset_pin',
        code: '000000',
      })
      if (send1.body.devOtp !== '000000') {
        assert.equal(wrongOtp.status, 401)
      }

      // Valid OTP returns signed verificationToken
      const verified = await postJson(server, '/api/auth/otp/verify', {
        mobileNumber: '9171234567',
        purpose: 'reset_pin',
        code: send1.body.devOtp,
      })
      assert.equal(verified.status, 200)
      assert.equal(verified.body.verified, true)
      assert.ok(verified.body.verificationToken)

      const tokenCheck = await postJson(server, '/api/auth/otp/verification-token', {
        mobileNumber: '+639171234567',
        purpose: 'reset_pin',
        verificationToken: verified.body.verificationToken,
      })
      assert.deepEqual(tokenCheck.body, {
        verified: true,
        mobileNumber: '+639171234567',
        purpose: 'reset_pin',
      })
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('local mode always uses development echo and verifies signed tokens without storing a PIN hash', async () => {
    let smsCalls = 0
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter(
      {
        backendMode: 'local',
        nodeEnv: 'development',
        otp: {
          devEcho: true,
          tokenSecret: 'local-test-signing-secret-that-is-long-enough',
          semaphoreApiKey: 'must-not-be-used',
        },
      },
      { smsSender: async () => { smsCalls += 1; throw new Error('SMS provider must not be used in local mode.') } },
    ))
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const sent = await postJson(server, '/api/auth/otp/send', {
        mobileNumber: '9 171 234 567',
        purpose: 'signup',
      })
      assert.equal(sent.status, 200)
      assert.equal(sent.body.provider, 'dev_echo')
      assert.match(sent.body.devOtp, /^\d{6}$/)
      assert.equal(smsCalls, 0)

      const verified = await postJson(server, '/api/auth/otp/verify', {
        mobileNumber: '+639171234567',
        purpose: 'signup',
        code: sent.body.devOtp,
      })
      assert.equal(verified.status, 200)

      const tokenCheck = await postJson(server, '/api/auth/otp/verification-token', {
        mobileNumber: '09171234567',
        purpose: 'signup',
        verificationToken: verified.body.verificationToken,
      })
      assert.deepEqual(tokenCheck.body, {
        verified: true,
        mobileNumber: '+639171234567',
        purpose: 'signup',
      })

      const wrongPurpose = await postJson(server, '/api/auth/otp/verification-token', {
        mobileNumber: '09171234567',
        purpose: 'reset_pin',
        verificationToken: verified.body.verificationToken,
      })
      assert.equal(wrongPurpose.status, 401)

    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('never echoes devOtp in production mode and returns 503 when no SMS gateway is configured', async () => {
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter({ nodeEnv: 'production', otp: { devEcho: true, tokenSecret: 'p'.repeat(32) } }))

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const res = await postJson(server, '/api/auth/otp/send', {
        mobileNumber: '09171234567',
        purpose: 'signup',
      })
      assert.equal(res.status, 503)
      assert.equal(res.body.devOtp, undefined)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('rejects forged verification tokens', async () => {
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter({ nodeEnv: 'development', otp: { devEcho: true, tokenSecret: 's'.repeat(32) } }))

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const res = await postJson(server, '/api/auth/otp/verification-token', {
        mobileNumber: '09171234567',
        purpose: 'signup',
        verificationToken: 'client-forged-token',
      })
      assert.equal(res.status, 401)
      assert.equal(res.body.verified, false)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('enforces 5-attempt 180-second PIN lockout and auto-unlocks cleanly', async () => {
    let nowMs = 1_700_100_000_000
    const app = express()
    app.use(express.json())
    app.use(
      '/api',
      createOtpAuthRouter(
        { backendMode: 'local', nodeEnv: 'development', otp: { devEcho: true, tokenSecret: 'p'.repeat(32) } },
        { clock: () => nowMs },
      ),
    )

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      for (let i = 1; i <= 4; i += 1) {
        nowMs += 1000
        const res = await postJson(server, '/api/auth/pin/attempt', {
          mobileNumber: '09171234567',
          deviceId: 'device-a',
          success: false,
        })
        assert.equal(res.status, 401)
        assert.equal(res.body.locked, false)
        assert.equal(res.body.remainingAttempts, 5 - i)
        assert.match(res.body.message, new RegExp(`Invalid PIN\\. ${5 - i} attempt`))
      }

      // 5th consecutive wrong attempt triggers 180s lockout
      nowMs += 1000
      const locked = await postJson(server, '/api/auth/pin/attempt', {
        mobileNumber: '09171234567',
        deviceId: 'device-a',
        success: false,
      })
      assert.equal(locked.status, 429)
      assert.equal(locked.body.locked, true)
      assert.equal(locked.body.remainingSeconds, 180)
      assert.equal(locked.body.formattedCountdown, '03:00')
      assert.equal(locked.body.lockedUntil, nowMs + 180_000)

      // Status endpoint reports remaining seconds across reloads
      nowMs += 30_000
      const statusRes = await fetch(
        `http://127.0.0.1:${server.address().port}/api/auth/pin/lockout?mobileNumber=09171234567&deviceId=device-a`,
      )
      assert.equal(statusRes.status, 200)
      const statusBody = await statusRes.json()
      assert.equal(statusBody.locked, true)
      assert.equal(statusBody.remainingSeconds, 150)
      assert.equal(statusBody.formattedCountdown, '02:30')

      // Direct /auth/pin/verify call is also blocked during lockout and ignores client pinHash
      const verifyBlocked = await postJson(server, '/api/auth/pin/verify', {
        mobileNumber: '09171234567',
        deviceId: 'device-a',
        pin: '123456',
        pinHash: '$2a$10$forgedclienthashshouldneverbeaccepted',
      })
      assert.equal(verifyBlocked.status, 429)
      assert.equal(verifyBlocked.body.locked, true)

      // Auto-unlocks after full 180 seconds
      nowMs += 150_000
      const unlockedStatusRes = await fetch(
        `http://127.0.0.1:${server.address().port}/api/auth/pin/lockout?mobileNumber=09171234567&deviceId=device-a`,
      )
      const unlockedStatus = await unlockedStatusRes.json()
      assert.equal(unlockedStatus.locked, false)
      assert.equal(unlockedStatus.failedAttempts, 0)

      // Server-side verify without server-stored hash returns 404 (never trusts client pinHash)
      const noServerHash = await postJson(server, '/api/auth/pin/verify', {
        mobileNumber: '09171234567',
        deviceId: 'device-a',
        pin: '123456',
        pinHash: '$2a$10$forgedclienthashshouldneverbeaccepted',
      })
      assert.equal(noServerHash.status, 404)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})
