import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMysqlSaleRepository } from '../src/mysqlSaleRepository.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const request = { session: 'verified-test-session', storeId: id(1), deviceId: id(2), operationId: id(3),
  items: [{ productId: id(4), quantity: 2, expectedVersion: 3, priceCentavos: 1250 }], tenderedCentavos: 3000 }
function fixture({ role = 'cashier', product = { stock_units: '10', version: '3', price_centavos: '1250', active: 1 },
  replay, hashMismatch, failure, commitFailure, rollbackFailure, userId = id(5) } = {}) {
  const state = { calls: [], commits: 0, rollbacks: 0, released: 0, hash: '' }
  const connection = {
    query: async sql => { state.calls.push({ sql }) },
    beginTransaction: async () => { state.began = true },
    execute: async (sql, params) => {
      state.calls.push({ sql, params })
      if (failure && sql.includes(failure.at)) throw Object.assign(new Error('PRIVATE SQL DETAIL'), { code: failure.code })
      if (sql.includes('SELECT m.role')) return [role ? [{ role }] : []]
      if (sql.includes('INSERT INTO local_operations')) state.hash = params[4]
      if (sql.includes('SELECT payload_hash')) return [[{ payload_hash: hashMismatch ? 'different' : state.hash, result: replay || null }]]
      if (sql.includes('SELECT stock_units')) return [product ? [product] : []]
      return [{ affectedRows: 1 }]
    },
    commit: async () => { state.commits++; if (commitFailure) throw new Error('PRIVATE COMMIT FAILURE') },
    rollback: async () => { state.rollbacks++; if (rollbackFailure) throw new Error('PRIVATE ROLLBACK FAILURE') },
    release: () => { state.released++ }, destroy: () => { state.destroyed = true },
  }
  const repo = createMysqlSaleRepository({ pool: { getConnection: async () => connection }, verifyIdentity: async () => ({ userId }) })
  return { repo, state }
}
test('cash checkout persists sale, inventory and pending outbox in one commit', async () => {
  const { repo, state } = fixture()
  const result = await repo.completeCashSale(request)
  assert.deepEqual(result, { status: 'local_pending', operationId: id(3), localSaleId: id(3), totalCentavos: 2500, changeCentavos: 500 })
  assert.equal(state.commits, 1); assert.equal(state.rollbacks, 0); assert.equal(state.released, 1)
  const auth = state.calls.find(call => call.sql.includes('SELECT m.role'))
  assert.deepEqual(auth.params, [id(1), id(5), id(2)]); assert.match(auth.sql, /FOR SHARE/)
  const stock = state.calls.find(call => call.sql.includes('UPDATE products'))
  assert.deepEqual(stock.params, [2, id(1), id(4), 3, 2]); assert.match(stock.sql, /version=version\+1/)
  const outbox = state.calls.find(call => call.sql.includes('INSERT INTO local_outbox'))
  assert.equal(JSON.parse(outbox.params[2]).operationId, id(3))
  assert.ok(state.calls.findIndex(call => call.sql.includes('SELECT payload_hash')) < state.calls.findIndex(call => call.sql.includes('UPDATE products')))
})
test('replays reauthorize and return durable result without stock or sale writes', async () => {
  const replay = { status: 'local_pending', operationId: id(3) }
  const { repo, state } = fixture({ replay: JSON.stringify(replay) })
  assert.deepEqual(await repo.completeCashSale(request), replay)
  assert.ok(state.calls.some(call => call.sql.includes('SELECT m.role')))
  assert.equal(state.calls.some(call => call.sql.includes('UPDATE products')), false)
  assert.equal(state.commits, 0); assert.equal(state.rollbacks, 1)
})
for (const [name, options, code] of [
  ['revoked/cross-store device', { role: null }, 'ACCESS_DENIED'],
  ['unknown role', { role: 'admin' }, 'ACCESS_DENIED'],
  ['changed payload', { hashMismatch: true }, 'IDEMPOTENCY_CONFLICT'],
  ['missing product', { product: null }, 'PRODUCT_UNAVAILABLE'],
  ['stale stock version', { product: { active: 1, version: 4 } }, 'STOCK_VERSION_CONFLICT'],
  ['changed price', { product: { active: 1, version: 3, price_centavos: 1300 } }, 'PRICE_CONFLICT'],
  ['insufficient stock', { product: { active: 1, version: 3, price_centavos: 1250, stock_units: 1 } }, 'STOCK_CONFLICT'],
  ['deadlock', { failure: { at: 'UPDATE products', code: 'ER_LOCK_DEADLOCK' } }, 'RETRY_SAME_OPERATION'],
  ['outbox failure', { failure: { at: 'INSERT INTO local_outbox', code: 'OTHER' } }, 'LOCAL_DATABASE_UNAVAILABLE'],
  ['lost commit response', { commitFailure: true }, 'UNKNOWN_OUTCOME'],
]) {
  test(`${name}: rollback, sanitized error, no successful acknowledgement`, async () => {
    const { repo, state } = fixture(options)
    await assert.rejects(repo.completeCashSale(request), error => error.code === code && error.message === code)
    assert.equal(state.rollbacks, 1); assert.equal(state.released, options.commitFailure ? 0 : 1)
    if (options.commitFailure) assert.equal(state.destroyed, true)
  })
}
test('broken rollback destroys the connection', async () => {
  const { repo, state } = fixture({ role: null, rollbackFailure: true })
  await assert.rejects(repo.completeCashSale(request), { code: 'ACCESS_DENIED' })
  assert.equal(state.destroyed, true); assert.equal(state.released, 0)
})
test('invalid identity, money, duplicates and quantities fail before transaction', async () => {
  const unauth = fixture({ userId: 'unverified' })
  await assert.rejects(unauth.repo.completeCashSale(request), { code: 'AUTH_REQUIRED' })
  for (const change of [{ tenderedCentavos: 2499 }, { storeId: 'malicious' }, { items: [request.items[0], request.items[0]] },
    { items: [{ ...request.items[0], quantity: 0.5 }] }, { items: [{ ...request.items[0], quantity: -1 }] }]) {
    const { repo, state } = fixture()
    await assert.rejects(repo.completeCashSale({ ...request, ...change }))
    assert.equal(state.began, undefined)
  }
})
test('multi-product locking uses deterministic order to reduce deadlocks', async () => {
  const { repo, state } = fixture()
  await repo.completeCashSale({ ...request, tenderedCentavos: 6000,
    items: [{ ...request.items[0], productId: id(9) }, request.items[0]] })
  assert.deepEqual(state.calls.filter(call => call.sql.includes('SELECT stock_units')).map(call => call.params[1]), [id(4), id(9)])
})

