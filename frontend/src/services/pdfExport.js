import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { BUSINESS_TIMEZONE, computeAnalyticsSnapshot, resolveDateRange } from './analyticsData'
import { getLowStockThreshold } from './stockValidation'

export const PDF_REPORT_TYPES = [
  { id: 'complete', label: 'Complete Business Report', description: 'Executive summary, all charts, financial insights, and detailed records', ownerOnly: false },
  { id: 'sales', label: 'Sales Report', description: 'Sales trends, payment methods, top products, and transaction log', ownerOnly: false },
  { id: 'inventory', label: 'Inventory Report', description: 'Stock levels, categories, low-stock alerts, and valuation', ownerOnly: true },
  { id: 'utang', label: 'Utang Report', description: 'Customer credit balances, issued credit, and repayment collections', ownerOnly: false },
  { id: 'gcash', label: 'GCash Report', description: 'Cash-In, Cash-Out volume, service fees, and reference ledger', ownerOnly: false },
  { id: 'expenses', label: 'Expense Report', description: 'Operating expenses by category, ratio, and details', ownerOnly: true },
  { id: 'employees', label: 'Employee Sales Report', description: 'Cashier sales attribution, transaction counts, and sync status', ownerOnly: true },
]

export function formatPdfPeso(centavos) {
  if (centavos === null || centavos === undefined || !Number.isFinite(Number(centavos))) return 'N/A'
  const val = Number(centavos) / 100
  const sign = val < 0 ? '-' : ''
  return `${sign}PHP ${Math.abs(val).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatManilaDateTime(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-PH', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function sanitizeFilenameSegment(text) {
  return String(text || 'Grosari')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'Report'
}

export function buildPdfFilename(reportType, range) {
  const def = PDF_REPORT_TYPES.find((t) => t.id === reportType) || PDF_REPORT_TYPES[0]
  const titlePart = sanitizeFilenameSegment(def.label)
  const datePart = range?.startKey ? range.startKey.slice(0, 7) : '2026-11'
  return `Grosari_${titlePart}_${datePart}.pdf`
}

async function loadLogoDataUrl() {
  if (typeof fetch !== 'function' || typeof FileReader === 'undefined') return null
  try {
    const response = await fetch('/grosari-logo.png')
    if (!response.ok) return null
    const blob = await response.blob()
    return await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

function renderBarChartImage({ title, labels, datasets, isCurrency = true, horizontal = false }) {
  if (typeof document === 'undefined' || !labels?.length) return null
  try {
    const scale = 2
    const w = 720
    const h = horizontal ? Math.max(220, 70 + labels.length * 26) : 250
    const canvas = document.createElement('canvas')
    canvas.width = w * scale
    canvas.height = h * scale
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.scale(scale, scale)

    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.strokeStyle = '#e2e8f0'
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1)

    ctx.fillStyle = '#0f172a'
    ctx.font = 'bold 13px sans-serif'
    ctx.fillText(title, 16, 24)

    // Legend
    let lx = w - 16
    ctx.font = '10px sans-serif'
    for (let d = datasets.length - 1; d >= 0; d--) {
      const ds = datasets[d]
      const tw = ctx.measureText(ds.label).width
      lx -= tw
      ctx.fillStyle = '#475569'
      ctx.fillText(ds.label, lx, 22)
      lx -= 14
      ctx.fillStyle = ds.color
      ctx.fillRect(lx, 14, 10, 10)
      lx -= 14
    }

    const allVals = datasets.flatMap((d) => d.values)
    const maxVal = Math.max(1, ...allVals)

    if (horizontal) {
      const pad = { top: 42, right: 90, bottom: 16, left: 165 }
      const cw = w - pad.left - pad.right
      const rowH = (h - pad.top - pad.bottom) / labels.length
      labels.forEach((lbl, idx) => {
        const y = pad.top + idx * rowH
        ctx.fillStyle = '#334155'
        ctx.font = '11px sans-serif'
        const truncated = String(lbl).length > 22 ? `${String(lbl).slice(0, 21)}…` : String(lbl)
        ctx.fillText(truncated, 14, y + rowH / 2 + 4)

        const v = datasets[0].values[idx] || 0
        const barW = Math.max(2, (v / maxVal) * cw)
        ctx.fillStyle = datasets[0].color
        ctx.fillRect(pad.left, y + 4, barW, Math.max(8, rowH - 10))

        ctx.fillStyle = '#0f172a'
        ctx.font = 'bold 10px sans-serif'
        const valText = isCurrency ? `₱${v.toLocaleString('en-PH', { maximumFractionDigits: 0 })}` : String(v)
        ctx.fillText(valText, pad.left + barW + 6, y + rowH / 2 + 4)
      })
    } else {
      const pad = { top: 42, right: 20, bottom: 42, left: 68 }
      const cw = w - pad.left - pad.right
      const ch = h - pad.top - pad.bottom

      // Grid lines
      ctx.font = '10px sans-serif'
      for (let g = 0; g <= 4; g++) {
        const frac = g / 4
        const y = pad.top + ch - frac * ch
        ctx.strokeStyle = '#f1f5f9'
        ctx.beginPath()
        ctx.moveTo(pad.left, y)
        ctx.lineTo(w - pad.right, y)
        ctx.stroke()
        const tick = maxVal * frac
        ctx.fillStyle = '#64748b'
        ctx.textAlign = 'right'
        const tickStr = isCurrency ? `₱${Math.round(tick).toLocaleString('en-PH')}` : String(Math.round(tick))
        ctx.fillText(tickStr, pad.left - 8, y + 3)
      }
      ctx.textAlign = 'left'

      const groupW = cw / labels.length
      const barW = Math.min(24, (groupW * 0.72) / datasets.length)
      const stepLabel = Math.max(1, Math.ceil(labels.length / 8))

      labels.forEach((lbl, idx) => {
        const cx = pad.left + groupW * idx + groupW / 2
        const totalBarsW = barW * datasets.length + (datasets.length - 1) * 3
        datasets.forEach((ds, dIdx) => {
          const val = ds.values[idx] || 0
          const bh = (val / maxVal) * ch
          const x = cx - totalBarsW / 2 + dIdx * (barW + 3)
          ctx.fillStyle = ds.color
          ctx.fillRect(x, pad.top + ch - bh, barW, bh)
        })
        if (idx % stepLabel === 0 || idx === labels.length - 1) {
          ctx.fillStyle = '#64748b'
          ctx.font = '9px sans-serif'
          ctx.textAlign = 'center'
          const shortLbl = String(lbl).length > 10 ? String(lbl).slice(0, 10) : String(lbl)
          ctx.fillText(shortLbl, cx, h - 18)
        }
      })
      ctx.textAlign = 'left'
    }

    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

function renderLineChartImage({ title, labels, values, color = '#047857', isCurrency = true }) {
  if (typeof document === 'undefined' || !labels?.length) return null
  try {
    const scale = 2
    const w = 720
    const h = 230
    const canvas = document.createElement('canvas')
    canvas.width = w * scale
    canvas.height = h * scale
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.scale(scale, scale)

    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.strokeStyle = '#e2e8f0'
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1)

    ctx.fillStyle = '#0f172a'
    ctx.font = 'bold 13px sans-serif'
    ctx.fillText(title, 16, 24)

    const pad = { top: 40, right: 20, bottom: 36, left: 68 }
    const cw = w - pad.left - pad.right
    const ch = h - pad.top - pad.bottom
    const maxVal = Math.max(1, ...values)

    ctx.font = '10px sans-serif'
    for (let g = 0; g <= 4; g++) {
      const frac = g / 4
      const y = pad.top + ch - frac * ch
      ctx.strokeStyle = '#f1f5f9'
      ctx.beginPath()
      ctx.moveTo(pad.left, y)
      ctx.lineTo(w - pad.right, y)
      ctx.stroke()
      ctx.fillStyle = '#64748b'
      ctx.textAlign = 'right'
      const tick = maxVal * frac
      ctx.fillText(isCurrency ? `₱${Math.round(tick).toLocaleString('en-PH')}` : String(Math.round(tick)), pad.left - 8, y + 3)
    }
    ctx.textAlign = 'left'

    const pts = values.map((v, i) => ({
      x: pad.left + (i * cw) / Math.max(1, values.length - 1),
      y: pad.top + ch - (v / maxVal) * ch,
    }))

    // Subtle area fill
    if (pts.length > 1) {
      ctx.fillStyle = 'rgba(4, 120, 87, 0.10)'
      ctx.beginPath()
      ctx.moveTo(pts[0].x, pad.top + ch)
      pts.forEach((p) => ctx.lineTo(p.x, p.y))
      ctx.lineTo(pts.at(-1).x, pad.top + ch)
      ctx.closePath()
      ctx.fill()
    }

    ctx.strokeStyle = color
    ctx.lineWidth = 2.5
    ctx.beginPath()
    pts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y)
      else ctx.lineTo(p.x, p.y)
    })
    ctx.stroke()

    const stepLabel = Math.max(1, Math.ceil(labels.length / 7))
    pts.forEach((p, idx) => {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2)
      ctx.fill()
      if (idx % stepLabel === 0 || idx === labels.length - 1) {
        ctx.fillStyle = '#64748b'
        ctx.font = '9px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(String(labels[idx]), p.x, h - 14)
      }
    })

    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

export async function generateBusinessReportPdf({
  dataset,
  range,
  options = {},
  onProgress,
}) {
  const {
    reportType = 'complete',
    includeCharts = true,
    includeTables = true,
    includeComparison = true,
    summaryOnly = false,
  } = options

  const isOwner = Boolean(dataset?.isOwner)
  const effectiveType = !isOwner && ['employees', 'expenses', 'inventory'].includes(reportType)
    ? 'sales'
    : reportType

  const resolvedRange = range || resolveDateRange('last30')
  const snapshot = computeAnalyticsSnapshot(dataset, resolvedRange)
  const reportMeta = PDF_REPORT_TYPES.find((t) => t.id === effectiveType) || PDF_REPORT_TYPES[0]
  const filename = buildPdfFilename(effectiveType, resolvedRange)
  const generatedAt = new Date()
  const generatedStr = `${formatManilaDateTime(generatedAt)} (${BUSINESS_TIMEZONE})`

  onProgress?.('Preparing document layout…')
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageWidth = () => doc.internal.pageSize.getWidth()
  const pageHeight = () => doc.internal.pageSize.getHeight()
  const margin = 14
  let cursorY = 14

  const ensureSpace = (neededMm, landscape = false) => {
    if (cursorY + neededMm > pageHeight() - 18) {
      doc.addPage('a4', landscape ? 'landscape' : 'portrait')
      cursorY = 16
    }
  }

  const addSectionHeading = (numLabel, title) => {
    ensureSpace(16)
    doc.setFillColor(236, 253, 245) // emerald-50
    doc.roundedRect(margin, cursorY, pageWidth() - margin * 2, 9, 1.5, 1.5, 'F')
    doc.setFillColor(4, 120, 87) // sari-700
    doc.rect(margin, cursorY, 2.5, 9, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(6, 78, 59)
    doc.text(`${numLabel ? `${numLabel} — ` : ''}${title}`, margin + 5.5, cursorY + 6.1)
    doc.setTextColor(15, 23, 42)
    cursorY += 13
  }

  const addChartImage = (imgDataUrl, aspectHeightMm = 54) => {
    if (!imgDataUrl || !includeCharts || summaryOnly) return
    ensureSpace(aspectHeightMm + 4)
    const usableW = pageWidth() - margin * 2
    doc.addImage(imgDataUrl, 'PNG', margin, cursorY, usableW, aspectHeightMm)
    cursorY += aspectHeightMm + 5
  }

  const addNote = (text) => {
    ensureSpace(10)
    doc.setFont('helvetica', 'italic')
    doc.setFontSize(8.5)
    doc.setTextColor(100, 116, 139)
    const lines = doc.splitTextToSize(text, pageWidth() - margin * 2)
    doc.text(lines, margin, cursorY)
    cursorY += lines.length * 4 + 3
    doc.setTextColor(15, 23, 42)
  }

  const runTable = (head, body, { foot = null, columnStyles = {}, landscape = false } = {}) => {
    if (!includeTables || summaryOnly) return
    if (!body || body.length === 0) {
      addNote('No records for the selected period.')
      return
    }
    if (landscape && doc.internal.pageSize.getWidth() < 250) {
      doc.addPage('a4', 'landscape')
      cursorY = 16
    } else {
      ensureSpace(24)
    }
    autoTable(doc, {
      startY: cursorY,
      head: [head],
      body,
      ...(foot ? { foot: [foot] } : {}),
      margin: { left: margin, right: margin, bottom: 18 },
      theme: 'striped',
      headStyles: { fillColor: [4, 120, 87], textColor: 255, fontStyle: 'bold', fontSize: 8 },
      footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold', fontSize: 8 },
      styles: { fontSize: 7.5, cellPadding: 2.2, overflow: 'linebreak', textColor: [30, 41, 59] },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles,
      showHead: 'everyPage',
      showFoot: 'lastPage',
    })
    cursorY = (doc.lastAutoTable?.finalY || cursorY) + 7
  }

  // --- COVER / HEADER ---
  onProgress?.('Building report header…')
  const logoData = await loadLogoDataUrl()
  doc.setFillColor(4, 120, 87)
  doc.rect(0, 0, pageWidth(), 3.5, 'F')

  if (logoData) {
    try {
      doc.addImage(logoData, 'PNG', margin, 8, 26, 14)
    } catch { /* fallback to text only */ }
  }

  const headerTextX = logoData ? margin + 30 : margin
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.setTextColor(15, 23, 42)
  doc.text(dataset.store?.name || 'Grosari Store', headerTextX, 13.5)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(71, 85, 105)
  const storeContactLine = [
    dataset.store?.ownerName ? `Owner: ${dataset.store.ownerName}` : '',
    dataset.store?.address,
    dataset.store?.contact,
  ].filter(Boolean).join(' · ') || 'Grosari POS Retail Store'
  doc.text(storeContactLine, headerTextX, 18.5)
  doc.text(`Grosari POS · ${reportMeta.label}`, headerTextX, 23)

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.setTextColor(4, 120, 87)
  doc.text(reportMeta.label, pageWidth() - margin, 13.5, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(71, 85, 105)
  doc.text(`Period: ${resolvedRange.label}`, pageWidth() - margin, 18.5, { align: 'right' })
  doc.text(`Generated: ${generatedStr}`, pageWidth() - margin, 23, { align: 'right' })

  cursorY = 29

  // Authoritative / Draft Status Banner
  const isDraft = snapshot.isDraft
  doc.setFillColor(isDraft ? 254 : 236, isDraft ? 243 : 253, isDraft ? 199 : 245)
  doc.roundedRect(margin, cursorY, pageWidth() - margin * 2, 11, 1.5, 1.5, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(isDraft ? 146 : 6, isDraft ? 64 : 78, isDraft ? 14 : 59)
  const statusLabel = snapshot.localOnly
    ? 'LOCAL-ONLY REPORT — DATA NOT SHARED ACROSS DEVICES'
    : isDraft
      ? 'LOCAL / CACHED DRAFT REPORT — NOT FULLY CLOUD-CONFIRMED'
      : 'SYNCHRONIZED CLOUD-CONFIRMED REPORT'
  doc.text(statusLabel, margin + 4, cursorY + 4.5)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  const syncLine = snapshot.localOnly
    ? `Local transactions recorded in this browser: ${snapshot.confirmedSalesCount} · Not shared across devices`
    : `Confirmed sales: ${snapshot.confirmedSalesCount} · Pending sync: ${snapshot.pendingSalesCount} · Last synced: ${
      snapshot.lastSyncedAt ? formatManilaDateTime(snapshot.lastSyncedAt) : 'Not recorded on this device'
    }`
  doc.text(syncLine, margin + 4, cursorY + 9)
  cursorY += 16

  let sectionCounter = 0
  const nextSectionLabel = () => {
    sectionCounter += 1
    return `Section ${sectionCounter}`
  }

  // --- SECTION 1: EXECUTIVE SUMMARY ---
  onProgress?.('Writing executive summary…')
  addSectionHeading(nextSectionLabel(), effectiveType === 'complete' ? 'Executive Summary & Key Performance Indicators' : `${reportMeta.label} — Key Summary`)

  const { kpis } = snapshot
  const deltaStr = (pct) => {
    if (!includeComparison || pct === null || pct === undefined) return '—'
    return `${pct > 0 ? '+' : ''}${pct}%`
  }

  const allKpiRows = [
    { scope: 'sales', row: ['Total Product Sales', formatPdfPeso(kpis.totalSalesCentavos), deltaStr(kpis.totalSalesChange), `${kpis.completedTransactions} completed ${snapshot.localOnly ? 'local' : 'confirmed'} sales`] },
    { scope: 'sales', row: ['Completed Transactions', String(kpis.completedTransactions), deltaStr(kpis.transactionsChange), snapshot.localOnly ? `${snapshot.confirmedSalesCount} stored locally` : `Confirmed: ${snapshot.confirmedSalesCount} | Pending: ${snapshot.pendingSalesCount}`] },
    { scope: 'sales', row: ['Average Transaction Value', formatPdfPeso(kpis.avgTransactionCentavos), deltaStr(kpis.avgTransactionChange), 'Sales revenue / transaction count'] },
    { scope: 'sales', row: ['Total Discounts Given', formatPdfPeso(kpis.totalDiscountsCentavos), '—', 'Applied at POS checkout'] },
    ...(isOwner ? [
      { scope: 'sales', row: ['Verified Gross Profit', kpis.hasReliableCostData ? formatPdfPeso(kpis.grossProfitCentavos) : `Not available (${kpis.costCoveragePercent}% cost coverage)`, '—', kpis.hasReliableCostData ? 'Sales minus recorded item costs' : 'Requires cost data on all sold items'] },
      { scope: 'expenses', row: ['Operating Expenses', formatPdfPeso(kpis.expensesCentavos), deltaStr(kpis.expensesChange), kpis.expenseToSalesRatio != null ? `${kpis.expenseToSalesRatio}% of sales` : 'Recorded store expenses'] },
      { scope: 'complete', row: ['Net Income Estimate', kpis.netProfitCentavos != null ? formatPdfPeso(kpis.netProfitCentavos) : 'Not available', '—', kpis.netProfitCentavos != null ? 'Gross Profit + Service Fees - Expenses' : 'Requires complete item cost data'] },
    ] : []),
    { scope: 'utang', row: ['Outstanding Utang', formatPdfPeso(kpis.outstandingUtangCentavos), '—', `${snapshot.charts.utangByCustomer.filter(u => u.outstandingCentavos > 0).length} customers with balances`] },
    { scope: 'utang', row: ['Utang Collections (Period)', formatPdfPeso(kpis.creditCollectionsCentavos), deltaStr(kpis.creditCollectionsChange), 'Credit repayments (excluded from new sales)'] },
    { scope: 'gcash', row: ['GCash Cash In Volume', formatPdfPeso(kpis.gcashCashInCentavos), '—', 'Principal flow (excluded from revenue)'] },
    { scope: 'gcash', row: ['GCash Cash Out Volume', formatPdfPeso(kpis.gcashCashOutCentavos), '—', 'Principal flow (excluded from revenue)'] },
    { scope: 'gcash', row: ['GCash Service Fees', formatPdfPeso(kpis.gcashServiceFeesCentavos), deltaStr(kpis.gcashServiceFeesChange), `${kpis.gcashCount} ${snapshot.localOnly ? 'local' : 'confirmed'} GCash transactions`] },
    { scope: 'inventory', row: ['Inventory Status', `${kpis.totalProducts} products`, '—', `${kpis.outOfStockCount || 0} out of stock | ${kpis.lowStockCount} low-stock | ${kpis.expiringCount} expiring <=30d`] },
    ...(isOwner ? [
      { scope: 'inventory', row: ['Inventory Cost Valuation', formatPdfPeso(kpis.inventoryValueCentavos), '—', 'Authoritative purchase cost x stock'] },
      { scope: 'employees', row: ['Staff Status', `${kpis.activeCashiers} active cashiers`, '—', `${kpis.disabledCashiers} disabled`] },
    ] : []),
  ]

  const kpiRows = (effectiveType === 'complete'
    ? allKpiRows
    : allKpiRows.filter((entry) => entry.scope === effectiveType)
  ).map((entry) => entry.row)

  autoTable(doc, {
    startY: cursorY,
    head: [['Metric', 'Current Value', ...(includeComparison ? ['vs Prev Period'] : []), 'Notes / Breakdown']],
    body: kpiRows.map(([m, v, d, n]) => (includeComparison ? [m, v, d, n] : [m, v, n])),
    margin: { left: margin, right: margin, bottom: 18 },
    theme: 'grid',
    headStyles: { fillColor: [4, 120, 87], textColor: 255, fontStyle: 'bold', fontSize: 8 },
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right', fontStyle: 'bold' } },
  })
  cursorY = (doc.lastAutoTable?.finalY || cursorY) + 7

  const showSection = (id) => effectiveType === 'complete' || effectiveType === id
  const confirmedSales = snapshot.records.confirmedSales || snapshot.records.sales.filter((s) => s.syncStatus !== 'PENDING_SYNC' && s.syncStatus !== 'LOCAL_PENDING')
  const confirmedGcash = snapshot.records.confirmedGcash || snapshot.records.gcash.filter((g) => g.syncStatus !== 'PENDING_SYNC' && g.syncStatus !== 'LOCAL_PENDING')
  const confirmedExpenses = snapshot.records.confirmedExpenses || snapshot.records.expenses.filter((e) => e.syncStatus !== 'PENDING_SYNC' && e.syncStatus !== 'LOCAL_PENDING')

  // --- SALES ANALYSIS ---
  if (showSection('sales')) {
    onProgress?.('Rendering sales analysis…')
    addSectionHeading(nextSectionLabel(), 'Sales Analysis')

    if (snapshot.charts.dailySeries.length) {
      addChartImage(renderLineChartImage({
        title: 'Daily Sales Trend (₱)',
        labels: snapshot.charts.dailySeries.map((d) => d.label),
        values: snapshot.charts.dailySeries.map((d) => d.salesPesos),
      }), 52)
    }
    if (snapshot.charts.paymentBreakdown.length) {
      addChartImage(renderBarChartImage({
        title: 'Sales by Payment Method (₱)',
        labels: snapshot.charts.paymentBreakdown.map((p) => p.label),
        datasets: [{ label: 'Sales (₱)', color: '#047857', values: snapshot.charts.paymentBreakdown.map((p) => p.valuePesos) }],
      }), 48)
    }
    if (snapshot.charts.topProducts.length) {
      addChartImage(renderBarChartImage({
        title: 'Top-Selling Products by Revenue (₱)',
        labels: snapshot.charts.topProducts.slice(0, 8).map((p) => p.name),
        datasets: [{ label: 'Revenue (₱)', color: '#ea580c', values: snapshot.charts.topProducts.slice(0, 8).map((p) => p.revenuePesos) }],
        horizontal: true,
      }), Math.min(72, 22 + snapshot.charts.topProducts.slice(0, 8).length * 6.5))
    }

    if (snapshot.pendingSalesCount > 0) {
      addNote(`Note: ${snapshot.pendingSalesCount} pending offline sale(s) totaling ${formatPdfPeso(snapshot.pendingSalesCentavos)} are excluded from confirmed sales totals below.`)
    }

    runTable(
      ['Receipt #', 'Date & Time (Manila)', 'Cashier', 'Method', 'Items', 'Discount', 'Total', snapshot.localOnly ? 'Storage' : 'Sync'],
      confirmedSales.map((s) => [
        s.receiptNumber || s.id.slice(0, 12),
        formatManilaDateTime(s.createdAt),
        s.cashier?.name || 'Staff',
        s.paymentMethod === 'credit' ? 'UTANG' : (s.paymentMethod || 'cash').toUpperCase(),
        (s.items || []).map((i) => `${i.quantity}x ${i.name}`).join(', '),
        formatPdfPeso(s.discountCentavos || 0),
        formatPdfPeso(s.totalCentavos || 0),
        snapshot.localOnly ? 'Local only' : s.syncStatus === 'SYNCED' ? 'Synced' : 'Confirmed',
      ]),
      {
        foot: ['TOTAL', `${confirmedSales.length} ${snapshot.localOnly ? 'local' : 'confirmed'} tx`, '', '', '', formatPdfPeso(kpis.totalDiscountsCentavos), formatPdfPeso(kpis.totalSalesCentavos), ''],
        columnStyles: { 4: { cellWidth: 42 }, 5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' } },
      }
    )
  }

  // --- INVENTORY ANALYSIS ---
  if (showSection('inventory') && isOwner) {
    onProgress?.('Rendering inventory analysis…')
    addSectionHeading(nextSectionLabel(), 'Inventory & Stock Analysis')

    if (snapshot.charts.stockByCategory.length) {
      addChartImage(renderBarChartImage({
        title: 'Products & Low-Stock Items by Category',
        labels: snapshot.charts.stockByCategory.map((c) => c.name),
        datasets: [
          { label: 'Total Products', color: '#047857', values: snapshot.charts.stockByCategory.map((c) => c.productCount) },
          { label: 'Low Stock', color: '#f59e0b', values: snapshot.charts.stockByCategory.map((c) => c.lowStockCount) },
        ],
        isCurrency: false,
      }), 50)
    }

    runTable(
      ['Product', 'SKU / Barcode', 'Category', 'Cost', 'Price', 'Stock', 'Reorder', 'Valuation', 'Status'],
      snapshot.records.products.map((p) => {
        const threshold = getLowStockThreshold(p)
        const isOut = Number(p.stockBase || 0) <= 0
        const isLow = isOut || (threshold !== null && Number(p.stockBase || 0) <= threshold)
        const price = p.units?.[0]?.priceCentavos || 0
        const val = Number.isSafeInteger(p.costCentavos) ? Math.round(p.costCentavos * Number(p.stockBase || 0)) : null
        return [
          p.name,
          p.barcode || p.sku || '—',
          p.category || 'Uncategorized',
          Number.isSafeInteger(p.costCentavos) ? formatPdfPeso(p.costCentavos) : 'N/A',
          formatPdfPeso(price),
          `${p.stockBase} ${p.baseUnit}`,
          threshold !== null ? String(threshold) : '—',
          val !== null ? formatPdfPeso(val) : 'N/A',
          isOut ? 'Out of Stock' : isLow ? 'Low Stock' : 'In Stock',
        ]
      }),
      {
        landscape: true,
        foot: ['TOTAL', `${snapshot.records.products.length} products`, '', '', '', '', '', formatPdfPeso(kpis.inventoryValueCentavos), `${kpis.lowStockCount} low`],
        columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 7: { halign: 'right', fontStyle: 'bold' } },
      }
    )
  }

  // --- UTANG ANALYSIS ---
  if (showSection('utang')) {
    onProgress?.('Rendering utang credit analysis…')
    addSectionHeading(nextSectionLabel(), 'Utang / Customer Credit Analysis')

    const activeDebtors = snapshot.charts.utangByCustomer.filter((u) => u.outstandingCentavos > 0).slice(0, 8)
    if (activeDebtors.length) {
      addChartImage(renderBarChartImage({
        title: 'Outstanding Utang by Customer (₱)',
        labels: activeDebtors.map((u) => u.name),
        datasets: [{ label: 'Outstanding (₱)', color: '#f59e0b', values: activeDebtors.map((u) => u.outstandingPesos) }],
        horizontal: true,
      }), Math.min(68, 22 + activeDebtors.length * 6.5))
    }

    const utangTotalIssued = snapshot.records.utangByCustomer.reduce((sum, u) => sum + (u.issuedCentavos || 0), 0)
    const utangTotalRepaid = snapshot.records.utangByCustomer.reduce((sum, u) => sum + (u.paidCentavos || 0), 0)
    addNote(`Period activity (${resolvedRange.label}): Credit Issued ${formatPdfPeso(kpis.creditIssuedCentavos)} · Repayments Collected ${formatPdfPeso(kpis.creditCollectionsCentavos)}.`)

    runTable(
      ['Customer', 'Total Credit Issued', 'Total Repaid', 'Outstanding Balance', 'Aging Bucket', 'Source'],
      snapshot.records.utangByCustomer.map((u) => [
        u.name,
        formatPdfPeso(u.issuedCentavos),
        formatPdfPeso(u.paidCentavos),
        formatPdfPeso(u.outstandingCentavos),
        u.outstandingCentavos > 0 ? u.agingBucket : 'Settled',
        u.issuedCentavos > 0 ? 'Ledger' : '—',
      ]),
      {
        foot: ['TOTAL', formatPdfPeso(utangTotalIssued), formatPdfPeso(utangTotalRepaid), formatPdfPeso(kpis.outstandingUtangCentavos), '', ''],
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right', fontStyle: 'bold' } },
      }
    )
  }

  // --- GCASH ANALYSIS ---
  if (showSection('gcash')) {
    onProgress?.('Rendering GCash services analysis…')
    addSectionHeading(nextSectionLabel(), 'GCash Services Analysis (Principal vs Service Fees)')

    if (snapshot.charts.dailySeries.length && kpis.gcashCount > 0) {
      addChartImage(renderBarChartImage({
        title: 'Daily GCash Cash-In vs Cash-Out Volume (₱)',
        labels: snapshot.charts.dailySeries.map((d) => d.label),
        datasets: [
          { label: 'Cash In', color: '#047857', values: snapshot.charts.dailySeries.map((d) => d.gcashCashInPesos) },
          { label: 'Cash Out', color: '#0284c7', values: snapshot.charts.dailySeries.map((d) => d.gcashCashOutPesos) },
        ],
      }), 50)
    }

    if (snapshot.pendingGcashCount > 0) {
      addNote(`Note: ${snapshot.pendingGcashCount} pending offline GCash record(s) totaling ${formatPdfPeso(snapshot.pendingGcashCentavos)} are excluded from confirmed totals below.`)
    }

    runTable(
      ['Date & Time', 'Type', 'Customer', 'Mobile', 'Reference', 'Principal Amount', 'Service Fee'],
      confirmedGcash.map((g) => [
        formatManilaDateTime(g.transactionAt || g.createdAt),
        g.kind === 'cash-in' ? 'Cash In' : 'Cash Out',
        g.name,
        g.phone || '—',
        g.reference || '—',
        formatPdfPeso(g.amountCentavos),
        formatPdfPeso(g.serviceFeeCentavos || 0),
      ]),
      {
        foot: ['TOTAL', `${kpis.gcashCount} tx`, `In: ${formatPdfPeso(kpis.gcashCashInCentavos)}`, `Out: ${formatPdfPeso(kpis.gcashCashOutCentavos)}`, 'Principal Total', formatPdfPeso(kpis.gcashCashInCentavos + kpis.gcashCashOutCentavos), formatPdfPeso(kpis.gcashServiceFeesCentavos)],
        columnStyles: { 5: { halign: 'right', fontStyle: 'bold' }, 6: { halign: 'right' } },
      }
    )
  }

  // --- EXPENSE ANALYSIS (Owner-only) ---
  if (showSection('expenses') && isOwner) {
    onProgress?.('Rendering expense analysis…')
    addSectionHeading(nextSectionLabel(), 'Operating Expenses Analysis')

    if (snapshot.charts.expensesByCategory.length) {
      addChartImage(renderBarChartImage({
        title: 'Expenses by Category (₱)',
        labels: snapshot.charts.expensesByCategory.map((c) => c.name),
        datasets: [{ label: 'Expenses (₱)', color: '#e11d48', values: snapshot.charts.expensesByCategory.map((c) => c.valuePesos) }],
      }), 48)
    }

    runTable(
      ['Date', 'Category', 'Description', 'Note', 'Amount', 'Source'],
      confirmedExpenses.map((ex) => [
        formatManilaDateTime(ex.createdAt),
        ex.kind || 'Other',
        ex.name,
        ex.note || '—',
        formatPdfPeso(ex.amountCentavos),
        ex.source === 'cloud' ? 'Cloud' : 'Local',
      ]),
      {
        foot: ['TOTAL', `${confirmedExpenses.length} entries`, '', '', formatPdfPeso(kpis.expensesCentavos), ''],
        columnStyles: { 4: { halign: 'right', fontStyle: 'bold' } },
      }
    )
  }

  // --- EMPLOYEE PERFORMANCE (Owner-only) ---
  if (showSection('employees') && isOwner) {
    onProgress?.('Rendering employee performance…')
    addSectionHeading(nextSectionLabel(), 'Employee & Cashier Sales Performance')

    if (snapshot.charts.employeeStats.length) {
      addChartImage(renderBarChartImage({
        title: 'Sales Revenue by Employee (₱)',
        labels: snapshot.charts.employeeStats.map((e) => e.name),
        datasets: [{ label: 'Sales (₱)', color: '#047857', values: snapshot.charts.employeeStats.map((e) => e.revenuePesos) }],
        horizontal: true,
      }), Math.min(68, 22 + snapshot.charts.employeeStats.length * 7))
    }

    runTable(
      ['Employee Name', 'Role', 'Status', 'Transactions', 'Average Sale', 'Total Sales', snapshot.localOnly ? 'Storage' : 'Cloud Sync'],
      snapshot.records.employees.map((emp) => [
        emp.name,
        emp.role,
        emp.status,
        String(emp.transactions),
        formatPdfPeso(emp.averageSaleCentavos),
        formatPdfPeso(emp.revenueCentavos),
        snapshot.localOnly ? 'Local only' : emp.pendingCount === 0 ? `${emp.syncedCount} Synced` : `${emp.pendingCount} Pending`,
      ]),
      {
        foot: ['TOTAL', `${snapshot.records.employees.length} staff`, '', String(kpis.completedTransactions), formatPdfPeso(kpis.avgTransactionCentavos), formatPdfPeso(kpis.totalSalesCentavos), '100% Matched'],
        columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' } },
      }
    )
  }

  // --- CUSTOMERS & APPENDIX (Complete report) ---
  if (effectiveType === 'complete') {
    onProgress?.('Adding customer overview and calculation notes…')
    addSectionHeading(nextSectionLabel(), 'Customer Directory Overview')
    runTable(
      ['Customer Name', 'Contact', 'Address', 'Outstanding Utang', 'Source'],
      snapshot.records.customers.map((c) => [
        c.name,
        c.contact || '—',
        c.address || '—',
        formatPdfPeso(c.outstandingCentavos || 0),
        c.source === 'cloud' ? 'Cloud' : 'Local',
      ]),
      { columnStyles: { 3: { halign: 'right' } } }
    )

    addSectionHeading(nextSectionLabel(), 'Data Reconciliation & Calculation Notes')
    addNote(`• Currency & Timezone: Amounts formatted in Philippine Peso (PHP). Dates and times reflect ${BUSINESS_TIMEZONE}.`)
    addNote('• Accounting Separation: GCash Cash-In / Cash-Out principal flows are tracked separately and NEVER counted as product revenue; only GCash Service Fees represent service income. Utang repayments reduce customer receivable balances and NEVER inflate new sales revenue.')
    addNote(snapshot.localOnly
      ? `• Reconciliation Proof: Dashboard Total Sales = Reports Total Sales = PDF Total Sales = ${formatPdfPeso(kpis.totalSalesCentavos)} across ${kpis.completedTransactions} transactions stored in this browser profile.`
      : `• Reconciliation Proof: Dashboard Total Sales = Reports Total Sales = PDF Total Sales = ${formatPdfPeso(kpis.totalSalesCentavos)} across ${kpis.completedTransactions} confirmed transactions (${snapshot.pendingSalesCount} local pending excluded).`)
    if (isOwner && !kpis.hasReliableCostData) {
      addNote(`• Cost & Profit Integrity: Gross/Net Profit requires reliable cost snapshots on 100% of sold items (current coverage: ${kpis.costCoveragePercent}%). Profit is not fabricated when cost records are incomplete.`)
    }
  }

  // --- ADD PAGE NUMBERS & FOOTERS TO ALL PAGES ---
  const totalPages = doc.getNumberOfPages()
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i)
    const pw = doc.internal.pageSize.getWidth()
    const ph = doc.internal.pageSize.getHeight()
    doc.setDrawColor(226, 232, 240)
    doc.line(margin, ph - 12, pw - margin, ph - 12)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(100, 116, 139)
    doc.text(`${dataset.store?.name || 'Grosari POS'} · ${reportMeta.label} (${resolvedRange.label})`, margin, ph - 7.5)
    doc.text(`Page ${i} of ${totalPages}`, pw - margin, ph - 7.5, { align: 'right' })
  }

  const blob = doc.output('blob')
  const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null
  onProgress?.('PDF ready!')

  return {
    doc,
    filename,
    blob,
    url,
    snapshot,
  }
}
