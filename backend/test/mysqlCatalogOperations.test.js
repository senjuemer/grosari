import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMysqlCatalogOperations } from '../src/mysqlCatalogOperations.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const storeId = id(1)
const deviceId = id(2)
const userId = id(3)
const productId = id(4)

function fixture({ role = 'owner', failure, rollbackFailure, existingProduct = null } = {}) {
  const calls = []
  const state = { calls, committed: 0, rolledBack: 0, released: 0, destroyed: false }
  const connection = {
    query: async sql => { calls.push({ sql }) },
    beginTransaction: async () => { state.began = true },
    execute: async (sql, params) => {
      calls.push({ sql, params })
      if (failure) throw new Error('PRIVATE DATABASE ERROR')
      if (sql.includes('SELECT m.role')) return [role ? [{ role }] : []]
      if (sql.includes('SELECT id FROM products WHERE')) {
        return [existingProduct ? [{ id: existingProduct.id }] : []]
      }
      if (sql.includes('SELECT id, name, price_centavos')) {
        return [existingProduct ? [existingProduct] : []]
      }
      if (sql.includes('INSERT INTO products')) return [{ affectedRows: 1 }]
      if (sql.includes('UPDATE products')) return [{ affectedRows: 1 }]
      return [{ affectedRows: 1 }]
    },
    commit: async () => { state.committed++ },
    rollback: async () => {
      if (rollbackFailure) throw new Error('PRIVATE ROLLBACK ERROR')
      state.rolledBack++
    },
    release: () => { state.released++ },
    destroy: () => { state.destroyed = true },
  }
  const ops = createMysqlCatalogOperations({
    pool: { getConnection: async () => connection },
    verifyIdentity: async () => ({ userId }),
  })
  return { ops, state }
}

test('Owner creates product with valid fields; sets version 0 and active true', async () => {
  const { ops, state } = fixture({ role: 'owner' })
  const result = await ops.createProduct({
    session: 'owner-session',
    storeId,
    deviceId,
    product: { id: productId, name: 'Sari Can', priceCentavos: 2500, stockUnits: 50 },
  })
  assert.deepEqual(result, {
    id: productId,
    storeId,
    name: 'Sari Can',
    priceCentavos: 2500,
    stockUnits: 50,
    version: 0,
    active: true,
  })
  assert.equal(state.committed, 1)
  assert.equal(state.released, 1)
  const insert = state.calls.find(c => c.sql.includes('INSERT INTO products'))
  assert.deepEqual(insert.params, [storeId, productId, 'Sari Can', 2500, 50])
})

test('Cashier is denied product creation with ACCESS_DENIED', async () => {
  const { ops, state } = fixture({ role: 'cashier' })
  await assert.rejects(
    ops.createProduct({
      session: 'cashier-session',
      storeId,
      deviceId,
      product: { id: productId, name: 'Sari Can', priceCentavos: 2500, stockUnits: 50 },
    }),
    { code: 'ACCESS_DENIED' }
  )
  assert.equal(state.rolledBack, 1)
  assert.equal(state.released, 1)
  assert.equal(state.calls.some(c => c.sql.includes('INSERT INTO products')), false)
})

test('Product creation rejects duplicates with PRODUCT_ALREADY_EXISTS', async () => {
  const { ops } = fixture({ role: 'owner', existingProduct: { id: productId } })
  await assert.rejects(
    ops.createProduct({
      session: 'owner-session',
      storeId,
      deviceId,
      product: { id: productId, name: 'Sari Can', priceCentavos: 2500, stockUnits: 50 },
    }),
    { code: 'PRODUCT_ALREADY_EXISTS' }
  )
})

test('Product creation rejects invalid names, prices, or UUIDs', async () => {
  const { ops } = fixture({ role: 'owner' })
  for (const invalid of [
    { name: '' },
    { name: '   ' },
    { priceCentavos: -1 },
    { priceCentavos: 1000000001 },
    { stockUnits: -5 },
    { id: 'not-a-uuid' },
  ]) {
    await assert.rejects(
      ops.createProduct({
        session: 'owner-session',
        storeId,
        deviceId,
        product: { id: productId, name: 'Valid', priceCentavos: 100, stockUnits: 10, ...invalid },
      }),
      { code: 'INVALID_PAYLOAD' }
    )
  }
})

test('Owner updates product with optimistic version check', async () => {
  const existing = { id: productId, name: 'Old Name', price_centavos: '1000', stock_units: '20', version: '3', active: 1 }
  const { ops, state } = fixture({ role: 'owner', existingProduct: existing })
  const result = await ops.updateProduct({
    session: 'owner-session',
    storeId,
    deviceId,
    productId,
    expectedVersion: 3,
    updates: { name: 'New Name', priceCentavos: 1200 },
  })
  assert.deepEqual(result, {
    id: productId,
    storeId,
    name: 'New Name',
    priceCentavos: 1200,
    stockUnits: 20,
    version: 4,
    active: true,
  })
  assert.equal(state.committed, 1)
  assert.equal(state.released, 1)
  const update = state.calls.find(c => c.sql.includes('UPDATE products'))
  assert.deepEqual(update.params, ['New Name', 1200, 20, true, storeId, productId, 3])
})