test('identity verifier errors are sanitized before any database access', async () => {
  const repo = createMysqlSaleRepository({ pool: { getConnection: () => { throw new Error('Must not acquire') } },
    verifyIdentity: async () => { throw new Error('PRIVATE TOKEN') } })
  await assert.rejects(repo.completeCashSale(request), error => error.code === 'AUTH_REQUIRED' && error.message === 'AUTH_REQUIRED')
})

test('concurrent duplicate operations settle completely with allSettled without premature connection release', async () => {
  let storedResult = null
  let storedHash = null
  const connections = []
  const pool = {
    getConnection: async () => {
      const connState = { tx: 'none', released: false, destroyed: false }
      const conn = {
        query: async () => {},
        beginTransaction: async () => { connState.tx = 'active' },
        execute: async (sql, params) => {
          if (sql.includes('SELECT m.role')) return [[{ role: 'cashier' }]]
          if (sql.includes('INSERT INTO local_operations')) {
            storedHash = params[4]
            return [{ affectedRows: 1 }]
          }
          if (sql.includes('SELECT payload_hash')) {
            return [[{ payload_hash: storedHash, result: storedResult }]]
          }
          if (sql.includes('SELECT stock_units')) {
            return [[{ stock_units: '10', version: '3', price_centavos: '1250', active: 1 }]]
          }
          if (sql.includes('UPDATE local_operations SET result')) {
            storedResult = params[0]
            return [{ affectedRows: 1 }]
          }
          return [{ affectedRows: 1 }]
        },
        commit: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'committed'
        },
        rollback: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'rolled_back'
        },
        release: () => {
          assert.notEqual(connState.tx, 'active', 'Connection must not be released while transaction is active')
          connState.released = true
        },
        destroy: () => { connState.destroyed = true },
      }
      connections.push(connState)
      return conn
    },
  }
  const repo = createMysqlSaleRepository({ pool, verifyIdentity: async () => ({ userId: id(5) }) })
  const duplicate = { ...request, operationId: id(42) }
  const results = await Promise.allSettled([
    repo.completeCashSale(duplicate),
    repo.completeCashSale(duplicate),
  ])
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].status, 'fulfilled')
  assert.deepEqual(results[0].value, results[1].value)
  assert.equal(connections.length, 2)
  for (const conn of connections) {
    assert.equal(conn.released, true)
    assert.notEqual(conn.tx, 'active')
  }
})

