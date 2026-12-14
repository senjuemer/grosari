import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  CreditCard,
  Package,
  PhilippinePeso,
  ReceiptText,
  RefreshCw,
  ShoppingBasket,
  TrendingUp,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { formatPeso } from '../utils/currency'
import {
  BUSINESS_TIMEZONE,
  computeAnalyticsSnapshot,
  DATE_PRESETS,
  loadStoreAnalyticsDataset,
  resolveDateRange,
} from '../services/analyticsData'
import { isHostedSyncEnabled, syncService } from '../services/sync'
import { useStoreProfile } from '../services/storeProfile'

const DashboardAnalytics = lazy(() => import('../components/analytics/DashboardAnalytics'))

export default function Dashboard() {
  const { user } = useAuth()
  const storeProfile = useStoreProfile(user)
  const isOwner = user?.storeRole === 'owner'
  const hostedSyncEnabled = isHostedSyncEnabled()
  const [preset, setPreset] = useState('last30')
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')
  const [dataset, setDataset] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState('')

  const range = useMemo(
    () => resolveDateRange(preset, customStart, customEnd),
    [preset, customStart, customEnd]
  )

  const loadData = useCallback(async ({ syncFirst = false } = {}) => {
    if (!user?.storeId) return
    setLoadError('')
    let syncError = ''
    if (syncFirst) {
      setRefreshing(true)
      try {
        await syncService.sync(user, { manual: true })
      } catch (error) {
        syncError = `Synchronization failed: ${error.message || 'unknown error'}.`
      }
    }
    try {
      const loaded = await loadStoreAnalyticsDataset({ user, forceRefresh: syncFirst })
      setDataset(loaded)
      setLoadError(syncError)
    } catch (error) {
      setLoadError([
        syncError,
        `Could not load dashboard data: ${error.message || 'unknown error'}.`,
      ].filter(Boolean).join(' '))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [user])

  useEffect(() => {
    void loadData()
    const onSync = () => { void loadData() }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    window.addEventListener('grosari:store-profile-updated', onSync)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
      window.removeEventListener('grosari:store-profile-updated', onSync)
    }
  }, [loadData])

  const snapshot = useMemo(
    () => (dataset ? computeAnalyticsSnapshot(dataset, range) : null),
    [dataset, range]
  )

  const kpis = snapshot?.kpis

  const kpiCards = useMemo(() => {
    if (!kpis) return []
    const items = [
      {
        label: isOwner ? 'Total Sales' : 'My Sales',
        value: formatPeso(kpis.totalSalesCentavos),
        change: kpis.totalSalesChange,
        sub: hostedSyncEnabled
          ? `${snapshot.confirmedSalesCount} synced · ${snapshot.pendingSalesCount} pending`
          : `${kpis.completedTransactions} local transactions`,
        icon: PhilippinePeso,
        color: 'bg-emerald-50 text-emerald-700',
        to: '/sales',
      },
      {
        label: 'Transactions',
        value: kpis.completedTransactions,
        change: kpis.transactionsChange,
        sub: `${kpis.completedTransactions} completed in ${range.label}`,
        icon: ReceiptText,
        color: 'bg-blue-50 text-blue-700',
        to: '/sales',
      },
      {
        label: 'Average Sale',
        value: formatPeso(kpis.avgTransactionCentavos),
        change: kpis.avgTransactionChange,
        sub: 'Average completed sale',
        icon: TrendingUp,
        color: 'bg-teal-50 text-teal-700',
        to: '/sales',
      },
      ...(isOwner ? [{
        label: 'Total Expenses',
        value: formatPeso(kpis.expensesCentavos),
        change: kpis.expensesChange,
        sub: kpis.expenseToSalesRatio != null ? `${kpis.expenseToSalesRatio}% of sales` : 'Recorded expenses',
        icon: CreditCard,
        color: 'bg-rose-50 text-rose-700',
        to: '/expenses',
      }] : []),
      {
        label: 'Low-Stock Products',
        value: kpis.lowStockCount,
        change: null,
        sub: `${kpis.outOfStockCount || 0} out of stock`,
        icon: AlertTriangle,
        color: kpis.lowStockCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700',
        to: isOwner ? '/inventory' : '/pos',
      },
      {
        label: 'Inventory',
        value: `${kpis.totalProducts} products`,
        change: null,
        sub: 'Active product catalog',
        icon: Package,
        color: 'bg-violet-50 text-violet-700',
        to: isOwner ? '/inventory' : '/pos',
      },
    ]
    return items
  }, [hostedSyncEnabled, isOwner, kpis, range.label, snapshot])

  return (
    <main className="mx-auto max-w-[1440px] p-4 lg:p-8">
      {/* Modern Analytics Header */}
      <header className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xs">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-sari-50 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-sari-700">
                {storeProfile?.storeName || dataset?.store?.name || user?.storeName || 'Store'}
              </span>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-600">
                {BUSINESS_TIMEZONE}
              </span>
              {!hostedSyncEnabled ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                  <AlertTriangle size={12} /> Local-only · no cloud sync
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
              {isOwner ? 'Business Dashboard' : 'Shift Summary'}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              Period: <strong className="text-slate-700">{range.label}</strong>
              {hostedSyncEnabled ? (
                <>
                  {' · '}Last synced:{' '}
                  <strong className="text-slate-700">
                    {dataset?.lastSyncedAt ? new Date(dataset.lastSyncedAt).toLocaleString('en-PH', { timeZone: BUSINESS_TIMEZONE }) : 'Not yet recorded'}
                  </strong>
                </>
              ) : (
                <> · Local records are stored in this browser profile and are not shared across devices.</>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => loadData({ syncFirst: hostedSyncEnabled })}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin text-sari-700' : ''} />
              <span>{refreshing ? (hostedSyncEnabled ? 'Syncing…' : 'Refreshing…') : hostedSyncEnabled ? 'Sync & Refresh' : 'Refresh data'}</span>
            </button>
            <Link
              to="/pos"
              className="inline-flex items-center gap-1.5 rounded-xl bg-sari-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-sari-800 shadow-xs"
            >
              <ShoppingBasket size={15} />
              <span>New sale</span>
            </Link>
          </div>
        </div>

        {/* Date Filter Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 mr-1">
              <Calendar size={14} /> Date range:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={preset === p.id}
                  onClick={() => setPreset(p.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${preset === p.id
                    ? 'border-sari-600 bg-sari-700 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="Custom start date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-sari-600"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="Custom end date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-sari-600"
                />
              </div>
            )}
          </div>
          <Link to="/reports" className="inline-flex items-center gap-1 text-xs font-bold text-sari-700 hover:text-sari-800">
            Detailed Reports <ArrowRight size={14} />
          </Link>
        </div>
      </header>

      {loadError && (
        <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span>{loadError}</span>
          {!dataset && <button type="button" onClick={() => void loadData()} className="font-bold underline">Retry</button>}
        </div>
      )}

      {snapshot && (snapshot.pendingSalesCount > 0 || snapshot.pendingGcashCount > 0) && (
        <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
          <span>
            Pending offline transactions ({snapshot.pendingSalesCount} sales · {snapshot.pendingGcashCount} GCash) are excluded from cloud-confirmed totals until synced.
          </span>
          <Link to="/sync" className="font-black text-amber-950 underline">Review in Sync Center</Link>
        </div>
      )}

      {/* KPI Cards Grid */}
      {loading && !snapshot ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-2xl bg-slate-200" />
          ))}
        </div>
      ) : (
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Key Performance Indicators">
          {kpiCards.map((card) => {
            const Icon = card.icon
            const hasChange = card.change !== null && card.change !== undefined
            const positive = card.change > 0
            const negative = card.change < 0
            return (
              <Link
                key={card.label}
                to={card.to}
                className="group rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-sari-200 hover:shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className={`grid h-10 w-10 place-items-center rounded-xl ${card.color}`}>
                    <Icon size={19} />
                  </span>
                  {hasChange && (
                    <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${positive ? 'bg-emerald-50 text-emerald-700' : negative ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-600'
                      }`}>
                      {positive ? <ArrowUpRight size={12} /> : negative ? <ArrowDownRight size={12} /> : null}
                      {positive ? '+' : ''}{card.change}%
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">{card.label}</p>
                <p className="mt-0.5 text-xl font-black text-slate-900 group-hover:text-sari-800">{card.value}</p>
                <p className="mt-1 truncate text-[11px] text-slate-500">{card.sub}</p>
              </Link>
            )
          })}
        </section>
      )}

      {/* Interactive Recharts Analytics Tabs (Lazy Loaded) */}
      {snapshot && (
        <Suspense fallback={<div className="mt-6 h-72 animate-pulse rounded-2xl bg-slate-200" />}>
          <DashboardAnalytics snapshot={snapshot} />
        </Suspense>
      )}

      {/* Owner Cashier & Staff Sales Breakdown (100% Data Consistent) */}
      {isOwner && snapshot && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 lg:p-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <UsersRound size={20} className="text-sari-700" />
                <h2 className="text-lg font-black text-slate-900">Cashier & Staff Sales Breakdown</h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Data-consistent sales totals, transaction volume, and cloud synchronization state per employee for {range.label}.
              </p>
            </div>
            <Link
              to="/settings?section=staff"
              className="inline-flex items-center gap-1.5 rounded-xl border border-sari-200 bg-sari-50/60 px-3.5 py-2 text-xs font-bold text-sari-800 hover:bg-sari-100 transition"
            >
              <span>Manage staff</span>
              <ArrowRight size={14} />
            </Link>
          </div>

          {snapshot.records.employees.length ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {snapshot.records.employees.map((member) => (
                <div
                  key={member.userId}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs hover:border-slate-300 transition"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${member.role === 'owner' ? 'bg-sari-50 text-sari-700' : 'bg-blue-50 text-blue-700'
                        }`}>
                        <UserRound size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-slate-900 truncate">{member.name}</p>
                        <p className="text-[11px] text-slate-400 capitalize truncate">{member.role}</p>
                      </div>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold capitalize shrink-0 ${member.status === 'active' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}>
                      {member.status}
                    </span>
                  </div>

                  <div className="mt-3.5 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Sales</p>
                      <p className="text-base font-black text-slate-900">{formatPeso(member.revenueCentavos)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Transactions</p>
                      <p className="text-base font-black text-slate-900">{member.transactions}</p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
                    <span className="text-[11px] text-slate-400">{hostedSyncEnabled ? 'Cloud Sync:' : 'Record status:'}</span>
                    {member.transactions === 0 ? (
                      <span className="text-[11px] font-medium text-slate-400">No sales</span>
                    ) : !hostedSyncEnabled ? (
                      <span className="text-[11px] font-bold text-slate-700">Local only</span>
                    ) : member.pendingCount === 0 ? (
                      <span className="text-[11px] font-bold text-emerald-700 inline-flex items-center gap-1">
                        <CheckCircle2 size={12} /> {member.syncedCount} Synced
                      </span>
                    ) : (
                      <span className="text-[11px] font-bold text-amber-700 inline-flex items-center gap-1">
                        <AlertTriangle size={12} /> {member.pendingCount} Pending
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-4 text-sm text-slate-500">No employee sales recorded for this period.</p>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            <span className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 size={14} className="text-emerald-600" />
              Data Consistent: Total Sales = {formatPeso(kpis.totalSalesCentavos)} across {kpis.completedTransactions} transaction{kpis.completedTransactions === 1 ? '' : 's'}
            </span>
            <Link to="/sync" className="font-bold text-sari-700 hover:underline">
              Sync Center →
            </Link>
          </div>
        </section>
      )}

      {/* Recent Transactions */}
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-black text-slate-900">Recent transactions</h2>
          <Link to="/sales" className="flex items-center gap-1 text-sm font-bold text-sari-700 hover:text-sari-800">
            View all <ArrowRight size={16} />
          </Link>
        </div>
        {snapshot?.records.sales.length ? (
          <div className="divide-y divide-slate-100">
            {snapshot.records.sales.slice(0, 6).map((sale) => (
              <div key={sale.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-slate-900">{sale.receiptNumber}</p>
                  <p className="text-xs text-slate-500">
                    {new Date(sale.createdAt).toLocaleString('en-PH', { timeZone: BUSINESS_TIMEZONE })} · {sale.paymentMethod?.toUpperCase()}
                    {sale.cashier?.name && <span className="ml-1 text-slate-400">· {sale.cashier.name}</span>}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600">
                    {hostedSyncEnabled ? sale.syncStatus || 'Pending' : 'Local only'}
                  </span>
                  <p className="font-black text-sari-700">{formatPeso(sale.totalCentavos)}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-12 text-center text-sm text-slate-500">
            {dataset
              ? 'No completed sales in this date range. Start a transaction from Point of Sale.'
              : loadError || 'Dashboard transaction data is unavailable.'}
          </div>
        )}
      </section>
    </main>
  )
}
