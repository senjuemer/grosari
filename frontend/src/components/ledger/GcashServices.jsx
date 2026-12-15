import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Camera, CheckCircle2, Smartphone, WalletCards } from 'lucide-react'
import PageHeader from '../common/PageHeader'
import GcashReceiptScanner from './GcashReceiptScanner'
import { useAuth } from '../../context/AuthContext'
import { formatPeso, pesosToCentavos } from '../../utils/currency'
import { getPhMobileMaxLength, sanitizePhMobileInput, validatePhMobileInput } from '../../utils/phMobile'
import { AMOUNT_UNVERIFIED_MESSAGE, parseStrictPesoToken } from '../../utils/gcashReceipt'
import { saveGcashService } from '../../services/gcash'
import { computeGcashSummary, invalidateAnalyticsCache, resolveDateRange } from '../../services/analyticsData'
import { isHostedSyncEnabled } from '../../services/sync'
import {
  DUPLICATE_GCASH_REFERENCE_MESSAGE,
  loadMergedLedgerRecords,
  normalizeGcashReference,
} from '../../services/cloudLedgers'

const serviceOptions = [
  { id: 'cash-in', label: 'Cash In', description: 'Record money received through GCash', icon: WalletCards },
  { id: 'cash-out', label: 'Cash Out', description: 'Record money sent through GCash', icon: Smartphone },
]

