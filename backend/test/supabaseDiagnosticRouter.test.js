import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import express from 'express'
import { createSupabaseDiagnosticRouter } from '../src/routes/supabaseDiagnosticRouter.js'

async function requestJson(server, path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  const text = await response.text()
  let body = text
  try { body = text ? JSON.parse(text) : '' } catch { /* non-JSON framework response */ }
  return { status: response.status, body }
}

describe('detached Supabase authentication diagnostic route', () => {
  test('returns only sanitized authentication metadata for a valid token', async () => {
    const app = express()
    app.use('/api', createSupabaseDiagnosticRouter({
      requireSupabaseAuth: async (request, _response, next) => {
        request.supabaseAuth = { userId: '11111111-1111-4111-8111-111111111111', role: 'authenticated' }
        next()
      },
    }))
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const result = await requestJson(server, '/api/auth/diagnostic', { headers: { Authorization: 'Bearer test-only-token' } })
      assert.equal(result.status, 200)
      assert.deepEqual(result.body, {
        authenticated: true,
        role: 'authenticated',
        capability: 'authentication_only',
        businessDataAccess: false,
      })
      assert.equal(JSON.stringify(result.body).includes('test-only-token'), false)
      assert.equal(JSON.stringify(result.body).includes('11111111'), false)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  test('delegates missing/invalid token responses and exposes no business route', async () => {
    const app = express()
    app.use('/api', createSupabaseDiagnosticRouter({
      requireSupabaseAuth: (_request, response) => response.status(401).json({ message: 'A valid Supabase access token is required.' }),
    }))
    const server = http.createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      assert.equal((await requestJson(server, '/api/auth/diagnostic')).status, 401)
      assert.equal((await requestJson(server, '/api/inventory')).status, 404)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})
