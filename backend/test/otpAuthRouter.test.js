import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import express from 'express'
import { createOtpAuthRouter } from '../src/routes/otpAuthRouter.js'
import {
  generateRecoveryCode,
  hashPasswordScrypt,
  hashRecoveryCode,
  isValidPassword,
  isValidUsername,
  normalizeUsername,
  verifyPasswordScrypt,
  verifyRecoveryCode,
} from '../src/utils/authCredentials.js'

async function postJson(server, path, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : {} }
}

function createFakeAuthDb() {
  const users = []
  const store = []
  const sync = []
  let nextUserId = 1
  let nextStoreId = 1
  let nextSyncId = 1

  return {
    users,
    store,
    sync,
    from(table) {
      const state = { op: 'select', filters: [], row: null, patch: null }
      const exec = async () => {
        const list = table === 'users' ? users : table === 'store' ? store : sync
        if (state.op === 'insert') {
          if (table === 'users') {
            const row = { user_id: nextUserId++, ...state.row }
            users.push(row)
            return { data: row, error: null }
          }
          if (table === 'store') {
            const row = { store_id: nextStoreId++, ...state.row }
            store.push(row)
            return { data: row, error: null }
          }
          const row = { sync_id: nextSyncId++, ...state.row }
          sync.push(row)
          return { data: row, error: null }
        }
        if (state.op === 'update') {
          const matches = list.filter((r) => state.filters.every((f) => String(r[f.col]) === String(f.val)))
          matches.forEach((r) => Object.assign(r, state.patch))
          return { data: matches[0] || null, error: null }
        }
        if (state.op === 'delete') {
          return { data: [], error: null }
        }
        const matches = list.filter((r) => state.filters.every((f) => String(r[f.col]) === String(f.val)))
        return { data: state.maybeSingle ? (matches[0] || null) : matches, error: null }
      }
      const b = {
        select() { return b },
        insert(row) { state.op = 'insert'; state.row = row; return b },
        update(patch) { state.op = 'update'; state.patch = patch; return b },
        delete() { state.op = 'delete'; return b },
        eq(col, val) { state.filters.push({ col, val }); return b },
        single() { state.single = true; return exec() },
        maybeSingle() { state.maybeSingle = true; return exec() },
        then(res, rej) { return exec().then(res, rej) },
        catch(fn) { return exec().catch(fn) },
      }
      return b
    },
  }
}

