import { useCallback, useEffect, useMemo, useState } from 'react'
import { LoaderCircle, Plus, Search, Trash2, X } from 'lucide-react'
import ConfirmDialog from '../components/common/ConfirmDialog'
import PageHeader from '../components/common/PageHeader'
import { updateScopedRecord } from '../database/localDb'
import { useAuth } from '../context/AuthContext'
import { isHostedSyncEnabled } from '../services/sync'
import { formatPeso, pesosToCentavos } from '../utils/currency'
import UtangLedger from '../components/ledger/UtangLedger'
import GcashServices from '../components/ledger/GcashServices'
import {
  loadMergedLedgerRecords,
  removeLocalUnsyncedRecord,
  saveStoreCustomer,
  saveStoreExpense,
} from '../services/cloudLedgers'

const configs = {
  customer: {
    title: 'Customers',
    description: 'Maintain store-scoped customer records.',
    fields: [
      { key: 'name', label: 'Customer name', required: true },
      { key: 'contact', label: 'Mobile number', type: 'tel' },
      { key: 'address', label: 'Address' },
    ],
  },
  expense: {
    title: 'Expenses',
    description: 'Record operating expenses for store financial reports.',
    fields: [
      { key: 'name', label: 'Expense description', required: true },
      { key: 'kind', label: 'Category', type: 'select', options: ['Supplies', 'Utilities', 'Transport', 'Rent', 'Other'] },
      { key: 'amount', label: 'Amount (₱)', type: 'number', money: true, required: true },
      { key: 'note', label: 'Note' },
    ],
  },
}

export default function LocalLedger({ type }) {
  if (type === 'utang') return <UtangLedger />
  if (type === 'gcash') return <GcashServices />
  return <StoreLedgerView type={type} />
}

