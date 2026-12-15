import { useEffect, useState } from 'react'
import { AlertTriangle, Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react'
import { usePOS } from '../../context/POSContext'
import { formatPeso } from '../../utils/currency'
import { formatStockQuantity, getMaxUnitQuantityForCart } from '../../services/stockValidation'
import { findUnit, lineSubtotal } from '../../utils/units'
import ConfirmDialog from '../common/ConfirmDialog'

export default function CartSheet({ open, onClose, onCheckout }) {
  const {
    products,
    cart,
    setQuantity,
    changeUnit,
    removeItem,
    clearCart,
    setDiscount,
    cartValidation,
    subtotal,
    discount,
    total,
  } = usePOS()
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  if (!open) return null
  const hasStockIssues = Boolean(cartValidation && !cartValidation.valid)

  return <div data-testid="cart-sheet-backdrop" className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <section className="absolute inset-x-0 bottom-0 flex max-h-[90svh] flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl md:inset-y-0 md:left-auto md:max-h-none md:w-[440px] md:rounded-none">
      <div className="shrink-0">
        <div className="mx-auto mt-2 h-1 w-12 rounded-full bg-slate-300 md:hidden" />
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3.5 md:mt-0">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-black text-slate-950"><ShoppingBag className="text-sari-700" />Current Cart</h2>
            <p className="text-xs text-slate-500 tabular-nums">{cart.items.length} product line{cart.items.length === 1 ? '' : 's'}</p>
          </div>
          <div className="flex items-center gap-1">
            <button disabled={!cart.items.length} onClick={() => setConfirmClearOpen(true)} className="rounded-xl px-2.5 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-30">Clear</button>
            <button onClick={onClose} aria-label="Close cart" className="rounded-xl bg-slate-100 p-2 text-slate-600"><X /></button>
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-3">{!cart.items.length && <div className="grid h-56 place-items-center text-center"><div><ShoppingBag size={42} className="mx-auto mb-3 text-slate-300" /><p className="font-bold text-slate-700">Your cart is empty</p><p className="text-sm text-slate-500">Tap a product to get started.</p></div></div>}
        {hasStockIssues && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
            <div className="flex items-center gap-2 font-black text-rose-700">
              <AlertTriangle size={15} />
              <span>Stock updated — adjust quantities before checkout</span>
            </div>
            <p className="mt-1 text-rose-700">{cartValidation.issues[0]?.message}</p>
          </div>
        )}
        {cart.items.map((line) => <CartLineItem
          key={line.key}
          line={line}
          cart={cart}
          stockIssue={cartValidation?.byKey?.[line.key]}
          product={products.find((item) => item.id === line.productId)}
          onRemove={() => removeItem(line.key)}
          onChangeUnit={(unitId) => changeUnit(line.key, unitId)}
          onSetQuantity={(quantity) => setQuantity(line.key, quantity)}
        />)}
      </div>
      <div className="shrink-0 border-t border-slate-200 bg-white px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)]"><div className="mb-3 flex gap-2"><select aria-label="Discount type" value={cart.discount.type} onChange={(e) => setDiscount({ ...cart.discount, type: e.target.value })} className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-base font-semibold sm:text-sm"><option value="fixed">₱ Discount</option><option value="percent">% Discount</option></select><input aria-label="Discount value" type="number" min="0" value={cart.discount.value} onChange={(e) => setDiscount({ ...cart.discount, value: e.target.value })} className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-base tabular-nums outline-none focus:border-sari-600 sm:text-sm" placeholder="0" /></div>
        <div className="space-y-1 text-sm"><div className="flex justify-between text-slate-500"><span>Subtotal</span><span className="font-semibold tabular-nums">{formatPeso(subtotal)}</span></div><div className="flex justify-between text-rose-600"><span>Discount</span><span className="font-semibold tabular-nums">− {formatPeso(discount)}</span></div><div className="flex justify-between border-t border-slate-100 pt-2 text-lg font-black text-slate-950"><span>Total Amount</span><span className="tabular-nums text-sari-700">{formatPeso(total)}</span></div></div>
        <button disabled={!cart.items.length || hasStockIssues} onClick={onCheckout} className="mt-3 min-h-12 w-full rounded-2xl bg-sari-700 py-3.5 text-base font-black text-white shadow-md hover:bg-sari-800 disabled:bg-slate-300 disabled:shadow-none">Proceed to payment · {formatPeso(total)}</button>
      </div>
    </section>
    <ConfirmDialog
      open={confirmClearOpen}
      title="Clear current cart?"
      description="This will remove every item currently in your cart."
      confirmLabel="Clear cart"
      onCancel={() => setConfirmClearOpen(false)}
      onConfirm={() => {
        clearCart()
        setConfirmClearOpen(false)
      }}
    />
  </div>
}

