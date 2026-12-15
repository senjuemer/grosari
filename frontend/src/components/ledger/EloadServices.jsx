import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import PageHeader from '../common/PageHeader'
import { useAuth } from '../../context/AuthContext'
import { invalidateAnalyticsCache } from '../../services/analyticsData'
import { loadMergedLedgerRecords, saveStoreEload } from '../../services/cloudLedgers'
import { isHostedSyncEnabled } from '../../services/sync'
import { formatPeso, pesosToCentavos } from '../../utils/currency'
import { getPhMobileMaxLength, sanitizePhMobileInput, validatePhMobileInput } from '../../utils/phMobile'

const NETWORKS = ['Globe', 'Smart', 'TNT', 'TM', 'DITO', 'Sun']

export default function EloadServices() {
  const { user } = useAuth()
  const isOwner = user?.storeRole === 'owner' || user?.role === 'admin'
  const localOnly = !isHostedSyncEnabled()
  const [records, setRecords] = useState([])
  const [network, setNetwork] = useState('Globe')
  const [mobileNumber, setMobileNumber] = useState('')
  const [mobileError, setMobileError] = useState('')
  const [promoName, setPromoName] = useState('')
  const [amount, setAmount] = useState('')
  const [cost, setCost] = useState('')
  const [serviceFee, setServiceFee] = useState('')
  const [reference, setReference] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const submitLock = useRef(false)

  const loadRecords = useCallback(async () => {
    const saved = await loadMergedLedgerRecords({ user, type: 'eload' })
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

  const summary = useMemo(() => {
    const now = new Date()
    const todayPrefix = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
    let totalLoadCentavos = 0
    let totalFeeCentavos = 0
    let todayCount = 0
    let todayLoadCentavos = 0

    for (const row of records) {
      const amt = Number(row.amountCentavos || 0)
      const fee = Number(row.serviceFeeCentavos || 0)
      totalLoadCentavos += amt
      totalFeeCentavos += fee
      const rowDay = row.createdAt ? new Date(row.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }) : ''
      if (rowDay === todayPrefix) {
        todayCount += 1
        todayLoadCentavos += amt
      }
    }
    return { totalLoadCentavos, totalFeeCentavos, todayCount, todayLoadCentavos }
  }, [records])

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submitLock.current) return
    setError('')
    setMessage('')

    const mobileCheck = validatePhMobileInput(mobileNumber, { required: true })
    if (!mobileCheck.valid) {
      setMobileError(mobileCheck.error)
      setError(mobileCheck.error)
      return
    }
    setMobileError('')
    const cleanMobile = mobileCheck.value
    const amountCentavos = pesosToCentavos(amount)
    if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) {
      setError('Enter a valid load amount greater than zero.')
      return
    }
    const serviceFeeCentavos = serviceFee.trim() ? pesosToCentavos(serviceFee) : 0
    if (!Number.isSafeInteger(serviceFeeCentavos) || serviceFeeCentavos < 0) {
      setError('Service fee cannot be negative.')
      return
    }
    let costCentavos = null
    if (isOwner && cost.trim()) {
      const parsedCost = pesosToCentavos(cost)
      if (!Number.isSafeInteger(parsedCost) || parsedCost < 0) {
        setError('Cost cannot be negative.')
        return
      }
      costCentavos = parsedCost
    }

    submitLock.current = true
    setSaving(true)
    try {
      await saveStoreEload({
        user,
        network,
        mobileNumber: cleanMobile,
        promoName: promoName.trim(),
        amountCentavos,
        costCentavos,
        serviceFeeCentavos,
        reference: reference.trim(),
      })
      invalidateAnalyticsCache()
      setMobileNumber('')
      setMobileError('')
      setPromoName('')
      setAmount('')
      setCost('')
      setServiceFee('')
      setReference('')
      setMessage(`${network} e-Load for ${cleanMobile} recorded.`)
      await loadRecords()
    } catch (err) {
      setError(err?.message || 'Could not record e-Load transaction.')
    } finally {
      setSaving(false)
      submitLock.current = false
    }
  }

  return (
    <main className="mx-auto max-w-[1440px] p-4 pb-24 lg:p-8 lg:pb-8">
      <PageHeader
        title="e-Load Services"
        description="Record prepaid load sales, promos, and service fees across all Philippine networks."
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">Today&apos;s e-Load</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-slate-950">{formatPeso(summary.todayLoadCentavos)}</p>
          <p className="mt-1 text-xs font-medium text-slate-500">{summary.todayCount} transaction(s) today</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">Total Recorded Load</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-sari-700">{formatPeso(summary.totalLoadCentavos)}</p>
          <p className="mt-1 text-xs font-medium text-slate-500">{records.length} total transaction(s)</p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 shadow-sm">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-amber-900">Service Fees Earned</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-amber-950">{formatPeso(summary.totalFeeCentavos)}</p>
          <p className="mt-1 text-xs font-medium text-amber-800">Extra earnings on top of load</p>
        </div>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-4 flex items-center gap-2.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-sari-50 text-sari-700">
            <Smartphone size={20} />
          </span>
          <div>
            <h2 className="text-base font-black text-slate-950">New e-Load Transaction</h2>
            <p className="text-xs text-slate-500">Select the mobile network and enter the load details.</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <span className="mb-2 block text-xs font-extrabold uppercase tracking-wider text-slate-600">Network</span>
            <div className="flex flex-wrap gap-2">
              {NETWORKS.map((net) => {
                const active = network === net
                return (
                  <button
                    key={net}
                    type="button"
                    onClick={() => setNetwork(net)}
                    className={`min-h-10 rounded-xl px-4 py-2 text-xs font-extrabold transition sm:text-sm ${
                      active
                        ? 'bg-sari-700 text-white shadow-sm'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {net}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm font-bold text-slate-700">
              <span>Mobile Number <span className="text-rose-600">*</span></span>
              <input
                type="tel"
                inputMode="numeric"
                required
                maxLength={getPhMobileMaxLength(mobileNumber)}
                value={mobileNumber}
                onChange={(e) => {
                  const s = sanitizePhMobileInput(e.target.value)
                  setMobileNumber(s.value)
                  setMobileError(s.error || '')
                }}
                placeholder="09171234567 or 639171234567"
                className={`mt-1.5 min-h-11 w-full rounded-xl border px-3.5 py-2.5 text-base font-normal outline-none sm:text-sm ${mobileError ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-sari-600'}`}
              />
              {mobileError && <span role="alert" className="mt-1 block text-xs font-semibold text-rose-600">{mobileError}</span>}
            </label>

            <label className="block text-sm font-bold text-slate-700">
              <span>Promo / Regular Load</span>
              <input
                type="text"
                value={promoName}
                onChange={(e) => setPromoName(e.target.value)}
                placeholder="e.g. Regular 50, Go99, Giga50"
                className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>

            <label className="block text-sm font-bold text-slate-700">
              <span>Load Amount (₱) <span className="text-rose-600">*</span></span>
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="50.00"
                className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-base font-normal tabular-nums outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>

            <label className="block text-sm font-bold text-slate-700">
              <span>Service Fee (₱)</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={serviceFee}
                onChange={(e) => setServiceFee(e.target.value)}
                placeholder="3.00"
                className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-base font-normal tabular-nums outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>

            {isOwner && (
              <label className="block text-sm font-bold text-slate-700">
                <span>Load Wallet Cost (₱)</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                  placeholder="Optional dealer cost"
                  className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-base font-normal tabular-nums outline-none focus:border-sari-600 sm:text-sm"
                />
              </label>
            )}

            <label className="block text-sm font-bold text-slate-700">
              <span>Reference Number</span>
              <input
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="Optional confirmation ref"
                className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>
          </div>

          {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{error}</p>}
          {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-800">{message}</p>}

          <button
            type="submit"
            disabled={saving}
            className="min-h-12 w-full rounded-xl bg-sari-700 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-sari-800 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Record e-Load'}
          </button>
        </form>
      </section>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-4">
          <h2 className="text-lg font-black text-slate-950">e-Load History</h2>
        </div>
        <div className="space-y-3">
          {records.length ? records.map((record) => {
            const fee = Number(record.serviceFeeCentavos || 0)
            const totalCollect = Number(record.amountCentavos || 0) + fee
            return (
              <article key={record.id} className="flex flex-col gap-2 rounded-xl bg-slate-50 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-sari-700 px-2 py-0.5 text-[11px] font-extrabold text-white">
                      {record.kind || 'e-Load'}
                    </span>
                    <p className="font-bold text-slate-950">{record.name}{record.promoName ? ` · ${record.promoName}` : ''}</p>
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
                    Load {formatPeso(record.amountCentavos)}
                    {fee > 0 ? ` · Fee ${formatPeso(fee)}` : ''}
                    {record.reference ? ` · Ref ${record.reference}` : ''}
                    {record.createdAt ? ` · ${new Date(record.createdAt).toLocaleString('en-PH')}` : ''}
                  </p>
                </div>
                <p className="font-black tabular-nums text-sari-700">
                  {formatPeso(totalCollect)}
                </p>
              </article>
            )
          }) : (
            <p className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">
              No e-Load transactions recorded yet.
            </p>
          )}
        </div>
      </section>
    </main>
  )
}
