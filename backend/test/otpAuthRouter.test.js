import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import express from 'express'
import { createOtpAuthRouter } from '../src/routes/otpAuthRouter.js'
import {
  SECURITY_QUESTIONS,
  hashPasswordScrypt,
  hashSecurityAnswer,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  verifyPasswordScrypt,
  verifySecurityAnswer,
} from '../src/utils/authCredentials.js'

async function postJson(server, path, body, { method = 'POST', headers = {} } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : {} }
}

function createFakeAuthDb({ failStoreInsert = false } = {}) {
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
            if (failStoreInsert) {
              return { data: null, error: { code: 'STORE_FAIL', message: 'Store insert failed.' } }
            }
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
          for (let i = list.length - 1; i >= 0; i -= 1) {
            if (state.filters.every((f) => String(list[i][f.col]) === String(f.val))) {
              list.splice(i, 1)
            }
          }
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

describe('username, password & security question auth routes', () => {
  test('validates usernames, passwords, security questions and salted scrypt answer hashes', () => {
    assert.equal(normalizeUsername('  NanayNena1 '), 'nanaynena1')
    assert.equal(isValidUsername('ab'), false)
    assert.equal(isValidUsername('morethan12chr'), false)
    assert.equal(isValidUsername('bad_user!'), false)
    assert.equal(isValidUsername('user01'), true)

    assert.equal(SECURITY_QUESTIONS.length >= 4, true)
    assert.equal(normalizeSecurityQuestion('  What   city?  '), 'What city?')
    assert.equal(isValidSecurityQuestion('abc'), false)
    assert.equal(isValidSecurityQuestion('What city were you born in?'), true)
    assert.equal(normalizeSecurityAnswer('  Bantay   Jr. '), 'bantay jr.')
    assert.equal(isValidSecurityAnswer('x'), false)
    assert.equal(isValidSecurityAnswer('ab'), true)

    assert.equal(isValidPassword('abcdef'), false)
    assert.equal(isValidPassword('123456'), false)
    assert.equal(isValidPassword('ab12'), false)
    assert.equal(isValidPassword('pass12'), true)

    const hash = hashPasswordScrypt('SariPass12')
    assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
    assert.equal(verifyPasswordScrypt('SariPass12', hash), true)
    assert.equal(verifyPasswordScrypt('WrongPass12', hash), false)

    const ansHash = hashSecurityAnswer('  Bantay   Jr. ')
    assert.match(ansHash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
    assert.equal(verifySecurityAnswer('bantay jr.', ansHash), true)
    assert.equal(verifySecurityAnswer('  BANTAY jr. ', ansHash), true)
    assert.equal(verifySecurityAnswer('mingming', ansHash), false)
  })

  test('supports signup without email, username uniqueness 409, 3-step security question reset, 5-attempt lockout, and authenticated question update', async () => {
    let nowMs = 1_700_000_000_000
    const dbClient = createFakeAuthDb()
    const mirrored = []
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter({
      backendMode: 'supabase',
      nodeEnv: 'development',
      otp: { tokenSecret: 'secret-for-test-signing-1234567890' },
      supabase: { issuer: 'https://grosari.local', audience: 'authenticated' },
    }, {
      clock: () => nowMs,
      supabaseClient: dbClient,
      dualDbSync: {
        async mirrorStoreActivity(event) { mirrored.push(event) },
      },
    }))

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const badSignup = await postJson(server, '/api/auth/signup', {
        username: 'too_long_username_99',
        password: 'onlyletters',
        securityQuestion: 'Hi',
        securityAnswer: 'a',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Tindahan',
      })
      assert.equal(badSignup.status, 400)

      const signup = await postJson(server, '/api/auth/signup', {
        username: 'ElenaStore1',
        password: 'PassWord12',
        securityQuestion: 'What was the name of your first pet?',
        securityAnswer: '  Bantay  ',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Elena Sari Store',
        businessType: 'Sari-Sari Store',
        address: 'Quezon City',
        receiptMessage: 'Salamat po!',
      })
      assert.equal(signup.status, 201)
      assert.equal(signup.body.user.username, 'elenastore1')
      assert.equal(signup.body.user.email, undefined)
      assert.equal(signup.body.user.mobile_number, null)
      assert.equal(signup.body.user.password_hash, undefined)
      assert.equal(signup.body.user.security_answer_hash, undefined)
      assert.equal(signup.body.user.security_question, 'What was the name of your first pet?')
      assert.ok(signup.body.token)
      assert.equal(dbClient.users[0].mobile_number, null)
      assert.match(dbClient.users[0].password_hash, /^scrypt\$/)
      assert.match(dbClient.users[0].security_answer_hash, /^scrypt\$/)
      assert.equal(mirrored.length >= 1, true)

      const dupUser = await postJson(server, '/api/auth/signup', {
        username: 'ELENASTORE1',
        password: 'PassWord12',
        securityQuestion: 'What city were you born in?',
        securityAnswer: 'Manila',
        firstName: 'Elena',
        lastName: 'Santos',
        storeName: 'Duplicate',
      })
      assert.equal(dupUser.status, 409)
      assert.equal(dupUser.body.error, 'USERNAME_TAKEN')

      // Case-insensitive username login
      const loginOk = await postJson(server, '/api/auth/login', {
        username: '  ELENASTORE1 ',
        password: 'PassWord12',
      })
      assert.equal(loginOk.status, 200)
      assert.equal(loginOk.body.verified, true)
      assert.equal(loginOk.body.user.security_question, 'What was the name of your first pet?')

      // Authenticated PATCH /api/auth/security updates question & answer after verifying currentPassword
      const badSecPatch = await postJson(server, '/api/auth/security', {
        currentPassword: 'WrongPassword1',
        securityQuestion: 'What city were you born in?',
        securityAnswer: 'Cebu',
      }, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${loginOk.body.token}` },
      })
      assert.equal(badSecPatch.status, 401)

      const okSecPatch = await postJson(server, '/api/auth/security', {
        currentPassword: 'PassWord12',
        securityQuestion: 'What city were you born in?',
        securityAnswer: '  Quezon   City  ',
      }, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${loginOk.body.token}` },
      })
      assert.equal(okSecPatch.status, 200)
      assert.equal(okSecPatch.body.securityQuestion, 'What city were you born in?')

      // Step 1: Fetch security question by username
      const unknownUser = await postJson(server, '/api/auth/forgot-password/question', {
        username: 'nobody99',
      })
      assert.equal(unknownUser.status, 404)

      const qRes = await postJson(server, '/api/auth/forgot-password/question', {
        username: '  ELENASTORE1 ',
      })
      assert.equal(qRes.status, 200)
      assert.equal(qRes.body.username, 'elenastore1')
      assert.equal(qRes.body.securityQuestion, 'What city were you born in?')

      // Step 2: 5 wrong security answers trigger 3-minute lockout
      for (let i = 1; i <= 4; i += 1) {
        nowMs += 1000
        const wrongAns = await postJson(server, '/api/auth/forgot-password/verify-answer', {
          username: 'elenastore1',
          securityAnswer: 'Davao',
        })
        assert.equal(wrongAns.status, 401)
        assert.equal(wrongAns.body.remainingAttempts, 5 - i)
      }
      nowMs += 1000
      const lockedAns = await postJson(server, '/api/auth/forgot-password/verify-answer', {
        username: 'elenastore1',
        securityAnswer: 'Davao',
      })
      assert.equal(lockedAns.status, 429)
      assert.equal(lockedAns.body.locked, true)
      assert.equal(lockedAns.body.formattedCountdown, '03:00')

      nowMs += 180_000
      const verified = await postJson(server, '/api/auth/forgot-password/verify-answer', {
        username: 'elenastore1',
        securityAnswer: 'QUEZON city',
      })
      assert.equal(verified.status, 200)
      assert.equal(verified.body.verified, true)
      assert.ok(verified.body.resetToken)

      // Step 3: Reset password with verified token
      const resetOk = await postJson(server, '/api/auth/forgot-password/reset', {
        username: 'elenastore1',
        resetToken: verified.body.resetToken,
        newPassword: 'NewPassword9',
      })
      assert.equal(resetOk.status, 200)
      assert.equal(resetOk.body.ok, true)

      // Old password fails, new password works, and resetToken cannot be reused
      assert.equal((await postJson(server, '/api/auth/login', {
        username: 'elenastore1',
        password: 'PassWord12',
      })).status, 401)

      assert.equal((await postJson(server, '/api/auth/login', {
        username: 'elenastore1',
        password: 'NewPassword9',
      })).status, 200)

      assert.equal((await postJson(server, '/api/auth/forgot-password/reset', {
        username: 'elenastore1',
        resetToken: verified.body.resetToken,
        newPassword: 'AnotherPass8',
      })).status, 401)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('rolls back half-created owner user when store creation fails during signup', async () => {
    const dbClient = createFakeAuthDb({ failStoreInsert: true })
    const app = express()
    app.use(express.json())
    app.use('/api', createOtpAuthRouter({
      backendMode: 'supabase',
      nodeEnv: 'production',
      otp: { tokenSecret: 'p'.repeat(32) },
    }, { supabaseClient: dbClient }))

    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const res = await postJson(server, '/api/auth/signup', {
        username: 'ownerfail1',
        password: 'PassWord12',
        securityQuestion: 'What was the name of your first pet?',
        securityAnswer: 'Bantay',
        firstName: 'Ana',
        lastName: 'Reyes',
        storeName: 'Broken Store',
      })
      assert.equal(res.status, 500)
      assert.equal(res.body.error, 'STORE_CREATE_FAILED')
      assert.equal(res.body.message, 'Store insert failed.')
      assert.equal(dbClient.users.length, 0)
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
