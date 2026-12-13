// Prepared live test. Never discovered by npm test; never run without approval.
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createLocalMysql } from '../src/localMysql.js'
import { createMysqlSaleRepository } from '../src/mysqlSaleRepository.js'

if (process.argv.length !== 3 || process.argv[2] !== 'APPROVED-DISPOSABLE-M4-CASH-TEST') {
  console.error('STOP: explicit disposable M4 cash-test approval required; no connection attempted.')
  process.exit(1)
}
const id = n => `d15005ab-0000-4000-8000-${String(n).padStart(12, '0')}`
const config = { host: '127.0.0.1', port: 53306, database: 'grosari_offline', user: 'grosari_app',
  passwordFile: fileURLToPath(new URL('../../.local-secrets/mysql_app_password.txt', import.meta.url)) }
// Fixture-only identity seam; NOT production authentication or login acceptance.
const verifyIdentity = async session => ({ userId: { owner: id(11), cashier: id(12), other: id(13) }[session] })
let resource, pool
let stage = 'preflight'
try {
  const password = (await readFile(config.passwordFile, 'utf8')).trimEnd()
  assert.match(password, /^[a-f0-9]{96}$/)
  pool = mysql.createPool({ host: config.host, port: config.port, user: config.user, database: config.database,
    password, connectionLimit: 2, connectTimeout: 2000, multipleStatements: false })
  const [[identity]] = await pool.query('SELECT DATABASE() AS db,CURRENT_USER() AS actor,VERSION() AS version')
  assert.equal(identity.db, 'grosari_offline'); assert.equal(identity.actor, 'grosari_app@%'); assert.match(identity.version, /^8\.4\./)
  const [stores] = await pool.query('SELECT id,status FROM stores ORDER BY id')
  assert.deepEqual(stores, [{ id: id(1), status: 'active' }, { id: id(2), status: 'active' }])
  const [members] = await pool.query('SELECT store_id,user_id,role,status FROM store_memberships ORDER BY user_id')
  assert.deepEqual(members, [11, 12, 13].map(n => ({ store_id: id(n === 13 ? 2 : 1), user_id: id(n), role: n === 12 ? 'cashier' : 'owner', status: 'active' })))
  const [devices] = await pool.query('SELECT store_id,id,user_id,status FROM devices ORDER BY id')
  assert.deepEqual(devices, [21, 22, 23].map(n => ({ store_id: id(n === 23 ? 2 : 1), id: id(n), user_id: id(n - 10), status: 'active' })))
  const [products] = await pool.query('SELECT store_id,id,name,price_centavos,stock_units,version,active FROM products ORDER BY id')
  assert.deepEqual(products, [
    { store_id: id(1), id: id(31), name: 'DISPOSABLE M4 cash fixture', price_centavos: 1250, stock_units: 10, version: 0, active: 1 },
    { store_id: id(1), id: id(32), name: 'DISPOSABLE M4 last item', price_centavos: 1250, stock_units: 1, version: 0, active: 1 },
    { store_id: id(2), id: id(33), name: 'DISPOSABLE M4 other store', price_centavos: 1250, stock_units: 20, version: 0, active: 1 },
  ])
  for (const table of ['sales', 'sale_items', 'local_operations', 'local_outbox']) {
    const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`); assert.equal(Number(r.n), 0)
  }
  resource = createLocalMysql(config)
  assert.equal((await resource.check()).status, 'connected')
  const repos = resource.repositories({ verifyIdentity })
  const owner = { session: 'owner', storeId: id(1), deviceId: id(21) }
  const cashier = { session: 'cashier', storeId: id(1), deviceId: id(22) }
  stage = 'product reads and isolation'
  assert.equal((await repos.products.listProducts(owner)).length, 2)
  assert.equal((await repos.products.listProducts(cashier)).length, 2)
  await assert.rejects(repos.products.listProducts({ ...owner, storeId: id(2), deviceId: id(23) }), { code: 'ACCESS_DENIED' })
  const line = (product, version, quantity = 1) => ({ productId: id(product), expectedVersion: version, quantity, priceCentavos: 1250 })
  const sale = (operation, items, tenderedCentavos = 5000) => ({ ...cashier, operationId: id(operation), items, tenderedCentavos })
  stage = 'cash commit and replay'
  const first = sale(41, [line(31, 0, 2)])
  const result = await repos.sales.completeCashSale(first)
  assert.equal(result.status, 'local_pending'); assert.equal(result.totalCentavos, 2500)
  assert.deepEqual(await repos.sales.completeCashSale(first), result)
  await assert.rejects(repos.sales.completeCashSale({ ...first, tenderedCentavos: 6000 }), { code: 'IDEMPOTENCY_CONFLICT' })
  stage = 'concurrent duplicate'
  const duplicate = sale(42, [line(31, 1)])
  const duplicateResults = await Promise.allSettled([repos.sales.completeCashSale(duplicate), repos.sales.completeCashSale(duplicate)])
  assert.equal(duplicateResults[0].status, 'fulfilled')
  assert.equal(duplicateResults[1].status, 'fulfilled')
  assert.deepEqual(duplicateResults[0].value, duplicateResults[1].value)
  stage = 'competing last-item checkout'
  const concurrent = await Promise.allSettled([43, 44].map(n => repos.sales.completeCashSale(sale(n, [line(32, 0)]))))
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1)
  assert.ok(['STOCK_VERSION_CONFLICT', 'RETRY_SAME_OPERATION'].includes(concurrent.find(r => r.status === 'rejected').reason.code))
  stage = 'multi-line rollback'
  await assert.rejects(repos.sales.completeCashSale(sale(45, [line(31, 2), line(99, 0)])), { code: 'PRODUCT_UNAVAILABLE' })
  stage = 'outbox failure rollback'
  const failing = createMysqlSaleRepository({ verifyIdentity, pool: { getConnection: async () => {
    const connection = await pool.getConnection()
    return new Proxy(connection, { get(target, key) {
      if (key === 'execute') return async (sql, params) => {
        if (sql.startsWith('INSERT INTO local_outbox')) throw new Error('Injected test-only outbox failure')
        return target.execute(sql, params)
      }
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key]
    } })
  } } })
  await assert.rejects(failing.completeCashSale(sale(46, [line(31, 2)])), { code: 'LOCAL_DATABASE_UNAVAILABLE' })
  stage = 'durable records and reconnect'
  await resource.close(); resource = createLocalMysql(config)
  assert.equal((await resource.check()).status, 'connected')
  const [stock] = await pool.query('SELECT id,stock_units,version FROM products ORDER BY id')
  assert.deepEqual(stock, [{ id: id(31), stock_units: 7, version: 2 }, { id: id(32), stock_units: 0, version: 1 }, { id: id(33), stock_units: 20, version: 0 }])
  for (const table of ['sales', 'sale_items', 'local_operations', 'local_outbox']) {
    const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`); assert.equal(Number(r.n), 3)
  }
  const [outbox] = await pool.query('SELECT operation_id,payload,status,acknowledgement FROM local_outbox ORDER BY operation_id')
  for (const row of outbox) {
    const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
    assert.equal(row.status, 'pending'); assert.equal(row.acknowledgement, null)
    assert.equal(payload.operationId, row.operation_id); assert.equal(payload.storeId, id(1)); assert.equal(payload.userId, id(12))
  }
  console.log('PASS: disposable product/cash/isolation/replay/concurrency/rollback/outbox/reconnect checks. Three local test sales retained; no cloud acknowledgements or cleanup.')
} catch {
  console.error(`FAIL: ${stage}. Stop and preserve fixtures; no automatic retry, cleanup or reset. Driver details suppressed.`)
  process.exitCode = 1
} finally { if (resource) await resource.close(); if (pool) await pool.end() }