test('Stale version in product update rejects with STOCK_VERSION_CONFLICT', async () => {
  const existing = { id: productId, name: 'Old Name', price_centavos: '1000', stock_units: '20', version: '4', active: 1 }
  const { ops, state } = fixture({ role: 'owner', existingProduct: existing })
  await assert.rejects(
    ops.updateProduct({
      session: 'owner-session',
      storeId,
      deviceId,
      productId,
      expectedVersion: 3, // stale expected version
      updates: { name: 'New Name' },
    }),
    { code: 'STOCK_VERSION_CONFLICT' }
  )
  assert.equal(state.rolledBack, 1)
  assert.equal(state.released, 1)
})

test('Cashier is denied product update with ACCESS_DENIED', async () => {
  const existing = { id: productId, name: 'Old Name', price_centavos: '1000', stock_units: '20', version: '3', active: 1 }
  const { ops, state } = fixture({ role: 'cashier', existingProduct: existing })
  await assert.rejects(
    ops.updateProduct({
      session: 'cashier-session',
      storeId,
      deviceId,
      productId,
      expectedVersion: 3,
      updates: { name: 'New Name' },
    }),
    { code: 'ACCESS_DENIED' }
  )
  assert.equal(state.calls.some(c => c.sql.includes('UPDATE products')), false)
})

test('Broken rollback in catalog operation destroys the connection safely', async () => {
  const { ops, state } = fixture({ role: 'owner', failure: true, rollbackFailure: true })
  await assert.rejects(
    ops.createProduct({
      session: 'owner-session',
      storeId,
      deviceId,
      product: { id: productId, name: 'Test', priceCentavos: 100, stockUnits: 1 },
    }),
    { code: 'LOCAL_DATABASE_UNAVAILABLE' }
  )
  assert.equal(state.destroyed, true)
  assert.equal(state.released, 0)
})

test('Owner creates product with full M6 extended catalog fields', async () => {
  const { ops, state } = fixture({ role: 'owner' })
  const result = await ops.createProduct({
    session: 'owner-session',
    storeId,
    deviceId,
    product: {
      id: productId,
      name: 'Sinandomeng Rice (1kg)',
      priceCentavos: 5200,
      stockUnits: 100,
      barcode: '4801234567890',
      sku: 'RICE-SINAN-1KG',
      category: 'Grains & Rice',
      costCentavos: 4200,
      imagePath: '/images/sinandomeng.webp',
      reorderLevel: 25,
      supplier_name: 'Central Luzon Millers',
      supplierName: 'Central Luzon Millers',
      expiryDate: '2027-06-30',
      description: 'Premium fragrant sinandomeng rice',
      unitCode: 'kg',
      allowFraction: true,
    },
  })
  assert.equal(result.id, productId)
  assert.equal(result.name, 'Sinandomeng Rice (1kg)')
  assert.equal(result.priceCentavos, 5200)
  assert.equal(result.costCentavos, 4200)
  assert.equal(result.barcode, '4801234567890')
  assert.equal(result.sku, 'RICE-SINAN-1KG')
  assert.equal(result.category, 'Grains & Rice')
  assert.equal(result.reorderLevel, 25)
  assert.equal(result.supplierName, 'Central Luzon Millers')
  assert.equal(result.expiryDate, '2027-06-30')
  assert.equal(result.unitCode, 'kg')
  assert.equal(result.allowFraction, true)
  assert.equal(result.version, 0)
  assert.equal(result.active, true)
  assert.equal(state.committed, 1)

  const insert = state.calls.find(c => c.sql.includes('INSERT INTO products'))
  assert.match(insert.sql, /barcode, sku, category, cost_centavos/)
  assert.deepEqual(insert.params, [
    storeId, productId, 'Sinandomeng Rice (1kg)', 5200, 100,
    '4801234567890', 'RICE-SINAN-1KG', 'Grains & Rice', 4200,
    '/images/sinandomeng.webp', 25, 'Central Luzon Millers',
    '2027-06-30', 'Premium fragrant sinandomeng rice', 'kg', true,
  ])
})

test('Owner updates product with extended M6 fields and version increment', async () => {
  const existing = {
    id: productId,
    name: 'Sinandomeng Rice (1kg)',
    price_centavos: '5200',
    stock_units: '100',
    version: '0',
    active: 1,
  }
  const { ops, state } = fixture({ role: 'owner', existingProduct: existing })
  const result = await ops.updateProduct({
    session: 'owner-session',
    storeId,
    deviceId,
    productId,
    expectedVersion: 0,
    updates: {
      priceCentavos: 5500,
      costCentavos: 4400,
      reorderLevel: 30,
      expiryDate: '2027-12-31',
    },
  })
  assert.equal(result.version, 1)
  assert.equal(result.priceCentavos, 5500)
  assert.equal(state.committed, 1)

  const update = state.calls.find(c => c.sql.includes('UPDATE products'))
  assert.match(update.sql, /cost_centavos = \?/)
  assert.match(update.sql, /reorder_level = \?/)
  assert.match(update.sql, /expiry_date = \?/)
})

test('Extended catalog fields reject invalid types and constraints', async () => {
  const { ops } = fixture({ role: 'owner' })
  // Negative cost
  await assert.rejects(
    ops.createProduct({
      session: 'owner-session',
      storeId,
      deviceId,
      product: { id: productId, name: 'Rice', priceCentavos: 5000, stockUnits: 10, costCentavos: -100 },
    }),
    { code: 'INVALID_PAYLOAD' }
  )
  // Invalid date format
  await assert.rejects(
    ops.createProduct({
      session: 'owner-session',
      storeId,
      deviceId,
      product: { id: productId, name: 'Rice', priceCentavos: 5000, stockUnits: 10, expiryDate: '31-12-2027' },
    }),
    { code: 'INVALID_PAYLOAD' }
  )
})
