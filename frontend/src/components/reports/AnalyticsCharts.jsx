import { useMemo, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatPeso } from '../../utils/currency'
import { buildDailyReportSeries, buildPaymentBreakdown } from '../../utils/reportCharts'
import { BUSINESS_TIME_ZONE } from '../../utils/businessDateTime'

const pesoTooltip = (value) =>
  `₱${Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const compactPesoAxis = (val) => {
  const num = Number(val || 0)
  if (num >= 1000) return `₱${(num / 1000).toFixed(num % 1000 === 0 ? 0 : 1)}k`
  return `₱${Math.round(num)}`
}

export default function AnalyticsCharts({ snapshot = null, sales = [], expenses = [], days = 30, onDaysChange }) {
  const [activeDay, setActiveDay] = useState(null)
  const [activeWeek, setActiveWeek] = useState(null)

  const dailySeries = useMemo(() => {
    if (snapshot?.charts?.dailySeries) {
      return snapshot.charts.dailySeries.map((d) => ({
        date: new Date(`${d.dateKey}T12:00:00+08:00`),
        label: d.label,
        sales: d.salesCentavos || 0,
        salesPesos: (d.salesCentavos || 0) / 100,
        discounts: d.discountsCentavos || 0,
        expenses: d.expensesCentavos || 0,
      }))
    }
    return buildDailyReportSeries(sales, expenses, days).map((d) => ({
      ...d,
      salesPesos: (d.sales || 0) / 100,
    }))
  }, [snapshot, sales, expenses, days])

  const weeklySeries = useMemo(() => {
    if (snapshot?.charts?.weeklySeries) {
      return snapshot.charts.weeklySeries.map((w) => ({
        label: w.label,
        sales: w.salesCentavos || 0,
        salesPesos: (w.salesCentavos || 0) / 100,
        discounts: w.discountsCentavos || 0,
        discountsPesos: (w.discountsCentavos || 0) / 100,
      }))
    }
    const weeks = []
    for (let offset = 0; offset < dailySeries.length; offset += 7) {
      const period = dailySeries.slice(offset, offset + 7)
      const s = period.reduce((sum, day) => sum + day.sales, 0)
      const disc = period.reduce((sum, day) => sum + day.discounts, 0)
      weeks.push({
        label: period.length > 1
          ? `${period[0].date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE })}–${period.at(-1).date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE })}`
          : period[0].date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE }),
        sales: s,
        salesPesos: s / 100,
        discounts: disc,
        discountsPesos: disc / 100,
      })
    }
    return weeks
  }, [snapshot, dailySeries])

  const paymentBreakdown = useMemo(() => {
    if (snapshot?.charts?.paymentBreakdown) {
      return snapshot.charts.paymentBreakdown.map((pm) => ({
        label: pm.label,
        count: pm.count || 0,
        value: pm.valueCentavos || 0,
        valuePesos: (pm.valueCentavos || 0) / 100,
        color: pm.color || '#047857',
      }))
    }
    return buildPaymentBreakdown(sales).map((pm) => ({
      ...pm,
      valuePesos: (pm.value || 0) / 100,
    }))
  }, [snapshot, sales])

  const totalPayments = paymentBreakdown.reduce((sum, item) => sum + item.value, 0)
  const paymentSlices = useMemo(
    () => paymentBreakdown.map((item) => ({
      ...item,
      percentage: totalPayments ? Math.round((item.value / totalPayments) * 100) : 0,
    })),
    [paymentBreakdown, totalPayments],
  )

  const discountsTotalCentavos = snapshot?.kpis?.totalDiscountsCentavos ?? 0
  const gcashFeesTotalCentavos = snapshot?.kpis?.gcashServiceFeesCentavos ?? 0
  const hasSales = dailySeries.some((day) => day.sales > 0)

  return (
    <section className="mt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-900">Sales analytics</h2>
          <p className="mt-1 text-sm text-slate-500">
            {snapshot?.range?.label ? `Period: ${snapshot.range.label} · Confirmed sales, discounts, and payment mix.` : 'Explore sales and discounts over time.'}
          </p>
        </div>
        {!snapshot && typeof onDaysChange === 'function' && (
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" aria-label="Chart date range">
            {[7, 30, 90].map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={days === range}
                onClick={() => { onDaysChange(range); setActiveDay(null); setActiveWeek(null) }}
                className={`rounded-lg px-3 py-2 text-xs font-bold ${days === range ? 'bg-sari-700 text-white' : 'text-slate-500 hover:bg-slate-50'}`}
              >
                {range} days
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <h3 className="font-black text-slate-900">Daily sales trend</h3>
          <p className="mt-1 text-xs text-slate-500">Tap a point or hover the chart to see daily totals.</p>
          {hasSales ? (
            <>
              <div className="mt-4 h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="reportSalesAreaGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#047857" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#047857" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={16} />
                    <YAxis tickFormatter={compactPesoAxis} tick={{ fontSize: 10, fill: '#64748b' }} width={52} />
                    <Tooltip formatter={pesoTooltip} />
                    <Area
                      type="monotone"
                      dataKey="salesPesos"
                      name="Sales"
                      stroke="#047857"
                      strokeWidth={2.5}
                      fill="url(#reportSalesAreaGrad)"
                      dot={{ r: 3, fill: '#047857' }}
                      activeDot={{ r: 5 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="scrollbar-hide mt-3 flex gap-1.5 overflow-x-auto pb-1">
                {dailySeries.filter((day) => day.sales > 0).slice(-14).map((day) => {
                  const fullDate = day.date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: BUSINESS_TIME_ZONE })
                  const isActive = activeDay === fullDate
                  return (
                    <button
                      key={day.date.toISOString()}
                      type="button"
                      aria-label={`${day.date.toLocaleDateString('en-PH', { timeZone: BUSINESS_TIME_ZONE })}: ${formatPeso(day.sales)}`}
                      onClick={() => setActiveDay(isActive ? null : fullDate)}
                      className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-bold tabular-nums transition ${
                        isActive
                          ? 'border-sari-700 bg-sari-700 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-sari-300'
                      }`}
                    >
                      {day.label}
                    </button>
                  )
                })}
              </div>
              {activeDay !== null && (() => {
                const match = dailySeries.find((d) => d.date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: BUSINESS_TIME_ZONE }) === activeDay)
                if (!match) return null
                return (
                  <p role="status" className="mt-2 rounded-xl bg-sari-50 px-3 py-2 text-xs text-sari-900">
                    {activeDay}: <strong className="tabular-nums">{formatPeso(match.sales)}</strong>
                  </p>
                )
              })()}
            </>
          ) : (
            <EmptyChart message="No sales in this date range. Start a transaction from Point of Sale to build this trend." />
          )}
        </article>

        <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <h3 className="font-black text-slate-900">Weekly sales and discounts</h3>
          <p className="mt-1 text-xs text-slate-500">Compare gross sales with discounts for each week.</p>
          {hasSales ? (
            <>
              <div className="mt-4 h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={weeklySeries}
                    margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                    onClick={(state) => {
                      if (state && typeof state.activeTooltipIndex === 'number') {
                        setActiveWeek(state.activeTooltipIndex)
                      }
                    }}
                  >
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
              {activeWeek !== null && weeklySeries[activeWeek] && (
                <p role="status" className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {weeklySeries[activeWeek].label}: <strong className="tabular-nums">{formatPeso(weeklySeries[activeWeek].sales)}</strong> sales ·{' '}
                  <span className="tabular-nums">{formatPeso(weeklySeries[activeWeek].discounts)}</span> discounts
                </p>
              )}
            </>
          ) : (
            <EmptyChart message="No sales in this date range. Weekly sales comparisons will appear after a completed sale." />
          )}
        </article>

        <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 xl:col-span-2">
          <h3 className="font-black text-slate-900">Sales by payment method &amp; discounts</h3>
          <p className="mt-1 text-xs text-slate-500">Cash, GCash, and Utang / Credit breakdown for confirmed sales.</p>
          {paymentSlices.length ? (
            <div className="mt-4 flex flex-col items-center gap-6 lg:flex-row lg:justify-between">
              <div className="flex w-full flex-col items-center gap-5 sm:flex-row lg:flex-1">
                <div className="h-52 w-52 shrink-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={paymentSlices}
                        dataKey="valuePesos"
                        nameKey="label"
                        innerRadius={48}
                        outerRadius={82}
                        paddingAngle={2}
                      >
                        {paymentSlices.map((slice) => (
                          <Cell key={slice.label} fill={slice.color} />
                        ))}
                      </Pie>
                      <Tooltip formatter={pesoTooltip} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="grid w-full max-w-sm gap-2">
                  {paymentSlices.map((slice) => (
                    <div key={slice.label} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-left">
                      <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: slice.color }} />
                      <span className="flex-1 text-sm font-semibold text-slate-700">
                        {slice.label}{slice.count ? ` (${slice.count})` : ''}
                      </span>
                      <span className="text-sm font-bold tabular-nums text-slate-900">{formatPeso(slice.value)}</span>
                      <span className="w-10 text-right text-xs font-semibold tabular-nums text-slate-500">{slice.percentage}%</span>
                    </div>
                  ))}
                </div>
              </div>
              {snapshot && (
                <div className="grid w-full grid-cols-2 gap-3 lg:w-72">
                  <div className="rounded-xl border border-rose-100 bg-rose-50/60 p-3.5">
                    <p className="text-xs font-semibold text-slate-600">Discounts Given</p>
                    <p className="mt-1 text-base font-black tabular-nums text-rose-700">{formatPeso(discountsTotalCentavos)}</p>
                  </div>
                  <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3.5">
                    <p className="text-xs font-semibold text-slate-600">GCash Service Fees</p>
                    <p className="mt-1 text-base font-black tabular-nums text-sky-700">{formatPeso(gcashFeesTotalCentavos)}</p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="py-10 text-center text-sm text-slate-500">Complete a sale to see payment breakdown.</p>
          )}
        </article>
      </div>
    </section>
  )
}

function EmptyChart({ message }) {
  return <p className="mt-4 grid min-h-48 place-items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 text-center text-sm text-slate-500">{message}</p>
}