const toLocalDateTime = (date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

export default function GcashServices() {
  const { user } = useAuth()
  const localOnly = !isHostedSyncEnabled()
  const [records, setRecords] = useState([])
  const [summaryPreset, setSummaryPreset] = useState('last30')
  const [mode, setMode] = useState('cash-in')
  const [form, setForm] = useState({ name: '', phone: '', amount: '', serviceFee: '', reference: '', transactionAt: toLocalDateTime(new Date()) })
  const [confirmed, setConfirmed] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [uncertainFields, setUncertainFields] = useState([])
  const [error, setError] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const [message, setMessage] = useState('')
  const [noticeTone, setNoticeTone] = useState('info') // info | warning
  const [saving, setSaving] = useState(false)
  const submitLock = useRef(false)

  const loadRecords = useCallback(async () => {
    const saved = await loadMergedLedgerRecords({ user, type: 'gcash' })
    setRecords(saved)
  }, [user])

  useEffect(() => {
    void loadRecords()
    const onSync = () => { void loadRecords() }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
    }
  }, [loadRecords])

  const duplicateReferenceMatch = useMemo(() => {
    const targetRef = normalizeGcashReference(form.reference)
    if (targetRef.length < 4) return null
    return records.find((r) => normalizeGcashReference(r.reference) === targetRef) || null
  }, [form.reference, records])

  const updateForm = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setUncertainFields((prev) => (prev.includes(key) ? prev.filter((f) => f !== key) : prev))
  }

  const changeMode = (nextMode) => {
    setMode(nextMode)
    setError('')
    setMessage('')
    setNoticeTone('info')
  }

  const handleReceiptDetected = (receipt) => {
    setError('')
    setScannerOpen(false)
    if (!receipt) return

    const amountNeedsReview = Boolean(
      receipt.evaluation?.amountAmbiguous ||
      receipt.evaluation?.uncertainFields?.includes('amount') ||
      !receipt.amount,
    )

    setForm((current) => ({
      ...current,
      name: receipt.name ?? current.name,
      phone: receipt.phone ? sanitizePhMobileInput(receipt.phone).value : current.phone,
      amount: amountNeedsReview ? '' : (receipt.amount ?? current.amount),
      reference: receipt.reference ?? current.reference,
      transactionAt: receipt.transactionAt || '',
    }))

    const uncertain = Array.isArray(receipt.evaluation?.uncertainFields) ? receipt.evaluation.uncertainFields : []
    setUncertainFields(amountNeedsReview ? [...new Set([...uncertain, 'amount'])] : uncertain)
    if (amountNeedsReview) {
      setNoticeTone('warning')
      setMessage(AMOUNT_UNVERIFIED_MESSAGE)
    } else if (receipt.evaluation?.confident) {
      setNoticeTone('info')
      setMessage('Receipt details extracted. Please verify before saving.')
    } else {
      setNoticeTone('warning')
      setMessage('Some receipt details could not be read clearly. Please review them.')
    }
  }

  const saveCashService = async (event) => {
    event.preventDefault()
    if (submitLock.current) return
    setError('')
    setMessage('')
    setNoticeTone('info')
    if (!confirmed) {
      setError('Confirm that you checked this transaction in the GCash app.')
      return
    }
    if (duplicateReferenceMatch) {
      setError(DUPLICATE_GCASH_REFERENCE_MESSAGE)
      return
    }

    const strictAmount = parseStrictPesoToken(form.amount)
    if (!strictAmount.ok) {
      setUncertainFields((prev) => [...new Set([...prev, 'amount'])])
      setError(AMOUNT_UNVERIFIED_MESSAGE)
      return
    }
    if (uncertainFields.length > 0) {
      setError(
        uncertainFields.includes('amount')
          ? AMOUNT_UNVERIFIED_MESSAGE
          : 'Please review and confirm the highlighted OCR fields before saving.',
      )
      return
    }

    const phoneCheck = validatePhMobileInput(form.phone, { required: false })
    if (!phoneCheck.valid) {
      setPhoneError(phoneCheck.error)
      setError(phoneCheck.error)
      return
    }
    setPhoneError('')

    let amountCentavos
    let serviceFeeCentavos = 0
    try {
      amountCentavos = strictAmount.centavos
      if (String(form.serviceFee || '').trim() !== '') {
        serviceFeeCentavos = pesosToCentavos(form.serviceFee)
      }
    } catch (cause) {
      setError(cause.message)
      return
    }

    submitLock.current = true
    setSaving(true)
    try {
      const record = await saveGcashService({
        user,
        kind: mode,
        name: form.name,
        phone: phoneCheck.value || '',
        amountCentavos,
        serviceFeeCentavos,
        reference: form.reference,
        transactionAt: form.transactionAt,
      })
      invalidateAnalyticsCache(user?.storeId)
      setMessage(`${mode === 'cash-in' ? 'Cash In' : 'Cash Out'} recorded: ${formatPeso(record.amountCentavos)}${record.serviceFeeCentavos ? ` (Fee: ${formatPeso(record.serviceFeeCentavos)})` : ''}.`)
      setForm({ name: '', phone: '', amount: '', serviceFee: '', reference: '', transactionAt: toLocalDateTime(new Date()) })
      setUncertainFields([])
      setConfirmed(false)
      await loadRecords()
    } catch (cause) {
      setError(cause.message || 'Could not save this GCash transaction.')
    } finally {
      submitLock.current = false
      setSaving(false)
    }
  }

  const summaryRange = useMemo(() => resolveDateRange(summaryPreset), [summaryPreset])
  const gcashSummary = useMemo(() => {
    const inPeriod = records.filter((g) => {
      const ts = Date.parse(g.transactionAt || g.createdAt)
      return Number.isFinite(ts) && ts >= summaryRange.startMs && ts <= summaryRange.endMs
    })
    return computeGcashSummary(inPeriod, { includePendingAsConfirmed: localOnly })
  }, [records, summaryRange, localOnly])

  const selectedMode = serviceOptions.find((option) => option.id === mode)
  const fieldClass = (field) =>
    uncertainFields.includes(field)
      ? 'ring-2 ring-amber-400 border-amber-400 bg-amber-50/40'
      : ''

  return (
    <main className="mx-auto max-w-[1400px] p-4 pb-24 lg:p-8 lg:pb-8">
      <PageHeader
        title="GCash Services"
        description="Record verified GCash Cash In and Cash Out transactions."
      />

      <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-extrabold uppercase tracking-wider text-sari-700">
              {user?.storeRole === 'owner' ? 'GCash Summary' : 'My GCash Summary'} ({summaryRange.label})
            </span>
            {localOnly ? (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                Local-only records
              </span>
            ) : gcashSummary.pendingCount > 0 ? (
              <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                {gcashSummary.pendingCount} pending offline excluded from cloud total
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                <CheckCircle2 size={12} /> {user?.storeRole === 'owner' ? 'Cloud consistent' : 'Cloud consistent (your records)'}
              </span>
            )}
          </div>
          <div className="flex gap-1.5">
            {[
              { id: 'today', label: 'Today' },
              { id: 'last7', label: '7d' },
              { id: 'last30', label: '30d' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSummaryPreset(p.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                  summaryPreset === p.id ? 'bg-sari-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-gradient-to-br from-sari-700 to-emerald-800 p-3.5 text-white shadow-sm">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-100">Cash In Volume</p>
            <p className="mt-1 text-xl font-black tabular-nums">{formatPeso(gcashSummary.cashInCentavos)}</p>
          </div>
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">Cash Out Volume</p>
            <p className="mt-1 text-xl font-black tabular-nums text-sky-950">{formatPeso(gcashSummary.cashOutCentavos)}</p>
          </div>
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">Service Fees Earned</p>
            <p className="mt-1 text-xl font-black tabular-nums text-amber-950">{formatPeso(gcashSummary.serviceFeesCentavos)}</p>
          </div>
        </div>
      </section>

      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        {serviceOptions.map((option) => {
          const Icon = option.icon
          return (
            <button key={option.id} type="button" onClick={() => changeMode(option.id)} className={`flex items-center gap-3 rounded-2xl border p-4 text-left ${mode === option.id ? 'border-sari-600 bg-sari-50 ring-2 ring-sari-100' : 'border-slate-200 bg-white'}`}>
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white text-sari-700"><Icon size={21} /></span>
              <span>
                <span className="block font-black">{option.label}</span>
                <span className="mt-1 block text-xs text-slate-500">{option.description}</span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="mb-5">
          <p className="text-xs font-bold uppercase tracking-wider text-sari-700">New transaction</p>
          <h2 className="mt-1 text-xl font-black">{selectedMode.label}</h2>
          <p className="mt-1 text-sm text-slate-500">Scan the customer’s receipt automatically with your camera, review every field, and confirm in GCash before recording.</p>
        </div>

        <form onSubmit={saveCashService} className="space-y-5">
          <div className="flex flex-col gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <Camera className="mt-1 shrink-0 text-sari-700" />
              <div>
                <p className="font-bold">Scan GCash receipt</p>
                <p className="mt-1 text-xs text-slate-500">Point your camera at the receipt screen to extract masked customer name, mobile number, amount, reference number, and date automatically. Images stay in your browser and are never saved.</p>
              </div>
            </div>
            <button type="button" onClick={() => { setError(''); setScannerOpen(true) }} className="flex shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-100">
              <Camera size={18} /> Scan receipt
            </button>
          </div>

          {duplicateReferenceMatch && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-700" />
              <div>
                <p className="font-bold">{DUPLICATE_GCASH_REFERENCE_MESSAGE}</p>
                <p className="mt-0.5 text-xs text-rose-700">
                  Existing record: {duplicateReferenceMatch.name} · {formatPeso(duplicateReferenceMatch.amountCentavos)} · Ref {duplicateReferenceMatch.reference}
                </p>
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer name / account" uncertain={uncertainFields.includes('name')}>
              <input value={form.name} onChange={(event) => updateForm('name', event.target.value)} placeholder="Masked name (e.g. MA**A CR*****A M.)" className={fieldClass('name')} />
            </Field>
            <Field label="Mobile number">
              <input
                type="tel"
                inputMode="numeric"
                maxLength={getPhMobileMaxLength(form.phone)}
                value={form.phone}
                onChange={(event) => {
                  const s = sanitizePhMobileInput(event.target.value)
                  setPhoneError(s.error || '')
                  updateForm('phone', s.value)
                }}
                placeholder="09171234567 or 639171234567"
                className={phoneError ? 'border-rose-400 focus:border-rose-500' : ''}
              />
              {phoneError && <span role="alert" className="mt-1 block text-xs font-semibold text-rose-600">{phoneError}</span>}
            </Field>
            <Field label="Principal amount (₱)" required uncertain={uncertainFields.includes('amount')}>
              <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.amount} onChange={(event) => updateForm('amount', event.target.value)} placeholder="0.00" className={fieldClass('amount')} />
            </Field>
            <Field label="Service fee earned (₱)">
              <input type="number" inputMode="decimal" min="0" step="0.01" value={form.serviceFee} onChange={(event) => updateForm('serviceFee', event.target.value)} placeholder="0.00" />
            </Field>
            <Field label="GCash reference number" required uncertain={uncertainFields.includes('reference')}>
              <input required value={form.reference} onChange={(event) => updateForm('reference', event.target.value)} placeholder="Reference number" className={fieldClass('reference')} />
            </Field>
            <Field label="Transaction date and time" required uncertain={uncertainFields.includes('transactionAt')}>
              <input required type="datetime-local" value={form.transactionAt} onChange={(event) => updateForm('transactionAt', event.target.value)} className={fieldClass('transactionAt')} />
            </Field>
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 text-sm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-emerald-700" />
            <span>I checked the transaction in the GCash app and confirm the Cash In/Out details. Receipt OCR alone does not verify payment.</span>
          </label>

          {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{error}</p>}
          {message && (
            <p role="status" className={`rounded-xl p-3 text-sm font-bold ${noticeTone === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-800'}`}>
              {message}
            </p>
          )}

          <button disabled={saving} className="w-full rounded-xl bg-sari-700 py-3 font-bold text-white disabled:opacity-50">
            {saving ? 'Saving…' : `Record ${mode === 'cash-in' ? 'Cash In' : 'Cash Out'}`}
          </button>
        </form>
      </div>

      {scannerOpen && (
        <GcashReceiptScanner
          onDetected={handleReceiptDetected}
          onManualEntry={() => setScannerOpen(false)}
          onClose={() => setScannerOpen(false)}
        />
      )}

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="mb-4"><h2 className="text-lg font-black">Cash In / Cash Out history</h2></div>
        <div className="space-y-3">
          {records.length ? records.map((record) => {
            const isCashIn = record.kind === 'cash-in' || record.kind === 'Cash In'
            const isCashOut = record.kind === 'cash-out' || record.kind === 'Cash Out'
            if (!isCashIn && !isCashOut) return null
            return (
              <article key={record.id} className="flex flex-col gap-2 rounded-xl bg-slate-50 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-bold">{isCashIn ? 'Cash In' : 'Cash Out'} · {record.name}</p>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      localOnly
                        ? 'bg-slate-100 text-slate-700'
                        : record.syncStatus === 'SYNCED' || record.source === 'cloud'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-700'
                    }`}>
                      {localOnly
                        ? 'Local only'
                        : record.syncStatus === 'SYNCED' || record.source === 'cloud'
                          ? 'Synced'
                          : 'Pending sync'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {record.phone || 'No mobile number'} · Ref {record.reference || 'not recorded'} · {new Date(record.transactionAt || record.createdAt).toLocaleString('en-PH')}
                    {record.serviceFeeCentavos ? ` · Fee ${formatPeso(record.serviceFeeCentavos)}` : ''}
                  </p>
                </div>
                <p className={`font-black tabular-nums ${isCashIn ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isCashIn ? '+' : '−'} {formatPeso(record.amountCentavos)}
                </p>
              </article>
            )
          }) : <p className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">No Cash In or Cash Out records yet.</p>}
        </div>
      </section>
    </main>
  )
}

function Field({ label, required, uncertain = false, children }) {
  return (
    <label className="block text-sm font-bold text-slate-700">
      <span className="flex items-center justify-between gap-2">
        <span>{label}{required && <span className="ml-1 text-rose-600">*</span>}</span>
        {uncertain && <span className="text-[11px] font-bold text-amber-700">Check this field</span>}
      </span>
      {children && <div className="mt-2 [&>input]:min-h-11 [&>input]:w-full [&>input]:rounded-xl [&>input]:border [&>input]:border-slate-200 [&>input]:px-3.5 [&>input]:py-2.5 [&>input]:text-base [&>input]:font-normal [&>input]:outline-none [&>input:focus]:border-sari-600 [&>input]:sm:text-sm">{children}</div>}
    </label>
  )
}
