import { useMemo, useState } from 'react'
import { formatPeso } from '../../utils/currency'
import { buildDailyReportSeries, buildPaymentBreakdown } from '../../utils/reportCharts'
import { BUSINESS_TIME_ZONE } from '../../utils/businessDateTime'

const chartColors = { sales: '#047857', discounts: '#f59e0b', expenses: '#e11d48' }

export default function AnalyticsCharts({ snapshot = null, sales = [], expenses = [], days = 30, onDaysChange }) {
  const [activeDay, setActiveDay] = useState(null)
  const [activeWeek, setActiveWeek] = useState(null)
  const [activePayment, setActivePayment] = useState(null)

  const dailySeries = useMemo(() => {
    if (snapshot?.charts?.dailySeries) {
      return snapshot.charts.dailySeries.map((d) => ({
        date: new Date(`${d.dateKey}T12:00:00+08:00`),
        label: d.label,
        sales: d.salesCentavos || 0,
        discounts: d.discountsCentavos || 0,
        expenses: d.expensesCentavos || 0,
      }))
    }
    return buildDailyReportSeries(sales, expenses, days)
  }, [snapshot, sales, expenses, days])

  const weeklySeries = useMemo(() => {
    if (snapshot?.charts?.weeklySeries) {
      return snapshot.charts.weeklySeries.map((w) => ({
        label: w.label,
        sales: w.salesCentavos || 0,
        discounts: w.discountsCentavos || 0,
      }))
    }
    const weeks = []
    for (let offset = 0; offset < dailySeries.length; offset += 7) {
      const period = dailySeries.slice(offset, offset + 7)
      weeks.push({
        label: period.length > 1
          ? `${period[0].date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE })}–${period.at(-1).date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE })}`
          : period[0].date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE }),
        sales: period.reduce((sum, day) => sum + day.sales, 0),
        discounts: period.reduce((sum, day) => sum + day.discounts, 0),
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
        color: pm.color || '#047857',
      }))
    }
    return buildPaymentBreakdown(sales)
  }, [snapshot, sales])

  const totalPayments = paymentBreakdown.reduce((sum, item) => sum + item.value, 0)
  const paymentSlices = useMemo(() => {
    let startAngle = -90
    return paymentBreakdown.map((item) => {
      const angle = totalPayments ? item.value / totalPayments * 360 : 0
      const endAngle = startAngle + angle
      const slice = { ...item, startAngle, endAngle, percentage: totalPayments ? Math.round(item.value / totalPayments * 100) : 0 }
      startAngle = endAngle
      return slice
    })
  }, [paymentBreakdown, totalPayments])

  const discountsTotalCentavos = snapshot?.kpis?.totalDiscountsCentavos ?? 0
  const gcashFeesTotalCentavos = snapshot?.kpis?.gcashServiceFeesCentavos ?? 0
  const hasSales = dailySeries.some((day) => day.sales > 0)

  return <section className="mt-6">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-black text-slate-900">Sales analytics</h2>
        <p className="mt-1 text-sm text-slate-500">
          {snapshot?.range?.label ? `Period: ${snapshot.range.label} · Confirmed sales, discounts, and payment mix.` : 'Explore sales and discounts over time.'}
        </p>
      </div>
      {!snapshot && typeof onDaysChange === 'function' && (
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" aria-label="Chart date range">
          {[7, 30, 90].map((range) => <button key={range} type="button" aria-pressed={days === range} onClick={() => { onDaysChange(range); setActiveDay(null); setActiveWeek(null) }} className={`rounded-lg px-3 py-2 text-xs font-bold ${days === range ? 'bg-sari-700 text-white' : 'text-slate-500 hover:bg-slate-50'}`}>{range} days</button>)}
        </div>
      )}
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="font-black text-slate-900">Daily sales trend</h3>
        <p className="mt-1 text-xs text-slate-500">Hover or tap a point to see the day’s total.</p>
        {hasSales ? <>
          <LineChart data={dailySeries} activeIndex={activeDay} onActiveIndex={setActiveDay}/>
          {activeDay !== null && dailySeries[activeDay] && <ChartTooltip>{dailySeries[activeDay].date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: BUSINESS_TIME_ZONE })}: <strong>{formatPeso(dailySeries[activeDay].sales)}</strong></ChartTooltip>}
        </> : <EmptyChart message="No sales in this date range. Start a transaction from Point of Sale to build this trend." />}
      </article>
      <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="font-black text-slate-900">Weekly sales and discounts</h3>
        <p className="mt-1 text-xs text-slate-500">Compare gross sales with discounts for each week.</p>
        {hasSales ? <>
          <BarChart data={weeklySeries} activeIndex={activeWeek} onActiveIndex={setActiveWeek}/>
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500"><Legend color={chartColors.sales} label="Sales"/><Legend color={chartColors.discounts} label="Discounts"/></div>
          {activeWeek !== null && weeklySeries[activeWeek] && <ChartTooltip>{weeklySeries[activeWeek].label}: <strong>{formatPeso(weeklySeries[activeWeek].sales)}</strong> sales · {formatPeso(weeklySeries[activeWeek].discounts)} discounts</ChartTooltip>}
        </> : <EmptyChart message="No sales in this date range. Weekly sales comparisons will appear after a completed sale." />}
      </article>
      <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-2">
        <h3 className="font-black text-slate-900">Sales by payment method &amp; discounts</h3>
        <p className="mt-1 text-xs text-slate-500">Cash, GCash, and Utang / Credit breakdown for confirmed sales.</p>
        {paymentSlices.length ? <div className="mt-3 flex flex-col items-center gap-6 lg:flex-row lg:justify-between">
          <div className="flex flex-col items-center gap-5 sm:flex-row">
            <svg viewBox="0 0 120 120" className="h-44 w-44 shrink-0" role="img" aria-label="Sales by payment method pie chart">
              {paymentSlices.map((slice, index) => {
                const isActive = activePayment === null || activePayment === index
                return <path key={slice.label} d={pieSlicePath(slice.startAngle, slice.endAngle)} fill={slice.color} opacity={isActive ? 1 : 0.35} stroke="white" strokeWidth="1.5" tabIndex="0" role="button" aria-label={`${slice.label}: ${formatPeso(slice.value)}, ${slice.percentage}%`} onMouseEnter={() => setActivePayment(index)} onMouseLeave={() => setActivePayment(null)} onFocus={() => setActivePayment(index)} onBlur={() => setActivePayment(null)} onClick={() => setActivePayment(activePayment === index ? null : index)}/>
              })}
            </svg>
            <div className="grid w-full max-w-sm gap-2 sm:w-auto">
              {paymentSlices.map((slice, index) => <button key={slice.label} type="button" onMouseEnter={() => setActivePayment(index)} onMouseLeave={() => setActivePayment(null)} onFocus={() => setActivePayment(index)} onBlur={() => setActivePayment(null)} onClick={() => setActivePayment(activePayment === index ? null : index)} className={`flex items-center gap-3 rounded-xl px-3 py-2 text-left ${activePayment === index ? 'bg-slate-50' : ''}`}><span className="h-3 w-3 rounded-full" style={{ backgroundColor: slice.color }}/><span className="flex-1 text-sm font-semibold text-slate-700">{slice.label}{slice.count ? ` (${slice.count})` : ''}</span><span className="text-sm font-bold text-slate-900">{formatPeso(slice.value)}</span><span className="w-10 text-right text-xs text-slate-500">{slice.percentage}%</span></button>)}
            </div>
          </div>
          {snapshot && (
            <div className="grid w-full grid-cols-2 gap-3 lg:w-72">
              <div className="rounded-xl bg-slate-50 p-3.5">
                <p className="text-xs font-semibold text-slate-500">Discounts Given</p>
                <p className="mt-1 text-base font-black text-rose-700">{formatPeso(discountsTotalCentavos)}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <p className="text-xs font-semibold text-slate-500">GCash Service Fees</p>
                <p className="mt-1 text-base font-black text-sky-700">{formatPeso(gcashFeesTotalCentavos)}</p>
              </div>
            </div>
          )}
        </div> : <p className="py-10 text-center text-sm text-slate-500">Complete a sale to see payment breakdown.</p>}
      </article>
    </div>
  </section>
}

