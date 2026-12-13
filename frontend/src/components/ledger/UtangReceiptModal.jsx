import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, X } from 'lucide-react'
import { formatPeso } from '../../utils/currency'
import { resolveCashierDisplayName } from '../../services/storeProfile'

function methodLabel(method) {
  const m = String(method || 'cash').toLowerCase()
  if (m === 'gcash') return 'GCash'
  if (m === 'credit' || m === 'utang') return 'Utang'
  return 'Cash'
}

export default function UtangReceiptModal({
  receiptDocument,
  storeProfile = null,
  user = null,
  defaultPaperWidth = '80',
  onClose,
}) {
  const [paperWidth, setPaperWidth] = useState(defaultPaperWidth === '58' ? '58' : '80')
  const [textOnly, setTextOnly] = useState(false)
  const [imageStatus, setImageStatus] = useState({ src: '/receipt-logo.svg', status: 'loading' })

  useEffect(() => {
    setPaperWidth(defaultPaperWidth === '58' ? '58' : '80')
  }, [defaultPaperWidth])

  if (!receiptDocument) return null

  const storeMeta = receiptDocument.store || {}
  const storeName = storeMeta.name || storeProfile?.storeName || user?.storeName || 'Grosari Store'
  const ownerName = storeMeta.ownerName || storeMeta.owner || storeProfile?.owner || ''
  const storeAddress = storeMeta.address || storeProfile?.address || ''
  const storeContact = storeMeta.contact || storeProfile?.contact || ''
  const receiptMessage = storeMeta.receiptMessage || storeMeta.message || storeProfile?.receiptMessage || 'Maraming salamat po!'
  const timezone = storeMeta.timezone || storeProfile?.timezone || 'Asia/Manila'
  const showLogo = !textOnly && imageStatus.status !== 'failed'

  const cashierName = resolveCashierDisplayName({
    actorId: receiptDocument.actorId || user?.id,
    rawName: receiptDocument.cashierName || receiptDocument.cashier?.name || user?.name,
    user,
    storeId: storeProfile?.storeId || user?.storeId,
  })

  const heading = receiptDocument.type === 'credit-sale'
    ? 'CREDIT SALE RECEIPT'
    : receiptDocument.type === 'payment'
      ? 'UTANG PAYMENT RECEIPT'
      : 'CUSTOMER STATEMENT'

  return createPortal(
    <div className="receipt-overlay fixed inset-0 z-[70] overflow-y-auto bg-slate-100 p-3 sm:p-8">
      <div className="receipt-dialog mx-auto max-w-md">
        <div className="no-print mb-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Customer printout</p>
            <h2 className="text-xl font-black">{heading}</h2>
          </div>
          <button onClick={onClose} aria-label="Close receipt preview" className="rounded-xl bg-white p-2 shadow">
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
          aria-label={heading}
          data-paper-width={paperWidth}
          className="receipt mx-auto bg-white font-mono text-black shadow-soft"
          style={{ '--receipt-width': `${Number(paperWidth) - 6}mm` }}
        >
          <header className="text-center">
            {showLogo ? (
              <img
                src="/receipt-logo.svg"
                alt="Grosari POS"
                className="receipt-logo"
                onLoad={() => setImageStatus({ src: '/receipt-logo.svg', status: 'ready' })}
                onError={() => setImageStatus({ src: '/receipt-logo.svg', status: 'failed' })}
              />
            ) : (
              <p className="receipt-brand font-black">Grosari POS</p>
            )}
            <h1 className="text-base font-black leading-snug">{storeName}</h1>
            {ownerName && <p className="text-[11px]">Owner: {ownerName}</p>}
            {storeAddress && <p>{storeAddress}</p>}
            {storeContact && <p>Contact: {storeContact}</p>}
            <p className="mt-2 font-black">{heading}</p>
          </header>

          <div className="my-4 space-y-0.5 border-y border-dashed border-black py-3 text-xs">
            <p>Customer: <strong>{receiptDocument.customerName}</strong></p>
            {receiptDocument.customerContact && <p>Contact: {receiptDocument.customerContact}</p>}
            {receiptDocument.customerAddress && <p>Address: {receiptDocument.customerAddress}</p>}
            {receiptDocument.receiptNumber && <p>Ref / Receipt: {receiptDocument.receiptNumber}</p>}
            <p>Date: {new Date(receiptDocument.createdAt || Date.now()).toLocaleString('en-PH', { timeZone: timezone })}</p>
            <p>Staff: {cashierName}</p>
            {receiptDocument.dueOn && <p>Due date: {receiptDocument.dueOn}</p>}
          </div>

          {receiptDocument.type === 'credit-sale' && (
            <>
              <div className="space-y-3">
                {(receiptDocument.items || []).length ? receiptDocument.items.map((item, idx) => (
                  <div key={item.key || idx} className="receipt-item">
                    <p className="font-bold leading-snug">{item.name}</p>
                    <div className="receipt-row">
                      <span>{item.quantity} × {item.unitLabel} @ {formatPeso(item.unitPriceCentavos)}</span>
                      <span>{formatPeso(item.subtotalCentavos)}</span>
                    </div>
                  </div>
                )) : (
                  <p className="text-xs">Credit sale items recorded on store ledger.</p>
                )}
              </div>

              <div className="receipt-totals my-4 space-y-1 border-y border-dashed border-black py-3">
                <div className="receipt-row">
                  <span>Purchase Total</span>
                  <span>{formatPeso(receiptDocument.totalCentavos)}</span>
                </div>
                <div className="receipt-row">
                  <span>Initial Payment ({methodLabel(receiptDocument.initialPaymentMethod || 'cash')})</span>
                  <span>{formatPeso(receiptDocument.initialPaymentCentavos || 0)}</span>
                </div>
                {receiptDocument.initialPaymentReference && (
                  <div className="receipt-row text-[11px]">
                    <span>GCash Ref</span>
                    <span>{receiptDocument.initialPaymentReference}</span>
                  </div>
                )}
                {Number(receiptDocument.changeCentavos || 0) > 0 && (
                  <div className="receipt-row">
                    <span>Change</span>
                    <span>{formatPeso(receiptDocument.changeCentavos)}</span>
                  </div>
                )}
                <div className="receipt-row text-base font-black">
                  <span>ADDED TO UTANG</span>
                  <span>{formatPeso(receiptDocument.creditPrincipalCentavos)}</span>
                </div>
                {Number.isSafeInteger(receiptDocument.newBalanceCentavos) && (
                  <div className="receipt-row font-bold">
                    <span>Total Customer Utang</span>
                    <span>{formatPeso(receiptDocument.newBalanceCentavos)}</span>
                  </div>
                )}
              </div>
            </>
          )}

          {receiptDocument.type === 'payment' && (
            <div className="receipt-totals my-4 space-y-1.5 border-y border-dashed border-black py-3">
              <div className="receipt-row">
                <span>Previous Balance</span>
                <span>{formatPeso(receiptDocument.previousOutstandingCentavos)}</span>
              </div>
              <div className="receipt-row font-bold">
                <span>Amount Paid</span>
                <span>-{formatPeso(receiptDocument.amountCentavos)}</span>
              </div>
              <div className="receipt-row">
                <span>Method</span>
                <span>{methodLabel(receiptDocument.method)}</span>
              </div>
              {receiptDocument.reference && (
                <div className="receipt-row text-[11px]">
                  <span>GCash Ref</span>
                  <span>{receiptDocument.reference}</span>
                </div>
              )}
              <div className="receipt-row border-t border-dashed border-black pt-1.5 text-base font-black">
                <span>REMAINING BALANCE</span>
                <span>{formatPeso(receiptDocument.remainingOutstandingCentavos)}</span>
              </div>
            </div>
          )}

          {receiptDocument.type === 'statement' && (
            <>
              <div className="my-3 space-y-2">
                <p className="text-xs font-bold uppercase">Ledger History ({timezone})</p>
                {(receiptDocument.entries || []).length ? receiptDocument.entries.map((entry) => (
                  <div key={entry.id} className="border-b border-dotted border-slate-300 pb-2 text-xs">
                    <div className="receipt-row font-bold">
                      <span>{entry.entryKind === 'debt' ? 'Credit Sale' : `Payment (${methodLabel(entry.method)})`}</span>
                      <span>{entry.entryKind === 'debt' ? `+${formatPeso(entry.creditAmountCentavos)}` : `-${formatPeso(entry.amountCentavos)}`}</span>
                    </div>
                    <p className="text-[10px]">
                      {new Date(entry.createdAt).toLocaleString('en-PH', { timeZone: timezone })}
                    </p>
                    {entry.entryKind === 'debt' && entry.initialPaymentCentavos > 0 && (
                      <p className="text-[10px]">
                        Purchase {formatPeso(entry.saleTotalCentavos)} · Paid {formatPeso(entry.initialPaymentCentavos)} now
                      </p>
                    )}
                    {entry.items?.length > 0 && (
                      <p className="text-[10px]">
                        {entry.items.map((it) => `${it.quantity}× ${it.name}`).join(', ')}
                      </p>
                    )}
                    {entry.reference && <p className="text-[10px]">Ref: {entry.reference}</p>}
                    <div className="receipt-row text-[10px] font-bold">
                      <span>Balance</span>
                      <span>{formatPeso(entry.runningBalanceCentavos)}</span>
                    </div>
                  </div>
                )) : (
                  <p className="text-xs">No credit transactions recorded.</p>
                )}
              </div>

              <div className="receipt-totals my-4 space-y-1 border-y border-dashed border-black py-3">
                <div className="receipt-row">
                  <span>Total Utang Added</span>
                  <span>{formatPeso(receiptDocument.totalCreditCentavos)}</span>
                </div>
                <div className="receipt-row">
                  <span>Total Repayments</span>
                  <span>-{formatPeso(receiptDocument.totalRepaidCentavos)}</span>
                </div>
                <div className="receipt-row text-base font-black">
                  <span>CURRENT BALANCE</span>
                  <span>{formatPeso(receiptDocument.outstandingCentavos)}</span>
                </div>
              </div>
            </>
          )}

          <footer className="text-center">
            <p className="font-bold">{receiptMessage}</p>
            <p className="mt-3 font-bold">Powered by Grosari POS</p>
          </footer>
        </article>

        <div className="no-print mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-sari-700 py-3 font-bold text-white shadow hover:bg-sari-800"
          >
            <Printer size={18} />
            Print Receipt ({paperWidth}mm)
          </button>
        </div>
        <p className="no-print mt-3 text-center text-xs text-slate-500">
          Choose {paperWidth}mm paper, 100% scale, and turn off browser headers/footers in print preview.
        </p>
      </div>
    </div>,
    document.body,
  )
}