export function CartLineItem({ line, cart, stockIssue, product, onRemove, onChangeUnit, onSetQuantity }) {
  const [quantity, setQuantity] = useState(String(line.quantity))
  const [quantityError, setQuantityError] = useState('')

  useEffect(() => {
    setQuantity(String(line.quantity))
  }, [line.quantity])

  const unit = (product && findUnit(product, line.unitId)) || {
    id: line.unitId,
    label: line.unitLabel,
    factor: line.conversionFactor,
    allowFraction: line.allowFraction,
  }
  const maxAllowed = product ? getMaxUnitQuantityForCart(product, unit, cart, line.key) : 0
  const atStockLimit = !product || line.quantity >= maxAllowed

  const commitQuantity = () => {
    const value = Number(quantity)
    if (!quantity.trim() || !Number.isFinite(value) || value <= 0) {
      setQuantity(String(line.quantity))
      setQuantityError('Enter a quantity greater than zero. Use Remove to delete this item.')
      return
    }
    const result = onSetQuantity(quantity)
    if (result && !result.ok) {
      setQuantityError(result.message)
      setQuantity(String(line.quantity))
      return
    }
    setQuantityError('')
  }

  return <article className={`rounded-2xl border bg-white p-3 shadow-sm ${stockIssue ? 'border-rose-300 bg-rose-50/20' : 'border-slate-200'}`}>
    <div className="flex gap-3">
      <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-sari-50 text-2xl">
        {product?.image || line.image ? <img src={product?.image || line.image} alt={line.name} className="h-full w-full object-contain p-1" /> : line.emoji}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="truncate font-bold text-slate-900">{line.name}</h3>
          <button type="button" aria-label={`Remove ${line.name}`} onClick={onRemove} className="text-slate-400 hover:text-rose-600"><Trash2 size={17} /></button>
        </div>
        <select value={line.unitId} onChange={(event) => onChangeUnit(event.target.value)} className="mt-1 max-w-full rounded-lg bg-slate-100 px-2 py-1 text-xs font-semibold outline-none">
          {product?.units.map((u) => <option key={u.id} value={u.id}>{u.label} · {formatPeso(u.priceCentavos)}</option>)}
        </select>
        {product && (
          <p className="mt-1 text-[11px] font-medium text-slate-500">
            {maxAllowed > 0
              ? `Available: ${formatStockQuantity(maxAllowed)} ${line.unitLabel}`
              : 'Out of stock'}
          </p>
        )}
        {line.allowFraction && <p className="mt-0.5 text-[11px] text-slate-500">Fractional quantities supported, e.g. 1.5 kg or 0.5 L.</p>}
      </div>
    </div>
    <div className="mt-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <div className="flex items-center rounded-xl border border-slate-200">
          <button type="button" aria-label={`Decrease ${line.name}`} onClick={() => updateByStep(-1)} className="p-2.5 text-slate-600 disabled:opacity-40"><Minus size={16}/></button>
        <input
          aria-label={`${line.name} quantity`}
          aria-invalid={Boolean(quantityError || stockIssue)}
          type="number"
          inputMode="decimal"
          min={line.allowFraction ? '0.001' : 1}
          max={maxAllowed > 0 ? maxAllowed : undefined}
          step={line.allowFraction ? 'any' : 1}
          value={quantity}
          onChange={(event) => { setQuantity(event.target.value); setQuantityError('') }}
          onBlur={commitQuantity}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }}
          className="w-16 border-x border-slate-200 py-2 text-center text-base font-bold tabular-nums text-slate-900 outline-none focus:bg-sari-50 sm:text-sm"
        />
          <button
            type="button"
            aria-label={`Increase ${line.name}`}
            disabled={atStockLimit}
            onClick={() => updateByStep(1)}
            className="p-2.5 text-slate-600 disabled:cursor-not-allowed disabled:opacity-35"
            title={atStockLimit ? 'Maximum available stock reached' : `Increase ${line.name}`}
          ><Plus size={16} /></button>
        </div>
      </div>
      <p className="font-black tabular-nums text-slate-950">{formatPeso(lineSubtotal(line))}</p>
    </div>
    {(quantityError || stockIssue?.message) && (
      <p role="alert" className="mt-2 text-xs font-semibold text-rose-600">
        {quantityError || stockIssue?.message}
      </p>
    )}
  </article>

  function updateByStep(direction) {
    const rawNext = Math.round((line.quantity + direction) * 1000) / 1000
    const nextQuantity = direction > 0 ? Math.min(maxAllowed, rawNext) : rawNext
    if (nextQuantity <= 0) {
      onSetQuantity(0)
      setQuantityError('')
      return
    }
    const result = onSetQuantity(nextQuantity)
    if (result && !result.ok) {
      setQuantityError(result.message)
      setQuantity(String(line.quantity))
      return
    }
    setQuantity(String(nextQuantity))
    setQuantityError('')
  }
}
