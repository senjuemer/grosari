import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { usePOS } from '../../context/POSContext'
import { useAuth } from '../../context/AuthContext'
import { formatPeso, pesosToCentavos } from '../../utils/currency'
import { getReceiptIdentity } from '../../utils/receiptIdentity'
import { createSaleAttempt, finalizeSale, getLocalStockShortages } from '../../services/sales'
import { getCachedStoreProfile } from '../../services/storeProfile'

export default function CheckoutModal({
  open,
  initialAmount = '',
  onClose,
  onSuccess,
}) {
  const { cart, products, total, clearCart, refreshProducts, setNotice } = usePOS()
  const { user } = useAuth()

  const [amount, setAmount] = useState(initialAmount)
  const [error, setError] = useState('')
  const [stockWarning, setStockWarning] = useState([])
  const [saving, setSaving] = useState(false)
  const lock = useRef(false)
  const attempt = useRef(null)

  const amountCentavos = useMemo(() => {
    try {
      return pesosToCentavos(amount || 0)
    } catch {
      return 0
    }
  }, [amount])

  useEffect(() => {
    if (open && !attempt.current) attempt.current = createSaleAttempt()
    if (open) {
      setAmount(initialAmount || '')
    }
    if (open && Array.isArray(cart?.items) && cart.items.length > 0) {
      const initialShortages = getLocalStockShortages({ cart, products })
      if (initialShortages.length) setStockWarning(initialShortages)
    }
    if (!open) {
      attempt.current = null
      setAmount('')
      setStockWarning([])
      setError('')
    }
  }, [open, cart, products, initialAmount])

  if (!open) return null

  const quickAmounts = [...new Set([Math.ceil(total / 100), ...[20, 50, 100, 200, 500, 1000].filter((n) => n * 100 >= total)])].slice(0, 5)

  const resetFormState = () => {
    setAmount('')
    setStockWarning([])
    setError('')
  }

  const submit = async () => {
    if (lock.current) return
    lock.current = true
    setSaving(true)
    setError('')
    try {
      if (!user?.id || !user?.storeId) {
        throw new Error('A verified active account and store are required to complete a local sale.')
      }
      const latestProducts = await refreshProducts().catch(() => products)
      const shortages = getLocalStockShortages({ cart, products: latestProducts || products })
      if (shortages.length) {
        setStockWarning(shortages)
        return
      }

      const latestStoreProfile = await getCachedStoreProfile(user).catch(() => null)
      const transaction = await finalizeSale({
        cart,
        products: latestProducts || products,
        payment: {
          method: 'cash',
          amountReceivedCentavos: amountCentavos,
        },
        user,
        attempt: attempt.current || (attempt.current = createSaleAttempt()),
        ...getReceiptIdentity(user, latestStoreProfile),
      })

      window.dispatchEvent(new CustomEvent('grosari:sale-completed', { detail: transaction }))
      clearCart()
      resetFormState()
      await refreshProducts()
      onSuccess(transaction)
    } catch (err) {
      if (Array.isArray(err.shortages)) setStockWarning(err.shortages)
      else {
        setError(err.message)
        setNotice({ type: 'error', text: err.message })
      }
    } finally {
      lock.current = false
      setSaving(false)
    }
  }

  const canSubmit = amountCentavos >= total

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
      <section className="max-h-[96dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl sm:rounded-3xl sm:pb-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Checkout</p>
            <h2 className="text-2xl font-black tabular-nums text-slate-950">{formatPeso(total)}</h2>
            <p className="mt-1 text-xs text-slate-500">Enter cash payment received from the customer.</p>
          </div>
          <button
            disabled={saving}
            onClick={onClose}
            aria-label="Close checkout"
            className="rounded-xl bg-slate-100 p-2 text-slate-500 disabled:opacity-50"
          >
            <X />
          </button>
        </div>

        <div className="mt-5">
          <p className="text-sm font-bold text-slate-700">Cash payment</p>
          <label className="mt-3 block text-sm font-semibold text-slate-600">Amount received</label>
          <div className="mt-2 flex items-center rounded-2xl border-2 border-slate-200 px-4 focus-within:border-sari-600">
            <span className="text-xl font-bold text-slate-400">₱</span>
            <input
              autoFocus
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full px-3 py-4 text-2xl font-black outline-none"
              placeholder="0.00"
            />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {quickAmounts.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setAmount(String(value))}
                className="rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-extrabold tabular-nums text-amber-950 hover:bg-amber-100"
              >
                ₱{value}
              </button>
            ))}
          </div>
          <div className={`mt-5 rounded-2xl p-4 ${amountCentavos >= total ? 'bg-sari-50' : 'bg-amber-50'}`}>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Change</p>
            <p className={`text-2xl font-black tabular-nums ${amountCentavos >= total ? 'text-sari-700' : 'text-amber-800'}`}>
              {amountCentavos >= total ? formatPeso(amountCentavos - total) : 'Insufficient payment'}
            </p>
          </div>
        </div>

        {stockWarning.length > 0 && (
          <div role="alert" className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900">
            <p className="flex items-center gap-1.5 font-black text-rose-700">
              <AlertTriangle size={15} />
              <span>Insufficient stock for one or more items</span>
            </p>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
              {stockWarning.map((item) => (
                <li key={item.productId || item.name}>
                  {item.name}: only {item.availableMilli / 1000} {item.baseUnit} left
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={!canSubmit || saving || stockWarning.length > 0}
          onClick={submit}
          className="mt-5 w-full rounded-2xl bg-sari-700 py-4 text-sm font-black text-white shadow-lg shadow-emerald-900/15 hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none"
        >
          {saving ? 'Recording sale…' : `Complete cash sale · ${formatPeso(total)}`}
        </button>
      </section>
    </div>
  )
}
