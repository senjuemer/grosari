import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import { deviceKey } from '../database/deviceIdentity'
import { createUtang, recordUtangPayment } from './utang'
import { computeAnalyticsSnapshot, resolveDateRange } from './analyticsData'

const STORE_ID = '22222222-2222-4222-8222-222222222222'
const USER_ID = '33333333-3333-4333-8333-333333333333'
const DEVICE_ID = '44444444-4444-4444-8444-444444444444'
const CUSTOMER_ID = '55555555-5555-4555-8555-555555555555'
const COFFEE_VAR = '66666666-6666-4666-8666-666666666666'
const COFFEE_UNIT = '77777777-7777-4777-8777-777777777777'
const BREAD_VAR = '88888888-8888-4888-8888-888888888888'
const BREAD_UNIT = '99999999-9999-4999-8999-999999999999'

const user = { id: USER_ID, storeId: STORE_ID, storeRole: 'owner', name: 'Emer' }

const catalogProducts = [
  {
    id: COFFEE_VAR,
    serverVariantId: COFFEE_VAR,
    storeId: STORE_ID,
    name: 'Coffee',
    baseUnit: 'Piece',
    stockBase: 10,
    units: [{ id: COFFEE_UNIT, serverUnitId: COFFEE_UNIT, label: 'Piece', factor: 1, priceCentavos: 1500, allowFraction: false }],
  },
  {
    id: BREAD_VAR,
    serverVariantId: BREAD_VAR,
    storeId: STORE_ID,
    name: 'Bread',
    baseUnit: 'Piece',
    stockBase: 5,
    units: [{ id: BREAD_UNIT, serverUnitId: BREAD_UNIT, label: 'Piece', factor: 1, priceCentavos: 2000, allowFraction: false }],
  },
]

