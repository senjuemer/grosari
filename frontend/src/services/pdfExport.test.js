import { describe, expect, it } from 'vitest'
import { resolveDateRange } from './analyticsData'
import { buildPdfFilename, formatPdfPeso, generateBusinessReportPdf, PDF_REPORT_TYPES } from './pdfExport'

const baseDataset = (isOwner = true, overrides = {}) => ({
  isOwner,
  online: true,
  isOffline: false,
  pendingCount: 0,
  lastSyncedAt: '2026-11-23T00:00:00Z',
  store: { id: 'store-1', name: "Emer's Store", address: 'Manila', contact: '09171234567' },
  products: [
    { id: 'p1', name: 'KOPIKO Blanca', sku: 'SKU-1', barcode: '4801', category: 'Coffee', costCentavos: isOwner ? 1300 : null, stockBase: 8, reorderLevel: 10, baseUnit: 'pc', units: [{ priceCentavos: 1500 }] },
  ],
  sales: [
    {
      id: 's1',
      storeId: 'store-1',
      actorId: 'cashier-1',
      cashier: { id: 'cashier-1', name: 'Noemi Esmenda' },
      receiptNumber: 'R-20261123-01',
      createdAt: '2026-11-23T08:00:00+08:00',
      subtotalCentavos: 3000,
      discountCentavos: 0,
      totalCentavos: 3000,
      paymentMethod: 'cash',
      syncStatus: 'SYNCED',
      items: [{ productId: 'p1', name: 'KOPIKO Blanca', quantity: 2, conversionFactor: 1, subtotalCentavos: 3000, ...(isOwner ? { baseCostCentavos: 1300 } : {}) }],
    },
  ],
  customers: [{ id: 'c1', name: 'Ana Cruz', contact: '0917', address: 'Manila', source: 'cloud' }],
  gcash: [{ id: 'g1', kind: 'cash-in', name: 'Juan', phone: '0918', amountCentavos: 50000, serviceFeeCentavos: 1000, reference: 'REF123', transactionAt: '2026-11-23T08:15:00+08:00', createdAt: '2026-11-23T08:15:00+08:00', source: 'local' }],
  eload: [{ id: 'e1', kind: 'Globe', name: '09171112222', amountCentavos: 5000, costCentavos: 4800, earningsCentavos: 200, createdAt: '2026-11-23T08:20:00+08:00', source: 'local' }],
  expenses: isOwner ? [{ id: 'ex1', kind: 'Supplies', name: 'Ice', amountCentavos: 1500, createdAt: '2026-11-23T08:25:00+08:00', source: 'local' }] : [],
  creditDebts: [{ id: 'd1', customerId: 'c1', customerName: 'Ana Cruz', amountCentavos: 10000, createdAt: '2026-11-23T07:00:00+08:00' }],
  creditPayments: [{ id: 'cp1', customerId: 'c1', customerName: 'Ana Cruz', amountCentavos: 2500, method: 'cash', createdAt: '2026-11-23T08:30:00+08:00' }],
  stockMovements: [],
  memberships: isOwner ? [{ user_id: 'cashier-1', display_name: 'Noemi Esmenda', role: 'cashier', status: 'active' }] : [],
  ...overrides,
})

describe('pdfExport report generator', () => {
  it('formats Philippine Peso values safely for PDF text', () => {
    expect(formatPdfPeso(125050)).toBe('PHP 1,250.50')
    expect(formatPdfPeso(null)).toBe('N/A')
  })

  it('builds consistent filenames per report type and date range', () => {
    const range = resolveDateRange('today', '', '', new Date('2026-11-23T10:00:00+08:00'))
    expect(buildPdfFilename('complete', range)).toBe('Grosari_Complete_Business_Report_2026-11.pdf')
    expect(buildPdfFilename('employees', range)).toBe('Grosari_Employee_Sales_Report_2026-11.pdf')
  })

  it('generates all 7 Owner PDF report types cleanly with matching totals', async () => {
    const dataset = baseDataset(true)
    const range = resolveDateRange('last30', '', '', new Date('2026-11-23T10:00:00+08:00'))

    for (const type of PDF_REPORT_TYPES) {
      const result = await generateBusinessReportPdf({
        dataset,
        range,
        options: { reportType: type.id, includeCharts: false, includeTables: true, includeComparison: true },
      })
      expect(result.blob).toBeInstanceOf(Blob)
      expect(result.blob.size).toBeGreaterThan(1000)
      expect(result.snapshot.kpis.totalSalesCentavos).toBe(3000)
      expect(result.snapshot.isDraft).toBe(false)
    }
  })

  it('marks offline or pending reports as Local / Cached Draft and blocks Cashier access to Owner-only reports', async () => {
    const dataset = baseDataset(false, { online: false, pendingCount: 1 })
    const range = resolveDateRange('last30', '', '', new Date('2026-11-23T10:00:00+08:00'))

    const result = await generateBusinessReportPdf({
      dataset,
      range,
      options: { reportType: 'employees', includeCharts: false, includeTables: true },
    })

    // Cashier requesting Owner-only employees report safely falls back to sales report
    expect(result.filename).toContain('Sales_Report')
    expect(result.snapshot.isDraft).toBe(true)
    expect(result.snapshot.kpis.grossProfitCentavos).toBeNull()
    expect(result.snapshot.kpis.expensesCentavos).toBeNull()
  })

  it('excludes pending offline sales/gcash from PDF totals and preserves manual Sales/Inventory focus', async () => {
    const dataset = baseDataset(true, {
      sales: [
        ...baseDataset(true).sales,
        {
          id: 's-pend',
          storeId: 'store-1',
          actorId: 'cashier-1',
          receiptNumber: 'R-PEND',
          createdAt: '2026-11-23T09:00:00+08:00',
          subtotalCentavos: 9000,
          discountCentavos: 0,
          totalCentavos: 9000,
          paymentMethod: 'cash',
          syncStatus: 'PENDING_SYNC',
          items: [],
        },
      ],
    })
    const range = resolveDateRange('last30', '', '', new Date('2026-11-23T10:00:00+08:00'))

    const salesOnly = await generateBusinessReportPdf({
      dataset,
      range,
      options: { reportType: 'sales', includeCharts: false, includeTables: true },
    })
    expect(salesOnly.filename).toContain('Sales_Report')
    expect(salesOnly.snapshot.kpis.totalSalesCentavos).toBe(3000)
    expect(salesOnly.snapshot.pendingSalesCount).toBe(1)

    const inventoryOnly = await generateBusinessReportPdf({
      dataset,
      range,
      options: { reportType: 'inventory', includeCharts: false, includeTables: true },
    })
    expect(inventoryOnly.filename).toContain('Inventory_Report')
    expect(inventoryOnly.snapshot.kpis.inventoryValueCentavos).toBe(10400) // 8 * 1300
  })

  it('includes local-only sales in PDF totals without labeling them as pending cloud sync', async () => {
    const dataset = baseDataset(true, {
      hosted: false,
      sales: baseDataset(true).sales.map((sale) => ({ ...sale, syncStatus: 'LOCAL_PENDING' })),
    })
    const range = resolveDateRange('last30', '', '', new Date('2026-11-23T10:00:00+08:00'))

    const result = await generateBusinessReportPdf({
      dataset,
      range,
      options: { reportType: 'sales', includeCharts: false, includeTables: true },
    })

    expect(result.snapshot.localOnly).toBe(true)
    expect(result.snapshot.kpis.totalSalesCentavos).toBe(3000)
    expect(result.snapshot.pendingSalesCount).toBe(0)
    expect(result.snapshot.records.confirmedSales).toHaveLength(1)
  })
})