function EmptyChart({ message }) {
  return <p className="mt-4 grid min-h-48 place-items-center rounded-xl border border-dashed border-slate-200 px-4 text-center text-sm text-slate-500">{message}</p>
}

function LineChart({ data, activeIndex, onActiveIndex }) {
  const width = 640
  const height = 220
  const padding = { top: 16, right: 12, bottom: 32, left: 56 }
  const max = Math.max(1, ...data.map((day) => day.sales))
  const point = (value, index) => ({
    x: padding.left + index * (width - padding.left - padding.right) / Math.max(1, data.length - 1),
    y: height - padding.bottom - value / max * (height - padding.top - padding.bottom),
  })
  const path = data.map((day, index) => {
    const { x, y } = point(day.sales, index)
    return `${index ? 'L' : 'M'}${x},${y}`
  }).join(' ')
  const labelIndexes = new Set([0, Math.floor((data.length - 1) / 2), data.length - 1])

  return <svg viewBox={`0 0 ${width} ${height}`} className="mt-4 w-full overflow-visible" role="img" aria-label="Daily sales line chart">
    {[0, 0.5, 1].map((fraction) => {
      const y = height - padding.bottom - fraction * (height - padding.top - padding.bottom)
      return <g key={fraction}><line x1={padding.left} x2={width - padding.right} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="4 4"/><text x={padding.left - 8} y={y + 4} textAnchor="end" fill="#64748b" fontSize="10">{formatCompact(max * fraction)}</text></g>
    })}
    <path d={path} fill="none" stroke={chartColors.sales} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"/>
    {data.map((day, index) => {
      const { x, y } = point(day.sales, index)
      return <g key={day.date.toISOString()} onMouseEnter={() => onActiveIndex(index)} onMouseLeave={() => onActiveIndex(null)} onFocus={() => onActiveIndex(index)} onBlur={() => onActiveIndex(null)} onClick={() => onActiveIndex(activeIndex === index ? null : index)} tabIndex="0" role="button" aria-label={`${day.date.toLocaleDateString('en-PH', { timeZone: BUSINESS_TIME_ZONE })}: ${formatPeso(day.sales)}`}><circle cx={x} cy={y} r={activeIndex === index ? 6 : 3.5} fill={chartColors.sales} stroke="white" strokeWidth="2"/><circle cx={x} cy={y} r="12" fill="transparent"/>{labelIndexes.has(index) && <text x={x} y={height - 8} textAnchor="middle" fill="#64748b" fontSize="10">{day.date.toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE })}</text>}</g>
    })}
  </svg>
}