describe('Utang credit sales, partial initial payments, stock caps, repayments, and financial reconciliation', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
    globalThis.localStorage?.setItem?.(
      deviceKey(user),
      JSON.stringify({ userId: USER_ID, storeId: STORE_ID, deviceId: DEVICE_ID, status: 'active' }),
    )
    await db.storeProducts.bulkPut(catalogProducts)
  })

  it('enforces online-authoritative boundary and rejects offline credit creation/payments without fabricating records', async () => {
    await expect(createUtang({
      user,
      customerId: CUSTOMER_ID,
      customerName: 'Ana Cruz',
      items: [{ productId: COFFEE_VAR, unitId: COFFEE_UNIT, quantity: 1 }],
      products: catalogProducts,
      allowHosted: false,
    })).rejects.toThrow(/online|active internet/i)

    await expect(recordUtangPayment({
      user,
      customerId: CUSTOMER_ID,
      amountCentavos: 500,
      allowHosted: false,
    })).rejects.toThrow(/online|active internet/i)

    expect(await db.appRecords.count()).toBe(0)
  })

  it('rejects excess stock quantities using shared POS stock limits before 10-table writes', async () => {
    const from = vi.fn()
    await expect(createUtang({
      user,
      customerId: CUSTOMER_ID,
      customerName: 'Ana Cruz',
      items: [{ productId: BREAD_VAR, unitId: BREAD_UNIT, quantity: 99 }],
      products: catalogProducts,
      client: { from },
      allowHosted: true,
    })).rejects.toThrow(/Insufficient stock/)
    expect(from).not.toHaveBeenCalled()
  })

  it('executes full partial-pay Coffee ₱15 (paid ₱10 -> ₱5 utang), adds Bread ₱20 (-> ₱25), collects ₱10 (-> ₱15) and ₱15 (-> ₱0) consistently', async () => {
    const tables = {
      pos: [],
      sales: [],
      inventory: [
        { inventory_id: 1, store_id: STORE_ID, product_id: COFFEE_VAR, quantity: 10 },
        { inventory_id: 2, store_id: STORE_ID, product_id: BREAD_VAR, quantity: 5 },
      ],
      utang: [],
      sync: [],
    }
    const client = {
      from(table) {
        const filters = []
        let op = 'select'
        let payload = null
        let inFilter = null
        const applyFilters = (rows) => rows.filter((r) => {
          for (const [col, val] of filters) {
            if (col === 'sales.pos.store_id') {
              if (r.sales?.pos?.store_id !== val) return false
            } else if (r[col] !== val) {
              return false
            }
          }
          if (inFilter && !inFilter[1].includes(r[inFilter[0]])) return false
          return true
        })
        const builder = {
          select: () => builder,
          insert: (row) => { op = 'insert'; payload = row; return builder },
          update: (row) => { op = 'update'; payload = row; return builder },
          eq: (col, val) => { filters.push([col, val]); return builder },
          in: (col, vals) => { inFilter = [col, vals]; return builder },
          order: () => builder,
          limit: () => builder,
          maybeSingle: async () => {
            if (table === 'pos') {
              const found = applyFilters(tables.pos)[0] || null
              return { data: found, error: null }
            }
            if (table === 'inventory') {
              const found = applyFilters(tables.inventory)[0] || null
              return { data: found, error: null }
            }
            return { data: null, error: null }
          },
          single: async () => {
            if (op === 'insert') {
              if (table === 'pos') {
                const row = { pos_id: tables.pos.length + 1, ...payload }
                tables.pos.push(row)
                return { data: row, error: null }
              }
              if (table === 'sales') {
                const pos = tables.pos.find((p) => p.pos_id === payload.pos_id)
                const row = { sale_id: tables.sales.length + 1, ...payload, pos }
                tables.sales.push(row)
                return { data: row, error: null }
              }
              if (table === 'utang') {
                const sale = tables.sales.find((s) => s.sale_id === payload.sale_id)
                const row = { utang_id: 100 + tables.utang.length + 1, ...payload, sales: sale }
                tables.utang.push(row)
                return { data: row, error: null }
              }
            }
            if (op === 'update' && table === 'utang') {
              const target = applyFilters(tables.utang)[0]
              if (target) Object.assign(target, payload)
              return { data: target || null, error: null }
            }
            return { data: null, error: null }
          },
          then: (resolve, reject) => {
            if (op === 'update' && table === 'inventory') {
              const target = applyFilters(tables.inventory)[0]
              if (target) Object.assign(target, payload)
              return Promise.resolve({ data: target ? [target] : [], error: null }).then(resolve, reject)
            }
            if (op === 'insert' && table === 'sync') {
              tables.sync.push({ sync_id: tables.sync.length + 1, ...payload })
              return Promise.resolve({ data: null, error: null }).then(resolve, reject)
            }
            return Promise.resolve({ data: applyFilters(tables[table] || []), error: null }).then(resolve, reject)
          },
          catch: () => Promise.resolve({ data: null, error: null }),
        }
        return builder
      },
    }

    // Step 1: Buy Coffee ₱15, pay ₱10 immediately -> ₱5 added to Utang
    const coffeeSale = await createUtang({
      user,
      customerId: CUSTOMER_ID,
      customerName: 'Ana Cruz',
      customerContact: '+639171234567',
      items: [{ productId: COFFEE_VAR, unitId: COFFEE_UNIT, quantity: 1 }],
      products: catalogProducts,
      initialPaymentCentavos: 1000,
      initialPaymentMethod: 'cash',
      amountTenderedCentavos: 1000,
      client,
      allowHosted: true,
      now: new Date('2026-11-23T08:00:00+08:00'),
    })
    expect(coffeeSale.totalCentavos).toBe(1500)
    expect(coffeeSale.initialPaymentCentavos).toBe(1000)
    expect(coffeeSale.creditPrincipalCentavos).toBe(500)
    expect((await db.storeProducts.get([STORE_ID, COFFEE_VAR])).stockBase).toBe(9)
    expect(tables.utang[0].contact_number).toBe('639171234567')
    // Reset total utang rows for Step 2 with clean principal balances mirroring the two credit sales:
    tables.utang[0].principal_amount = 5
    tables.utang[0].paid_amount = 0
    tables.utang[0].status = 'unpaid'

    // Step 2: Add Bread ₱20 -> ₱25 total Utang
    const breadSale = await createUtang({
      user,
      customerId: CUSTOMER_ID,
      customerName: 'Ana Cruz',
      items: [{ productId: BREAD_VAR, unitId: BREAD_UNIT, quantity: 1 }],
      products: catalogProducts,
      initialPaymentCentavos: 0,
      client,
      allowHosted: true,
      now: new Date('2026-11-23T09:00:00+08:00'),
    })
    expect(breadSale.creditPrincipalCentavos).toBe(2000)
    expect((await db.storeProducts.get([STORE_ID, BREAD_VAR])).stockBase).toBe(4)

    // Step 3: Collect ₱10 partial payment -> ₱15 remaining; overpayment rejected
    const pay1 = await recordUtangPayment({
      user,
      customerId: null,
      customerName: 'Ana Cruz',
      amountCentavos: 1000,
      method: 'cash',
      previousOutstandingCentavos: 2500,
      client,
      allowHosted: true,
      now: new Date('2026-11-23T10:00:00+08:00'),
    })
    expect(pay1.remainingOutstandingCentavos).toBe(1500)

    await expect(recordUtangPayment({
      user,
      customerId: null,
      customerName: 'Ana Cruz',
      amountCentavos: 2000,
      method: 'cash',
      client,
      allowHosted: true,
    })).rejects.toThrow(/exceed/i)

    // Step 4: Collect final ₱15 -> ₱0 remaining
    const pay2 = await recordUtangPayment({
      user,
      customerId: null,
      customerName: 'Ana Cruz',
      amountCentavos: 1500,
      method: 'cash',
      previousOutstandingCentavos: 1500,
      client,
      allowHosted: true,
      now: new Date('2026-11-23T11:00:00+08:00'),
    })
    expect(pay2.remainingOutstandingCentavos).toBe(0)

    // Reconcile analytics: total sales = ₱35, credit issued = ₱25, repayments = ₱25, outstanding = ₱0
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T12:00:00+08:00'))
    const snap = computeAnalyticsSnapshot({
      scope: { userId: USER_ID, storeId: STORE_ID, storeRole: 'owner' },
      isOwner: true,
      online: true,
      pendingCount: 0,
      products: catalogProducts,
      sales: [coffeeSale, breadSale],
      customers: [{ id: CUSTOMER_ID, name: 'Ana Cruz' }],
      gcash: [],
      eload: [],
      expenses: [],
      creditDebts: [
        { id: 'd1', customerId: CUSTOMER_ID, customerName: 'Ana Cruz', amountCentavos: 500, createdAt: coffeeSale.createdAt },
        { id: 'd2', customerId: CUSTOMER_ID, customerName: 'Ana Cruz', amountCentavos: 2000, createdAt: breadSale.createdAt },
      ],
      creditPayments: [
        { id: pay1.paymentId, customerId: CUSTOMER_ID, customerName: 'Ana Cruz', amountCentavos: 1000, createdAt: pay1.createdAt },
        { id: pay2.paymentId, customerId: CUSTOMER_ID, customerName: 'Ana Cruz', amountCentavos: 1500, createdAt: pay2.createdAt },
      ],
      stockMovements: [],
      memberships: [],
    }, range)

    expect(snap.kpis.totalSalesCentavos).toBe(3500)
    expect(snap.kpis.completedTransactions).toBe(2)
    expect(snap.kpis.creditIssuedCentavos).toBe(2500)
    expect(snap.kpis.creditCollectionsCentavos).toBe(2500)
    expect(snap.kpis.outstandingUtangCentavos).toBe(0)
  })
})
