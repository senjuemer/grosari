import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { getStoreCatalog, initializeDatabase, loadCart, saveCart } from '../database/localDb'
import { getLocalScope } from '../database/localScope'
import { useAuth } from './AuthContext'
import { calculateDiscount } from '../utils/currency'
import { findUnit, lineSubtotal } from '../utils/units'
import { useAccountState } from '../hooks/useAccountState'
import { defaultSellingUnit } from '../services/catalogIdentity'
import {
  getMaxUnitQuantityForCart,
  validateCartAddition,
  validateCartAgainstCatalog,
  validateCartQuantityUpdate,
} from '../services/stockValidation'
import { evaluateCatalogNotifications, notifySaleCompleted } from '../services/notifications'

const POSContext = createContext(null)

function resolveDefaultQuantity(product, unit, cart, excludeKey = null) {
  if (!product || !unit) return 1
  const remaining = getMaxUnitQuantityForCart(product, unit, cart, excludeKey)
  if (unit.allowFraction && remaining > 0 && remaining < 1) return remaining
  return 1
}

export function POSProvider({ children }) {
  const { user, loading: authLoading } = useAuth()
  const userId = user?.id ?? null
  const storeId = user?.storeId ?? null
  const storeRole = user?.storeRole ?? null
  const scope = useMemo(() => {
    return userId && storeId && storeRole ? getLocalScope({ id: userId, storeId, storeRole }) : null
  }, [userId, storeId, storeRole])
  const scopeKey = scope?.scopeKey ?? null
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const userRef = useRef(user)
  userRef.current = user
  const [products, setProducts] = useAccountState([], user)
  const [cart, setCart] = useAccountState({ items: [], discount: { type: 'fixed', value: 0 } }, user)
  const [loadedScopeKey, setLoadedScopeKey] = useAccountState(null, user)
  const [loading, setLoading] = useAccountState(true, user)
  const [notice, setNotice] = useAccountState(null, user)
  const cartRef = useRef(cart)
  cartRef.current = cart
  const productsRef = useRef(products)
  productsRef.current = products

  const updateCart = useCallback((nextCart) => {
    cartRef.current = nextCart
    setCart(nextCart)
  }, [setCart])

  const revalidateCartWithProducts = useCallback((nextProducts, currentCart) => {
    if (!currentCart?.items?.length) return
    const check = validateCartAgainstCatalog(currentCart, nextProducts)
    if (!check.valid && check.issues.length > 0) {
      setNotice({ type: 'error', text: check.issues[0].message })
    }
  }, [setNotice])

  const notificationTimerRef = useRef(null)

  const scheduleCatalogNotifications = useCallback((rows) => {
    if (!user || !Array.isArray(rows) || rows.length === 0) return
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current)
    notificationTimerRef.current = setTimeout(() => {
      notificationTimerRef.current = null
      void evaluateCatalogNotifications({ user, products: rows }).catch(() => { })
    }, 0)
  }, [user])

  useEffect(() => () => {
    if (notificationTimerRef.current) {
      clearTimeout(notificationTimerRef.current)
      notificationTimerRef.current = null
    }
  }, [])

  const refreshProducts = useCallback(async () => {
    if (!user || !scope) throw new Error('A verified active account and store are required for local data.')
    const rows = await getStoreCatalog(scope)
    productsRef.current = rows
    setProducts(rows)
    revalidateCartWithProducts(rows, cartRef.current)
    scheduleCatalogNotifications(rows)
    return rows
  }, [scope, user, setProducts, revalidateCartWithProducts, scheduleCatalogNotifications])

  useEffect(() => {
    let active = true
    const currentScope = scopeRef.current
    const currentUser = userRef.current
    if (!currentScope) {
      setProducts([])
      setCart({ items: [], discount: { type: 'fixed', value: 0 } })
      setLoadedScopeKey(null)
      setLoading(authLoading)
      return () => { active = false }
    }
    const switchingScope = loadedScopeKey !== currentScope.scopeKey
    if (switchingScope) {
      setProducts([])
      setCart({ items: [], discount: { type: 'fixed', value: 0 } })
      setLoadedScopeKey(null)
      setLoading(true)
    }
      ; (async () => {
        try {
          await initializeDatabase()
          const [scopedProducts, scopedCart] = await Promise.all([
            getStoreCatalog(currentScope),
            switchingScope ? loadCart(currentScope) : Promise.resolve(cartRef.current),
          ])
          if (active) {
            productsRef.current = scopedProducts
            setProducts(scopedProducts)
            if (switchingScope) setCart(scopedCart)
            setLoadedScopeKey(currentScope.scopeKey)
            scheduleCatalogNotifications(scopedProducts)
          }
        }
        catch (error) { if (active) setNotice({ type: 'error', text: error.message }) }
        finally { if (active && currentUser !== undefined) setLoading(false) }
      })()
    return () => { active = false }
    // Intentionally keyed on primitive scope identifiers so avatar/profile updates never wipe catalog state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, scopeKey])

  useEffect(() => {
    const onSync = () => {
      const activeScope = scopeRef.current
      if (userRef.current && activeScope) {
        getStoreCatalog(activeScope).then((rows) => {
          productsRef.current = rows
          setProducts(rows)
          revalidateCartWithProducts(rows, cartRef.current)
          scheduleCatalogNotifications(rows)
        }).catch(() => { })
      }
    }
    const onSale = (event) => {
      if (userRef.current && event?.detail) {
        void notifySaleCompleted({ user: userRef.current, transaction: event.detail }).catch(() => { })
      }
    }
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    window.addEventListener('grosari:sale-completed', onSale)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
      window.removeEventListener('grosari:sale-completed', onSale)
    }
  }, [scopeKey, setProducts, revalidateCartWithProducts, scheduleCatalogNotifications])

  useEffect(() => {
    if (scope && loadedScopeKey === scope.scopeKey && !loading) {
      saveCart(cart, scope).catch(() => setNotice({ type: 'error', text: 'Could not save the active cart.' }))
    }
  }, [cart, loadedScopeKey, loading, scope, setNotice])

  const addItem = useCallback((product, unitId = defaultSellingUnit(product)?.id, requestedAddQuantity = null) => {
    const liveProduct = productsRef.current.find((item) => item.id === product?.id) || product
    const unit = liveProduct ? findUnit(liveProduct, unitId) : null
    const stepQuantity = requestedAddQuantity ?? resolveDefaultQuantity(liveProduct, unit, cartRef.current)
    const validation = validateCartAddition({
      product: liveProduct,
      unit,
      addQuantity: stepQuantity,
      cart: cartRef.current,
    })

    if (!validation.ok) {
      setNotice({ type: 'error', text: validation.message })
      return validation
    }

    const current = cartRef.current
    const key = `${liveProduct.id}:${unit.id}`
    const existing = current.items.find((item) => item.key === key)
    const nextQuantity = Math.round(((existing?.quantity || 0) + validation.normalizedAdd) * 1000) / 1000
    const resolvedUnitPriceCentavos = Math.max(
      0,
      Math.round(Number(unit.priceCentavos ?? unit.price ?? (unit.selling_price != null ? Number(unit.selling_price) * 100 : 0))) || 0,
    )
    const line = {
      key,
      productId: liveProduct.id,
      name: liveProduct.name,
      emoji: liveProduct.emoji,
      image: liveProduct.image,
      unitId: unit.id,
      unitLabel: unit.label,
      unitPriceCentavos: resolvedUnitPriceCentavos,
      conversionFactor: unit.factor,
      allowFraction: unit.allowFraction,
      quantityStep: 1,
      quantity: nextQuantity,
    }
    const nextCart = {
      ...current,
      items: existing
        ? current.items.map((item) => (item.key === key ? line : item))
        : [...current.items, line],
    }
    updateCart(nextCart)
    setNotice({ type: 'success', text: `${liveProduct.name} added to cart.` })
    return { ...validation, ok: true, quantity: nextQuantity }
  }, [setNotice, updateCart])

  const setQuantity = useCallback((key, value) => {
    const current = cartRef.current
    const line = current.items.find((item) => item.key === key)
    if (!line) return { ok: false, code: 'LINE_NOT_FOUND', message: 'Cart item not found.' }
    if (Number(value) <= 0) {
      updateCart({ ...current, items: current.items.filter((item) => item.key !== key) })
      return { ok: true, quantity: 0 }
    }
    const product = productsRef.current.find((item) => item.id === line.productId)
    const unit = (product && findUnit(product, line.unitId)) || {
      id: line.unitId,
      label: line.unitLabel,
      factor: line.conversionFactor,
      allowFraction: line.allowFraction,
    }
    const validation = validateCartQuantityUpdate({
      product: product || { id: line.productId, name: line.name, baseUnit: line.unitLabel, stockBase: 0 },
      unit,
      nextQuantity: value,
      cart: current,
      lineKey: key,
    })
    if (!validation.ok) {
      setNotice({ type: 'error', text: validation.message })
      return validation
    }
    updateCart({
      ...current,
      items: current.items.map((item) => (item.key === key ? { ...item, quantity: validation.normalizedQuantity } : item)),
    })
    return { ...validation, ok: true }
  }, [setNotice, updateCart])

  const changeUnit = useCallback((key, unitId) => {
    const current = cartRef.current
    const line = current.items.find((item) => item.key === key)
    const product = productsRef.current.find((item) => item.id === line?.productId)
    if (!line || !product) return { ok: false, code: 'PRODUCT_NOT_FOUND', message: 'Product not found.' }
    const unit = findUnit(product, unitId)
    if (!unit) {
      const message = 'Selling unit requires review.'
      setNotice({ type: 'error', text: message })
      return { ok: false, code: 'INVALID_UNIT', message }
    }
    const newKey = `${product.id}:${unit.id}`
    if (current.items.some((item) => item.key === newKey && item.key !== key)) {
      const message = 'That selling unit is already in the cart.'
      setNotice({ type: 'error', text: message })
      return { ok: false, code: 'DUPLICATE_UNIT', message }
    }
    const quantity = resolveDefaultQuantity(product, unit, current, key)
    const validation = validateCartQuantityUpdate({
      product,
      unit,
      nextQuantity: quantity,
      cart: current,
      lineKey: key,
    })
    if (!validation.ok) {
      setNotice({ type: 'error', text: validation.message })
      return validation
    }
    const resolvedUnitPriceCentavos = Math.max(
      0,
      Math.round(Number(unit.priceCentavos ?? unit.price ?? (unit.selling_price != null ? Number(unit.selling_price) * 100 : 0))) || 0,
    )
    updateCart({
      ...current,
      items: current.items.map((item) =>
        item.key === key
          ? {
            ...item,
            key: newKey,
            unitId,
            unitLabel: unit.label,
            unitPriceCentavos: resolvedUnitPriceCentavos,
            conversionFactor: unit.factor,
            allowFraction: unit.allowFraction,
            quantityStep: 1,
            quantity: validation.normalizedQuantity,
          }
          : item,
      ),
    })
    return { ...validation, ok: true }
  }, [setNotice, updateCart])

  const removeItem = useCallback((key) => {
    const current = cartRef.current
    updateCart({ ...current, items: current.items.filter((item) => item.key !== key) })
  }, [updateCart])

  const clearCart = useCallback(() => {
    const empty = { items: [], discount: { type: 'fixed', value: 0 } }
    updateCart(empty)
    if (scope) {
      void saveCart(empty, scope).catch(() => {})
    }
  }, [scope, updateCart])

  const replaceCart = useCallback((nextCart) => {
    const safeCart = nextCart?.items ? nextCart : { items: [], discount: { type: 'fixed', value: 0 } }
    updateCart(safeCart)
    revalidateCartWithProducts(productsRef.current, safeCart)
  }, [updateCart, revalidateCartWithProducts])

  const setDiscount = useCallback((discount) => {
    const current = cartRef.current
    updateCart({ ...current, discount })
  }, [updateCart])

  const cartValidation = useMemo(() => validateCartAgainstCatalog(cart, products), [cart, products])
  const subtotal = useMemo(() => cart.items.reduce((sum, line) => sum + lineSubtotal(line), 0), [cart.items])
  const discount = useMemo(() => calculateDiscount(subtotal, cart.discount), [subtotal, cart.discount])
  const itemCount = useMemo(() => cart.items.reduce((sum, line) => sum + line.quantity, 0), [cart.items])

  return (
    <POSContext.Provider
      value={{
        products,
        cart,
        loading,
        notice,
        setNotice,
        addItem,
        setQuantity,
        changeUnit,
        removeItem,
        clearCart,
        replaceCart,
        setDiscount,
        refreshProducts,
        cartValidation,
        subtotal,
        discount,
        total: Math.max(0, subtotal - discount),
        itemCount,
      }}
    >
      {children}
    </POSContext.Provider>
  )
}

export const usePOS = () => useContext(POSContext)
