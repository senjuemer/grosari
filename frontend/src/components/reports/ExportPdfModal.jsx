import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, ExternalLink, FileText, LoaderCircle, Printer, Share2, X } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { DATE_PRESETS, loadStoreAnalyticsDataset, resolveDateRange } from '../../services/analyticsData'
import { getCachedStoreProfile } from '../../services/storeProfile'

const PDF_REPORT_TYPES = [
  { id: 'complete', label: 'Complete Business Report', description: 'Executive summary, all charts, financial insights, and detailed records', ownerOnly: false },
  { id: 'sales', label: 'Sales Report', description: 'Sales trends, payment methods, top products, and transaction log', ownerOnly: false },
  { id: 'inventory', label: 'Inventory Report', description: 'Stock levels, categories, low-stock alerts, and valuation', ownerOnly: true },
  { id: 'utang', label: 'Utang Report', description: 'Customer credit balances, issued credit, and repayment collections', ownerOnly: false },
  { id: 'gcash', label: 'GCash Report', description: 'Cash-In, Cash-Out volume, service fees, and reference ledger', ownerOnly: false },
  { id: 'expenses', label: 'Expense Report', description: 'Operating expenses by category, ratio, and details', ownerOnly: true },
  { id: 'employees', label: 'Employee Sales Report', description: 'Cashier sales attribution, transaction counts, and sync status', ownerOnly: true },
]

