// Run by database/acceptance/verify.py with ephemeral credentials on stdin.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { createStoreReads } from '../src/routes/storeReads.js'
import { createCatalogWrites } from '../src/routes/catalogWrites.js'
import { createSupabaseTokenVerifier } from '../src/supabaseTokenVerifier.js'
import { requireSupabaseAuth } from '../src/requireSupabaseAuth.js'
import { createSupabaseAuthorizationQueries } from '../src/supabaseAuthorizationQueries.js'
import { createSupabaseAuthorizationRepository } from '../src/supabaseAuthorizationRepository.js'
import { requireStoreMembership, requireStorePermission } from '../src/storeAuthorization.js'

let input = ''
for await (const chunk of process.stdin) input += chunk
const { rest, secret, tokens, store, other } = JSON.parse(input)
assert.match(rest, /^http:\/\/127\.0\.0\.1:\d+$/)
const clientFactory = ({ accessToken }) => createClient(rest, 'isolated-fixture', {
  accessToken: async () => accessToken,
  // Route SDK requests to the isolated PostgREST listener without a Kong gateway.
  global: { fetch: (url, init) => {
    const target = new URL(url)
    assert.equal(target.origin, rest)
    assert.ok(target.pathname.startsWith('/rest/v1/'))
    target.pathname = target.pathname.slice('/rest/v1'.length)
    return fetch(target, init)
  } },
})
const authorizationService = createSupabaseAuthorizationRepository({
  queries: createSupabaseAuthorizationQueries({ clientFactory }),
})
const authStack = {
  requireSupabaseAuth: requireSupabaseAuth({ verifyAccessToken: createSupabaseTokenVerifier({
    issuer: 'http://localhost:9999', algorithms: ['HS256'], keyResolver: () => Buffer.from(secret),
  }) }),
  requireStoreMembership: storeIdSource => requireStoreMembership({ storeIdSource, authorizationService }),
  requireStorePermission: (storeIdSource, permission) => requireStorePermission({ storeIdSource, permission, authorizationService }),
}
const app = express()
app.use(express.json(), createStoreReads({ authStack, clientFactory }), createCatalogWrites({ authStack, clientFactory }))
const listener = app.listen(0, '127.0.0.1')
await once(listener, 'listening')
try {
  const path = 'http://127.0.0.1:' + listener.address().port + '/stores/'
  for (const [index, token] of tokens.slice(0, 2).entries()) {
    const headers = { Authorization: 'Bearer ' + token }
    for (const route of ['membership', 'products', 'sales', 'inventory', 'reports/sales']) {
      const res = await fetch(path + store + '/' + route, { headers })
      assert.equal(res.status, route === 'reports/sales' && index === 1 ? 403 : 200, route)
      if (route === 'inventory') {
        const { rows } = await res.json()
        assert.equal(rows.length, 1)
        assert.equal(rows[0].sku, 'fixture')
        assert.equal(Object.hasOwn(rows[0], 'product_costs'), index === 0)
      }
      if (route === 'products') assert.deepEqual((await res.json()).rows.map(p => p.name), ['Visible'])
    }
    assert.equal((await fetch(path + other + '/products', { headers })).status, 403)
    assert.equal((await fetch(path + store + '/products', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"name":"Changed"}',
    })).status, 403)
  }
  console.log('PASS database-backed Express reads, reports, store isolation and catalog denial')
} finally {
  await new Promise(resolve => listener.close(resolve))
}

