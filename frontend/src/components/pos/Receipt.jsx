import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, RotateCcw, X } from 'lucide-react'
import { formatPeso } from '../../utils/currency'
import { resolveCashierDisplayName } from '../../services/storeProfile'

function paymentLabel(method) {
  const normalized = String(method || 'cash').toLowerCase()
  if (normalized === 'gcash') return 'GCash'
  if (normalized === 'credit' || normalized === 'utang') return 'Utang'
  return 'Cash'
}

// Future store branding can supply a thermal-ready logo without changing a sale.
export default function Receipt({
  transaction,
  onNew,
  onClose,
  logoSrc = '/receipt-logo.svg',
  logoAlt = 'Grosari POS',
  storeProfile = null,
  defaultPaperWidth = '80',
}) {
  const [paperWidth, setPaperWidth] = useState(defaultPaperWidth === '58' ? '58' : '80')
  const [textOnly, setTextOnly] = useState(false)
  const [imageStatus, setImageStatus] = useState({ src: null, status: 'loading' })

  useEffect(() => {
    setPaperWidth(defaultPaperWidth === '58' ? '58' : '80')
  }, [defaultPaperWidth])

  useEffect(() => {
    if (!transaction) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [transaction, onClose])

  const status = imageStatus.src === logoSrc ? imageStatus.status : 'loading'
  const showLogo = !textOnly && status !== 'failed'
  if (!transaction) return null

  const txStore = transaction.store || {}
  const storeName = txStore.name || storeProfile?.storeName || 'Grosari Store'
  const ownerName = txStore.ownerName || txStore.owner || storeProfile?.owner || ''
  const storeAddress = txStore.address || storeProfile?.address || ''
  const storeContact = txStore.contact || storeProfile?.contact || ''
  const receiptMessage = txStore.message || txStore.receiptMessage || storeProfile?.receiptMessage || 'Maraming salamat po!'
  const timezone = txStore.timezone || storeProfile?.timezone || 'Asia/Manila'

  const cashierName = resolveCashierDisplayName({
    actorId: transaction.actorId || transaction.cashier?.id || transaction.userId,
    rawName: transaction.cashier?.name,
    storeId: transaction.storeId || txStore.id || storeProfile?.storeId,
  })

  return createPortal(
    <div
      className="receipt-overlay fixed inset-0 z-[70] overflow-y-auto bg-slate-100 p-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:p-8"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.() }}
    >
      <div className="receipt-dialog mx-auto max-w-md">
        <div className="no-print mb-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Customer receipt</p>
            <h2 className="text-xl font-black">Transaction complete</h2>
          </div>
          <button onClick={onClose} aria-label="Close receipt" className="rounded-xl bg-white p-2 shadow">
            <X />
          </button>
        </div>

        <div className="no-print mb-4 flex flex-wrap items-center gap-4 text-sm">
          <label>
            Paper width{' '}
            <select
              aria-label="Paper width"
              value={paperWidth}
              onChange={(event) => setPaperWidth(event.target.value)}
              className="rounded-lg border bg-white p-2"
            >
              <option value="58">58mm</option>
              <option value="80">80mm</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={textOnly} onChange={(event) => setTextOnly(event.target.checked)} />
            Text-only receipt
          </label>
        </div>

        <article
          id="receipt"
          aria-label="Receipt"
          data-paper-width={paperWidth}
          className="receipt mx-auto bg-white font-mono text-black shadow-soft"
          style={{ '--receipt-width': `${Number(paperWidth) - 6}mm` }}
        >
          <header className="text-center">
            {showLogo ? (
              <img
                key={logoSrc}
                src={logoSrc}
                alt={logoAlt}
                className="receipt-logo"
                onLoad={() => setImageStatus({ src: logoSrc, status: 'ready' })}
                onError={() => setImageStatus({ src: logoSrc, status: 'failed' })}
              />
            ) : (
              <p className="receipt-brand font-black">{logoAlt}</p>
            )}
            <h1 className="text-base font-black leading-snug">{storeName}</h1>
            {ownerName && <p className="text-[11px]">Owner: {ownerName}</p>}
            {storeAddress && <p>{storeAddress}</p>}
            {storeContact && (
              <p>
                Contact: <span>{storeContact}</span>
              </p>
            )}
            <p className="mt-2">Isang POS, Lahat ng Negosyo.</p>
          </header>

          <div className="my-4 space-y-0.5 border-y border-dashed border-black py-3">
            <p>Receipt: {transaction.receiptNumber}</p>
            <p className="text-[11px]">Transaction: {transaction.id}</p>
            <p>Date: {new Date(transaction.createdAt).toLocaleString('en-PH', { timeZone: timezone })}</p>
            <p>Cashier: {cashierName}</p>
            {transaction.customerName && <p>Customer: {transaction.customerName}</p>}
          </div>

          <div className="space-y-3">
            {(transaction.items || []).map((item) => (
              <div key={item.key} className="receipt-item">
                <p className="font-bold leading-snug">{item.name}</p>
                <div className="receipt-row">
                  <span>
                    {item.quantity} × {item.unitLabel} @ {formatPeso(item.unitPriceCentavos)}
                  </span>
                  <span>{formatPeso(item.subtotalCentavos)}</span>
                </div>
              </div>
            ))}
          </div>

          {transaction.stockWarning?.confirmed && (
            <p className="my-3 border border-dashed border-black p-2 text-center font-bold">
              Verify local stock before replenishment.
            </p>
          )}

          <div className="receipt-totals my-4 space-y-1 border-y border-dashed border-black py-3">
            <div className="receipt-row">
              <span>Subtotal</span>
              <span>{formatPeso(transaction.subtotalCentavos)}</span>
            </div>
            <div className="receipt-row">
              <span>Discount</span>
              <span>-{formatPeso(transaction.discountCentavos || 0)}</span>
            </div>
            <div className="receipt-row text-base font-black">
              <span>TOTAL</span>
              <span>{formatPeso(transaction.totalCentavos)}</span>
            </div>
            <div className="receipt-row">
              <span>Payment</span>
              <span>{paymentLabel(transaction.paymentMethod)}</span>
            </div>
            {transaction.paymentMethod === 'credit' && (
              <>
                <div className="receipt-row">
                  <span>Initial payment{transaction.initialPaymentMethod ? ` (${paymentLabel(transaction.initialPaymentMethod)})` : ''}</span>
                  <span>{formatPeso(transaction.initialPaymentCentavos || 0)}</span>
                </div>
                <div className="receipt-row font-bold">
                  <span>Added to Utang</span>
                  <span>{formatPeso(transaction.creditPrincipalCentavos ?? transaction.totalCentavos)}</span>
                </div>
              </>
            )}
            <div className="receipt-row">
              <span>Received</span>
              <span>{formatPeso(transaction.amountReceivedCentavos || 0)}</span>
            </div>
            <div className="receipt-row">
              <span>Change</span>
              <span>{formatPeso(transaction.changeCentavos || 0)}</span>
            </div>
          </div>

          <footer className="text-center">
            <p className="font-bold">{receiptMessage}</p>
            <p className="mt-3 font-bold">Powered by Grosari POS</p>
          </footer>
        </article>

        <div className="no-print mt-4 grid grid-cols-2 gap-3">
          <button
            disabled={showLogo && status !== 'ready'}
            onClick={() => window.print()}
            className="flex items-center justify-center gap-2 rounded-2xl border border-sari-700 bg-white py-3 font-bold text-sari-700 disabled:opacity-50"
          >
            <Printer size={18} />
            {showLogo && status !== 'ready' ? 'Loading logo…' : 'Print / PDF'}
          </button>
          <button
            onClick={onNew}
            className="flex items-center justify-center gap-2 rounded-2xl bg-sari-700 py-3 font-bold text-white"
          >
            <RotateCcw size={18} />
            New transaction
          </button>
        </div>
        <p className="no-print mt-3 text-center text-xs text-slate-500">
          Choose {paperWidth}mm paper, 100% scale, and turn off browser headers and footers in the print dialog. Use text-only mode if your printer cannot print images. Save as PDF is also supported.
        </p>
      </div>
    </div>,
    document.body,
  )
}