export default function ExportPdfModal({
  open,
  onClose,
  defaultReportType = 'complete',
  defaultPreset = 'last30',
  defaultCustomStart = '',
  defaultCustomEnd = '',
  preloadedDataset = null,
}) {
  const { user } = useAuth()
  const isOwner = user?.storeRole === 'owner'
  const availableTypes = useMemo(
    () => PDF_REPORT_TYPES.filter((type) => isOwner || !type.ownerOnly),
    [isOwner]
  )

  const [reportType, setReportType] = useState(defaultReportType)
  const [preset, setPreset] = useState(defaultPreset)
  const [customStart, setCustomStart] = useState(defaultCustomStart)
  const [customEnd, setCustomEnd] = useState(defaultCustomEnd)
  const [includeCharts, setIncludeCharts] = useState(true)
  const [includeTables, setIncludeTables] = useState(true)
  const [includeComparison, setIncludeComparison] = useState(true)
  const [summaryOnly, setSummaryOnly] = useState(false)

  const [generating, setGenerating] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [error, setError] = useState('')
  const [generated, setGenerated] = useState(null)

  useEffect(() => {
    if (!open) return
    const safeType = availableTypes.some((t) => t.id === defaultReportType) ? defaultReportType : availableTypes[0]?.id || 'complete'
    setReportType(safeType)
    setPreset(defaultPreset || 'last30')
    setCustomStart(defaultCustomStart || '')
    setCustomEnd(defaultCustomEnd || '')
    setError('')
    setProgressText('')
    setGenerated((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url)
      return null
    })
  }, [open, defaultReportType, defaultPreset, defaultCustomStart, defaultCustomEnd, availableTypes])

  useEffect(() => () => {
    if (generated?.url) URL.revokeObjectURL(generated.url)
  }, [generated])

  if (!open) return null

  const resolvedRange = resolveDateRange(preset, customStart, customEnd)
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function'

  const handleGenerate = async (autoAction = 'download') => {
    setError('')
    setGenerating(true)
    setProgressText('Loading store records…')
    try {
      const [{ generateBusinessReportPdf }, rawDataset, latestProfile] = await Promise.all([
        import('../../services/pdfExport'),
        preloadedDataset ? Promise.resolve(preloadedDataset) : loadStoreAnalyticsDataset({ user }),
        getCachedStoreProfile(user).catch(() => null),
      ])
      const dataset = rawDataset
        ? {
            ...rawDataset,
            store: {
              ...(rawDataset.store || {}),
              ...(latestProfile?.storeId && latestProfile.source === 'cloud'
                ? {
                    name: latestProfile.storeName || rawDataset.store?.name || '',
                    ownerName: latestProfile.owner || rawDataset.store?.ownerName || '',
                    address: latestProfile.address || rawDataset.store?.address || '',
                    contact: latestProfile.contact || rawDataset.store?.contact || '',
                    receiptMessage: latestProfile.receiptMessage || rawDataset.store?.receiptMessage || 'Maraming salamat po!',
                  }
                : {}),
            },
          }
        : rawDataset
      const result = await generateBusinessReportPdf({
        dataset,
        range: resolvedRange,
        options: {
          reportType,
          includeCharts,
          includeTables,
          includeComparison,
          summaryOnly,
        },
        onProgress: setProgressText,
      })

      setGenerated((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url)
        return result
      })

      if (autoAction === 'download') {
        result.doc.save(result.filename)
      } else if (autoAction === 'open' && result.url) {
        window.open(result.url, '_blank', 'noopener,noreferrer')
      } else if (autoAction === 'print' && result.url) {
        const win = window.open(result.url, '_blank', 'noopener,noreferrer')
        if (win) {
          win.addEventListener?.('load', () => { try { win.print() } catch { /* ignore */ } })
        }
      }
    } catch (err) {
      setError(err?.message || 'Could not generate PDF report. Please try again.')
    } finally {
      setGenerating(false)
    }
  }

  const handleShare = async () => {
    if (!generated?.blob || !canShare) return
    try {
      const file = new File([generated.blob], generated.filename, { type: 'application/pdf' })
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        window.open(generated.url, '_blank', 'noopener,noreferrer')
        return
      }
      await navigator.share({
        title: `Grosari POS — ${generated.filename}`,
        text: `Report for ${resolvedRange.label}`,
        files: [file],
      })
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Could not open mobile share sheet. Use Download or Open PDF below.')
      }
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-pdf-title"
        className="flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700">
              <FileText size={20} />
            </span>
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-sari-700">Export to PDF</p>
              <h2 id="export-pdf-title" className="text-lg font-black text-slate-900">Generate Business Report</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="rounded-xl bg-slate-100 p-2 text-slate-500 hover:bg-slate-200"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          {/* Report Type */}
          <div>
            <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Report Type
            </label>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {availableTypes.map((type) => (
                <button
                  key={type.id}
                  type="button"
                  onClick={() => { setReportType(type.id); setGenerated(null) }}
                  className={`rounded-xl border p-3 text-left transition ${
                    reportType === type.id
                      ? 'border-sari-600 bg-sari-50 ring-2 ring-sari-100'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <p className="text-sm font-bold text-slate-900">{type.label}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{type.description}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Date Range */}
          <div>
            <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Reporting Period
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => { setPreset(p.id); setGenerated(null) }}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                    preset === p.id
                      ? 'border-sari-600 bg-sari-700 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {preset === 'custom' && (
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="text-xs font-bold text-slate-600">
                  Start date
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => { setCustomStart(e.target.value); setGenerated(null) }}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 py-2 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
                  />
                </label>
                <label className="text-xs font-bold text-slate-600">
                  End date
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => { setCustomEnd(e.target.value); setGenerated(null) }}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 py-2 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
                  />
                </label>
              </div>
            )}
            <p className="mt-2 text-xs text-slate-500">
              Selected range: <strong className="text-slate-700">{resolvedRange.label}</strong>
            </p>
          </div>

          {/* Export Options */}
          <div>
            <span className="block text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Report Contents
            </span>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={summaryOnly}
                  onChange={(e) => { setSummaryOnly(e.target.checked); setGenerated(null) }}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>Summary-only (KPIs only)</span>
              </label>
              <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={includeComparison}
                  onChange={(e) => { setIncludeComparison(e.target.checked); setGenerated(null) }}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>Previous period comparison</span>
              </label>
              <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  disabled={summaryOnly}
                  checked={includeCharts && !summaryOnly}
                  onChange={(e) => { setIncludeCharts(e.target.checked); setGenerated(null) }}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>Include charts</span>
              </label>
              <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  disabled={summaryOnly}
                  checked={includeTables && !summaryOnly}
                  onChange={(e) => { setIncludeTables(e.target.checked); setGenerated(null) }}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>Include detailed tables</span>
              </label>
            </div>
          </div>

          {generating && (
            <div role="status" className="flex items-center gap-3 rounded-xl bg-blue-50 p-3.5 text-xs font-bold text-blue-800">
              <LoaderCircle size={18} className="animate-spin shrink-0" />
              <span>{progressText || 'Generating PDF…'}</span>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-bold text-rose-800">
              <AlertCircle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {generated && !generating && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-800">
                <CheckCircle2 size={16} />
                <span>Generated {generated.filename}</span>
              </div>
              {generated.snapshot?.isDraft && (
                <p className="mt-1 text-[11px] text-amber-800 font-semibold">
                  {generated.snapshot.localOnly
                    ? 'Note: Report contains records stored in this browser profile and is not shared across devices.'
                    : 'Note: Report contains local cached or pending offline records and is labeled as a Local/Cached Draft.'}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => generated.doc.save(generated.filename)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sari-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-sari-800"
                >
                  <Download size={14} /> Download PDF
                </button>
                {generated.url && (
                  <a
                    href={generated.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                  >
                    <ExternalLink size={14} /> Open / Preview
                  </a>
                )}
                {generated.url && (
                  <button
                    type="button"
                    onClick={() => {
                      const win = window.open(generated.url, '_blank', 'noopener,noreferrer')
                      if (win) win.addEventListener?.('load', () => { try { win.print() } catch { /* ignore */ } })
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Printer size={14} /> Print
                  </button>
                )}
                {canShare && (
                  <button
                    type="button"
                    onClick={handleShare}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Share2 size={14} /> Share
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate('open')}
            className="rounded-xl border border-sari-200 bg-white px-4 py-2.5 text-sm font-bold text-sari-700 hover:bg-sari-50 disabled:opacity-60"
          >
            Preview PDF
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate('download')}
            className="inline-flex items-center gap-2 rounded-xl bg-sari-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60"
          >
            <Download size={16} />
            {generating ? 'Generating…' : 'Generate PDF'}
          </button>
        </div>
      </section>
    </div>
  )
}
