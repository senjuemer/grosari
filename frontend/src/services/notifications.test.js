// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../database/localDb'
import {
  clearAllNotifications,
  dismissNotification,
  evaluateCatalogNotifications,
  getNotifications,
  getUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
  notifySaleCompleted,
} from './notifications'

const ownerUser = { id: 'owner-1', storeId: 'store-notif-a', storeRole: 'owner', role: 'admin' }
const cashierUser = { id: 'cashier-1', storeId: 'store-notif-a', storeRole: 'cashier', role: 'cashier' }
const otherStoreUser = { id: 'owner-2', storeId: 'store-notif-b', storeRole: 'owner', role: 'admin' }

beforeEach(async () => {
  localStorage.clear()
  await db.open()
})

afterEach(async () => {
  localStorage.clear()
  await db.delete()
})

describe('notifications service', () => {
  it('uses product-specific reorderLevel without global fallback and resolves on restock', async () => {
    // Product with NO configured reorderLevel does not fire low_stock even at stock=3
    const unconfigured = [{ id: 'p-none', name: 'Soap', baseUnit: 'pc', stockBase: 3, reorderLevel: null }]
    expect(await evaluateCatalogNotifications({ user: ownerUser, products: unconfigured })).toHaveLength(0)

    // KOPIKO stock 2 with product reorderLevel 3 fires low_stock; stock 8 with threshold 5 does not
    const okCatalog = [{ id: 'p1', name: 'KOPIKO Blanca', baseUnit: 'pack', stockBase: 8, reorderLevel: 5 }]
    expect(await evaluateCatalogNotifications({ user: ownerUser, products: okCatalog })).toHaveLength(0)

    // Drop to 2 with threshold 3 -> triggers low_stock once
    const lowCatalog = [{ id: 'p1', name: 'KOPIKO Blanca', baseUnit: 'pack', stockBase: 2, reorderLevel: 3 }]
    const lowCreated = await evaluateCatalogNotifications({ user: ownerUser, products: lowCatalog })
    expect(lowCreated).toHaveLength(1)
    expect(lowCreated[0].type).toBe('low_stock')

    // Re-evaluate same low stock -> zero duplicate alerts
    expect(await evaluateCatalogNotifications({ user: ownerUser, products: lowCatalog })).toHaveLength(0)

    // Drop to 0 (even when unconfigured threshold) -> escalates to out_of_stock
    const outCatalog = [
      { id: 'p1', name: 'KOPIKO Blanca', baseUnit: 'pack', stockBase: 0, reorderLevel: 3 },
      { id: 'p-none', name: 'Soap', baseUnit: 'pc', stockBase: 0, reorderLevel: null },
    ]
    const outCreated = await evaluateCatalogNotifications({ user: ownerUser, products: outCatalog })
    expect(outCreated).toHaveLength(2)
    expect(outCreated.every((n) => n.type === 'out_of_stock')).toBe(true)

    // Restock to 12 -> marks old stock alerts read and emits restocked
    const restockCatalog = [{ id: 'p1', name: 'KOPIKO Blanca', baseUnit: 'pack', stockBase: 12, reorderLevel: 3 }]
    const restockCreated = await evaluateCatalogNotifications({ user: ownerUser, products: restockCatalog })
    expect(restockCreated).toHaveLength(1)
    expect(restockCreated[0].type).toBe('restocked')

    const all = await getNotifications(ownerUser)
    const oldLow = all.find((n) => n.type === 'low_stock')
    expect(oldLow?.read).toBe(true)
  })

  it('enforces store isolation, role filtering, read states, and dismissal', async () => {
    await evaluateCatalogNotifications({
      user: ownerUser,
      products: [{ id: 'p1', name: 'Coffee', baseUnit: 'pc', stockBase: 1, reorderLevel: 5 }],
      threshold: 5,
    })
    await notifySaleCompleted({
      user: ownerUser,
      transaction: { id: 'sale-99', receiptNumber: 'RCP-099', totalCentavos: 2500 },
    })

    // Owner sees both low_stock and sale_completed
    const ownerList = await getNotifications(ownerUser)
    expect(ownerList).toHaveLength(2)
    expect(await getUnreadNotificationCount(ownerUser)).toBe(2)

    // Cashier in same store sees low_stock but NOT owner-only sale_completed
    const cashierList = await getNotifications(cashierUser)
    expect(cashierList).toHaveLength(1)
    expect(cashierList[0].type).toBe('low_stock')

    // Different store sees zero
    expect(await getNotifications(otherStoreUser)).toHaveLength(0)

    // Mark read & dismiss
    await markNotificationRead(ownerUser, ownerList[0].id)
    expect(await getUnreadNotificationCount(ownerUser)).toBe(1)

    await markAllNotificationsRead(ownerUser)
    expect(await getUnreadNotificationCount(ownerUser)).toBe(0)

    await dismissNotification(ownerUser, ownerList[0].id)
    expect(await getNotifications(ownerUser)).toHaveLength(1)

    // Clear removes all visible notifications for the caller cleanly while resetting badge count to 0
    await clearAllNotifications(ownerUser)
    expect(await getNotifications(ownerUser)).toHaveLength(0)
    expect(await getUnreadNotificationCount(ownerUser)).toBe(0)
  })

  it('triggers expired and expiring_soon alerts using product.expirationDate', async () => {
    const pastDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const soonDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const created = await evaluateCatalogNotifications({
      user: ownerUser,
      products: [
        { id: 'exp-1', name: 'Fresh Milk', baseUnit: 'liter', stockBase: 10, reorderLevel: null, expirationDate: pastDate },
        { id: 'exp-2', name: 'Yogurt', baseUnit: 'pc', stockBase: 10, reorderLevel: null, expirationDate: soonDate },
      ],
    })
    expect(created.map((n) => n.type)).toEqual(['expired', 'expiring_soon'])
  })
})
