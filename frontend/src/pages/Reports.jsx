import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  FileDown,
  Package,
  RefreshCw,
  Search,
  Smartphone,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import DateRangeDropdown from '../components/common/DateRangeDropdown'
import { useAuth } from '../context/AuthContext'
import { formatPeso } from '../utils/currency'
import { BUSINESS_TIME_ZONE } from '../utils/businessDateTime'
import { useStoreProfile } from '../services/storeProfile'
import {
  computeAnalyticsSnapshot,
  loadStoreAnalyticsDataset,
  resolveDateRange,
} from '../services/analyticsData'

const AnalyticsCharts = lazy(() => import('../components/reports/AnalyticsCharts'))
const ExportPdfModal = lazy(() => import('../components/reports/ExportPdfModal'))

function KpiSparkline({ values = [], stroke = '#047857' }) {
  if (!Array.isArray(values) || values.length < 2) {
    return <div className="h-8 w-20 rounded bg-slate-50" aria-hidden="true" />
  }
  const width = 84
  const height = 30
  const max = Math.max(1, ...values)
  const min = Math.min(0, ...values)
  const span = Math.max(1, max - min)
  const points = values
    .map((val, idx) => {
      const x = (idx / (values.length - 1)) * width
      const y = height - 3 - ((val - min) / span) * (height - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0 overflow-visible" aria-hidden="true">
      <polyline fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={points} />
    </svg>
  )
}

function DeltaPill({ value, invert = false }) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return <span className="text-[11px] font-semibold text-slate-400">No prior baseline</span>
  }
  const positive = invert ? value <= 0 : value >= 0
  const Icon = value >= 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${positive ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
      <Icon size={12} />
      {value > 0 ? `+${value}%` : `${value}%`}
    </span>
  )
}

const REPORT_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'sales', label: 'Sales & Transactions' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'services', label: 'GCash Services' },
  { id: 'utang', label: 'Utang & Customers' },
  { id: 'staff', label: 'Employees & Expenses' },
]

