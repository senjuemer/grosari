import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Barcode, Clock3, Search, ShoppingBag, ShoppingCart, Trash2, WalletCards } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import ProductCard from '../components/pos/ProductCard'
import CartSheet, { CartLineItem } from '../components/pos/CartSheet'
import CheckoutModal from '../components/pos/CheckoutModal'
import HeldSales from '../components/pos/HeldSales'
import Receipt from '../components/pos/Receipt'
import ConfirmDialog from '../components/common/ConfirmDialog'
import { categories, loadCustomCategories } from '../data/categories'
import { usePOS } from '../context/POSContext'
import { formatPeso, pesosToCentavos } from '../utils/currency'
import { toMilli } from '../services/stockValidation'
import { getPrinterPaperWidthSetting } from '../utils/storeSettings'
import { useStoreProfile } from '../services/storeProfile'
import { useAuth } from '../context/AuthContext'
import { resolveApiBaseUrl } from '../services/apiBaseUrl'
import { subscribeToPhoneScans } from '../services/scannerRelay'

const BarcodeScanner = lazy(() => import('../components/pos/BarcodeScanner'))
const POS_INITIAL_VISIBLE = 48
const POS_VISIBLE_STEP = 48

export default function POS() {
  const navigate = useNavigate()
  const { user, getAccessToken } = useAuth()
  const storeProfile = useStoreProfile(user)
  const defaultPaperWidth = getPrinterPaperWidthSetting(user)
  const {
    products,
    loading,
    cart,
    addItem,
    setQuantity,
    changeUnit,
    removeItem,
    clearCart,
    replaceCart,
    setDiscount,
    cartValidation,
    setNotice,
    notice,
    subtotal,
    discount,
    itemCount,
    total,
  } = usePOS()
  const [category, setCategory] = useState('All Products')
  const [customCategories] = useState(loadCustomCategories)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(POS_INITIAL_VISIBLE)
  const [cartOpen, setCartOpen] = useState(false)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  const [checkoutMethod, setCheckoutMethod] = useState('cash')
  const [desktopTender, setDesktopTender] = useState('')
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [heldOpen, setHeldOpen] = useState(false)
  const [receipt, setReceipt] = useState(null)

  useEffect(() => {
    if (!query) {
      setDebouncedQuery('')
      return undefined
    }
    const timer = setTimeout(() => setDebouncedQuery(query), 160)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    setVisibleLimit(POS_INITIAL_VISIBLE)
  }, [category, debouncedQuery])

  const categoryOptions = useMemo(() => [...categories, ...customCategories], [customCategories])
  const filtered = useMemo(
    () => products.filter((product) => (category === 'All Products' || product.category === category) && (!debouncedQuery.trim() || `${product.name} ${product.sku} ${product.barcode}`.toLowerCase().includes(debouncedQuery.toLowerCase().trim()))),
    [products, category, debouncedQuery],
  )
  const visibleProducts = useMemo(
    () => (filtered.length > visibleLimit ? filtered.slice(0, visibleLimit) : filtered),
    [filtered, visibleLimit],
  )
  const cartBaseByProduct = useMemo(() => {
    const map = new Map()
    for (const line of cart.items) {
      const lineMilli = toMilli(Number(line.quantity || 0) * Number(line.conversionFactor || 1))
      map.set(line.productId, (map.get(line.productId) || 0) + (Number.isFinite(lineMilli) ? lineMilli : 0))
    }
    return map
  }, [cart.items])

  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), notice.type === 'error' ? 4000 : 2600); return () => clearTimeout(timer) }, [notice, setNotice])
  const handleScan = useCallback((rawValue) => {
    const value = String(rawValue ?? '').trim()
    setScannerOpen(false)
    if (!value) return
    const normalizedSku = value.toLowerCase()
    const loose = value.toLowerCase().replace(/^0+/, '') || value.toLowerCase()
    const product = products.find((item) =>
      (item.barcode || '').trim() === value
      || (item.sku || '').trim().toLowerCase() === normalizedSku
    ) || (loose.length >= 6
      ? products.find((item) => {
        const b = (item.barcode || '').trim().toLowerCase().replace(/^0+/, '')
        const s = (item.sku || '').trim().toLowerCase().replace(/^0+/, '')
        return (b && b === loose) || (s && s === loose)
      })
      : null)
    if (product) addItem(product)
    else { setQuery(value); setNotice({ type: 'error', text: `No product matches “${value}”. Try a manual search.` }) }
  }, [products, addItem, setNotice])
  const saleComplete = (transaction) => { setCheckoutOpen(false); setCartOpen(false); setDesktopTender(''); setReceipt(transaction) }
  const finishReceipt = () => { clearCart(); setDesktopTender(''); setReceipt(null) }
  const holdCurrent = () => { clearCart(); setDesktopTender(''); setHeldOpen(false); setNotice({ type: 'success', text: 'Sale held locally.' }) }
  const resumeSale = (heldCart) => { replaceCart(heldCart); setDesktopTender(''); setHeldOpen(false); setCartOpen(true) }
  const hasStockIssues = Boolean(cartValidation && !cartValidation.valid)
  const desktopTenderCentavos = useMemo(() => {
    try { return pesosToCentavos(desktopTender || 0) } catch { return 0 }
  }, [desktopTender])
  const desktopQuickAmounts = useMemo(
    () => [...new Set([Math.ceil(total / 100), ...[20, 50, 100, 200, 500, 1000].filter((n) => n * 100 >= total)])].slice(0, 4),
    [total],
  )
  const openCheckoutWith = (method = 'cash') => {
    setCheckoutMethod(method)
    setCheckoutOpen(true)
  }

  useEffect(() => {
    if (!user?.storeId || typeof getAccessToken !== 'function' || checkoutOpen || heldOpen || receipt) return undefined
    if (!resolveApiBaseUrl() && !import.meta.env.DEV) return undefined
    return subscribeToPhoneScans(
      { storeId: user.storeId, getAccessToken },
      (event) => {
        const scannedCode = event?.barcode || event?.code
        if (scannedCode) {
          handleScan(scannedCode)
        }
      },
    )
  }, [user?.storeId, getAccessToken, checkoutOpen, heldOpen, receipt, handleScan])

  return <main className="mx-auto max-w-[1560px] px-3 py-3 sm:px-4 lg:px-6 lg:py-5">
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_390px] lg:items-start lg:gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      {/* Left Column: Catalog */}
      <div className="min-w-0">
        <div className="mb-4 hidden items-center justify-between lg:flex">
          <div>
            <p className="mb-1 inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.24em] text-sari-700">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
              Sari-Sari Store Terminal
            </p>
            <h1 className="text-2xl font-black tracking-tight text-slate-950 xl:text-3xl">Point of Sale</h1>
          </div>
          <button
            type="button"
            onClick={() => setHeldOpen(true)}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 shadow-sm hover:border-sari-300 hover:bg-sari-50"
          >
            <Clock3 size={16} className="text-sari-700" />
            <span>Held sales</span>
          </button>
        </div>

        <section className="sticky top-14 z-10 -mx-3 border-b border-slate-200/80 bg-slate-50/95 px-3 pb-2.5 pt-1.5 backdrop-blur sm:top-16 sm:-mx-4 sm:px-4 lg:static lg:mx-0 lg:border-b-0 lg:bg-transparent lg:px-0 lg:pb-4 lg:pt-0 lg:backdrop-blur-none">
          <div className="flex gap-2">
            <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 shadow-sm focus-within:border-sari-600 focus-within:ring-2 focus-within:ring-sari-100">
              <Search size={18} className="shrink-0 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full py-2.5 text-base outline-none sm:text-sm"
                placeholder="Search products, SKU, or barcode…"
              />
            </label>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sari-700 text-white shadow-sm hover:bg-sari-800 lg:flex lg:w-auto lg:items-center lg:gap-2 lg:px-4"
              aria-label="Open barcode scanner"
            >
              <Barcode size={19} />
              <span className="hidden text-xs font-bold lg:inline">Scan</span>
            </button>
            <button
              type="button"
              onClick={() => setHeldOpen(true)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50 lg:hidden"
              aria-label="Held sales"
              title="Held sales"
            >
              <Clock3 size={18} />
            </button>
          </div>
          <div className="scrollbar-hide -mx-3 mt-2.5 flex gap-1.5 overflow-x-auto px-3 pb-0.5 sm:-mx-4 sm:px-4 lg:mx-0 lg:px-0">
            {categoryOptions.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setCategory(item)}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  category === item
                    ? 'border-sari-700 bg-sari-700 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-sari-300 hover:bg-sari-50/60'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        </section>

        <div className="mb-3 mt-2 flex items-end justify-between">
          <div>
            <h2 className="text-base font-black text-slate-900 lg:hidden">{category}</h2>
            <p className="text-xs font-medium tabular-nums text-slate-500">
              {filtered.length} item{filtered.length === 1 ? '' : 's'} available
            </p>
          </div>
          <p className="hidden items-center gap-1.5 text-[11px] font-semibold text-sari-700 lg:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Live store inventory
          </p>
        </div>

        {loading ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4 lg:gap-3.5">
            {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-56 animate-pulse rounded-2xl bg-slate-200" />)}
          </div>
        ) : filtered.length ? (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4 lg:gap-3.5">
              {visibleProducts.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  inCartBaseMilli={cartBaseByProduct.get(product.id) || 0}
                  onAdd={addItem}
                />
              ))}
            </div>
            {filtered.length > visibleProducts.length && (
              <div className="mt-5 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((limit) => limit + POS_VISIBLE_STEP)}
                  className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  Show more ({filtered.length - visibleProducts.length} remaining)
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-3xl border border-dashed border-slate-300 bg-white py-16 text-center">
            <Search className="mx-auto mb-3 text-slate-300" size={40} />
            <p className="font-bold text-slate-800">No products found</p>
            <p className="text-sm text-slate-500">Try another search or category.</p>
          </div>
        )}
      </div>

      {/* Right Column: Persistent Desktop Current Cart & Quick Payment Panel */}
      <aside className="hidden lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100dvh-6rem)] lg:flex-col lg:overflow-hidden lg:rounded-2xl lg:border lg:border-slate-200 lg:bg-white lg:shadow-soft" aria-label="Current cart and quick payment">
        <div className="flex items-center justify-between border-b border-slate-200 bg-gradient-to-r from-sari-50 to-white px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-sari-700 text-white">
              <ShoppingBag size={18} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-black text-slate-950">Current Cart</h2>
                <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-black tabular-nums text-slate-950">
                  {itemCount}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">{cart.items.length} line{cart.items.length === 1 ? '' : 's'}</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => navigate('/utang')}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-bold text-amber-950 hover:bg-amber-100"
              title="Open Utang credit ledger"
            >
              <WalletCards size={13} />
              <span>Utang</span>
            </button>
            <button
              type="button"
              disabled={!cart.items.length}
              onClick={() => setConfirmClearOpen(true)}
              aria-label="Clear desktop cart"
              className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-30"
              title="Clear cart"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto bg-slate-50/70 p-3.5">
          {!cart.items.length ? (
            <div className="grid h-48 place-items-center rounded-2xl border border-dashed border-slate-200 bg-white text-center">
              <div className="px-4">
                <ShoppingBag size={32} className="mx-auto mb-2 text-slate-300" />
                <p className="text-sm font-bold text-slate-700">Cart is empty</p>
                <p className="mt-0.5 text-xs text-slate-500">Click + Add to Cart or scan a barcode.</p>
              </div>
            </div>
          ) : (
            <>
              {hasStockIssues && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                  <div className="flex items-center gap-1.5 font-black text-rose-700">
                    <AlertTriangle size={14} />
                    <span>Adjust stock before checkout</span>
                  </div>
                  <p className="mt-1">{cartValidation.issues[0]?.message}</p>
                </div>
              )}
              {cart.items.map((line) => (
                <CartLineItem
                  key={line.key}
                  line={line}
                  cart={cart}
                  stockIssue={cartValidation?.byKey?.[line.key]}
                  product={products.find((item) => item.id === line.productId)}
                  onRemove={() => removeItem(line.key)}
                  onChangeUnit={(unitId) => changeUnit(line.key, unitId)}
                  onSetQuantity={(qty) => setQuantity(line.key, qty)}
                />
              ))}
            </>
          )}
        </div>

        <div className="border-t border-slate-200 bg-white p-4">
          <div className="mb-3 flex gap-2">
            <select
              aria-label="Desktop discount type"
              value={cart.discount.type}
              onChange={(e) => setDiscount({ ...cart.discount, type: e.target.value })}
              className="min-h-10 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
            >
              <option value="fixed">₱ Discount</option>
              <option value="percent">% Discount</option>
            </select>
            <input
              aria-label="Desktop discount value"
              type="number"
              min="0"
              value={cart.discount.value}
              onChange={(e) => setDiscount({ ...cart.discount, value: e.target.value })}
              className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-200 px-3 text-sm font-semibold tabular-nums outline-none focus:border-sari-600"
              placeholder="Discount"
            />
          </div>

          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-slate-500">
              <span>Subtotal</span>
              <span className="font-semibold tabular-nums">{formatPeso(subtotal)}</span>
            </div>
            <div className="flex justify-between text-rose-600">
              <span>Discount</span>
              <span className="font-semibold tabular-nums">− {formatPeso(discount)}</span>
            </div>
            <div className="flex items-baseline justify-between border-t border-slate-100 pt-2">
              <span className="text-sm font-extrabold text-slate-900">Total Amount</span>
              <span className="text-2xl font-black tabular-nums text-sari-700">{formatPeso(total)}</span>
            </div>
          </div>

          {cart.items.length > 0 && (
            <>
              <div className="mt-3 grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setCheckoutMethod('cash')}
                  className={`rounded-xl border py-2 text-xs font-extrabold transition ${
                    checkoutMethod === 'cash'
                      ? 'border-sari-700 bg-sari-50 text-sari-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Cash
                </button>
                <button
                  type="button"
                  onClick={() => openCheckoutWith('gcash')}
                  className={`rounded-xl border py-2 text-xs font-extrabold transition ${
                    checkoutMethod === 'gcash'
                      ? 'border-sari-700 bg-sari-50 text-sari-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  GCash QR
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/utang')}
                  className="rounded-xl border border-amber-300 bg-amber-50 py-2 text-xs font-extrabold text-amber-950 hover:bg-amber-100"
                >
                  Utang
                </button>
              </div>

              {checkoutMethod === 'cash' && (
                <div className="mt-2.5 rounded-xl border border-slate-100 bg-slate-50 p-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {desktopQuickAmounts.map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setDesktopTender(String(val))}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-extrabold tabular-nums transition ${
                          desktopTender === String(val)
                            ? 'border-amber-400 bg-amber-400 text-slate-950'
                            : 'border-amber-200 bg-amber-50 text-amber-950 hover:bg-amber-100'
                        }`}
                      >
                        ₱{val}
                      </button>
                    ))}
                  </div>
                  {desktopTender && (
                    <p className="mt-1.5 flex items-center justify-between text-[11px] font-bold">
                      <span className="text-slate-500">Est. Change</span>
                      <span className={`tabular-nums ${desktopTenderCentavos >= total ? 'text-sari-700' : 'text-amber-700'}`}>
                        {desktopTenderCentavos >= total ? formatPeso(desktopTenderCentavos - total) : 'Short'}
                      </span>
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          <button
            type="button"
            disabled={!cart.items.length || hasStockIssues}
            onClick={() => openCheckoutWith(checkoutMethod)}
            className="mt-3 w-full rounded-2xl bg-sari-700 py-3.5 text-sm font-black tabular-nums text-white shadow-sm hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            COMPLETE SALE · {formatPeso(total)}
          </button>
        </div>
      </aside>
    </div>

    {notice && <div role="status" className={`fixed left-1/2 top-16 z-[70] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-2xl px-4 py-3 text-center text-sm font-bold shadow-lg ${notice.type === 'error' ? 'bg-rose-600 text-white' : 'bg-slate-900 text-white'}`}>{notice.text}</div>}

    {/* Mobile-only floating single review & pay bar above bottom nav */}
    <button
      type="button"
      data-testid="mobile-cart-bar"
      aria-label={`View cart (${itemCount} items, ${formatPeso(total)})`}
      onClick={() => setCartOpen(true)}
      className="fixed bottom-[84px] left-3 right-3 z-20 flex items-center justify-between rounded-2xl bg-sari-800 px-4 py-3 text-white shadow-2xl shadow-emerald-950/25 lg:hidden"
    >
      <span className="flex items-center gap-3">
        <span className="relative grid h-9 w-9 place-items-center rounded-xl bg-white/15">
          <ShoppingCart size={18} />
          <b className="absolute -right-2 -top-2 grid h-5 min-w-5 place-items-center rounded-full bg-amber-400 px-1 text-[10px] font-black tabular-nums text-slate-950">
            {itemCount}
          </b>
        </span>
        <span className="text-left">
          <span className="block text-[11px] font-semibold tabular-nums text-emerald-100">
            {itemCount} Item{itemCount === 1 ? '' : 's'}
          </span>
          <span data-testid="mobile-cart-total" className="block text-base font-black tabular-nums">{formatPeso(total)}</span>
        </span>
      </span>
      <span className="rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-black text-slate-950">
        Review &amp; Pay
      </span>
    </button>

    <CartSheet open={cartOpen} onClose={() => setCartOpen(false)} onCheckout={() => { setCartOpen(false); openCheckoutWith('cash') }} />
    <CheckoutModal
      open={checkoutOpen}
      initialPaymentMethod={checkoutMethod}
      initialAmount={checkoutMethod === 'cash' ? desktopTender : ''}
      onClose={() => setCheckoutOpen(false)}
      onSuccess={saleComplete}
    />
    <HeldSales open={heldOpen} cart={cart} products={products} onClose={() => setHeldOpen(false)} onHold={holdCurrent} onResume={resumeSale} />
    {scannerOpen && <Suspense fallback={<div className="fixed inset-0 z-50 grid place-items-center bg-slate-950 text-white">Opening camera…</div>}><BarcodeScanner onScan={handleScan} onClose={() => setScannerOpen(false)} /></Suspense>}
    <Receipt transaction={receipt} storeProfile={storeProfile} defaultPaperWidth={defaultPaperWidth} onClose={finishReceipt} onNew={finishReceipt} />
    <ConfirmDialog
      open={confirmClearOpen}
      title="Clear current cart?"
      description="This removes every item currently in the active cart."
      confirmLabel="Clear cart"
      onCancel={() => setConfirmClearOpen(false)}
      onConfirm={() => {
        clearCart()
        setDesktopTender('')
        setConfirmClearOpen(false)
      }}
    />
  </main>
}