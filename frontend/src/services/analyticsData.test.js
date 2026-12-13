import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addScopedRecord, db, getStoreAppRecords, getStoreSales, putStoreCatalogRecord, putStoreSale } from '../database/localDb'
import { computeAnalyticsSnapshot, loadStoreAnalyticsDataset, resolveDateRange } from './analyticsData'

const owner = { id: 'owner-1', storeId: 'store-1', storeRole: 'owner', storeName: "Emer's Store" }
const cashier = { id: 'cashier-1', storeId: 'store-1', storeRole: 'cashier', storeName: "Emer's Store" }

describe('analyticsData consistency and permissions', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  afterEach(async () => {
    await db.delete()
  })

  it('separates GCash principal and utang collections from product sales revenue and refuses fake profit when costs are missing', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    const dataset = {
      isOwner: true,
      isOffline: false,
      online: true,
      pendingCount: 0,
      lastSyncedAt: '2026-11-23T01:00:00Z',
      store: { id: 'store-1', name: "Emer's Store" },
      products: [
        { id: 'p1', name: 'KOPIKO Blanca', category: 'Coffee', costCentavos: 1300, stockBase: 10, reorderLevel: 5, baseUnit: 'pc', units: [{ priceCentavos: 1500 }] },
      ],
      sales: [
        {
          id: 's1',
          storeId: 'store-1',
          actorId: 'cashier-1',
          cashier: { id: 'cashier-1', name: 'Noemi' },
          receiptNumber: 'R-001',
          createdAt: '2026-11-23T09:00:00+08:00',
          subtotalCentavos: 3000,
          discountCentavos: 0,
          totalCentavos: 3000,
          paymentMethod: 'cash',
          syncStatus: 'SYNCED',
          items: [{ productId: 'p1', name: 'KOPIKO Blanca', quantity: 2, conversionFactor: 1, subtotalCentavos: 3000, baseCostCentavos: null }],
        },
      ],
      customers: [{ id: 'c1', name: 'Juan' }],
      gcash: [
        { id: 'g1', kind: 'cash-in', name: 'Ana', amountCentavos: 100000, serviceFeeCentavos: 2000, reference: 'REF1', transactionAt: '2026-11-23T09:15:00+08:00', createdAt: '2026-11-23T09:15:00+08:00' },
      ],
      eload: [
        { id: 'e1', kind: 'Smart', name: '0917', amountCentavos: 5000, costCentavos: 4800, earningsCentavos: 200, createdAt: '2026-11-23T09:20:00+08:00' },
      ],
      expenses: [
        { id: 'ex1', kind: 'Supplies', name: 'Plastic bags', amountCentavos: 5000, createdAt: '2026-11-23T09:30:00+08:00' },
      ],
      creditDebts: [
        { id: 'd1', customerId: 'c1', customerName: 'Juan', amountCentavos: 20000, createdAt: '2026-11-20T09:00:00+08:00' },
      ],
      creditPayments: [
        { id: 'cp1', customerId: 'c1', customerName: 'Juan', amountCentavos: 5000, method: 'cash', createdAt: '2026-11-23T09:45:00+08:00' },
      ],
      stockMovements: [],
      memberships: [{ user_id: 'cashier-1', display_name: 'Noemi', role: 'cashier', status: 'active' }],
    }

    const snap = computeAnalyticsSnapshot(dataset, range)

    expect(snap.kpis.totalSalesCentavos).toBe(3000)
    expect(snap.kpis.gcashCashInCentavos).toBe(100000)
    expect(snap.kpis.gcashServiceFeesCentavos).toBe(2000)
    expect(snap.kpis.creditCollectionsCentavos).toBe(5000)
    expect(snap.kpis.outstandingUtangCentavos).toBe(15000)
    expect(snap.kpis.expensesCentavos).toBe(5000)
    expect(snap.kpis.eloadSalesCentavos).toBe(5000)
    expect(snap.kpis.eloadEarningsCentavos).toBe(200)
    // Must not fabricate profit when sale line lacks cost data
    expect(snap.kpis.hasReliableCostData).toBe(false)
    expect(snap.kpis.grossProfitCentavos).toBeNull()
    expect(snap.kpis.netProfitCentavos).toBeNull()
  })

  it('computes verified Gross and Net profit only when 100% of sold lines have cost data', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    const dataset = {
      isOwner: true,
      online: true,
      pendingCount: 0,
      products: [],
      sales: [
        {
          id: 's1',
          actorId: 'cashier-1',
          createdAt: '2026-11-23T09:00:00+08:00',
          totalCentavos: 3000,
          discountCentavos: 0,
          paymentMethod: 'cash',
          syncStatus: 'SYNCED',
          items: [{ productId: 'p1', name: 'KOPIKO', quantity: 2, conversionFactor: 1, subtotalCentavos: 3000, baseCostCentavos: 1300 }],
        },
      ],
      customers: [],
      gcash: [{ id: 'g1', kind: 'cash-in', name: 'Ana', amountCentavos: 50000, serviceFeeCentavos: 1500, reference: 'R', transactionAt: '2026-11-23T09:00:00+08:00', createdAt: '2026-11-23T09:00:00+08:00' }],
      eload: [],
      expenses: [{ id: 'ex1', kind: 'Utilities', name: 'Ice', amountCentavos: 1000, createdAt: '2026-11-23T09:00:00+08:00' }],
      creditDebts: [],
      creditPayments: [],
      stockMovements: [],
      memberships: [],
    }

    const snap = computeAnalyticsSnapshot(dataset, range)
    expect(snap.kpis.hasReliableCostData).toBe(true)
    expect(snap.kpis.grossProfitCentavos).toBe(400) // 3000 - (2 * 1300)
    expect(snap.kpis.netProfitCentavos).toBe(900) // 400 + 1500 fee - 1000 expense
  })

  it('applies a custom Asia/Manila range consistently to totals, charts, and report records', () => {
    const range = resolveDateRange('custom', '2026-11-21', '2026-11-21', new Date('2026-11-23T10:00:00+08:00'))
    const snapshot = computeAnalyticsSnapshot({
      hosted: false,
      isOwner: true,
      online: true,
      pendingCount: 0,
      products: [],
      sales: [
        { id: 'outside-before', createdAt: '2026-11-20T23:59:59+08:00', totalCentavos: 1000, discountCentavos: 0, items: [] },
        { id: 'inside', createdAt: '2026-11-21T00:00:00+08:00', totalCentavos: 2500, discountCentavos: 0, items: [{ productId: 'p1', name: 'Rice', quantity: 1, subtotalCentavos: 2500 }] },
        { id: 'outside-after', createdAt: '2026-11-22T00:00:00+08:00', totalCentavos: 5000, discountCentavos: 0, items: [] },
      ],
      customers: [],
      gcash: [],
      eload: [],
      expenses: [{ id: 'inside-expense', createdAt: '2026-11-21T12:00:00+08:00', amountCentavos: 500 }],
      creditDebts: [],
      creditPayments: [],
      stockMovements: [],
      memberships: [],
    }, range)

    expect(snapshot.kpis.totalSalesCentavos).toBe(2500)
    expect(snapshot.kpis.completedTransactions).toBe(1)
    expect(snapshot.kpis.expensesCentavos).toBe(500)
    expect(snapshot.records.sales.map((sale) => sale.id)).toEqual(['inside'])
    expect(snapshot.charts.dailySeries.reduce((sum, day) => sum + day.salesCentavos, 0)).toBe(2500)
    expect(snapshot.charts.dailySeries.reduce((sum, day) => sum + day.expensesCentavos, 0)).toBe(500)
  })

  it('excludes pending offline GCash and sales records from authoritative confirmed cloud totals', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    const snap = computeAnalyticsSnapshot({
      isOwner: true,
      online: true,
      pendingCount: 2,
      products: [],
      sales: [
        { id: 's-ok', actorId: 'cashier-1', createdAt: '2026-11-23T09:00:00+08:00', totalCentavos: 10000, discountCentavos: 0, paymentMethod: 'cash', syncStatus: 'SYNCED', items: [] },
        { id: 's-pend', actorId: 'cashier-1', createdAt: '2026-11-23T09:30:00+08:00', totalCentavos: 5000, discountCentavos: 0, paymentMethod: 'cash', syncStatus: 'LOCAL_PENDING', items: [] },
      ],
      customers: [],
      gcash: [
        { id: 'g-ok', kind: 'cash-in', name: 'EL***A D.', amountCentavos: 100000, serviceFeeCentavos: 1000, reference: '0011', transactionAt: '2026-11-23T09:00:00+08:00', syncStatus: 'SYNCED' },
        { id: 'g-pend', kind: 'cash-in', name: 'Pending', amountCentavos: 50000, serviceFeeCentavos: 500, reference: '0022', transactionAt: '2026-11-23T09:15:00+08:00', syncStatus: 'PENDING_SYNC' },
      ],
      eload: [],
      expenses: [],
      creditDebts: [],
      creditPayments: [],
      stockMovements: [],
      memberships: [],
    }, range)

    expect(snap.kpis.totalSalesCentavos).toBe(10000)
    expect(snap.pendingSalesCount).toBe(1)
    expect(snap.pendingSalesCentavos).toBe(5000)
    expect(snap.kpis.gcashCashInCentavos).toBe(100000)
    expect(snap.kpis.gcashServiceFeesCentavos).toBe(1000)
    expect(snap.pendingGcashCount).toBe(1)
    expect(snap.isDraft).toBe(true)
  })

  it('includes pending-status records in local-only analytics without reporting them as awaiting cloud sync', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    const snap = computeAnalyticsSnapshot({
      hosted: false,
      isOwner: true,
      online: true,
      pendingCount: 3,
      products: [],
      sales: [
        { id: 'local-sale', createdAt: '2026-11-23T09:00:00+08:00', totalCentavos: 5000, discountCentavos: 0, paymentMethod: 'cash', syncStatus: 'LOCAL_PENDING', items: [] },
      ],
      customers: [],
      gcash: [
        { id: 'local-gcash', kind: 'cash-in', amountCentavos: 10000, serviceFeeCentavos: 500, transactionAt: '2026-11-23T09:15:00+08:00', syncStatus: 'PENDING_SYNC' },
      ],
      eload: [
        { id: 'local-eload', kind: 'Globe', amountCentavos: 2500, earningsCentavos: 200, createdAt: '2026-11-23T09:30:00+08:00', syncStatus: 'LOCAL_PENDING' },
      ],
      expenses: [
        { id: 'local-expense', amountCentavos: 1000, createdAt: '2026-11-23T09:45:00+08:00', syncStatus: 'PENDING_SYNC' },
      ],
      creditDebts: [],
      creditPayments: [],
      stockMovements: [],
      memberships: [],
    }, range)

    expect(snap.localOnly).toBe(true)
    expect(snap.kpis.totalSalesCentavos).toBe(5000)
    expect(snap.kpis.gcashCashInCentavos).toBe(10000)
    expect(snap.kpis.eloadSalesCentavos).toBe(2500)
    expect(snap.kpis.expensesCentavos).toBe(1000)
    expect(snap.confirmedSalesCount).toBe(1)
    expect(snap.pendingSalesCount).toBe(0)
    expect(snap.pendingGcashCount).toBe(0)
    expect(snap.records.confirmedSales).toHaveLength(1)
    expect(snap.isDraft).toBe(true)
  })

  it('enforces store-scoped appRecords and Cashier isolation in loadStoreAnalyticsDataset', async () => {
    await putStoreCatalogRecord({
      id: 'p1',
      storeId: 'store-1',
      name: 'KOPIKO',
      costCentavos: 1300,
      stockBase: 10,
      units: [{ id: 'u1', label: 'pc', factor: 1, priceCentavos: 1500 }],
    }, owner)
    await putStoreSale({
      id: 'sale-owner',
      storeId: 'store-1',
      userId: owner.id,
      createdAt: '2026-11-23T08:00:00+08:00',
      totalCentavos: 1500,
      paymentMethod: 'cash',
      items: [{ productId: 'p1', quantity: 1, conversionFactor: 1, subtotalCentavos: 1500 }],
    }, owner)
    await putStoreSale({
      id: 'sale-cashier',
      storeId: 'store-1',
      userId: cashier.id,
      createdAt: '2026-11-23T09:00:00+08:00',
      totalCentavos: 3000,
      paymentMethod: 'cash',
      items: [{ productId: 'p1', quantity: 2, conversionFactor: 1, subtotalCentavos: 3000 }],
    }, cashier)
    await addScopedRecord('appRecords', {
      type: 'expense',
      name: 'Electricity',
      amountCentavos: 12000,
      createdAt: '2026-11-23T08:30:00+08:00',
    }, owner)

    const cashierRecords = await getStoreAppRecords(cashier)
    expect(cashierRecords.some((r) => r.type === 'expense')).toBe(false)

    const cashierDataset = await loadStoreAnalyticsDataset({ user: cashier, client: null })
    expect(cashierDataset.isOwner).toBe(false)
    expect(cashierDataset.sales).toHaveLength(1)
    expect(cashierDataset.sales[0].id).toBe('sale-cashier')
    expect(cashierDataset.expenses).toHaveLength(0)
    expect(cashierDataset.products[0]).not.toHaveProperty('costCentavos')

    const ownerDataset = await loadStoreAnalyticsDataset({ user: owner, client: null })
    expect(ownerDataset.isOwner).toBe(true)
    expect(ownerDataset.sales).toHaveLength(2)
    expect(ownerDataset.expenses).toHaveLength(1)
  })

  it('deduplicates local and shared copies of a sale using their operation identifier', async () => {
    await addScopedRecord('transactions', {
      id: 'legacy-sale-copy',
      operationId: 'sale-operation-1',
      createdAt: '2026-11-23T09:00:00+08:00',
      totalCentavos: 2500,
      paymentMethod: 'cash',
      items: [],
    }, owner)
    await putStoreSale({
      id: 'shared-sale-copy',
      operationId: 'sale-operation-1',
      storeId: owner.storeId,
      userId: owner.id,
      createdAt: '2026-11-23T09:00:00+08:00',
      totalCentavos: 2500,
      paymentMethod: 'cash',
      items: [],
    }, owner)

    const sales = await getStoreSales(owner)
    expect(sales).toHaveLength(1)
    expect(sales[0].operationId).toBe('sale-operation-1')
  })

  it('excludes pending offline E-Load from eloadByNetwork and exposes confirmed-only arrays matching KPI totals', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    const snap = computeAnalyticsSnapshot({
      isOwner: true,
      online: true,
      pendingCount: 1,
      products: [],
      sales: [
        { id: 's1', actorId: 'owner-1', createdAt: '2026-11-23T08:00:00+08:00', totalCentavos: 5000, discountCentavos: 0, paymentMethod: 'cash', syncStatus: 'SYNCED', items: [] },
        { id: 's2', actorId: 'owner-1', createdAt: '2026-11-23T09:00:00+08:00', totalCentavos: 2500, discountCentavos: 0, paymentMethod: 'cash', syncStatus: 'PENDING_SYNC', items: [] },
      ],
      customers: [],
      gcash: [],
      eload: [
        { id: 'e1', kind: 'Globe', name: '0917', amountCentavos: 10000, costCentavos: 9800, earningsCentavos: 200, createdAt: '2026-11-23T08:10:00+08:00', syncStatus: 'SYNCED' },
        { id: 'e2', kind: 'Globe', name: '0917', amountCentavos: 5000, costCentavos: 4900, earningsCentavos: 100, createdAt: '2026-11-23T09:10:00+08:00', syncStatus: 'LOCAL_PENDING' },
      ],
      expenses: [],
      creditDebts: [],
      creditPayments: [],
      stockMovements: [],
      memberships: [],
    }, range)

    expect(snap.kpis.eloadSalesCentavos).toBe(10000)
    expect(snap.charts.eloadByNetwork[0].amountCentavos).toBe(10000)
    expect(snap.charts.eloadByNetwork[0].count).toBe(1)
    expect(snap.records.confirmedSales).toHaveLength(1)
    expect(snap.records.confirmedEload).toHaveLength(1)
  })

  it('loads Cashier own cloud-synced GCash and E-Load metrics across devices while filtering out other actors', async () => {
    vi.stubEnv('VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS', 'true')
    const cloudTables = {
      gcash: [
        { id: 'g-c1', store_id: 'store-1', operation_id: 'op-g1', tx_type: 'cash_in', customer_name: 'Maria', mobile_number: '0917', principal_amount: 500, service_fee: 10, reference_number: 'REF1', occurred_at: '2026-11-27T08:00:00+08:00', actor_id: cashier.id, created_at: '2026-11-27T08:00:00+08:00' },
        { id: 'g-other', store_id: 'store-1', operation_id: 'op-g2', tx_type: 'cash_out', customer_name: 'Pedro', mobile_number: '0918', principal_amount: 900, service_fee: 20, reference_number: 'REF2', occurred_at: '2026-11-27T09:00:00+08:00', actor_id: 'other-cashier', created_at: '2026-11-27T09:00:00+08:00' },
      ],
      eload: [
        { id: 'e-c1', store_id: 'store-1', operation_id: 'op-e1', network: 'Smart', mobile_number: '0999', load_amount: 48, service_fee: 2, total_charged: 50, reference_number: 'ER1', actor_id: cashier.id, created_at: '2026-11-27T08:15:00+08:00' },
        { id: 'e-other', store_id: 'store-1', operation_id: 'op-e2', network: 'Globe', mobile_number: '0917', load_amount: 95, service_fee: 5, total_charged: 100, reference_number: 'ER2', actor_id: owner.id, created_at: '2026-11-27T08:30:00+08:00' },
      ],
    }
    const mockClient = {
      from: (table) => ({
        select: () => ({
          eq: () => {
            const payload = Promise.resolve({ data: cloudTables[table] || [], error: null })
            payload.limit = () => payload
            return payload
          },
        }),
      }),
    }

    try {
      const cashierDataset = await loadStoreAnalyticsDataset({ user: cashier, client: mockClient, forceRefresh: true })
      expect(cashierDataset.gcash).toHaveLength(1)
      expect(cashierDataset.gcash[0].reference).toBe('REF1')
      expect(cashierDataset.eload).toHaveLength(1)
      expect(cashierDataset.eload[0].reference).toBe('ER1')

      const range = resolveDateRange('today', '', '', new Date('2026-11-27T10:00:00+08:00'))
      const snap = computeAnalyticsSnapshot(cashierDataset, range)
      expect(snap.kpis.gcashCashInCentavos).toBe(50000)
      expect(snap.kpis.gcashServiceFeesCentavos).toBe(1000)
      expect(snap.kpis.eloadSalesCentavos).toBe(5000)
      expect(snap.kpis.expensesCentavos).toBeNull()

      const ownerDataset = await loadStoreAnalyticsDataset({ user: owner, client: mockClient, forceRefresh: true })
      expect(ownerDataset.gcash).toHaveLength(2)
      expect(ownerDataset.eload).toHaveLength(2)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