describe('username/password auth validation, hashing & lockout router', () => {
  test('validates usernames (3-12 alphanumeric) and combined letter+number passwords with scrypt hashing', () => {
    assert.equal(normalizeUsername('  NanayNena1 '), 'nanaynena1')
    assert.equal(isValidUsername('ab'), false)
    assert.equal(isValidUsername('morethan12chr'), false)
    assert.equal(isValidUsername('bad_user!'), false)
    assert.equal(isValidUsername('user01'), true)

    assert.equal(isValidPassword('abcdef'), false)
    assert.equal(isValidPassword('123456'), false)
    assert.equal(isValidPassword('ab12'), false)
    assert.equal(isValidPassword('pass12'), true)

    const hash = hashPasswordScrypt('SariPass12')
    assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
    assert.equal(verifyPasswordScrypt('SariPass12', hash), true)
    assert.equal(verifyPasswordScrypt('WrongPass12', hash), false)

    const code = generateRecoveryCode()
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    const codeHash = hashRecoveryCode(code)
    assert.equal(verifyRecoveryCode(code.toLowerCase(), codeHash), true)
    assert.equal(verifyRecoveryCode('ZZZZ-9999', codeHash), false)
  })

  test('supports signup with recovery code, case-insensitive login, and recovery-code password reset', async () => {
    let nowMs = 1_700_000_000_000
    const dbClient = createFakeAuthDb()
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter({
      backendMode: 'supabase',
      nodeEnv: 'development',
      otp: { tokenSecret: 'secret-for-test-signing-1234567890' },
      supabase: { issuer: 'https://grosari.local', audience: 'authenticated' },
    }, { clock: () => nowMs, supabaseClient: dbClient }))

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const badSignup = await postJson(server, '/api/auth/signup', {
        username: 'too_long_username_99',
        password: 'onlyletters',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Tindahan',
      })
      assert.equal(badSignup.status, 400)

      const signup = await postJson(server, '/api/auth/signup', {
        username: 'ElenaStore1',
        password: 'PassWord12',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Elena Sari Store',
        businessType: 'Sari-Sari Store',
        address: 'Quezon City',
        receiptMessage: 'Salamat po!',
      })
      assert.equal(signup.status, 201)
      assert.equal(signup.body.user.username, 'elenastore1')
      assert.equal(signup.body.user.mobile_number, null)
      assert.equal(signup.body.user.password_hash, undefined)
      assert.equal(signup.body.user.recovery_code_hash, undefined)
      assert.match(signup.body.recoveryCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
      assert.ok(signup.body.token)
      assert.equal(dbClient.users[0].mobile_number, null)
      assert.match(dbClient.users[0].password_hash, /^scrypt\$/)

      // Duplicate username (even with different casing) is rejected cleanly
      const dup = await postJson(server, '/api/auth/signup', {
        username: 'ELENASTORE1',
        password: 'PassWord12',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Duplicate',
      })
      assert.equal(dup.status, 409)

      // Login works case-insensitively
      const loginOk = await postJson(server, '/api/auth/login', {
        username: '  ELENASTORE1 ',
        password: 'PassWord12',
      })
      assert.equal(loginOk.status, 200)
      assert.equal(loginOk.body.verified, true)
      assert.equal(loginOk.body.user.username, 'elenastore1')
      assert.equal(loginOk.body.store.store_name, 'Elena Sari Store')

      // Invalid recovery code fails
      const badReset = await postJson(server, '/api/auth/reset-password', {
        username: 'elenastore1',
        recoveryCode: 'AAAA-BBBB',
        newPassword: 'NewPassword9',
      })
      assert.equal(badReset.status, 401)

      // Valid recovery code resets password and rotates replacement code
      const resetOk = await postJson(server, '/api/auth/reset-password', {
        username: 'ElenaStore1',
        recoveryCode: signup.body.recoveryCode,
        newPassword: 'NewPassword9',
      })
      assert.equal(resetOk.status, 200)
      assert.equal(resetOk.body.reset, true)
      assert.match(resetOk.body.recoveryCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
      assert.notEqual(resetOk.body.recoveryCode, signup.body.recoveryCode)

      // Old password no longer works; new password succeeds
      const oldPwLogin = await postJson(server, '/api/auth/login', {
        username: 'elenastore1',
        password: 'PassWord12',
      })
      assert.equal(oldPwLogin.status, 401)

      const newPwLogin = await postJson(server, '/api/auth/login', {
        username: 'elenastore1',
        password: 'NewPassword9',
      })
      assert.equal(newPwLogin.status, 200)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('enforces 5-attempt 180-second lockout per username and auto-unlocks cleanly', async () => {
    let nowMs = 1_700_100_000_000
    const app = express()
    app.use(express.json())
    app.use(
      '/api',
      createOtpAuthRouter(
        { backendMode: 'local', nodeEnv: 'development', otp: { tokenSecret: 'p'.repeat(32) } },
        { clock: () => nowMs },
      ),
    )

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      for (let i = 1; i <= 4; i += 1) {
        nowMs += 1000
        const res = await postJson(server, '/api/auth/attempt', {
          username: 'ElenaStore1',
          deviceId: 'device-a',
          success: false,
        })
        assert.equal(res.status, 401)
        assert.equal(res.body.locked, false)
        assert.equal(res.body.remainingAttempts, 5 - i)
      }

      nowMs += 1000
      const locked = await postJson(server, '/api/auth/attempt', {
        username: 'elenastore1',
        deviceId: 'device-a',
        success: false,
      })
      assert.equal(locked.status, 429)
      assert.equal(locked.body.locked, true)
      assert.equal(locked.body.remainingSeconds, 180)
      assert.equal(locked.body.formattedCountdown, '03:00')

      nowMs += 30_000
      const statusRes = await fetch(
        `http://127.0.0.1:${server.address().port}/api/auth/lockout?username=elenastore1&deviceId=device-a`,
      )
      assert.equal(statusRes.status, 200)
      const statusBody = await statusRes.json()
      assert.equal(statusBody.locked, true)
      assert.equal(statusBody.remainingSeconds, 150)
      assert.equal(statusBody.formattedCountdown, '02:30')

      const blockedLogin = await postJson(server, '/api/auth/login', {
        username: 'elenastore1',
        deviceId: 'device-a',
        password: 'PassWord12',
      })
      assert.equal(blockedLogin.status, 429)
      assert.equal(blockedLogin.body.locked, true)

      nowMs += 150_000
      const unlockedStatusRes = await fetch(
        `http://127.0.0.1:${server.address().port}/api/auth/lockout?username=elenastore1&deviceId=device-a`,
      )
      const unlockedStatus = await unlockedStatusRes.json()
      assert.equal(unlockedStatus.locked, false)
      assert.equal(unlockedStatus.failedAttempts, 0)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})
