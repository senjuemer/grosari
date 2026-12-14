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
      className={`group flex min-h-72 flex-col overflow-hidden rounded-2xl border bg-white shadow-sm transition ${
        outOfStock
          ? 'border-rose-200 bg-rose-50/20'
          : 'border-slate-200 hover:-translate-y-0.5 hover:shadow-soft'
      }`}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAdd(product)}
        className={`relative flex h-40 shrink-0 items-center justify-center overflow-hidden bg-gradient-to-br from-sari-50 to-slate-50 text-6xl sm:h-48 ${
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
        {showImage ? (
          <img
            key={imgSrc}
            src={imgSrc}
            alt={`${product.name} product`}
            loading="lazy"
            onError={() => setFailedSrc(imgSrc)}
            className="h-full w-full object-contain p-1"
          />
        ) : (
          product.emoji || '📦'
        )}
        {outOfStock && (
          <span className="absolute left-2 top-2 rounded-full bg-rose-600 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-white shadow-sm">
            Out of stock
          </span>
        )}
        {!outOfStock && lowStock && (
          <span className="absolute left-2 top-2 rounded-full bg-amber-500 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-white shadow-sm">
            Low stock
          </span>
        )}
        {inCartBaseMilli > 0 && (
          <span className="absolute right-2 top-2 rounded-full bg-slate-900/85 px-2.5 py-1 text-[10px] font-extrabold text-white shadow-sm">
            {formatStockQuantity(inCartUnitCount)} in cart
          </span>
        )}
      </button>

      <div className="flex flex-1 flex-col p-3">
        <span className="mb-1 text-[10px] font-bold uppercase tracking-wider text-sari-700">
          {product.category}
        </span>
        <h3 className="line-clamp-2 min-h-10 text-sm font-bold leading-5 text-slate-900">
          {product.name}
        </h3>
        <p
          className={`mt-1 text-xs ${
            outOfStock
              ? 'font-bold text-rose-600'
              : lowStock
                ? 'font-semibold text-amber-600'
                : 'text-slate-500'
          }`}
        >
          {outOfStock
            ? 'Out of stock'
            : `${formatStockQuantity(availableBase)} ${product.baseUnit} in stock`}
        </p>

        <div className="mt-auto flex items-end justify-between gap-2 pt-3">
          <div>
            <p className="text-base font-black text-sari-700">{formatPeso(unit.priceCentavos)}</p>
            <p className="text-[10px] text-slate-400">per {unit.label}</p>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onAdd(product)}
            className={`grid h-10 w-10 place-items-center rounded-xl shadow-sm transition ${
              disabled
                ? 'cursor-not-allowed bg-slate-200 text-slate-400 shadow-none'
                : 'bg-sari-700 text-white active:scale-95'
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
            <Plus size={20} />
          </button>
        </div>
      </div>
    </article>
  )
}

export default memo(ProductCard)