export default function Reports() {
  const { user } = useAuth()
  const storeProfile = useStoreProfile(user)
  const [preset, setPreset] = useState('today')
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')
  const [activeTab, setActiveTab] = useState('overview')
  const [dataset, setDataset] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pdfOpen, setPdfOpen] = useState(false)

  // Sales drill-down controls with debounced search
  const [salesQuery, setSalesQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [salesMethodFilter, setSalesMethodFilter] = useState('all')
  const [salesSortBy, setSalesSortBy] = useState('date_desc')
  const [salesPage, setSalesPage] = useState(1)
  const [selectedSale, setSelectedSale] = useState(null)
  const PAGE_SIZE = 10

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(salesQuery), 180)
    return () => clearTimeout(timer)
  }, [salesQuery])

  const range = useMemo(() => resolveDateRange(preset, customStart, customEnd), [preset, customStart, customEnd])

  const loadReports = useCallback(async ({ syncFirst = false } = {}) => {
    if (!user?.storeId) {
      setLoading(false)
      return
    }
    if (syncFirst) setRefreshing(true)
    setLoadError('')
    try {
      const loadedDataset = await loadStoreAnalyticsDataset({ user, forceRefresh: syncFirst })
      setDataset(loadedDataset)
    } catch (error) {
      setLoadError(`Could not load report data: ${error.message || 'unknown error'}.`)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [user])

  useEffect(() => {
    void loadReports()
    const onSync = () => { void loadReports() }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    window.addEventListener('grosari:store-profile-updated', onSync)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
      window.removeEventListener('grosari:store-profile-updated', onSync)
    }
  }, [loadReports])

  const snapshot = useMemo(() => (dataset ? computeAnalyticsSnapshot(dataset, range) : null), [dataset, range])
  const localOnly = dataset?.hosted === false
  const isOwner = snapshot?.isOwner ?? (user?.storeRole === 'owner' || user?.role === 'admin')
  const kpis = useMemo(() => snapshot?.kpis || {
    totalSalesCentavos: 0,
    totalSalesChange: null,
    completedTransactions: 0,
    transactionsChange: null,
    avgTransactionCentavos: 0,
    avgTransactionChange: null,
    totalDiscountsCentavos: 0,
    grossProfitCentavos: null,
    hasReliableCostData: false,
    costCoveragePercent: 0,
    expensesCentavos: 0,
    expensesChange: null,
    netProfitCentavos: null,
    outstandingUtangCentavos: 0,
    creditCollectionsCentavos: 0,
    gcashCashInCentavos: 0,
    gcashCashOutCentavos: 0,
    gcashServiceFeesCentavos: 0,
    gcashServiceFeesChange: null,
    gcashCount: 0,
    eloadSalesCentavos: 0,
    eloadSalesChange: null,
    eloadCount: 0,
    lowStockCount: 0,
    outOfStockCount: 0,
    totalProducts: 0,
    inventoryValueCentavos: null,
    activeCashiers: 0,
  }, [snapshot])

  const dailySeries = useMemo(() => snapshot?.charts?.dailySeries || [], [snapshot])
  const defaultPdfType = useMemo(() => {
    if (activeTab === 'sales') return 'sales'
    if (activeTab === 'inventory' && isOwner) return 'inventory'
    if (activeTab === 'services') return 'gcash'
    if (activeTab === 'utang') return 'utang'
    if (activeTab === 'staff' && isOwner) return 'employees'
    return 'complete'
  }, [activeTab, isOwner])

  const filteredSalesRows = useMemo(() => {
    const base = snapshot?.records?.sales || []
    const q = debouncedQuery.trim().toLowerCase()
    const matched = base.filter((sale) => {
      if (salesMethodFilter !== 'all' && sale.paymentMethod !== salesMethodFilter) return false
      if (!q) return true
      const itemNames = (sale.items || []).map((i) => i.name).join(' ')
      return `${sale.receiptNumber || ''} ${sale.cashier?.name || ''} ${sale.customerName || ''} ${itemNames}`.toLowerCase().includes(q)
    })
    return [...matched].sort((a, b) => {
      if (salesSortBy === 'amount_desc') return (b.totalCentavos || 0) - (a.totalCentavos || 0)
      if (salesSortBy === 'amount_asc') return (a.totalCentavos || 0) - (b.totalCentavos || 0)
      if (salesSortBy === 'date_asc') return String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    })
  }, [snapshot, debouncedQuery, salesMethodFilter, salesSortBy])

  const totalSalesPages = Math.max(1, Math.ceil(filteredSalesRows.length / PAGE_SIZE))
  const pagedSalesRows = useMemo(
    () => filteredSalesRows.slice((salesPage - 1) * PAGE_SIZE, salesPage * PAGE_SIZE),
    [filteredSalesRows, salesPage],
  )

  useEffect(() => { setSalesPage(1) }, [salesQuery, salesMethodFilter, salesSortBy, preset])

  const kpiCards = useMemo(() => [
    {
      label: 'Total Sales',
      value: formatPeso(kpis.totalSalesCentavos),
      sub: `${kpis.completedTransactions} completed sales · Discounts ${formatPeso(kpis.totalDiscountsCentavos)}`,
      delta: kpis.totalSalesChange,
      spark: dailySeries.map((d) => d.salesPesos),
      stroke: '#047857',
    },
    {
      label: 'Number of Transactions',
      value: String(kpis.completedTransactions),
      sub: localOnly
        ? 'Completed in this browser profile'
        : `${snapshot?.confirmedSalesCount || 0} synced · ${snapshot?.pendingSalesCount || 0} pending`,
      delta: kpis.transactionsChange,
      spark: dailySeries.map((d) => d.transactions),
      stroke: '#0284c7',
    },
    {
      label: 'Average Sale',
      value: formatPeso(kpis.avgTransactionCentavos),
      sub: 'Average completed sale for this period',
      delta: kpis.avgTransactionChange,
      spark: dailySeries.map((d) => d.avgSalePesos),
      stroke: '#0284c7',
    },
    ...(isOwner ? [
      {
        label: 'Total Expenses',
        value: formatPeso(kpis.expensesCentavos),
        sub: kpis.expenseToSalesRatio != null ? `${kpis.expenseToSalesRatio}% of product sales` : 'Store operating costs',
        delta: kpis.expensesChange,
        invertDelta: true,
        spark: dailySeries.map((d) => d.expensesPesos),
        stroke: '#e11d48',
      },
    ] : []),
    {
      label: 'Inventory Health',
      value: `${kpis.totalProducts} SKUs`,
      sub: `${kpis.outOfStockCount || 0} out of stock · ${kpis.lowStockCount} low stock`,
      delta: null,
      spark: [],
      stroke: '#475569',
    },
  ], [kpis, dailySeries, localOnly, snapshot?.confirmedSalesCount, snapshot?.pendingSalesCount, isOwner])

  if (!loading && !dataset) {
    return (
      <main className="mx-auto max-w-[1440px] p-4 lg:p-8">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-8">
          <h1 className="text-2xl font-black text-slate-950">Reports &amp; Analytics</h1>
          <p role="alert" className="mt-3 text-sm text-rose-700">
            {loadError || 'Report data is unavailable.'}
          </p>
          <button type="button" onClick={() => void loadReports()} className="mt-4 min-h-11 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white">
            Retry
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="mx-auto max-w-[1440px] p-4 lg:p-8">
      {/* Header matching modern Dashboard design */}
      <header className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-sari-50 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-sari-700">
                {storeProfile?.storeName || dataset?.store?.name || user?.storeName || 'Store'}
              </span>
              {localOnly ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                  <AlertTriangle size={12} /> Local-only · not shared across devices
                </span>
              ) : snapshot?.isDraft ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                  <AlertTriangle size={12} /> {snapshot.isOffline ? 'Offline Cache' : `${snapshot.pendingCount} Pending Sync`}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                  <CheckCircle2 size={12} /> Cloud Synced
                </span>
              )}
            </div>
            <h1 className="mt-2 text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">
              Reports &amp; Analytics
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              Period: <strong className="text-slate-700">{range.label}</strong>
              {' · '}{localOnly
                ? 'Analytics reflect records stored in this browser profile.'
                : 'Synchronized store analytics, ledger drill-downs, and PDF reporting.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadReports({ syncFirst: true })}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin text-sari-700' : ''} />
              <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => setPdfOpen(true)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-sari-700 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-sari-800"
            >
              <FileDown size={15} />
              <span>Export PDF</span>
            </button>
          </div>
        </div>

        {/* Date Filter Bar */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
          <DateRangeDropdown
            preset={preset}
            customStart={customStart}
            customEnd={customEnd}
            onPresetChange={setPreset}
            onCustomStartChange={setCustomStart}
            onCustomEndChange={setCustomEnd}
          />
        </div>
      </header>

      {loadError && <p role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{loadError}</p>}

      {/* High-Contrast Financial Highlight Cards */}
      {snapshot && (
        <section className="mb-4 grid gap-3 sm:grid-cols-3" aria-label="Financial highlights">
          <article className="rounded-2xl bg-gradient-to-br from-sari-700 to-emerald-800 p-4 text-white shadow-soft">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-100">Total Revenue</p>
            <p className="mt-1 text-2xl font-black tabular-nums">{formatPeso(kpis.totalSalesCentavos)}</p>
            <p className="mt-1 text-[11px] text-emerald-100/90">{kpis.completedTransactions} completed transactions</p>
          </article>
          <article className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 shadow-sm">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-sky-800">GCash Fees Earned</p>
            <p className="mt-1 text-2xl font-black tabular-nums text-sky-950">{formatPeso(kpis.gcashServiceFeesCentavos)}</p>
            <p className="mt-1 text-[11px] text-sky-800">{kpis.gcashCount || 0} GCash transactions</p>
          </article>
          <article className="rounded-2xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-amber-800">Utang Collected</p>
            <p className="mt-1 text-2xl font-black tabular-nums text-amber-950">{formatPeso(kpis.creditCollectionsCentavos)}</p>
            <p className="mt-1 text-[11px] text-amber-800">Outstanding: {formatPeso(kpis.outstandingUtangCentavos)}</p>
          </article>
        </section>
      )}

      {/* KPI Grid */}
      {loading && !dataset ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-2xl bg-slate-200/70" />
          ))}
        </div>
      ) : (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {kpiCards.map((card) => (
            <article key={card.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{card.label}</p>
                  <p className="mt-1.5 truncate text-xl font-black tabular-nums text-slate-900 sm:text-2xl">{card.value}</p>
                </div>
                <KpiSparkline values={card.spark} stroke={card.stroke} />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                <span className="text-[11px] text-slate-500">{card.sub}</span>
                <DeltaPill value={card.delta} invert={card.invertDelta} />
              </div>
            </article>
          ))}
        </section>
      )}

      {/* Report Navigation Tabs */}
      <nav className="scrollbar-hide mt-6 flex gap-2 overflow-x-auto pb-1" aria-label="Report sections">
        {REPORT_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`shrink-0 rounded-xl border px-4 py-2.5 text-xs font-bold transition ${activeTab === tab.id
              ? 'border-sari-700 bg-sari-700 text-white shadow-sm'
              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* TAB 1: OVERVIEW & TRENDS */}
      {activeTab === 'overview' && (
        <div className="mt-4 space-y-6">
          <Suspense fallback={<div className="h-72 animate-pulse rounded-2xl bg-slate-200/70" />}>
            <AnalyticsCharts snapshot={snapshot} />
          </Suspense>

          {/* Top Selling Products */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-black text-slate-900">
                <TrendingUp size={18} className="text-sari-700" />
                Top-selling products
              </h2>
              <span className="text-xs font-semibold text-slate-400">{range.label}</span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {snapshot?.charts?.topProducts?.length ? snapshot.charts.topProducts.slice(0, 8).map((item, index) => (
                <div key={item.name} className="flex items-center gap-3 rounded-xl bg-slate-50/70 px-3 py-2.5">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-sari-50 text-xs font-black tabular-nums text-sari-700">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-slate-800">{item.name}</p>
                    <p className="text-[11px] tabular-nums text-slate-500">{item.quantity} units sold</p>
                  </div>
                  <p className="text-sm font-black tabular-nums text-slate-900">{formatPeso(item.revenueCentavos)}</p>
                </div>
              )) : (
                <p className="col-span-full py-10 text-center text-sm text-slate-500">Complete sales to populate top-selling products.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: SEARCHABLE / SORTABLE / PAGINATED SALES TRANSACTIONS */}
      {activeTab === 'sales' && (
        <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-black text-slate-900">Transaction Drill-Down</h2>
              <p className="text-xs text-slate-500 tabular-nums">{filteredSalesRows.length} matching transactions</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <label className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                <Search size={14} className="text-slate-400" />
                <input
                  value={salesQuery}
                  onChange={(e) => setSalesQuery(e.target.value)}
                  placeholder="Receipt, cashier, or item…"
                  className="w-40 text-base outline-none sm:w-52 sm:text-xs"
                />
              </label>
              <select
                value={salesMethodFilter}
                onChange={(e) => setSalesMethodFilter(e.target.value)}
                className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-2 text-base font-semibold outline-none sm:text-xs"
              >
                <option value="all">All payments</option>
                <option value="cash">Cash</option>
                <option value="gcash">GCash</option>
                <option value="credit">Utang / Credit</option>
              </select>
              <select
                value={salesSortBy}
                onChange={(e) => setSalesSortBy(e.target.value)}
                className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-2 text-base font-semibold outline-none sm:text-xs"
              >
                <option value="date_desc">Newest first</option>
                <option value="date_asc">Oldest first</option>
                <option value="amount_desc">Highest amount</option>
                <option value="amount_asc">Lowest amount</option>
              </select>
            </div>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="py-2.5 pr-3">Receipt</th>
                  <th className="py-2.5 pr-3">Date &amp; Time</th>
                  <th className="py-2.5 pr-3">Cashier</th>
                  <th className="py-2.5 pr-3">Items</th>
                  <th className="py-2.5 pr-3">Payment</th>
                  <th className="py-2.5 pr-3">Status</th>
                  <th className="py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedSalesRows.length ? pagedSalesRows.map((sale) => (
                  <tr
                    key={sale.id}
                    onClick={() => setSelectedSale(sale)}
                    className="cursor-pointer hover:bg-slate-50/90"
                  >
                    <td className="py-3 pr-3 font-bold text-sari-700 underline-offset-2 hover:underline">{sale.receiptNumber || sale.id?.slice(0, 8)}</td>
                    <td className="py-3 pr-3 text-slate-600">{new Date(sale.createdAt).toLocaleString('en-PH', { timeZone: BUSINESS_TIME_ZONE })}</td>
                    <td className="py-3 pr-3 text-slate-700">{sale.cashier?.name || 'Store Operator'}</td>
                    <td className="max-w-52 truncate py-3 pr-3 text-slate-500">
                      {(sale.items || []).map((i) => `${i.quantity}x ${i.name}`).join(', ') || '—'}
                    </td>
                    <td className="py-3 pr-3 uppercase font-bold text-slate-700">{sale.paymentMethod === 'credit' ? 'UTANG' : (sale.paymentMethod || 'cash')}</td>
                    <td className="py-3 pr-3">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        localOnly
                          ? 'bg-slate-100 text-slate-700'
                          : sale.syncStatus === 'SYNCED'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                      }`}>
                        {localOnly ? 'Local only' : sale.syncStatus || 'LOCAL'}
                      </span>
                    </td>
                    <td className="py-3 text-right font-black text-slate-900">{formatPeso(sale.totalCentavos)}</td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-sm text-slate-500">No matching transactions for this filter.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {totalSalesPages > 1 && (
            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
              <span className="text-slate-500">Page {salesPage} of {totalSalesPages}</span>
              <div className="flex gap-2">
                <button type="button" disabled={salesPage <= 1} onClick={() => setSalesPage((p) => p - 1)} className="rounded-lg border px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
                <button type="button" disabled={salesPage >= totalSalesPages} onClick={() => setSalesPage((p) => p + 1)} className="rounded-lg border px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: INVENTORY ALERTS & STOCK HEALTH */}
      {activeTab === 'inventory' && (
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="flex items-center gap-2 font-black text-slate-900">
              <Package size={18} className="text-rose-600" />
              Out of stock &amp; Low-stock alerts ({kpis.lowStockCount})
            </h2>
            <div className="mt-4 space-y-2.5">
              {snapshot?.records?.lowStockProducts?.length ? snapshot.records.lowStockProducts.map((p) => {
                const isOut = Number(p.stockBase || 0) <= 0
                return (
                  <div key={p.id} className={`flex items-center justify-between rounded-xl border p-3 ${isOut ? 'border-rose-200 bg-rose-50/40' : 'border-amber-200 bg-amber-50/40'}`}>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-500">{p.category} · {p.reorderLevel && Number(p.reorderLevel) > 0 ? `Threshold: ${p.reorderLevel} ${p.baseUnit}` : 'Threshold not configured'}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-black ${isOut ? 'bg-rose-600 text-white' : 'bg-amber-500 text-white'}`}>
                      {isOut ? 'Out of stock' : `${p.stockBase} ${p.baseUnit} left`}
                    </span>
                  </div>
                )
              }) : (
                <p className="py-8 text-center text-sm text-slate-500">All products are healthy above threshold.</p>
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="font-black text-slate-900">Category stock breakdown</h2>
            <div className="mt-4 space-y-3">
              {snapshot?.charts?.stockByCategory?.length ? snapshot.charts.stockByCategory.map((cat) => (
                <div key={cat.name} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm">
                  <div>
                    <p className="font-bold text-slate-800">{cat.name}</p>
                    <p className="text-xs text-slate-500">{cat.productCount} products · {cat.lowStockCount} low/out</p>
                  </div>
                  <p className="font-black text-slate-900">
                    {isOwner ? formatPeso(cat.valueCentavos || 0) : `${cat.totalStockBase} units`}
                  </p>
                </div>
              )) : (
                <p className="py-8 text-center text-sm text-slate-500">Catalog inventory data is empty.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: GCASH SERVICES */}
      {activeTab === 'services' && (
        <div className="mt-4 space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">GCash Cash In</p>
              <p className="mt-1 text-xl font-black text-emerald-950">{formatPeso(kpis.gcashCashInCentavos)}</p>
            </div>
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">GCash Cash Out</p>
              <p className="mt-1 text-xl font-black text-sky-950">{formatPeso(kpis.gcashCashOutCentavos)}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">GCash Service Fees</p>
              <p className="mt-1 text-xl font-black text-slate-900">{formatPeso(kpis.gcashServiceFeesCentavos)}</p>
            </div>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="flex items-center gap-2 font-black text-slate-900">
              <Smartphone size={18} className="text-sky-600" />
              GCash Cash In / Cash Out ledger
            </h2>
            <div className="mt-4 space-y-2.5">
              {snapshot?.records?.gcash?.length ? snapshot.records.gcash.slice(0, 25).map((record) => {
                const isCashIn = String(record.kind || '').toLowerCase().includes('in')
                const pending = record.syncStatus === 'PENDING_SYNC'
                return (
                  <article key={record.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-bold text-slate-900">{isCashIn ? 'Cash In' : 'Cash Out'} · {record.name}</p>
                        {localOnly ? (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">Local only</span>
                        ) : pending && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Pending sync</span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        {record.phone || 'No mobile'} · Ref {record.reference || '—'}
                        {record.serviceFeeCentavos ? ` · Fee ${formatPeso(record.serviceFeeCentavos)}` : ''}
                      </p>
                    </div>
                    <p className={`shrink-0 font-black ${isCashIn ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {isCashIn ? '+' : '−'} {formatPeso(record.amountCentavos)}
                    </p>
                  </article>
                )
              }) : (
                <p className="py-8 text-center text-sm text-slate-500">No GCash transactions recorded in this period.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 5: UTANG & CUSTOMERS */}
      {activeTab === 'utang' && (
        <div className="mt-4 space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">Outstanding Balance</p>
              <p className="mt-1 text-xl font-black text-amber-950">{formatPeso(kpis.outstandingUtangCentavos)}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Credit Added (Period)</p>
              <p className="mt-1 text-xl font-black text-slate-900">{formatPeso(kpis.creditIssuedCentavos)}</p>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Repayments Collected</p>
              <p className="mt-1 text-xl font-black text-emerald-950">{formatPeso(kpis.creditCollectionsCentavos)}</p>
            </div>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="flex items-center gap-2 font-black text-slate-900">
              <Wallet size={18} className="text-amber-600" />
              Customer Utang Balances &amp; Aging
            </h2>
            <div className="mt-4 space-y-2.5">
              {snapshot?.charts?.utangByCustomer?.length ? (
                snapshot.charts.utangByCustomer.map((u) => (
                  <div key={u.key || u.name} className={`flex items-center justify-between rounded-xl p-3 text-sm ${u.outstandingCentavos > 0 ? 'bg-amber-50/50' : 'bg-slate-50'}`}>
                    <div>
                      <p className="font-bold text-slate-900">{u.name}</p>
                      <p className="text-xs text-slate-500">
                        Issued {formatPeso(u.issuedCentavos)} · Paid {formatPeso(u.paidCentavos)}
                        {u.outstandingCentavos > 0 ? ` · Aging: ${u.agingBucket}` : ' · Settled'}
                      </p>
                    </div>
                    <p className={`font-black ${u.outstandingCentavos > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
                      {formatPeso(u.outstandingCentavos)}
                    </p>
                  </div>
                ))
              ) : (
                <p className="py-8 text-center text-sm text-slate-500">No customer utang balances recorded.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 6: EMPLOYEES & EXPENSES */}
      {activeTab === 'staff' && (
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="flex items-center gap-2 font-black text-slate-900">
              <Users size={18} className="text-sari-700" />
              Employee Sales Attribution
            </h2>
            {isOwner ? (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[420px] text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Employee</th>
                      <th className="py-2 pr-3">Txns</th>
                      <th className="py-2 pr-3">{localOnly ? 'Storage Status' : 'Sync Status'}</th>
                      <th className="py-2 text-right">Total Sales</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot?.records?.employees?.length ? snapshot.records.employees.map((emp) => (
                      <tr key={emp.userId || emp.name}>
                        <td className="py-3 pr-3 font-bold text-slate-900">{emp.name}</td>
                        <td className="py-3 pr-3">{emp.transactions}</td>
                        <td className="py-3 pr-3">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${emp.pendingCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
                            {localOnly ? 'Local only' : emp.pendingCount > 0 ? `${emp.pendingCount} pending` : 'Synced'}
                          </span>
                        </td>
                        <td className="py-3 text-right font-black tabular-nums text-slate-900">{formatPeso(emp.revenueCentavos)}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={4} className="py-8 text-center text-slate-500">No cashier transactions recorded in this period.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="py-8 text-sm text-slate-500">Staff attribution summaries are visible to Store Owners only.</p>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="font-black text-slate-900">Operating Expenses by Category</h2>
            {isOwner ? (
              <div className="mt-4 space-y-2.5">
                {snapshot?.charts?.expensesByCategory?.length ? snapshot.charts.expensesByCategory.map((ex) => (
                  <div key={ex.name} className="flex items-center justify-between rounded-xl bg-rose-50/40 p-3 text-sm">
                    <span className="font-bold text-slate-800">{ex.name} ({ex.count})</span>
                    <span className="font-black tabular-nums text-rose-700">{formatPeso(ex.valueCentavos)}</span>
                  </div>
                )) : (
                  <p className="py-8 text-center text-sm text-slate-500">No operating expenses recorded for this period.</p>
                )}
              </div>
            ) : (
              <p className="py-8 text-sm text-slate-500">Operating expense breakdown is visible to Store Owners only.</p>
            )}
          </section>
        </div>
      )}

      {/* Sale Transaction Detail Modal */}
      {selectedSale && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4">
          <div className="w-full max-w-lg rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Transaction Detail</p>
                <h3 className="text-lg font-black text-slate-900">{selectedSale.receiptNumber || selectedSale.id}</h3>
              </div>
              <button type="button" onClick={() => setSelectedSale(null)} aria-label="Close transaction detail" className="rounded-xl bg-slate-100 p-2">
                <X size={16} />
              </button>
            </div>
            <div className="mt-3 space-y-1 text-xs text-slate-600">
              <p>Date: <strong>{new Date(selectedSale.createdAt).toLocaleString('en-PH', { timeZone: BUSINESS_TIME_ZONE })}</strong></p>
              <p>Staff: <strong>{selectedSale.cashier?.name || 'Store Operator'}</strong> · Payment: <strong className="uppercase">{selectedSale.paymentMethod === 'credit' ? 'Utang / Credit' : selectedSale.paymentMethod}</strong></p>
              {selectedSale.customerName && <p>Customer: <strong>{selectedSale.customerName}</strong></p>}
            </div>
            <div className="mt-3 max-h-56 space-y-2 overflow-y-auto border-y border-slate-100 py-3 text-xs">
              {(selectedSale.items || []).map((item, idx) => (
                <div key={item.key || idx} className="flex justify-between gap-2">
                  <span>{item.quantity} × {item.name} ({item.unitLabel || 'unit'})</span>
                  <span className="font-bold text-slate-900">{formatPeso(item.subtotalCentavos)}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between text-xs text-slate-500"><span>Subtotal</span><span>{formatPeso(selectedSale.subtotalCentavos)}</span></div>
              <div className="flex justify-between text-xs text-slate-500"><span>Discount</span><span>-{formatPeso(selectedSale.discountCentavos || 0)}</span></div>
              <div className="flex justify-between text-base font-black text-slate-900"><span>Total</span><span>{formatPeso(selectedSale.totalCentavos)}</span></div>
              {selectedSale.paymentMethod === 'credit' && (
                <div className="flex justify-between text-xs font-bold text-amber-800">
                  <span>Initial Paid: {formatPeso(selectedSale.initialPaymentCentavos || 0)}</span>
                  <span>Utang Principal: {formatPeso(selectedSale.creditPrincipalCentavos ?? selectedSale.totalCentavos)}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {pdfOpen && (
        <Suspense fallback={null}>
          <ExportPdfModal
            open={pdfOpen}
            onClose={() => setPdfOpen(false)}
            defaultReportType={defaultPdfType}
            defaultPreset={preset}
            defaultCustomStart={customStart}
            defaultCustomEnd={customEnd}
            preloadedDataset={dataset}
          />
        </Suspense>
      )}
    </main>
  )
}
