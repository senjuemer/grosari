import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CalendarDays, PackagePlus, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import ConfirmDialog from '../components/common/ConfirmDialog'
import PageHeader from '../components/common/PageHeader'
import ProductFormModal from '../components/inventory/ProductFormModal'
import StockInModal from '../components/inventory/StockInModal'
import { categories, loadCustomCategories, saveCustomCategory } from '../data/categories'
import { addScopedRecord, db, deleteStoreCatalogRecord, getScopedRecord, getScopedRecords, getStoreCatalog, putStoreCatalogRecord } from '../database/localDb'
import { requireOwner } from '../database/cachePermissions'
import { useAccountState } from '../hooks/useAccountState'
import { createSecureUuid, getLocalScope, scopedFields } from '../database/localScope'
import { formatPeso, pesosToCentavos } from '../utils/currency'
import { usePOS } from '../context/POSContext'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../services/supabase'
import { adjustSupabaseStock, archiveSupabaseProduct, createSupabaseProduct, updateSupabaseProduct } from '../services/supabaseInventory'
import { isHostedSyncEnabled, syncService } from '../services/sync'
import { enqueueInventoryOperation, resolveTargetUnitCode } from '../services/inventoryOutbox'
import { getLowStockThreshold } from '../services/stockValidation'
import { isEntityId } from '../database/deviceIdentity'
import { uploadProductImageToStorage } from '../utils/productImage'

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'product'
const generateBarcode = () => `480${String(Date.now()).slice(-10)}`
const INVENTORY_PAGE_SIZE = 25

