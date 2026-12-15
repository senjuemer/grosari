import { useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  AlertTriangle,
  CalendarClock,
  CreditCard,
  Package,
  ReceiptText,
  Smartphone,
  TrendingUp,
  UserCheck,
  UsersRound,
  WalletCards,
} from 'lucide-react'
import { formatPeso } from '../../utils/currency'

const PIE_COLORS = ['#047857', '#0ea5e9', '#f59e0b', '#7c3aed', '#e11d48', '#14b8a6', '#f97316']

const pesoTooltip = (value) => `₱${Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const compactPesoAxis = (val) => {
  const num = Number(val || 0)
  if (num >= 1000) return `₱${(num / 1000).toFixed(num % 1000 === 0 ? 0 : 1)}k`
  return `₱${num}`
}

export default function DashboardAnalytics({ snapshot }) {
  const { isOwner, charts, records, kpis } = snapshot
  const [activeTab, setActiveTab] = useState('sales')

  const tabs = [
    { id: 'sales', label: 'Sales & Trends', icon: TrendingUp },
    { id: 'inventory', label: 'Inventory', icon: Package },
    { id: 'utang', label: 'Utang & Customers', icon: UsersRound },
    { id: 'services', label: 'GCash Services', icon: Smartphone },
    ...(isOwner ? [
      { id: 'expenses', label: 'Expenses', icon: CreditCard },
      { id: 'employees', label: 'Employees', icon: UserCheck },
    ] : []),
    { id: 'activity', label: 'Recent Activity', icon: ReceiptText },
  ]

  return (
    <section className="mt-6" aria-label="Interactive Business Analytics">
      {/* Section Tab Bar — horizontally scrollable on small mobile */}
      <div className="scrollbar-hide -mx-4 mb-5 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-pressed={active}
              className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition ${
                active
                  ? 'border-sari-700 bg-sari-700 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Icon size={15} className={active ? 'text-amber-300' : 'text-sari-700'} />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* TAB A: SALES ANALYTICS */}
      {activeTab === 'sales' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Sales Overview" subtitle="Daily sales revenue (Philippine business dates)">
            {charts.dailySeries.some((d) => d.salesPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={charts.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Line type="monotone" dataKey="salesPesos" name="Sales" stroke="#047857" strokeWidth={2.5} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="Complete sales in this date range to see daily trends." />}
          </ChartCard>

          <ChartCard title="Weekly Sales & Discounts" subtitle="Gross sales vs checkout discounts by week">
            {charts.weeklySeries.some((w) => w.salesPesos > 0 || w.discountsPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.weeklySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="salesPesos" name="Sales" fill="#047857" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="discountsPesos" name="Discounts" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No weekly sales recorded for this range." />}
          </ChartCard>

          <ChartCard title="Monthly Sales Trend" subtitle="Historical monthly store sales overview">
            {charts.monthlySeries.some((month) => month.salesPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={charts.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="grosariSalesArea" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#047857" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#047857" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Area type="monotone" dataKey="salesPesos" name="Monthly Sales" stroke="#047857" fill="url(#grosariSalesArea)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No monthly sales history yet." />}
          </ChartCard>

          <ChartCard title="Sales by Hour of Day" subtitle="Peak store hours">
            {charts.salesByHour.some((h) => h.salesPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.salesByHour} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#64748b' }} interval={2} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={48} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="salesPesos" name="Hourly Sales" fill="#ea580c" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No hourly sales recorded yet." />}
          </ChartCard>

          <ChartCard title="Sales by Category" subtitle="Revenue share across product categories">
            {charts.salesByCategory.length ? (
              <div className="flex flex-col items-center gap-4 sm:flex-row">
                <div className="h-56 w-full sm:w-1/2">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={charts.salesByCategory} dataKey="valuePesos" nameKey="name" innerRadius={48} outerRadius={78} paddingAngle={2}>
                        {charts.salesByCategory.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={pesoTooltip} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="w-full space-y-1.5 sm:w-1/2">
                  {charts.salesByCategory.slice(0, 6).map((cat, idx) => (
                    <div key={cat.name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-2 truncate text-slate-700">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }} />
                        <span className="truncate font-semibold">{cat.name}</span>
                      </span>
                      <span className="font-bold text-slate-900">{formatPeso(cat.valueCentavos)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : <EmptyChart message="Complete product sales to break down categories." />}
          </ChartCard>

          <ChartCard title="Sales by Payment Method" subtitle="Cash vs GCash vs Utang credit">
            {charts.paymentBreakdown.length ? (
              <div className="flex flex-col items-center gap-4 sm:flex-row">
                <div className="h-56 w-full sm:w-1/2">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={charts.paymentBreakdown} dataKey="valuePesos" nameKey="label" innerRadius={45} outerRadius={78} paddingAngle={2}>
                        {charts.paymentBreakdown.map((entry) => (
                          <Cell key={entry.label} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip formatter={pesoTooltip} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="w-full space-y-2 sm:w-1/2">
                  {charts.paymentBreakdown.map((item) => (
                    <div key={item.label} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                      <span className="flex items-center gap-2 font-bold text-slate-700">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                        {item.label} ({item.count})
                      </span>
                      <span className="font-black text-slate-900">{formatPeso(item.valueCentavos)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : <EmptyChart message="No payment method records in this range." />}
          </ChartCard>

          <ChartCard title="Top-Selling Products" subtitle="Best performing items by revenue">
            {charts.topProducts.length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.topProducts.slice(0, 7)} layout="vertical" margin={{ top: 4, right: 18, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 10, fill: '#334155' }} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="revenuePesos" name="Revenue" fill="#047857" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No product sales recorded yet." />}
          </ChartCard>

          <ChartCard title="Average Transaction Value Trend" subtitle="Daily average basket size (₱)">
            {charts.dailySeries.some((d) => d.avgSalePesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={charts.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Line type="monotone" dataKey="avgSalePesos" name="Avg Ticket" stroke="#0284c7" strokeWidth={2.5} dot={{ r: 2.5 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No average ticket trend available yet." />}
          </ChartCard>
        </div>
      )}

      {/* TAB B: INVENTORY ANALYTICS */}
      {activeTab === 'inventory' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Stock & Low-Stock by Category" subtitle="Product distribution and reorder alerts">
            {charts.stockByCategory.length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.stockByCategory} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={36} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="productCount" name="Products" fill="#047857" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="lowStockCount" name="Low Stock" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="Add products in Inventory to inspect categories." />}
          </ChartCard>

          <ChartCard title="Stock Movement & Adjustment Trends" subtitle="Inventory additions vs deductions over period">
            {charts.stockAdjustmentTrends.length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.stockAdjustmentTrends} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={36} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="additions" name="Stock In" fill="#047857" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="deductions" name="Deductions" fill="#ea580c" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No stock movements recorded in this period." />}
          </ChartCard>

          <ChartCard title={`Low-Stock Watchlist (${charts.lowStockProducts.length})`} subtitle="Products at or below reorder threshold">
            {charts.lowStockProducts.length ? (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {charts.lowStockProducts.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-3 rounded-xl bg-amber-50/70 px-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-slate-900">{p.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {p.category} · {p.reorderLevel != null && Number(p.reorderLevel) > 0 ? `Reorder at ${p.reorderLevel}` : 'Out of stock'}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-lg bg-amber-100 px-2.5 py-1 font-black text-amber-800">
                      {p.stockBase} {p.baseUnit}
                    </span>
                  </div>
                ))}
              </div>
            ) : <EmptyChart message="All stocked products are above reorder thresholds." />}
          </ChartCard>

          <ChartCard title="Slow-Moving Stock & Expiring Items" subtitle="High stock with lowest movement, plus <=30d expirations">
            <div className="space-y-3">
              {charts.expiringProducts.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="flex items-center gap-1.5 font-bold"><CalendarClock size={14} /> {charts.expiringProducts.length} expiring within 30 days:</p>
                  <p className="mt-1">{charts.expiringProducts.map((p) => `${p.name} (${p.expirationDate})`).join(', ')}</p>
                </div>
              )}
              {charts.slowMovingProducts.length ? (
                <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                  {charts.slowMovingProducts.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                      <span className="truncate font-semibold text-slate-800">{p.name}</span>
                      <span className="shrink-0 text-slate-500">{p.stockBase} {p.baseUnit} left · <strong>{p.soldQuantity}</strong> sold</span>
                    </div>
                  ))}
                </div>
              ) : <EmptyChart message="No slow-moving stock alerts." />}
            </div>
          </ChartCard>
        </div>
      )}

      {/* TAB C: UTANG & CUSTOMERS */}
      {activeTab === 'utang' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Outstanding Utang by Customer" subtitle="Current unpaid balances per customer">
            {charts.utangByCustomer.filter((u) => u.outstandingPesos > 0).length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.utangByCustomer.filter((u) => u.outstandingPesos > 0).slice(0, 8)} layout="vertical" margin={{ top: 4, right: 18, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 10, fill: '#334155' }} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="outstandingPesos" name="Outstanding" fill="#f59e0b" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No outstanding utang balances." />}
          </ChartCard>

          <ChartCard title="Monthly Utang Collection Trend" subtitle="Credit repayments collected (separate from sales revenue)">
            {charts.monthlySeries.some((m) => m.creditCollectionsPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="creditCollectionsPesos" name="Collections" fill="#0d9488" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No utang repayments recorded yet." />}
          </ChartCard>

          <ChartCard title={`Customer Balances & Directory (${records.customers.length})`} subtitle="Registered store customers and credit aging" className="lg:col-span-2">
            {charts.utangByCustomer.length || records.customers.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[540px] text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <tr><th className="px-3 py-2.5">Customer</th><th className="px-3 py-2.5 text-right">Credit Issued</th><th className="px-3 py-2.5 text-right">Collected</th><th className="px-3 py-2.5 text-right">Outstanding</th><th className="px-3 py-2.5">Aging</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {charts.utangByCustomer.slice(0, 12).map((u) => (
                      <tr key={u.key}>
                        <td className="px-3 py-2.5 font-bold text-slate-900">{u.name}</td>
                        <td className="px-3 py-2.5 text-right text-slate-600">{formatPeso(u.issuedCentavos)}</td>
                        <td className="px-3 py-2.5 text-right text-emerald-700 font-semibold">{formatPeso(u.paidCentavos)}</td>
                        <td className="px-3 py-2.5 text-right font-black text-amber-700">{formatPeso(u.outstandingCentavos)}</td>
                        <td className="px-3 py-2.5 text-slate-500">{u.outstandingCentavos > 0 ? u.agingBucket : 'Settled'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyChart message="No customer or utang records yet." />}
          </ChartCard>
        </div>
      )}

      {/* TAB D: GCASH SERVICES */}
      {activeTab === 'services' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Daily GCash Cash-In vs Cash-Out" subtitle="Principal volume separated from service fees">
            {charts.dailySeries.some((d) => d.gcashCashInPesos > 0 || d.gcashCashOutPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="gcashCashInPesos" name="Cash In" fill="#047857" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="gcashCashOutPesos" name="Cash Out" fill="#0284c7" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No GCash Cash In/Out records in this period." />}
          </ChartCard>

          <ChartCard title="GCash Service Fee Earnings" subtitle={`Total service fees: ${formatPeso(kpis.gcashServiceFeesCentavos)} (${kpis.gcashCount} tx)`}>
            {charts.dailySeries.some((d) => d.gcashFeesPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={charts.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={48} />
                    <Tooltip formatter={pesoTooltip} />
                    <Area type="monotone" dataKey="gcashFeesPesos" name="Service Fees" stroke="#0284c7" fill="#e0f2fe" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="Record GCash service fees to track fee earnings." />}
          </ChartCard>
        </div>
      )}

      {/* TAB E: EXPENSES (Owner-only) */}
      {activeTab === 'expenses' && isOwner && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Daily Operating Expenses" subtitle={kpis.expenseToSalesRatio != null ? `Expense-to-sales ratio: ${kpis.expenseToSalesRatio}%` : 'Operating expenses over period'}>
            {charts.dailySeries.some((d) => d.expensesPesos > 0) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="expensesPesos" name="Expenses" fill="#e11d48" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No expenses recorded in this period." />}
          </ChartCard>

          <ChartCard title="Expenses by Category" subtitle="Spending distribution">
            {charts.expensesByCategory.length ? (
              <div className="flex flex-col items-center gap-4 sm:flex-row">
                <div className="h-56 w-full sm:w-1/2">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={charts.expensesByCategory} dataKey="valuePesos" nameKey="name" innerRadius={45} outerRadius={78} paddingAngle={2}>
                        {charts.expensesByCategory.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[(idx + 4) % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={pesoTooltip} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="w-full space-y-2 sm:w-1/2">
                  {charts.expensesByCategory.map((cat, idx) => (
                    <div key={cat.name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-2 font-semibold text-slate-700">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: PIE_COLORS[(idx + 4) % PIE_COLORS.length] }} />
                        {cat.name}
                      </span>
                      <span className="font-bold text-slate-900">{formatPeso(cat.valueCentavos)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : <EmptyChart message="No categorized expenses recorded yet." />}
          </ChartCard>
        </div>
      )}

      {/* TAB F: EMPLOYEES (Owner-only) */}
      {activeTab === 'employees' && isOwner && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Sales Revenue by Cashier / Staff" subtitle="Attributed strictly by authoritative user ID">
            {charts.employeeStats.length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.employeeStats} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#334155' }} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Bar dataKey="revenuePesos" name="Total Sales" fill="#047857" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No staff sales in this range." />}
          </ChartCard>

          <ChartCard title="Transactions & Average Sale per Cashier" subtitle={`${kpis.activeCashiers} active · ${kpis.disabledCashiers} disabled cashiers`}>
            {charts.employeeStats.length ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.employeeStats} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#334155' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={40} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="transactions" name="Transactions" fill="#0284c7" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="averageSalePesos" name="Avg Sale (₱)" fill="#ea580c" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyChart message="No cashier transaction comparison available." />}
          </ChartCard>
        </div>
      )}

      {/* TAB I: RECENT ACTIVITY */}
      {activeTab === 'activity' && (
        <ChartCard title="Recent Store Activity" subtitle="Latest authorized activity across Sales, Inventory, Utang, GCash, and Expenses">
          {snapshot.localOnly ? (
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-700">
              <AlertTriangle size={15} />
              <span>Records are stored in this browser profile and are not shared across devices.</span>
            </div>
          ) : snapshot.pendingCount > 0 && (
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-800">
              <AlertTriangle size={15} />
              <span>{snapshot.pendingCount} local offline operation{snapshot.pendingCount === 1 ? '' : 's'} pending cloud sync.</span>
            </div>
          )}
          {records.activityFeed.length ? (
            <div className="divide-y divide-slate-100">
              {records.activityFeed.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">{item.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {item.subtitle} · {new Date(item.createdAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}
                    </p>
                  </div>
                  {item.amountCentavos !== null && (
                    <span className="shrink-0 font-black text-sari-700">{formatPeso(item.amountCentavos)}</span>
                  )}
                </div>
              ))}
            </div>
          ) : <EmptyChart message="No recent activity for the selected period." />}
        </ChartCard>
      )}
    </section>
  )
}

function ChartCard({ title, subtitle, children, className = '' }) {
  return (
    <article className={`min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${className}`}>
      <div className="mb-3">
        <h3 className="text-sm font-black text-slate-900 sm:text-base">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
      </div>
      {children}
    </article>
  )
}

function EmptyChart({ message }) {
  return (
    <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 text-center text-xs font-medium text-slate-500">
      {message}
    </div>
  )
}
