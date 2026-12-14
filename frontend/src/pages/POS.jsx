import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { Barcode, Clock3, Search, ShoppingCart } from 'lucide-react'
import ProductCard from '../components/pos/ProductCard'
import CartSheet from '../components/pos/CartSheet'
import CheckoutModal from '../components/pos/CheckoutModal'
import HeldSales from '../components/pos/HeldSales'
import Receipt from '../components/pos/Receipt'
import { categories, loadCustomCategories } from '../data/categories'
import { usePOS } from '../context/POSContext'
import { formatPeso } from '../utils/currency'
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
  const { user, getAccessToken } = useAuth()
  const storeProfile = useStoreProfile(user)
  const defaultPaperWidth = getPrinterPaperWidthSetting(user)
  const { products, loading, cart, addItem, clearCart, replaceCart, setNotice, notice, itemCount, total } = usePOS()
  const [category, setCategory] = useState('All Products')
  const [customCategories] = useState(loadCustomCategories)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(POS_INITIAL_VISIBLE)
  const [cartOpen, setCartOpen] = useState(false)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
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
  const saleComplete = (transaction) => { setCheckoutOpen(false); setCartOpen(false); setReceipt(transaction) }
  const finishReceipt = () => { clearCart(); setReceipt(null) }
  const holdCurrent = () => { clearCart(); setHeldOpen(false); setNotice({ type: 'success', text: 'Sale held locally.' }) }
  const resumeSale = (heldCart) => { replaceCart(heldCart); setHeldOpen(false); setCartOpen(true) }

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

  return <main className="mx-auto max-w-[1500px] px-4 py-4 lg:px-8 lg:py-8 xl:px-10">
    <div className="mb-8 hidden items-start justify-between lg:flex"><div><p className="mb-3 text-[10px] font-extrabold uppercase tracking-[0.28em] text-slate-400">Let’s make a sale</p><h1 className="text-4xl font-black tracking-tight text-slate-950">Point of Sale</h1><p className="mt-2 text-sm text-slate-500">Every sale made simple. Let’s get down to business.</p></div><button onClick={() => setHeldOpen(true)} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-600 shadow-sm"><Clock3 size={18} />Held sales</button></div>
    <section className="sticky top-[101px] z-10 -mx-4 bg-slate-50/95 px-4 pb-3 pt-1 backdrop-blur lg:static lg:mx-0 lg:bg-transparent lg:px-0 lg:pb-5 lg:pt-0 lg:backdrop-blur-none"><div className="flex gap-2"><label className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 shadow-sm focus-within:border-sari-600 focus-within:ring-2 focus-within:ring-sari-100 lg:rounded-xl"><Search size={20} className="shrink-0 text-slate-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} className="w-full py-3.5 text-sm outline-none lg:py-4" placeholder="Search products, SKU, or barcode…" /></label><button onClick={() => setScannerOpen(true)} className="grid h-[50px] w-[50px] shrink-0 place-items-center rounded-2xl bg-sari-700 text-white shadow-md lg:flex lg:h-auto lg:w-auto lg:items-center lg:rounded-xl lg:border lg:border-slate-200 lg:bg-white lg:px-6 lg:text-slate-600 lg:shadow-sm" aria-label="Open barcode scanner"><Barcode /><span className="ml-2 hidden text-sm font-bold lg:inline">Scan</span></button></div>
      <div className="scrollbar-hide -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0">{categoryOptions.map((item) => <button key={item} onClick={() => setCategory(item)} className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition lg:rounded-lg lg:px-5 lg:py-3 ${category === item ? 'bg-sari-700 text-white shadow-sm lg:border lg:border-emerald-200 lg:bg-sari-50 lg:text-sari-700' : 'border border-slate-200 bg-white text-slate-600'}`}>{item}</button>)}</div>
    </section>
    <div className="mb-3 mt-1 flex items-end justify-between"><div><h2 className="text-lg font-black text-slate-900 lg:hidden">{category}</h2><p className="text-xs text-slate-500">{filtered.length} item{filtered.length === 1 ? '' : 's'} available</p></div><p className="hidden items-center gap-2 text-[11px] text-emerald-700 lg:flex"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Locally estimated stock</p></div>
    {loading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-56 animate-pulse rounded-2xl bg-slate-200" />)}</div> : filtered.length ? <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4">{visibleProducts.map((product) => <ProductCard key={product.id} product={product} inCartBaseMilli={cartBaseByProduct.get(product.id) || 0} onAdd={addItem} />)}</div>
      {filtered.length > visibleProducts.length && (
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleLimit((limit) => limit + POS_VISIBLE_STEP)}
            className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-50"
          >
            Show more ({filtered.length - visibleProducts.length} remaining)
          </button>
        </div>
      )}
    </> : <div className="rounded-3xl border border-dashed border-slate-300 bg-white py-16 text-center"><Search className="mx-auto mb-3 text-slate-300" size={40} /><p className="font-bold">No products found</p><p className="text-sm text-slate-500">Try another search or category.</p></div>}
    {notice && <div role="status" className={`fixed left-1/2 top-20 z-[70] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-2xl px-4 py-3 text-center text-sm font-bold shadow-lg ${notice.type === 'error' ? 'bg-rose-600 text-white' : 'bg-slate-900 text-white'}`}>{notice.text}</div>}
    <button onClick={() => setCartOpen(true)} className="fixed bottom-[76px] left-4 right-4 z-20 flex items-center justify-between rounded-2xl bg-sari-800 px-5 py-4 text-white shadow-2xl shadow-emerald-950/25 lg:bottom-5 lg:left-auto lg:right-5 lg:w-96"><span className="flex items-center gap-3"><span className="relative"><ShoppingCart /><b className="absolute -right-3 -top-3 grid h-5 min-w-5 place-items-center rounded-full bg-amber-400 px-1 text-[10px] text-slate-900">{itemCount}</b></span><span className="text-left"><span className="block text-xs text-emerald-100">Current cart</span><span className="block font-black">{formatPeso(total)}</span></span></span><span className="font-bold">View cart →</span></button>
    <CartSheet open={cartOpen} onClose={() => setCartOpen(false)} onCheckout={() => { setCartOpen(false); setCheckoutOpen(true) }} />
    <CheckoutModal open={checkoutOpen} onClose={() => setCheckoutOpen(false)} onSuccess={saleComplete} />
    <HeldSales open={heldOpen} cart={cart} products={products} onClose={() => setHeldOpen(false)} onHold={holdCurrent} onResume={resumeSale} />
    {scannerOpen && <Suspense fallback={<div className="fixed inset-0 z-50 grid place-items-center bg-slate-950 text-white">Opening camera…</div>}><BarcodeScanner onScan={handleScan} onClose={() => setScannerOpen(false)} /></Suspense>}
    <Receipt transaction={receipt} storeProfile={storeProfile} defaultPaperWidth={defaultPaperWidth} onClose={finishReceipt} onNew={finishReceipt} />
  </main>
}