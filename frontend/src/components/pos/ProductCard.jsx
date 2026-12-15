import { memo, useState } from 'react'
import { Plus } from 'lucide-react'
import { formatPeso } from '../../utils/currency'
import { defaultSellingUnit } from '../../services/catalogIdentity'
import {
  formatStockQuantity,
  getAvailableBaseMilli,
  getLowStockThreshold,
  toMilli,
} from '../../services/stockValidation'

function ProductCard({ product, onAdd, inCartBaseMilli = 0 }) {
  const [failedSrc, setFailedSrc] = useState('')
  const unit = defaultSellingUnit(product)
  const imgSrc = product.image || product.imageUrl || product.image_url || ''
  const showImage = Boolean(imgSrc) && failedSrc !== imgSrc

  if (!unit) {
    return (
      <article className="rounded-xl border p-4">
        <h3>{product.name}</h3>
        <p>Selling unit requires review.</p>
      </article>
    )
  }

  const availableBaseMilli = getAvailableBaseMilli(product)
  const remainingBaseMilli = Math.max(0, availableBaseMilli - inCartBaseMilli)
  const factorMilli = toMilli(unit.factor || 1)
  const safeFactorMilli = Number.isFinite(factorMilli) && factorMilli > 0 ? factorMilli : 1000
  const maxUnitRemaining = !unit.allowFraction
    ? Math.floor(remainingBaseMilli / safeFactorMilli)
    : Math.floor((remainingBaseMilli * 1000) / safeFactorMilli) / 1000
  const inCartUnitCount = Math.round(((inCartBaseMilli * 1000) / safeFactorMilli)) / 1000

  const outOfStock = availableBaseMilli <= 0
  const maxedOutInCart = !outOfStock && maxUnitRemaining <= 0 && inCartBaseMilli > 0
  const disabled = outOfStock || maxedOutInCart
  const threshold = getLowStockThreshold(product)
  const availableBase = availableBaseMilli / 1000
  const lowStock = !outOfStock && threshold !== null && availableBase <= threshold

  return (
    <article
      className={`group flex flex-col overflow-hidden rounded-2xl border bg-white p-2.5 shadow-sm transition sm:p-3.5 ${
        outOfStock
          ? 'border-rose-200 bg-rose-50/20'
          : 'border-slate-200 hover:border-sari-500 hover:shadow-soft'
      }`}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAdd(product)}
        className={`relative aspect-square w-full shrink-0 overflow-hidden rounded-xl bg-slate-50 text-5xl sm:text-6xl ${
          disabled ? 'cursor-not-allowed opacity-65' : ''
        }`}
        aria-label={
          outOfStock
            ? `${product.name} out of stock`
            : maxedOutInCart
              ? `${product.name} maximum quantity already in cart`
              : `Add ${product.name}`
        }
      >
        <div className="flex h-full w-full items-center justify-center">
          {showImage ? (
            <img
              key={imgSrc}
              src={imgSrc}
              alt={`${product.name} product`}
              loading="lazy"
              onError={() => setFailedSrc(imgSrc)}
              className="h-full w-full object-contain p-1.5"
            />
          ) : (
            product.emoji || '📦'
          )}
        </div>
        {outOfStock && (
          <span className="absolute left-2 top-2 rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white shadow-sm">
            Out of stock
          </span>
        )}
        {!outOfStock && lowStock && (
          <span className="absolute left-2 top-2 rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-950 shadow-sm">
            Low stock
          </span>
        )}
        {inCartBaseMilli > 0 && (
          <span className="absolute right-2 top-2 rounded-full bg-sari-700 px-2 py-0.5 text-[10px] font-extrabold tabular-nums text-white shadow-sm">
            {formatStockQuantity(inCartUnitCount)} in cart
          </span>
        )}
      </button>

      <div className="mt-2.5 flex flex-1 flex-col">
        <span className="mb-0.5 truncate text-[10px] font-extrabold uppercase tracking-wider text-sari-700">
          {product.category}
        </span>
        <h3 className="line-clamp-2 min-h-[2.5rem] text-sm font-bold leading-5 text-slate-900">
          {product.name}
        </h3>
        {typeof product.description === 'string' && product.description.trim() && (
          <p className="mt-0.5 line-clamp-2 text-xs leading-4 text-slate-500">
            {product.description.trim()}
          </p>
        )}

        <div className="mt-auto flex items-center justify-between gap-2 pt-2">
          <div className="min-w-0">
            <p className="text-base font-black tabular-nums text-slate-950">{formatPeso(unit.priceCentavos)}</p>
            <p className="truncate text-[10px] font-medium text-slate-500">per {unit.label}</p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
              outOfStock
                ? 'bg-rose-50 text-rose-700'
                : lowStock
                  ? 'bg-amber-100 text-amber-900'
                  : 'bg-emerald-50 text-emerald-700'
            }`}
          >
            {outOfStock ? 'Out' : `${formatStockQuantity(availableBase)} ${product.baseUnit}`}
          </span>
        </div>

        {/* Responsive single CTA button: round emerald '+' on mobile, full-width golden-yellow '+ Add to Cart' on sm+ */}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onAdd(product)}
          className={`mt-2.5 ml-auto grid h-10 w-10 place-items-center rounded-full shadow-sm transition sm:mt-3 sm:ml-0 sm:flex sm:h-auto sm:w-full sm:items-center sm:justify-center sm:gap-1.5 sm:rounded-xl sm:border sm:py-2 sm:text-xs sm:font-extrabold ${
            disabled
              ? 'cursor-not-allowed bg-slate-200 text-slate-400 shadow-none sm:border-slate-200 sm:bg-slate-100'
              : 'bg-sari-700 text-white active:scale-95 sm:border-amber-300 sm:bg-amber-50 sm:text-amber-950 sm:shadow-none sm:hover:bg-amber-100'
          }`}
          aria-label={
            outOfStock
              ? `${product.name} out of stock`
              : `Add ${product.name} to cart`
          }
          title={
            outOfStock
              ? 'Out of stock'
              : maxedOutInCart
                ? 'All available stock is already in your cart'
                : `Add ${product.name} to cart`
          }
        >
          <Plus size={18} strokeWidth={2.5} />
          <span className="hidden sm:inline">
            {outOfStock ? 'Out of stock' : maxedOutInCart ? 'Max in cart' : 'Add to Cart'}
          </span>
        </button>
      </div>
    </article>
  )
}

export default memo(ProductCard)