function StoreLedgerView({ type }) {
  const { user } = useAuth()
  const config = configs[type]
  const localOnly = !isHostedSyncEnabled()
  const [records, setRecords] = useState([])
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [page, setPage] = useState(1)
  const [form, setForm] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!query) {
      setDebouncedQuery('')
      return undefined
    }
    const timer = setTimeout(() => setDebouncedQuery(query), 180)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    setPage(1)
  }, [debouncedQuery, type])

  const load = useCallback(async () => {
    const rows = await loadMergedLedgerRecords({ user, type })
    setRecords(rows)
  }, [type, user])

  useEffect(() => {
    void load()
    const onSync = () => { void load() }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
    }
  }, [load])

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase()
    if (!q) return records
    return records.filter((item) =>
      `${item.name || ''} ${item.kind || ''} ${item.contact || ''} ${item.address || ''} ${item.reference || ''} ${item.note || ''}`
        .toLowerCase()
        .includes(q),
    )
  }, [records, debouncedQuery])

  const totalPages = Math.max(1, Math.ceil(filtered.length / 25))
  const safePage = Math.min(page, totalPages)
  const pagedRecords = useMemo(
    () => filtered.slice((safePage - 1) * 25, safePage * 25),
    [filtered, safePage],
  )

  const save = async (event) => {
    event.preventDefault()
    if (saving) return
    setError('')
    const completed = { ...form }
    config.fields.filter((field) => field.type === 'select').forEach((field) => {
      if (!completed[field.key]) completed[field.key] = field.options[0]
    })
    const missing = config.fields.find((field) => field.required && !String(completed[field.key] || '').trim())
    if (missing) return

    setSaving(true)
    try {
      if (type === 'customer') {
        await saveStoreCustomer({
          user,
          name: completed.name,
          contact: completed.contact || '',
          address: completed.address || '',
        })
      } else if (type === 'expense') {
        const amountCentavos = pesosToCentavos(completed.amount)
        await saveStoreExpense({
          user,
          category: completed.kind || 'Other',
          description: completed.name,
          amountCentavos,
          note: completed.note || '',
        })
      }
      setForm({})
      setOpen(false)
      await load()
    } catch (err) {
      setError(err?.message || 'Could not save record.')
    } finally {
      setSaving(false)
    }
  }

  const toggleStatus = async (record) => {
    if (record.source === 'cloud') return
    await updateScopedRecord('appRecords', record.id, { status: record.status === 'paid' ? 'unpaid' : 'paid' }, user)
    await load()
  }

  const requestRemove = (record) => {
    if (record.source === 'cloud' || record.syncStatus === 'SYNCED') {
      setError('Cloud-confirmed records are preserved for financial and store audit integrity.')
      return
    }
    setDeleteTarget(record)
  }

  const confirmRemove = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await removeLocalUnsyncedRecord({ user, id: deleteTarget.id })
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err?.message || 'Could not delete record.')
    } finally {
      setDeleting(false)
    }
  }

  const total = useMemo(
    () => records.filter((r) => !config.status || r.status !== 'paid').reduce((sum, r) => sum + (r.amountCentavos || 0), 0),
    [records, config.status],
  )
  const description = localOnly
    ? `${type === 'customer' ? 'Customer' : 'Expense'} records are stored in this browser profile and are not shared with other devices.`
    : config.description

  return (
    <main className="mx-auto max-w-[1200px] p-4 pb-24 lg:p-8 lg:pb-8">
      <PageHeader
        title={config.title}
        description={description}
        action={
          <button
            onClick={() => { setError(''); setOpen(true) }}
            className="flex items-center justify-center gap-2 rounded-xl bg-sari-700 px-5 py-3 text-sm font-bold text-white hover:bg-sari-800"
          >
            <Plus size={18} /> Add record
          </button>
        }
      />

      {error && <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{error}</p>}

      {config.fields.some((f) => f.money) && (
        <div className="mb-4 rounded-2xl bg-gradient-to-br from-sari-700 to-emerald-800 p-4 text-white shadow-soft">
          <p className="text-xs font-extrabold uppercase tracking-wider text-emerald-100">
            {config.status ? 'Outstanding total' : (user?.storeRole !== 'owner' && type === 'eload' ? 'My recorded total' : 'Recorded total')}
          </p>
          <p className="mt-1 text-2xl font-black tabular-nums">{formatPeso(total)}</p>
        </div>
      )}

      <label className="mb-4 flex min-h-11 max-w-lg items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 shadow-sm focus-within:border-sari-600 focus-within:ring-2 focus-within:ring-sari-100">
        <Search size={18} className="text-slate-400" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full py-2.5 text-base outline-none sm:text-sm"
          placeholder={`Search ${config.title.toLowerCase()}`}
        />
      </label>

      <div className="space-y-3">
        {pagedRecords.length ? pagedRecords.map((record) => (
          <article key={`${record.source || 'local'}-${record.id}`} className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-bold">{record.name}</p>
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
                {record.kind || record.contact || record.address || record.reference || record.note || 'Store record'} · {new Date(record.createdAt).toLocaleString('en-PH')}
                {Number.isSafeInteger(record.costCentavos) && ` · Cost ${formatPeso(record.costCentavos)}`}
              </p>
            </div>
            {record.amountCentavos != null && <p className="font-black tabular-nums text-sari-700">{formatPeso(record.amountCentavos)}</p>}
            {config.status && (
              <button
                onClick={() => toggleStatus(record)}
                className={`rounded-full px-3 py-1 text-xs font-bold ${record.status === 'paid' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-100 text-amber-900'}`}
              >
                {record.status === 'paid' ? 'Paid' : 'Mark paid'}
              </button>
            )}
            {record.source !== 'cloud' && record.syncStatus !== 'SYNCED' && (
              <button onClick={() => requestRemove(record)} className="self-end rounded-lg p-2 text-rose-600 hover:bg-rose-50 sm:self-auto" aria-label="Delete record">
                <Trash2 size={17} />
              </button>
            )}
          </article>
        )) : (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center text-sm text-slate-500">
            No records yet. Add the first one above.
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
          <span className="text-slate-500">Page {safePage} of {totalPages} · {filtered.length} records</span>
          <div className="flex gap-2">
            <button type="button" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
            <button type="button" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
          </div>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4">
          <form onSubmit={save} className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-xl font-black">Add {config.title} record</h2>
              <button type="button" onClick={() => setOpen(false)} className="rounded-xl bg-slate-100 p-2" aria-label="Close">
                <X />
              </button>
            </div>
            <div className="space-y-4">
              {config.fields.map((field) => (
                <label key={field.key} className="block text-sm font-bold text-slate-700">
                  {field.label}
                  {field.type === 'select' ? (
                    <select
                      value={form[field.key] || field.options[0]}
                      onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
                      className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
                    >
                      {field.options.map((option) => <option key={option}>{option}</option>)}
                    </select>
                  ) : (
                    <input
                      required={field.required}
                      type={field.type || 'text'}
                      inputMode={field.type === 'number' ? 'decimal' : field.type === 'tel' ? 'tel' : undefined}
                      min={field.type === 'number' ? 0 : undefined}
                      step={field.type === 'number' ? '.01' : undefined}
                      value={form[field.key] || ''}
                      onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
                      className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-base font-normal outline-none focus:border-sari-600 sm:text-sm"
                    />
                  )}
                </label>
              ))}
            </div>
            <button disabled={saving} className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-sari-700 py-3 font-bold text-white hover:bg-sari-800 disabled:opacity-60">
              {saving && <LoaderCircle size={17} className="animate-spin" />}
              <span>{saving ? 'Saving record...' : 'Save record'}</span>
            </button>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete unsynced local record?"
        description={`Remove "${deleteTarget?.name || 'this record'}" from local browser storage?`}
        confirmLabel="Delete record"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmRemove()}
      />
    </main>
  )
}
