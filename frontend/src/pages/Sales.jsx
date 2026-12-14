import { useEffect, useMemo, useState } from 'react'
import { Printer, Search } from 'lucide-react'
import PageHeader from '../components/common/PageHeader'
import Receipt from '../components/pos/Receipt'
import { getStoreSales } from '../database/localDb'
import { useAuth } from '../context/AuthContext'
import { formatPeso } from '../utils/currency'
import { getPrinterPaperWidthSetting } from '../utils/storeSettings'
import { resolveCashierDisplayName, useStoreProfile } from '../services/storeProfile'

const SALES_PAGE_SIZE = 25

export default function Sales() {
  const { user } = useAuth()
  const storeProfile = useStoreProfile(user)
  const defaultPaperWidth = getPrinterPaperWidthSetting(user)
  const [sales, setSales] = useState([])
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(null)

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
  }, [debouncedQuery])

  const userId = user?.id ?? null
  const storeId = user?.storeId ?? null
  const storeRole = user?.storeRole ?? null

  useEffect(() => {
    let active = true
    const actor = userId && storeId ? { ...user, id: userId, storeId, storeRole } : user
    const load = () => {
      getStoreSales(actor)
        .then((rows) => { if (active) setSales(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) })
        .catch(() => {})
    }
    load()
    window.addEventListener('grosari:sync-completed', load)
    window.addEventListener('grosari:remote-sync', load)
    return () => { active = false; window.removeEventListener('grosari:sync-completed', load); window.removeEventListener('grosari:remote-sync', load) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, storeId, storeRole])

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase()
    if (!q) return sales
    return sales.filter((sale) => `${sale.receiptNumber} ${sale.id} ${sale.paymentMethod} ${sale.cashier?.name || ''}`.toLowerCase().includes(q))
  }, [sales, debouncedQuery])

  const totalPages = Math.max(1, Math.ceil(filtered.length / SALES_PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagedSales = useMemo(
    () => filtered.slice((safePage - 1) * SALES_PAGE_SIZE, safePage * SALES_PAGE_SIZE),
    [filtered, safePage],
  )

  return (
    <main className="mx-auto max-w-[1400px] p-4 lg:p-8">
      <PageHeader
        title="Sales & Transactions"
        description="Search completed store sales and reprint customer receipts."
      />

      <label className="mb-4 flex max-w-lg items-center gap-3 rounded-xl border border-slate-200 bg-white px-4">
        <Search size={18} className="text-slate-400" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full py-3 text-sm outline-none"
          placeholder="Search receipt, transaction, cashier, or payment"
        />
      </label>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <div className="hidden grid-cols-[1.4fr_1.4fr_1fr_1fr_90px] gap-4 border-b bg-slate-50 px-5 py-3 text-xs font-bold uppercase tracking-wider text-slate-400 md:grid">
          <span>Receipt</span><span>Date</span><span>Payment</span><span>Total</span><span />
        </div>
        {pagedSales.length ? pagedSales.map((sale) => {
          const cashierDisplay = resolveCashierDisplayName({
            actorId: sale.actorId || sale.cashier?.id || sale.userId,
            rawName: sale.cashier?.name,
            user,
            storeId: user?.storeId,
          })
          return (
          <article key={sale.id} className="grid gap-2 border-b border-slate-100 p-4 last:border-0 md:grid-cols-[1.4fr_1.4fr_1fr_1fr_90px] md:items-center md:gap-4 md:px-5">
            <div>
              <p className="text-sm font-bold">{sale.receiptNumber}</p>
              <p className="text-[11px] text-slate-400">{cashierDisplay}</p>
            </div>
            <p className="text-sm text-slate-500">{new Date(sale.createdAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</p>
            <p className="text-sm font-semibold uppercase text-slate-600">{sale.paymentMethod}</p>
            <p className="font-black text-sari-700">{formatPeso(sale.totalCentavos)}</p>
            <button onClick={() => setSelected(sale)} className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold hover:bg-slate-50">
              <Printer size={14} /> View
            </button>
          </article>
          )
        }) : <p className="py-16 text-center text-sm text-slate-500">No matching transactions.</p>}
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
          <span className="text-slate-500">Page {safePage} of {totalPages} · {filtered.length} transactions</span>
          <div className="flex gap-2">
            <button type="button" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
            <button type="button" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
          </div>
        </div>
      )}

      <Receipt
        transaction={selected}
        storeProfile={storeProfile}
        defaultPaperWidth={defaultPaperWidth}
        onClose={() => setSelected(null)}
        onNew={() => setSelected(null)}
      />
    </main>
  )
}