test('concurrent operations wait for all to settle when one fails, preserving active transaction invariants', async () => {
  let firstOpStarted, unblockFirst
  const firstGate = new Promise(resolve => { unblockFirst = resolve })
  const firstEntered = new Promise(resolve => { firstOpStarted = resolve })
  let callCount = 0
  const connections = []
  const hashes = new Map()

  const pool = {
    getConnection: async () => {
      const idx = ++callCount
      const connState = { id: idx, tx: 'none', released: false, destroyed: false }
      const conn = {
        query: async () => {},
        beginTransaction: async () => { connState.tx = 'active' },
        execute: async (sql, params) => {
          if (sql.includes('SELECT m.role')) return [[{ role: 'cashier' }]]
          if (sql.includes('INSERT INTO local_operations')) {
            hashes.set(params[1], params[4])
            if (idx === 1) {
              firstOpStarted()
              await firstGate
            }
            return [{ affectedRows: 1 }]
          }
          if (sql.includes('SELECT payload_hash')) return [[{ payload_hash: hashes.get(params[1]), result: null }]]
          if (sql.includes('SELECT stock_units')) {
            if (idx === 2) {
              return [[{ stock_units: '10', version: '4', price_centavos: '1250', active: 1 }]]
            }
            return [[{ stock_units: '10', version: '3', price_centavos: '1250', active: 1 }]]
          }
          return [{ affectedRows: 1 }]
        },
        commit: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'committed'
        },
        rollback: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'rolled_back'
        },
        release: () => {
          assert.notEqual(connState.tx, 'active', 'Connection must not be released while transaction is active')
          connState.released = true
        },
        destroy: () => { connState.destroyed = true },
      }
      connections.push(connState)
      return conn
    },
  }

  const repo = createMysqlSaleRepository({ pool, verifyIdentity: async () => ({ userId: id(5) }) })
  const op1 = repo.completeCashSale({ ...request, operationId: id(43) })
  await firstEntered
  const op2 = repo.completeCashSale({ ...request, operationId: id(44) })

  unblockFirst()
  const results = await Promise.allSettled([op1, op2])

  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].status, 'rejected')
  assert.equal(results[1].reason.code, 'STOCK_VERSION_CONFLICT')

  assert.equal(connections.length, 2)
  for (const conn of connections) {
    assert.equal(conn.released, true)
    assert.notEqual(conn.tx, 'active')
  }
})

test('concurrent failure on outbox rollback settles without leaving orphan active transactions', async () => {
  let callCount = 0
  const connections = []
  const hashes = new Map()
  const pool = {
    getConnection: async () => {
      const idx = ++callCount
      const connState = { id: idx, tx: 'none', released: false, destroyed: false }
      const conn = {
        query: async () => {},
        beginTransaction: async () => { connState.tx = 'active' },
        execute: async (sql, params) => {
          if (sql.includes('SELECT m.role')) return [[{ role: 'cashier' }]]
          if (sql.includes('INSERT INTO local_operations')) {
            hashes.set(params[1], params[4])
            return [{ affectedRows: 1 }]
          }
          if (sql.includes('SELECT payload_hash')) return [[{ payload_hash: hashes.get(params[1]), result: null }]]
          if (sql.includes('SELECT stock_units')) return [[{ stock_units: '10', version: '3', price_centavos: '1250', active: 1 }]]
          if (sql.includes('INSERT INTO local_outbox') && idx === 2) {
            throw new Error('Injected outbox failure')
          }
          return [{ affectedRows: 1 }]
        },
        commit: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'committed'
        },
        rollback: async () => {
          assert.equal(connState.tx, 'active')
          assert.equal(connState.released, false)
          connState.tx = 'rolled_back'
        },
        release: () => {
          assert.notEqual(connState.tx, 'active', 'Connection must not be released while transaction is active')
          connState.released = true
        },
        destroy: () => { connState.destroyed = true },
      }
      connections.push(connState)
      return conn
    },
  }

  const repo = createMysqlSaleRepository({ pool, verifyIdentity: async () => ({ userId: id(5) }) })
  const results = await Promise.allSettled([
    repo.completeCashSale({ ...request, operationId: id(51) }),
    repo.completeCashSale({ ...request, operationId: id(52) }),
  ])

  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].status, 'rejected')
  assert.equal(results[1].reason.code, 'LOCAL_DATABASE_UNAVAILABLE')

  assert.equal(connections.length, 2)
  for (const conn of connections) {
    assert.equal(conn.released, true)
    assert.notEqual(conn.tx, 'active')
  }
})
