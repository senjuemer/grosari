import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMysqlProductRepository } from '../src/mysqlProductRepository.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const request = { session: 'test-session', storeId: id(1), deviceId: id(2) }
function fixture({ role = 'cashier', userId = id(3), failure, rollbackFailure, rows = [{ id: id(4), name: 'Fixture', price_centavos: '1250', stock_units: '9', version: '2' }] } = {}) {
  const calls = []
  const state = { calls }
  const repo = createMysqlProductRepository({ verifyIdentity: async () => ({ userId }), pool: { getConnection: async () => ({
    query: async sql => calls.push({ sql }), beginTransaction: async () => { state.began = true },
    execute: async (sql, params) => {
      calls.push({ sql, params })
      if (sql.includes('SELECT m.role')) return [role ? [{ role }] : []]
      if (failure) throw new Error('PRIVATE SQL/PASSWORD DETAIL')
      return [rows]
    },
    rollback: async () => { if (rollbackFailure) throw new Error('PRIVATE'); state.rolledBack = true },
    release: () => { state.released = true }, destroy: () => { state.destroyed = true },
  }) } })
  return { repo, state }
}
for (const role of ['owner', 'cashier']) test(`${role} reads active products with verified user/store/device scope`, async () => {
  const { repo, state } = fixture({ role })
  assert.deepEqual(await repo.listProducts(request), [{ id: id(4), name: 'Fixture', priceCentavos: 1250, stockUnits: 9, version: 2 }])
  assert.deepEqual(state.calls.find(c => c.sql.includes('SELECT m.role')).params, [id(1), id(3), id(2)])
  const query = state.calls.find(c => c.sql.includes('FROM products'))
  assert.deepEqual(query.params, [id(1), null, null, 50]); assert.match(query.sql, /active=TRUE/)
  assert.equal(state.rolledBack, true); assert.equal(state.released, true)
  assert.equal(Object.hasOwn(repo, 'createProduct'), false)
  assert.ok(state.calls.every(c => !/^\s*(INSERT|UPDATE|DELETE|CREATE)/.test(c.sql)))
})
test('product pagination is bounded and uses tenant-scoped UUID cursor', async () => {
  const { repo, state } = fixture()
  await repo.listProducts({ ...request, afterId: id(4), limit: 10 })
  assert.deepEqual(state.calls.at(-1).params, [id(1), id(4), id(4), 10])
  for (const change of [{ limit: 101 }, { limit: -1 }, { limit: 0 }, { afterId: "' OR 1=1" }, { storeId: 'untrusted' }]) {
    const fresh = fixture(); await assert.rejects(fresh.repo.listProducts({ ...request, ...change }), { code: 'INVALID_PAYLOAD' }); assert.equal(fresh.state.began, undefined)
  }
})

test('q search parameter uses LIKE prefix and escapes SQL special characters', async () => {
  // Plain prefix search — query should include LIKE filter params
  const { repo: r1, state: s1 } = fixture()
  await r1.listProducts({ ...request, q: 'Corned' })
  const searchQuery = s1.calls.find(c => c.sql.includes('name LIKE'))
  assert.ok(searchQuery, 'Should use LIKE branch when q is supplied')
  assert.deepEqual(searchQuery.params, [id(1), null, null, 'Corned%', 'Corned%', 'Corned%', 50])

  // SQL injection via LIKE metacharacters: % _ \ must be escaped
  const { repo: r2, state: s2 } = fixture()
  await r2.listProducts({ ...request, q: '50%_off\\sale' })
  const escapedQuery = s2.calls.find(c => c.sql.includes('name LIKE'))
  assert.deepEqual(escapedQuery.params, [id(1), null, null, '50\\%\\_off\\\\sale%', '50\\%\\_off\\\\sale%', '50\\%\\_off\\\\sale%', 50])

  // Null q — should use the unfiltered branch (no LIKE in SQL)
  const { repo: r3, state: s3 } = fixture()
  await r3.listProducts({ ...request, q: null })
  const noFilter = s3.calls.find(c => c.sql.includes('FROM products'))
  assert.ok(!noFilter.sql.includes('name LIKE'), 'Should NOT use LIKE branch when q is null')
  assert.deepEqual(noFilter.params, [id(1), null, null, 50])
})

