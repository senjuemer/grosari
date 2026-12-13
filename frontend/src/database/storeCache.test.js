import { beforeEach, afterEach, expect, it } from 'vitest'
import { completeLocalSale, db, getStoreCatalog, getStoreSales, putStoreCatalogRecord, putStoreSale } from './localDb'

const owner = { id: 'owner-a', storeId: 'store-a', storeRole: 'owner' }
const cashier = { id: 'cashier-a', storeId: 'store-a', storeRole: 'cashier' }
const otherStore = { id: 'owner-b', storeId: 'store-b', storeRole: 'owner' }

beforeEach(async () => { await db.delete(); await db.open() })
afterEach(async () => { await db.delete() })

it('partitions the shared catalog by store while allowing owner and cashier access', async () => {
  await putStoreCatalogRecord({ id: 'same-id', name: 'Rice', stockBase: 10, units: [{ id: 'base', priceCentavos: 500 }] }, { ...owner, scopeKey: 'store-a:owner-a', userId: owner.id })
  await putStoreCatalogRecord({ id: 'same-id', name: 'Soap', stockBase: 3, units: [{ id: 'base', priceCentavos: 250 }] }, { ...otherStore, scopeKey: 'store-b:owner-b', userId: otherStore.id })
  expect((await getStoreCatalog(owner)).map((item) => item.name)).toEqual(['Rice'])
  expect((await getStoreCatalog(cashier)).map((item) => item.name)).toEqual(['Rice'])
  expect((await getStoreCatalog(otherStore)).map((item) => item.name)).toEqual(['Soap'])
})

it('keeps sale actor identity and rejects cross-account writes', async () => {
  const sale = { id: 'sale-1', eventId: 'event-1', userId: cashier.id, storeId: cashier.storeId, createdAt: new Date().toISOString(), totalCentavos: 100, items: [] }
  await putStoreSale(sale, cashier)
  expect((await getStoreSales(owner))[0]).toMatchObject({ id: sale.id, actorId: cashier.id, storeId: cashier.storeId })
  await expect(putStoreSale({ ...sale, storeId: 'store-b' }, cashier)).rejects.toThrow(/actor or store/i)
})

it('does not merge legacy user-scoped records from another store', async () => {
  await db.products.add({ id: 'legacy', name: 'Private', storeId: 'store-b', userId: 'owner-b', scopeKey: 'store-b:owner-b' })
  expect(await getStoreCatalog(owner)).toEqual([])
})

it('allows a cashier checkout to decrement the shared store catalog without a private product copy', async () => {
  await putStoreCatalogRecord({ id: 'shared-product', name: 'Rice', stockBase: 5, baseUnit: 'piece', units: [{ id: 'base', factor: 1, priceCentavos: 100 }] }, owner)
  await completeLocalSale({ id: 'sale-shared', eventId: 'event-shared', storeId: cashier.storeId, userId: cashier.id, createdAt: new Date().toISOString(), receiptNumber: 'R-1', items: [{ productId: 'shared-product', name: 'Rice', quantity: 1 }], totalCentavos: 100 }, [{ productId: 'shared-product', name: 'Rice', baseQuantityMilli: 1000 }], cashier)
  expect((await getStoreCatalog(owner))[0].stockBase).toBe(4)
  expect((await getStoreSales(owner))[0].actorId).toBe(cashier.id)
})
