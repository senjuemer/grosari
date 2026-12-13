import Dexie from 'dexie'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { db, getScopedRecords } from './localDb'
import { getLocalScope } from './localScope'

beforeEach(async () => { await db.delete() })
afterEach(async () => { await db.delete() })

it('preserves legacy products, carts, stock history, sales and unsynchronized operations across schema upgrades', async () => {
  const legacy = new Dexie('sariPosDatabase')
  legacy.version(2).stores({
    products: 'id, sku, &barcode, category, name', categories: 'name', cart: 'key',
    transactions: 'id, createdAt, paymentMethod', pendingSync: 'id, transactionId, status, createdAt',
    appRecords: '++id, type, createdAt, status', heldCarts: 'id, createdAt, customerName',
  })
  await legacy.open()
  const product = { id: 'legacy-product', stockBase: 10, image: 'data:image/jpeg;base64,example' }
  const sale = { id: 'legacy-sale', totalCentavos: 500, syncStatus: 'pending' }
  await legacy.table('products').add(product)
  await legacy.table('transactions').add(sale)
  await legacy.table('pendingSync').add({ id: 'sync-legacy', transactionId: sale.id, status: 'pending' })
  await legacy.table('cart').add({ key: 'active', value: { items: [{ productId: product.id }] } })
  await legacy.table('heldCarts').add({ id: 'held', cart: { items: [{ productId: product.id }] } })
  await legacy.table('appRecords').add({ type: 'stock', productId: product.id, quantity: 10 })
  legacy.close()
  await db.open()
  expect(await db.products.get(product.id)).toEqual(product)
  expect(await db.transactions.get(sale.id)).toEqual(sale)
  expect(await db.pendingSync.get('sync-legacy')).toMatchObject({ status: 'pending', transactionId: sale.id })
  expect((await db.cart.get('active')).value.items).toHaveLength(1)
  expect(await db.heldCarts.count()).toBe(1)
  expect(await db.appRecords.where('type').equals('stock').count()).toBe(1)
  expect(await getScopedRecords('transactions', { id: 'user-a', storeId: 'store-a', storeRole: 'owner' })).toEqual([])
})

it('creates an additive scoped-cart store and supports duplicate barcodes across users', async () => {
  const firstUser = { id: 'user-a', storeId: 'store-a', storeRole: 'owner' }
  const secondUser = { id: 'user-b', storeId: 'store-a', storeRole: 'cashier' }
  await db.open()
  await db.products.bulkAdd([
    { id: 'first', barcode: 'same-barcode', ...getLocalScope(firstUser) },
    { id: 'second', barcode: 'same-barcode', ...getLocalScope(secondUser) },
  ])
  expect(await db.products.where('barcode').equals('same-barcode').count()).toBe(2)
})