test('q search parameter rejects oversized or blank strings', async () => {
  // Over 128 characters — invalid payload
  const { repo: rLong } = fixture()
  await assert.rejects(
    rLong.listProducts({ ...request, q: 'a'.repeat(129) }),
    { code: 'INVALID_PAYLOAD' }
  )
  // Whitespace-only string is > 0 characters but collapses to nothing — also invalid
  const { repo: rBlank } = fixture()
  await assert.rejects(
    rBlank.listProducts({ ...request, q: '   ' }),
    { code: 'INVALID_PAYLOAD' }
  )
})
test('missing or unauthorized store/device membership never queries products', async () => {
  for (const role of [null, 'admin', 'revoked']) {
    const { repo, state } = fixture({ role })
    await assert.rejects(repo.listProducts(request), { code: 'ACCESS_DENIED' })
    assert.equal(state.calls.some(c => c.sql.includes('FROM products')), false)
  }
})
test('unverified identities fail before database acquisition', async () => {
  const { repo, state } = fixture({ userId: 'bad' })
  await assert.rejects(repo.listProducts(request), { code: 'AUTH_REQUIRED' }); assert.equal(state.began, undefined)
})
test('product failures are sanitized; broken rollback discards connection', async () => {
  const { repo, state } = fixture({ failure: true, rollbackFailure: true })
  await assert.rejects(repo.listProducts(request), error => error.message === 'LOCAL_DATABASE_UNAVAILABLE')
  assert.equal(state.destroyed, true); assert.equal(state.released, undefined)
})
test('unsafe database integers cannot be emitted as rounded quantities', async () => {
  const { repo } = fixture({ rows: [{ id: id(4), price_centavos: '9007199254740993', stock_units: 1, version: 0 }] })
  await assert.rejects(repo.listProducts(request), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
})

test('cashier query omits purchase costs and restricted supplier metadata', async () => {
  const extendedRow = {
    id: id(4),
    name: 'Corned Beef',
    price_centavos: '4500',
    stock_units: '50',
    version: '1',
    cost_centavos: '3200',
    barcode: '4800016644',
    sku: 'CB-150G',
    category: 'Canned Goods',
    unit_code: 'pcs',
    allow_fraction: 0,
    reorder_level: '15',
    supplier_name: 'Purefoods Corp',
    expiry_date: '2027-12-31',
  }
  const { repo } = fixture({ role: 'cashier', rows: [extendedRow] })
  const result = await repo.listProducts(request)
  assert.equal(result.length, 1)
  assert.equal(result[0].name, 'Corned Beef')
  assert.equal(result[0].priceCentavos, 4500)
  assert.equal(result[0].barcode, '4800016644')
  assert.equal(result[0].category, 'Canned Goods')
  assert.equal(result[0].unitCode, 'pcs')
  assert.equal(result[0].allowFraction, false)
  assert.equal(result[0].expiryDate, '2027-12-31')
  // Restricted financial and supplier data MUST be hidden from Cashier
  assert.equal('costCentavos' in result[0], false)
  assert.equal('reorderLevel' in result[0], false)
  assert.equal('supplierName' in result[0], false)
})

test('owner query includes purchase costs and inventory metadata', async () => {
  const extendedRow = {
    id: id(4),
    name: 'Corned Beef',
    price_centavos: '4500',
    stock_units: '50',
    version: '1',
    cost_centavos: '3200',
    barcode: '4800016644',
    sku: 'CB-150G',
    category: 'Canned Goods',
    unit_code: 'pcs',
    allow_fraction: 0,
    reorder_level: '15',
    supplier_name: 'Purefoods Corp',
    expiry_date: '2027-12-31',
  }
  const { repo } = fixture({ role: 'owner', rows: [extendedRow] })
  const result = await repo.listProducts(request)
  assert.equal(result.length, 1)
  assert.equal(result[0].name, 'Corned Beef')
  assert.equal(result[0].priceCentavos, 4500)
  assert.equal(result[0].costCentavos, 3200)
  assert.equal(result[0].reorderLevel, 15)
  assert.equal(result[0].supplierName, 'Purefoods Corp')
})