function BarChart({ data, activeIndex, onActiveIndex }) {
  const width = 640
  const height = 220
  const padding = { top: 16, right: 12, bottom: 38, left: 56 }
  const max = Math.max(1, ...data.flatMap((week) => [week.sales, week.discounts]))
  const groupWidth = (width - padding.left - padding.right) / Math.max(1, data.length)
  const barWidth = Math.min(20, groupWidth * 0.28)

  return <svg viewBox={`0 0 ${width} ${height}`} className="mt-4 w-full overflow-visible" role="img" aria-label="Weekly sales and discounts bar chart">
    {[0, 0.5, 1].map((fraction) => {
      const y = height - padding.bottom - fraction * (height - padding.top - padding.bottom)
      return <g key={fraction}><line x1={padding.left} x2={width - padding.right} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="4 4"/><text x={padding.left - 8} y={y + 4} textAnchor="end" fill="#64748b" fontSize="10">{formatCompact(max * fraction)}</text></g>
    })}
    {data.map((week, index) => {
      const center = padding.left + groupWidth * (index + 0.5)
      const salesHeight = week.sales / max * (height - padding.top - padding.bottom)
      const discountHeight = week.discounts / max * (height - padding.top - padding.bottom)
      return <g key={`${week.label}-${index}`} onMouseEnter={() => onActiveIndex(index)} onMouseLeave={() => onActiveIndex(null)} onFocus={() => onActiveIndex(index)} onBlur={() => onActiveIndex(null)} onClick={() => onActiveIndex(activeIndex === index ? null : index)} tabIndex="0" role="button" aria-label={`${week.label}: sales ${formatPeso(week.sales)}, discounts ${formatPeso(week.discounts)}`}><rect x={center - barWidth - 2} y={height - padding.bottom - salesHeight} width={barWidth} height={salesHeight} rx="3" fill={chartColors.sales} opacity={activeIndex === null || activeIndex === index ? 1 : 0.4}/><rect x={center + 2} y={height - padding.bottom - discountHeight} width={barWidth} height={discountHeight} rx="3" fill={chartColors.discounts} opacity={activeIndex === null || activeIndex === index ? 1 : 0.4}/><rect x={center - groupWidth / 2} y={padding.top} width={groupWidth} height={height - padding.top - padding.bottom} fill="transparent"/>{(data.length <= 8 || index % Math.ceil(data.length / 6) === 0 || index === data.length - 1) && <text x={center} y={height - 8} textAnchor="middle" fill="#64748b" fontSize="10">{week.label}</text>}</g>
    })}
  </svg>
}

function pieSlicePath(startAngle, endAngle) {
  const center = 60
  const radius = 54
  const point = (angle) => {
    const radians = angle * Math.PI / 180
    return [center + radius * Math.cos(radians), center + radius * Math.sin(radians)]
  }
  if (endAngle - startAngle >= 360) return `M ${center} ${center - radius} A ${radius} ${radius} 0 1 1 ${center} ${center + radius} A ${radius} ${radius} 0 1 1 ${center} ${center - radius} Z`
  const [startX, startY] = point(startAngle)
  const [endX, endY] = point(endAngle)
  const largeArc = endAngle - startAngle > 180 ? 1 : 0
  return `M ${center} ${center} L ${startX} ${startY} A ${radius} ${radius} 0 ${largeArc} 1 ${endX} ${endY} Z`
}

function ChartTooltip({ children }) {
  return <p role="status" className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{children}</p>
}

function Legend({ color, label }) {
  return <span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: color }}/>{label}</span>
}

function formatCompact(centavos) {
  const pesos = centavos / 100
  return pesos >= 1000 ? `₱${(pesos / 1000).toFixed(0)}k` : `₱${Math.round(pesos)}`
}
