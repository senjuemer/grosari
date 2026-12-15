import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Camera, CheckCircle2, QrCode, X } from 'lucide-react'
import { usePOS } from '../../context/POSContext'
import { useAuth } from '../../context/AuthContext'
import { formatPeso, pesosToCentavos } from '../../utils/currency'
import { getReceiptIdentity } from '../../utils/receiptIdentity'
import { checkDuplicateGcashReference, createSaleAttempt, finalizeSale, getLocalStockShortages } from '../../services/sales'
import { isHostedSyncEnabled, syncService } from '../../services/sync'
import { getCachedStoreProfile } from '../../services/storeProfile'
import { useStoreGcashQr } from '../../services/gcashQrStorage'
import { formatLocalDateTimeInput, isValidGcashReference13, normalizeScannedGcashReference, parseGcashReceiptText } from '../../utils/gcashReceiptParser'
import GcashReceiptScanner from '../ledger/GcashReceiptScanner'

export default function CheckoutModal({
  open,
  initialPaymentMethod = 'cash',
  initialAmount = '',
  onClose,
  onSuccess,
}) {
  const { cart, products, total, clearCart, refreshProducts, setNotice } = usePOS()
  const { user } = useAuth()
  const storeGcashQr = useStoreGcashQr(user)

  const [paymentMethod, setPaymentMethod] = useState(initialPaymentMethod)
  const [amount, setAmount] = useState(initialAmount)

  // GCash confirmation state
  const [gcashRef, setGcashRef] = useState('')
  const [gcashSender, setGcashSender] = useState('')
  const [gcashAmount, setGcashAmount] = useState('')
  const [gcashReceiptAt, setGcashReceiptAt] = useState('')
  const [gcashWarnings, setGcashWarnings] = useState([])
  const [scannerOpen, setScannerOpen] = useState(false)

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

  const gcashAmountCentavos = useMemo(() => {
    if (!gcashAmount) return total
    try {
      return pesosToCentavos(gcashAmount)
    } catch {
      return 0
    }
  }, [gcashAmount, total])

  useEffect(() => {
    if (open && !attempt.current) attempt.current = createSaleAttempt()
    if (open) {
      setPaymentMethod(initialPaymentMethod || 'cash')
      setAmount(initialAmount || '')
      if (initialPaymentMethod === 'gcash') {
        setGcashAmount((total / 100).toFixed(2))
        setGcashReceiptAt(formatLocalDateTimeInput(new Date()))
      }
    }
    if (open && Array.isArray(cart?.items) && cart.items.length > 0) {
      const initialShortages = getLocalStockShortages({ cart, products })
      if (initialShortages.length) setStockWarning(initialShortages)
    }
    if (!open) {
      attempt.current = null
      setPaymentMethod('cash')
      setAmount('')
      setGcashRef('')
      setGcashSender('')
      setGcashAmount('')
      setGcashReceiptAt('')
      setGcashWarnings([])
      setScannerOpen(false)
      setStockWarning([])
      setError('')
    }
  }, [open, cart, products, initialPaymentMethod, initialAmount, total])

  const normalizedRef = useMemo(() => normalizeScannedGcashReference(gcashRef), [gcashRef])
  const refValid13 = useMemo(() => isValidGcashReference13(gcashRef), [gcashRef])
  const gcashAmountMismatch = useMemo(
    () => Boolean(paymentMethod === 'gcash' && gcashAmount && gcashAmountCentavos !== total),
    [paymentMethod, gcashAmount, gcashAmountCentavos, total],
  )

  const receiptAgeWarning = useMemo(() => {
    if (!gcashReceiptAt) return ''
    const ts = Date.parse(gcashReceiptAt)
    if (!Number.isFinite(ts)) return ''
    const parsedDate = new Date(ts)
    const now = new Date()
    const diffMins = Math.round((now.getTime() - ts) / 60_000)
    if (
      parsedDate.getFullYear() !== now.getFullYear() ||
      parsedDate.getMonth() !== now.getMonth() ||
      parsedDate.getDate() !== now.getDate()
    ) {
      return 'Receipt date is from a different day.'
    }
    if (diffMins > 30) {
      return `Receipt is ${diffMins} minutes old (> 30 min).`
    }
    return ''
  }, [gcashReceiptAt])

  if (!open) return null

  const quickAmounts = [...new Set([Math.ceil(total / 100), ...[20, 50, 100, 200, 500, 1000].filter((n) => n * 100 >= total)])].slice(0, 5)

  const handleReceiptDetected = (scanResult) => {
    setScannerOpen(false)
    if (!scanResult) return
    const parsed = parseGcashReceiptText(
      scanResult.text || [
        scanResult.name ? `Sender: ${scanResult.name}` : '',
        scanResult.amount ? `₱ ${scanResult.amount}` : '',
        scanResult.reference ? `Ref. No. ${scanResult.reference}` : '',
        scanResult.transactionAt || '',
      ].join('\n'),
      { expectedTotalCentavos: total },
    )
    const nextRef = scanResult.normalizedReference || scanResult.reference || parsed.normalizedReference || parsed.reference || ''
    const nextSender = scanResult.senderName || scanResult.name || parsed.senderName || ''
    const nextAmt = scanResult.amount || parsed.amount || (total / 100).toFixed(2)
    const nextTime = scanResult.transactionAt || parsed.transactionAt || formatLocalDateTimeInput(new Date())

    setGcashRef(nextRef)
    setGcashSender(nextSender)
    setGcashAmount(nextAmt)
    setGcashReceiptAt(nextTime)
    setGcashWarnings(parsed.warnings || [])
    setError('')
  }

  const resetFormState = () => {
    setPaymentMethod('cash')
    setAmount('')
    setGcashRef('')
    setGcashSender('')
    setGcashAmount('')
    setGcashReceiptAt('')
    setGcashWarnings([])
    setScannerOpen(false)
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

      if (paymentMethod === 'gcash') {
        if (!normalizedRef) {
          throw new Error('Enter or scan the GCash Reference Number before completing this sale.')
        }
        if (gcashAmountCentavos < total) {
          throw new Error('GCash amount paid is less than the sale total due.')
        }
        const dup = await checkDuplicateGcashReference({
          storeId: user.storeId,
          reference: normalizedRef,
          excludeSaleId: attempt.current?.clientSaleId,
          checkCloud: isHostedSyncEnabled(),
        })
        if (dup.duplicate) {
          throw new Error(dup.message)
        }
      }

      const latestStoreProfile = await getCachedStoreProfile(user).catch(() => null)
      const paymentPayload =
        paymentMethod === 'gcash'
          ? {
            method: 'gcash',
            confirmed: true,
            reference: normalizedRef,
            senderName: gcashSender.trim(),
            receiptAt: gcashReceiptAt ? new Date(gcashReceiptAt).toISOString() : new Date().toISOString(),
            amountReceivedCentavos: total,
          }
          : {
            method: 'cash',
            amountReceivedCentavos: amountCentavos,
          }

      const transaction = await finalizeSale({
        cart,
        products: latestProducts || products,
        payment: paymentPayload,
        user,
        attempt: attempt.current || (attempt.current = createSaleAttempt()),
        ...getReceiptIdentity(user, latestStoreProfile),
      })

      window.dispatchEvent(new CustomEvent('grosari:sale-completed', { detail: transaction }))
      if (isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine) {
        void syncService.sync(user).then((outcome) => {
          if (outcome?.state === 'synced') {
            window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
          }
        }).catch(() => { })
      }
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

  const canSubmit =
    paymentMethod === 'cash'
      ? amountCentavos >= total
      : Boolean(normalizedRef) && gcashAmountCentavos >= total

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
      <section className="max-h-[96dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Checkout</p>
            <h2 className="text-2xl font-black tabular-nums text-slate-950">{formatPeso(total)}</h2>
            <p className="mt-1 text-xs text-slate-500">Choose Cash or verified GCash payment.</p>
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

        {/* Payment Method Toggle */}
        <div className="mt-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-bold">
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setPaymentMethod('cash')
              setError('')
            }}
            className={`rounded-lg py-2.5 transition ${paymentMethod === 'cash' ? 'bg-white text-sari-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
          >
            Cash
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setPaymentMethod('gcash')
              setError('')
              if (!gcashAmount) setGcashAmount((total / 100).toFixed(2))
              if (!gcashReceiptAt) setGcashReceiptAt(formatLocalDateTimeInput(new Date()))
            }}
            className={`rounded-lg py-2.5 transition ${paymentMethod === 'gcash' ? 'bg-white text-sari-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
          >
            GCash QR
          </button>
        </div>

        {paymentMethod === 'cash' ? (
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
        ) : (
          <div className="mt-4 space-y-3.5">
            {/* Store GCash QR & Account Display */}
            <div className="flex items-center gap-3.5 rounded-2xl border border-sari-200 bg-sari-50/60 p-3.5">
              {storeGcashQr.qrUrl ? (
                <img
                  src={storeGcashQr.qrUrl}
                  alt="Store GCash QR"
                  className="h-24 w-24 shrink-0 rounded-xl border border-slate-200 bg-white object-contain p-1"
                />
              ) : (
                <div className="grid h-24 w-24 shrink-0 place-items-center rounded-xl border border-dashed border-slate-300 bg-white text-center text-[10px] text-slate-400">
                  <div>
                    <QrCode size={22} className="mx-auto mb-1 text-slate-300" />
                    <span>No store QR</span>
                  </div>
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-sari-700">Pay via GCash</p>
                <p className="truncate text-sm font-black text-slate-900">
                  {storeGcashQr.accountName || 'Store GCash Account'}
                </p>
                <p className="mt-0.5 text-lg font-black text-sari-800">{formatPeso(total)}</p>
                {!storeGcashQr.qrUrl && (
                  <p className="text-[11px] text-slate-500">Owner can upload store QR in Settings.</p>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() => setScannerOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-sari-300 bg-sari-50 px-4 py-3 text-sm font-bold text-sari-800 hover:bg-sari-100"
            >
              <Camera size={17} />
              <span>Scan GCash Receipt</span>
            </button>

            {/* Scanned / Editable GCash Fields */}
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="gcash-ref-input" className="text-xs font-bold text-slate-700">
                    Reference Number <span className="text-rose-600">*</span>
                  </label>
                  {normalizedRef && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${refValid13 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                        }`}
                    >
                      {refValid13 ? '13-digit Ref Valid' : 'Check Reference Format'}
                    </span>
                  )}
                </div>
                <input
                  id="gcash-ref-input"
                  type="text"
                  value={gcashRef}
                  onChange={(e) => setGcashRef(e.target.value)}
                  placeholder="13-digit GCash Ref. No."
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-base font-bold outline-none focus:border-sari-600 sm:text-sm"
                />
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Sender Name</span>
                  <input
                    type="text"
                    value={gcashSender}
                    onChange={(e) => setGcashSender(e.target.value)}
                    placeholder="e.g. MA*** A."
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base outline-none focus:border-sari-600 sm:text-sm"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Amount Paid (₱)</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={gcashAmount}
                    onChange={(e) => setGcashAmount(e.target.value)}
                    placeholder={(total / 100).toFixed(2)}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-bold tabular-nums outline-none focus:border-sari-600 sm:text-sm"
                  />
                </label>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="gcash-time-input" className="text-xs font-bold text-slate-700">
                    Receipt Date & Time
                  </label>
                  {receiptAgeWarning && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                      {receiptAgeWarning}
                    </span>
                  )}
                </div>
                <input
                  id="gcash-time-input"
                  type="datetime-local"
                  value={gcashReceiptAt}
                  onChange={(e) => setGcashReceiptAt(e.target.value)}
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-semibold outline-none focus:border-sari-600 sm:text-xs"
                />
              </div>

              {gcashAmountMismatch && (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-700" />
                  <span>
                    Scanned/entered amount ({formatPeso(gcashAmountCentavos)}) differs from total due ({formatPeso(total)}).
                  </span>
                </div>
              )}

              {gcashWarnings.length > 0 && !gcashAmountMismatch && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {gcashWarnings[0]}
                </div>
              )}
            </div>
          </div>
        )}

        {stockWarning.length > 0 && (
          <section role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <h3 className="font-black">Insufficient local stock</h3>
            <p className="mt-1">
              This sale cannot be completed with the available local stock. No stock or sale record was changed.
            </p>
            <ul className="mt-3 space-y-2">
              {stockWarning.map((item) => (
                <li key={item.productId} className="border-t border-amber-200 pt-2">
                  <strong>{item.name}</strong>
                  <br />
                  Requested: {(item.requestedMilli / 1000).toLocaleString()} {item.baseUnit} · Available:{' '}
                  {(item.availableMilli / 1000).toLocaleString()} {item.baseUnit} · Short by:{' '}
                  {(item.shortfallMilli / 1000).toLocaleString()} {item.baseUnit}
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={saving}
              onClick={() => setStockWarning([])}
              className="mt-4 w-full rounded-xl border border-amber-400 bg-white px-3 py-3 font-bold disabled:opacity-50"
            >
              Back to checkout
            </button>
          </section>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}

        {!stockWarning.length && (
          <button
            disabled={saving || !canSubmit}
            onClick={submit}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-sari-700 py-4 font-black text-white disabled:bg-slate-300"
          >
            <CheckCircle2 size={20} />
            {saving
              ? 'Saving sale…'
              : paymentMethod === 'gcash'
                ? 'Complete GCash sale'
                : 'Complete cash sale'}
          </button>
        )}
      </section>

      {scannerOpen && (
        <GcashReceiptScanner
          expectedTotalCentavos={total}
          onDetected={handleReceiptDetected}
          onManualEntry={() => setScannerOpen(false)}
          onClose={() => setScannerOpen(false)}
        />
      )}
    </div>
  )
}