export default function Inventory() {
  const { refreshProducts } = usePOS()
  const { user } = useAuth()
  const userId = user?.id ?? null
  const storeId = user?.storeId ?? null
  const storeRole = user?.storeRole ?? null
  const scope = useMemo(() => getLocalScope({ id: userId, storeId, storeRole }), [userId, storeId, storeRole])
  const [products, setProducts] = useAccountState([], user)
  const [customCategories, setCustomCategories] = useState(() => loadCustomCategories(scope.scopeKey))
  const [history, setHistory] = useAccountState([], user)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [category, setCategory] = useState('All Products')
  const [tab, setTab] = useState('products')
  const [page, setPage] = useState(1)
  const [historyPage, setHistoryPage] = useState(1)
  const [editing, setEditing] = useAccountState(undefined, user)
  const [formOpen, setFormOpen] = useState(false)
  const [stockProduct, setStockProduct] = useAccountState(null, user)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [message, setMessage] = useState('')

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
  }, [debouncedQuery, category, tab])

  useEffect(() => {
    setHistoryPage(1)
  }, [tab])

  const load = useCallback(async ({ isActive } = {}) => {
    requireOwner(scope)
    try {
      const [catalog, appRecords] = await Promise.all([
        getStoreCatalog(scope),
        getScopedRecords('appRecords', scope),
      ])
      if (isActive && !isActive()) return
      setProducts(catalog.sort((a, b) => a.name.localeCompare(b.name)))
      setHistory(appRecords.filter((record) => record.type === 'stock').sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      await refreshProducts()
    } catch (error) {
      if (error?.name === 'DatabaseClosedError' || error?.inner?.name === 'DatabaseClosedError') return
      throw error
    }
  }, [refreshProducts, scope, setProducts, setHistory])
  useEffect(() => {
    let active = true
    const isActive = () => active
    void load({ isActive }).catch(() => {})
    const onSync = () => { void load({ isActive }).catch(() => {}) }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    return () => {
      active = false
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
    }
  }, [load])
  const notify = (text) => { setMessage(text); setTimeout(() => setMessage(''), 2800) }

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase()
    return products.filter((product) => (category === 'All Products' || product.category === category) && (!q || `${product.name} ${product.sku} ${product.barcode} ${product.supplier || ''}`.toLowerCase().includes(q)))
  }, [products, category, debouncedQuery])
  const totalProductPages = Math.max(1, Math.ceil(filtered.length / INVENTORY_PAGE_SIZE))
  const safeProductPage = Math.min(page, totalProductPages)
  const pagedProducts = useMemo(
    () => filtered.slice((safeProductPage - 1) * INVENTORY_PAGE_SIZE, safeProductPage * INVENTORY_PAGE_SIZE),
    [filtered, safeProductPage],
  )
  const totalHistoryPages = Math.max(1, Math.ceil(history.length / INVENTORY_PAGE_SIZE))
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages)
  const pagedHistory = useMemo(
    () => history.slice((safeHistoryPage - 1) * INVENTORY_PAGE_SIZE, safeHistoryPage * INVENTORY_PAGE_SIZE),
    [history, safeHistoryPage],
  )
  const inventoryValue = useMemo(() => products.reduce((sum, product) => sum + Math.round((product.costCentavos || 0) * product.stockBase), 0), [products])
  const lowStock = useMemo(() => products.filter((product) => {
    const stock = Number(product.stockBase || 0)
    const threshold = product.reorderLevel !== null && product.reorderLevel !== undefined ? Number(product.reorderLevel) : null
    return stock <= 0 || (threshold !== null && Number.isFinite(threshold) && threshold > 0 && stock <= threshold)
  }), [products])
  const expiring = useMemo(() => { const today = new Date(); const limit = new Date(); limit.setDate(limit.getDate() + 30); return products.filter((product) => { if (!product.expirationDate) return false; const date = new Date(`${product.expirationDate}T23:59:59`); return date >= today && date <= limit }) }, [products])
  const suppliers = useMemo(() => Object.entries(products.reduce((map, product) => { const name = product.supplier?.trim() || 'Unassigned'; map[name] = (map[name] || 0) + 1; return map }, {})).sort((a, b) => a[0].localeCompare(b[0])), [products])
  const categoryOptions = useMemo(() => [...categories, ...customCategories], [customCategories])
  useEffect(() => { setCustomCategories(loadCustomCategories(scope.scopeKey)) }, [scope.scopeKey])

  const openAdd = () => { setEditing(undefined); setFormOpen(true) }
  const openEdit = (product) => { setEditing(product); setFormOpen(true) }
  const saveProduct = async (form) => {
    requireOwner(scope)
    const barcode = form.barcode.trim() || generateBarcode()
    const now = new Date().toISOString()
    let serverVariantId = editing?.serverVariantId || (isEntityId(editing?.id) ? String(editing.id) : null)
    let catalogProductId = editing?.catalogProductId || (isEntityId(editing?.productId) ? editing.productId : null)
    if (!catalogProductId && serverVariantId) {
      const cached = await db.storeProducts.get([scope.storeId, serverVariantId])
      if (cached?.catalogProductId) catalogProductId = cached.catalogProductId
    }
    let serverBaseUnitId = editing?.units?.[0]?.serverUnitId || (isEntityId(editing?.units?.[0]?.id) ? String(editing.units[0].id) : null)
    let uploadedImagePath = editing?.imagePath || null

    const categoryName = form.category === 'Others' ? form.customCategory.trim() : form.category
    const operationId = createSecureUuid()
    let queuedOfflineOp = null
    const onlineHosted = isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine !== false

    if (onlineHosted) {
      const unitCode = resolveTargetUnitCode(form.baseUnit)
      const unitLabel = form.baseUnit || 'Piece'

      if (editing && isEntityId(catalogProductId || serverVariantId)) {
        const targetProductId = catalogProductId || serverVariantId
        if (form.image && form.image.startsWith('data:image/')) {
          try {
            const storagePath = await uploadProductImageToStorage({
              client: supabase,
              storeId: scope.storeId,
              productId: targetProductId,
              dataUrl: form.image,
            })
            if (storagePath) uploadedImagePath = storagePath
          } catch {
            /* ignore missing image bucket */
          }
        } else if (!form.image) {
          uploadedImagePath = null
        }
        await updateSupabaseProduct({
          user,
          productId: targetProductId,
          product: {
            operation_id: operationId,
            name: form.name.trim(),
            description: form.description.trim(),
            category: categoryName,
            image_path: uploadedImagePath,
            sku: editing.sku || barcode,
            barcode,
            unit_code: unitCode,
            unit_label: unitLabel,
            reorder_level: form.reorderLevel === '' ? 0 : Number(form.reorderLevel),
            purchase_cost: Number(form.cost || 0),
            selling_price: Number(form.price),
            supplier: form.supplier?.trim() || null,
            expiration_date: form.expirationDate || null,
          },
        })
      } else if (!editing) {
        const created = await createSupabaseProduct({
          user,
          product: {
            operation_id: operationId,
            name: form.name.trim(),
            description: form.description.trim(),
            category: categoryName,
            sku: barcode,
            barcode,
            unit_code: unitCode,
            unit_label: unitLabel,
            conversion_factor: 1,
            reorder_level: form.reorderLevel === '' ? 0 : Number(form.reorderLevel),
            purchase_cost: Number(form.cost || 0),
            selling_price: Number(form.price),
            initial_quantity: Math.round(Number(form.stock) * 1000) / 1000,
            supplier: form.supplier?.trim() || null,
            expiration_date: form.expirationDate || null,
          },
        })
        catalogProductId = created.product_id
        serverVariantId = String(created.product_id)
        serverBaseUnitId = String(created.product_id)
        if (form.image && form.image.startsWith('data:image/') && isEntityId(catalogProductId)) {
          try {
            const storagePath = await uploadProductImageToStorage({
              client: supabase,
              storeId: scope.storeId,
              productId: catalogProductId,
              dataUrl: form.image,
            })
            if (storagePath) {
              uploadedImagePath = storagePath
              await updateSupabaseProduct({
                user,
                productId: catalogProductId,
                product: { image_path: uploadedImagePath },
              }).catch(() => { })
            }
          } catch {
            /* ignore missing image bucket */
          }
        }
      } else {
        queuedOfflineOp = {
          action: editing ? 'update' : 'create',
          operationId,
          catalogProductId,
          serverVariantId,
          payload: {
            baseUnit: form.baseUnit,
            imageDataUrl: form.image && form.image.startsWith('data:image/') ? form.image : null,
            rpcPayload: {
              name: form.name.trim(),
              description: form.description.trim(),
              category_name: categoryName,
              image_path: form.image ? uploadedImagePath : null,
              sku: editing?.sku || barcode,
              barcode,
              reorder_level: form.reorderLevel === '' ? 0 : Number(form.reorderLevel),
              purchase_cost: Number(form.cost || 0),
              selling_price: Number(form.price),
              ...(!editing ? { initial_quantity: Math.round(Number(form.stock) * 1000) / 1000 } : {}),
            },
          },
        }
      }
    } else {
      queuedOfflineOp = {
        action: editing ? 'update' : 'create',
        operationId,
        catalogProductId,
        serverVariantId,
        payload: {
          baseUnit: form.baseUnit,
          imageDataUrl: form.image && form.image.startsWith('data:image/') ? form.image : null,
          rpcPayload: {
            name: form.name.trim(),
            description: form.description.trim(),
            category_name: categoryName,
            image_path: form.image ? uploadedImagePath : null,
            sku: editing?.sku || barcode,
            barcode,
            reorder_level: form.reorderLevel === '' ? 0 : Number(form.reorderLevel),
            purchase_cost: Number(form.cost || 0),
            selling_price: Number(form.price),
            ...(!editing ? { initial_quantity: Math.round(Number(form.stock) * 1000) / 1000 } : {}),
          },
        },
      }
    }

    const id = serverVariantId || editing?.id || `${slug(form.name)}-${scope.scopeKey}-${createSecureUuid()}`
    const nextCustomCategories = categoryName !== form.category ? saveCustomCategory(categoryName, scope.scopeKey) : customCategories
    await db.transaction('rw', db.products, db.storeProducts, db.appRecords, async () => {
      const current = editing ? (await db.storeProducts.get([scope.storeId, editing.id]) || await getScopedRecord('products', editing.id, scope)) : null
      if (editing && !current) throw new Error('This product no longer exists. Refresh inventory and try again.')
      const duplicate = (await db.products.where('barcode').equals(barcode).toArray())
        .find((record) => record.scopeKey === scope.scopeKey && record.storeId === scope.storeId && record.userId === scope.userId)
      if (duplicate && duplicate.id !== id && duplicate.id !== editing?.id) throw new Error('That barcode or SKU is already assigned to another product.')
      const fractional = ['kg', 'liter'].includes(form.baseUnit)
      const baseUnitId = serverBaseUnitId || editing?.units?.[0]?.id || 'base'
      const baseUnit = {
        id: baseUnitId,
        ...(serverBaseUnitId ? { serverUnitId: serverBaseUnitId } : {}),
        ...(serverVariantId ? { serverVariantId } : {}),
        label: form.baseUnit,
        factor: 1,
        priceCentavos: pesosToCentavos(form.price),
        allowFraction: fractional,
        ...(fractional ? { step: .25 } : {}),
      }
      const additional = form.unitName.trim() ? [{ id: editing?.units?.[1]?.id || slug(form.unitName), label: form.unitName.trim(), factor: Number(form.unitFactor), priceCentavos: pesosToCentavos(form.unitPrice), allowFraction: false }] : []
      const preservedUnits = editing?.units?.slice(2) || []
      const record = {
        ...current,
        ...scopedFields(scope),
        id,
        ...(serverVariantId ? { variantId: serverVariantId, serverVariantId } : {}),
        ...(catalogProductId ? { catalogProductId } : {}),
        sku: current?.sku || barcode,
        barcode,
        name: form.name.trim(),
        description: form.description.trim(),
        category: categoryName,
        costCentavos: pesosToCentavos(form.cost || 0),
        stockBase: current?.stockBase ?? Math.round(Number(form.stock) * 1000) / 1000,
        stockVersion: current?.stockVersion ?? 0,
        baseUnit: form.baseUnit,
        supplier: form.supplier.trim(),
        reorderLevel: form.reorderLevel === '' || Number(form.reorderLevel) <= 0 ? null : Number(form.reorderLevel),
        expirationDate: form.expirationDate || null,
        image: form.image || null,
        imagePath: uploadedImagePath,
        emoji: current?.emoji || '📦',
        units: [baseUnit, ...additional, ...preservedUnits],
        updatedAt: now,
      }
      if (editing) await db.products.put(record)
      else await db.products.add(record)
      await putStoreCatalogRecord(record, scope)
      await addScopedRecord('appRecords', {
        type: 'stock',
        action: editing ? 'Product details updated' : 'Product created',
        operationId,
        productId: id,
        productName: record.name,
        quantity: editing ? 0 : record.stockBase,
        unit: record.baseUnit,
        createdAt: now,
        status: 'recorded',
      }, scope)
    })
    if (queuedOfflineOp) {
      await enqueueInventoryOperation({
        user,
        localProductId: id,
        ...queuedOfflineOp,
      })
    }
    if (onlineHosted) {
      void syncService.sync(user).then(() => load()).catch(() => { })
    }
    setCustomCategories(nextCustomCategories)
    setFormOpen(false); setEditing(undefined); await load(); notify(editing ? 'Product changes saved.' : 'Product added to inventory.')
  }
  const stockIn = async (quantity, note) => {
    requireOwner(scope)
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Enter a quantity greater than zero.')
    const targetProductId = stockProduct?.catalogProductId || stockProduct?.productId || stockProduct?.serverVariantId || (isEntityId(stockProduct?.id) ? stockProduct.id : null)
    const operationId = createSecureUuid()
    const cleanReason = (note && note.trim().length >= 3) ? note.trim() : 'Stock in delivery'
    const nextVersion = (stockProduct?.stockVersion ?? 0)
    let confirmedServerStock = null
    let queueStockOp = false
    if (isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine && isEntityId(targetProductId)) {
      const adjusted = await adjustSupabaseStock({
        user,
        productId: targetProductId,
        quantityDelta: quantity,
      })
      if (adjusted?.quantity !== undefined && adjusted?.quantity !== null && Number.isFinite(Number(adjusted.quantity))) {
        confirmedServerStock = Math.round(Number(adjusted.quantity) * 1000) / 1000
      }
    } else {
      queueStockOp = true
    }
    await db.transaction('rw', db.products, db.storeProducts, db.appRecords, async () => {
      const current = await db.storeProducts.get([scope.storeId, stockProduct.id]) || await getScopedRecord('products', stockProduct.id, scope)
      if (!current) throw new Error('This product no longer exists. Refresh inventory and try again.')
      const now = new Date().toISOString()
      const nextStock = confirmedServerStock !== null
        ? confirmedServerStock
        : Math.round((current.stockBase + quantity) * 1000) / 1000
      await db.products.update(current.id, { stockBase: nextStock, stockVersion: nextVersion, updatedAt: now })
      await putStoreCatalogRecord({
        ...current,
        stockBase: nextStock,
        stockVersion: nextVersion,
        ...(confirmedServerStock !== null ? {
          authoritativeStockBase: confirmedServerStock,
          authoritativeUpdatedAt: now,
          pendingDeductionMilli: 0,
          stockConflict: false,
        } : {}),
        updatedAt: now,
      }, scope)
      await addScopedRecord('appRecords', { type: 'stock', action: 'Stock in', operationId, productId: current.id, productName: current.name, quantity, unit: current.baseUnit, note, createdAt: now, status: 'recorded' }, scope)
    })
    if (queueStockOp) {
      await enqueueInventoryOperation({
        user,
        action: 'stock_in',
        operationId,
        localProductId: stockProduct.id,
        catalogProductId: stockProduct.catalogProductId || targetProductId || null,
        serverVariantId: targetProductId ? String(targetProductId) : null,
        payload: { quantityDelta: quantity, reason: cleanReason },
      })
    }
    if (isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine) {
      void syncService.sync(user).then(() => load()).catch(() => { })
    }
    setStockProduct(null); await load(); notify('Stock added successfully.')
  }
  const remove = async (product) => {
    if (!product) return
    requireOwner(scope)
    setDeleting(true)
    try {
      const operationId = createSecureUuid()
      let queueDeleteOp = false
      const targetProductId = product?.catalogProductId || product?.productId || (isEntityId(product?.id) ? product.id : null)
      if (isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine && isEntityId(targetProductId)) {
        await archiveSupabaseProduct({ user, productId: targetProductId })
      } else {
        queueDeleteOp = true
      }
      await db.transaction('rw', db.products, db.storeProducts, db.appRecords, async () => {
        const current = await db.storeProducts.get([scope.storeId, product.id]) || await getScopedRecord('products', product.id, scope)
        if (!current) throw new Error('This product is not available in the active account and store.')
        await db.products.delete(current.id)
        await deleteStoreCatalogRecord(current.id, scope)
        await addScopedRecord('appRecords', { type: 'stock', action: 'Product deleted', operationId, productId: current.id, productName: current.name, quantity: 0, unit: current.baseUnit, createdAt: new Date().toISOString(), status: 'recorded' }, scope)
      })
      if (queueDeleteOp) {
        await enqueueInventoryOperation({
          user,
          action: 'delete',
          operationId,
          localProductId: product.id,
          catalogProductId: product?.catalogProductId || null,
          serverVariantId: product?.serverVariantId || null,
        })
      }
      if (isHostedSyncEnabled() && typeof navigator !== 'undefined' && navigator.onLine) {
        void syncService.sync(user).then(() => load()).catch(() => { })
      }
      setDeleteTarget(null)
      await load(); notify('Product deleted.')
    } finally {
      setDeleting(false)
    }
  }
  const outOfStockCount = useMemo(() => products.filter((p) => Number(p.stockBase || 0) <= 0).length, [products])
  const lowOnlyCount = Math.max(0, lowStock.length - outOfStockCount)
  return <main className="mx-auto max-w-[1500px] p-4 lg:p-6">
    <PageHeader
      eyebrow="Shelves & Stock"
      title="Inventory"
      description="Keep your shelves stocked, prices accurate, and alerts up to date."
      action={
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!products.length}
            onClick={() => setStockProduct(lowStock[0] || products[0] || null)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-400 bg-amber-400 px-4 py-2.5 text-sm font-extrabold text-slate-950 shadow-sm hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <PackagePlus size={18} />
            Stock-In
          </button>
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 py-2.5 text-sm font-extrabold text-white shadow-sm hover:bg-sari-800"
          >
            <Plus size={18} />
            Add product
          </button>
        </div>
      }
    />
    {message && <p className="mb-4 rounded-xl bg-emerald-600 p-3 text-center text-sm font-bold text-white shadow-lg">{message}</p>}
    <section className="grid overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Total Products" value={products.length} />
      <Metric label="Total Value" value={formatPeso(inventoryValue)} />
      <Metric label="Low Stock" value={lowOnlyCount} warning />
      <Metric label="Out of Stock" value={outOfStockCount} danger />
    </section>
    <div className="scrollbar-hide mt-5 flex gap-2 overflow-x-auto pb-1">
      <Tab active={tab === 'products'} onClick={() => setTab('products')}>Products</Tab>
      <Tab active={tab === 'history'} onClick={() => setTab('history')}>Stock history</Tab>
      <Tab active={tab === 'suppliers'} onClick={() => setTab('suppliers')}>Suppliers</Tab>
    </div>
    {expiring.length > 0 && <div className="mt-4 flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-bold text-amber-950"><CalendarDays size={19} className="shrink-0 text-amber-700" />{expiring.length} product{expiring.length === 1 ? '' : 's'} expiring within 30 days</div>}

    {tab === 'products' && <section className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-200 p-4 md:flex-row md:items-center md:justify-between">
        <label className="flex min-h-11 min-w-0 max-w-lg flex-1 items-center gap-3 rounded-xl border border-slate-200 px-4 focus-within:border-sari-600 focus-within:ring-2 focus-within:ring-sari-100">
          <Search size={18} className="text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} className="w-full py-2.5 text-base outline-none sm:text-sm" placeholder="Search product name, barcode, or supplier…" />
        </label>
        <div className="flex gap-2">
          <select value={category} onChange={(e) => setCategory(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-base font-semibold outline-none focus:border-sari-600 md:flex-none sm:text-sm">
            {categoryOptions.map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
      </div>
      <div className="divide-y divide-slate-100 md:hidden">{pagedProducts.map((product) => { const threshold = getLowStockThreshold(product); const isOut = Number(product.stockBase || 0) <= 0; const isLow = isOut || (threshold !== null && Number(product.stockBase || 0) <= threshold); const imgSrc = product.image || product.imageUrl || product.image_url; return <article key={product.id} className="p-4"><div className="flex items-start gap-3"><span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 text-2xl">{imgSrc ? <img src={imgSrc} alt="" className="h-full w-full object-contain p-1" /> : (product.emoji || '📦')}</span><div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="truncate font-bold text-slate-900">{product.name}</h3><p className="truncate text-xs text-slate-500">{product.description || product.category}</p></div><span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${isOut ? 'bg-rose-50 text-rose-700' : isLow ? 'bg-amber-100 text-amber-900' : 'bg-emerald-50 text-emerald-700'}`}>{isOut ? 'Out of stock' : isLow ? 'Low stock' : 'In stock'}</span></div><div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums"><p className="text-slate-500">Stock <strong className={isOut ? 'text-rose-700' : isLow ? 'text-amber-800' : 'text-slate-900'}>{product.stockBase} {product.baseUnit}</strong></p><p className="text-slate-500">Price <strong className="text-slate-950">{formatPeso(product.units[0].priceCentavos)}</strong></p><p className="truncate text-slate-500">Barcode <strong className="text-slate-700">{product.barcode || product.sku}</strong></p><p className="truncate text-slate-500">Supplier <strong className="text-slate-700">{product.supplier || '—'}</strong></p></div></div></div><div className="mt-4 grid grid-cols-2 gap-2"><button onClick={() => setStockProduct(product)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-amber-400 px-3 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-500"><PackagePlus size={16} />Stock-In</button><button onClick={() => openEdit(product)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Pencil size={16} />Edit details</button></div><button onClick={() => setDeleteTarget(product)} className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50"><Trash2 size={15} />Delete product</button></article> })}{!filtered.length && <div className="py-16 text-center text-sm text-slate-500">No products match the current filters.</div>}</div>
      <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[1120px] text-left"><thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500"><tr><th className="px-5 py-4">Product</th><th className="px-4 py-4">SKU / Barcode</th><th className="px-4 py-4">Category</th><th className="px-4 py-4">Supplier</th><th className="px-4 py-4">Original cost</th><th className="px-4 py-4">Selling price</th><th className="px-4 py-4">Stock</th><th className="px-4 py-4">Expiration</th><th className="px-4 py-4">Status</th><th className="px-4 py-4">Actions</th></tr></thead><tbody className="divide-y divide-slate-100">{pagedProducts.map((product) => { const threshold = getLowStockThreshold(product); const isOut = Number(product.stockBase || 0) <= 0; const isLow = isOut || (threshold !== null && Number(product.stockBase || 0) <= threshold); const imgSrc = product.image || product.imageUrl || product.image_url; return <tr key={product.id} className="text-sm hover:bg-slate-50/70"><td className="px-5 py-3.5"><div className="flex items-center gap-3"><span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 text-2xl">{imgSrc ? <img src={imgSrc} alt="" className="h-full w-full object-contain p-1" /> : (product.emoji || '📦')}</span><span><span className="block max-w-52 truncate font-bold text-slate-900">{product.name}</span><span className="mt-0.5 inline-block rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{product.units[0].label}</span></span></div></td><td className="px-4 py-3.5 tabular-nums text-slate-500">{product.barcode || product.sku}</td><td className="px-4 py-3.5 text-slate-600">{product.category}</td><td className="px-4 py-3.5 text-slate-600">{product.supplier || '—'}</td><td className="px-4 py-3.5 tabular-nums text-slate-600">{formatPeso(product.costCentavos || 0)}</td><td className="px-4 py-3.5 font-black tabular-nums text-slate-950">{formatPeso(product.units[0].priceCentavos)}</td><td className="px-4 py-3.5 tabular-nums"><span className={isOut ? 'font-bold text-rose-600' : isLow ? 'font-bold text-amber-700' : 'text-slate-700'}>{product.stockBase} {product.baseUnit}</span><span className="block text-[10px] text-slate-400">{threshold !== null ? `Reorder at ${threshold}` : 'No reorder alert'}</span></td><td className="px-4 py-3.5 text-slate-500">{product.expirationDate ? new Date(`${product.expirationDate}T00:00:00`).toLocaleDateString('en-PH') : '—'}</td><td className="px-4 py-3.5"><span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${isOut ? 'bg-rose-50 text-rose-700' : isLow ? 'bg-amber-100 text-amber-900' : 'bg-emerald-50 text-emerald-700'}`}>{isOut ? 'Out of stock' : isLow ? 'Low stock' : 'In stock'}</span></td><td className="px-4 py-3.5"><div className="flex items-center gap-1"><button onClick={() => setStockProduct(product)} title="Stock in" aria-label={`Add stock to ${product.name}`} className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-amber-900 hover:bg-amber-100"><PackagePlus size={16} /></button><button onClick={() => openEdit(product)} title="Edit product" aria-label={`Edit ${product.name}`} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><Pencil size={16} /></button><button onClick={() => setDeleteTarget(product)} title="Delete product" aria-label={`Delete ${product.name}`} className="rounded-lg p-2 text-rose-600 hover:bg-rose-50"><Trash2 size={16} /></button></div></td></tr> })}</tbody></table>{!filtered.length && <div className="py-16 text-center text-sm text-slate-500">No products match the current filters.</div>}</div>
      {totalProductPages > 1 && <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs"><span className="tabular-nums text-slate-500">Page {safeProductPage} of {totalProductPages} · {filtered.length} products</span><div className="flex gap-2"><button type="button" disabled={safeProductPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button><button type="button" disabled={safeProductPage >= totalProductPages} onClick={() => setPage((p) => Math.min(totalProductPages, p + 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button></div></div>}
    </section>}

    {tab === 'history' && <section className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="border-b p-5"><h2 className="font-black">Stock activity</h2><p className="text-xs text-slate-500">Product changes and stock-in records saved on this device.</p></div><div className="divide-y divide-slate-100">{pagedHistory.length ? pagedHistory.map((item) => <div key={item.id} className="flex items-center gap-4 p-4"><span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-100 text-amber-900"><PackagePlus size={18} /></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{item.productName}</p><p className="text-xs text-slate-500">{item.action}{item.note ? ` · ${item.note}` : ''}</p></div><div className="text-right"><p className="text-sm font-bold tabular-nums">{item.quantity} {item.unit}</p><p className="text-[10px] text-slate-400">{new Date(item.createdAt).toLocaleString('en-PH')}</p></div></div>) : <p className="py-16 text-center text-sm text-slate-500">No stock activity recorded yet.</p>}</div>{totalHistoryPages > 1 && <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs"><span className="tabular-nums text-slate-500">Page {safeHistoryPage} of {totalHistoryPages} · {history.length} entries</span><div className="flex gap-2"><button type="button" disabled={safeHistoryPage <= 1} onClick={() => setHistoryPage((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button><button type="button" disabled={safeHistoryPage >= totalHistoryPages} onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button></div></div>}</section>}
    {tab === 'suppliers' && <section className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{suppliers.map(([name, count]) => <article key={name} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="font-black text-slate-900">{name}</p><p className="mt-1 text-sm tabular-nums text-slate-500">{count} product{count === 1 ? '' : 's'} supplied</p></article>)}</section>}
    {formOpen && <ProductFormModal product={editing} categoryOptions={categoryOptions} onClose={() => { setFormOpen(false); setEditing(undefined) }} onSave={saveProduct} />}
    {stockProduct && <StockInModal product={stockProduct} onClose={() => setStockProduct(null)} onSave={stockIn} />}
    <ConfirmDialog
      open={Boolean(deleteTarget)}
      title={`Delete ${deleteTarget?.name || 'product'}?`}
      description="This action permanently removes the product from inventory and cannot be undone."
      confirmLabel="Delete product"
      busy={deleting}
      onCancel={() => setDeleteTarget(null)}
      onConfirm={() => void remove(deleteTarget)}
    />
  </main>
}

function Metric({ label, value, warning, danger }) {
  return (
    <div className="border-b border-slate-200 p-5 last:border-b-0 sm:border-r sm:[&:nth-child(2)]:border-r-0 xl:border-b-0 xl:[&:nth-child(2)]:border-r xl:last:border-r-0">
      <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">{label}</p>
      <p className={`mt-3 text-2xl font-black tabular-nums ${danger ? 'text-rose-600' : warning ? 'text-amber-700' : 'text-slate-950'}`}>{value}</p>
    </div>
  )
}
function Tab({ active, onClick, children }) {
  return <button onClick={onClick} className={`shrink-0 rounded-xl border px-4 py-2.5 text-xs font-bold transition sm:text-sm ${active ? 'border-sari-700 bg-sari-700 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{children}</button>
}
