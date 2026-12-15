import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  FileText,
  History,
  Minus,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Trash2,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import PageHeader from '../common/PageHeader'
import ProductCard from '../pos/ProductCard'
import UtangReceiptModal from './UtangReceiptModal'
import { usePOS } from '../../context/POSContext'
import { useAuth } from '../../context/AuthContext'
import { createSecureUuid } from '../../database/localScope'
import { formatPeso, pesosToCentavos } from '../../utils/currency'
import { getPhMobileMaxLength, sanitizePhMobileInput, validatePhMobileInput } from '../../utils/phMobile'
import { findUnit, lineSubtotal } from '../../utils/units'
import { defaultSellingUnit } from '../../services/catalogIdentity'
import { loadMergedUtangRecords, saveStoreCustomer } from '../../services/cloudLedgers'
import { useStoreProfile } from '../../services/storeProfile'
import { createUtang, recordUtangPayment } from '../../services/utang'
import { isHostedSyncEnabled } from '../../services/sync'
import {
  formatStockQuantity,
  getCartProductBaseMilli,
  validateCartAddition,
  validateCartQuantityUpdate,
} from '../../services/stockValidation'

function buildGroups({ records, customers }) {
  const map = new Map()
  const ensureGroup = (customerId, fallbackName, extra = {}) => {
    const key = customerId || `name:${String(fallbackName || 'Customer').trim().toLowerCase()}`
    if (!map.has(key)) {
      map.set(key, {
        key,
        customerId: customerId || null,
        name: fallbackName || 'Customer',
        contact: extra.contact || '',
        address: extra.address || '',
        creditLimitCentavos: extra.creditLimitCentavos ?? null,
        debts: [],
        payments: [],
        issuedCentavos: 0,
        paidCentavos: 0,
        totalPurchaseCentavos: 0,
        initialPaidAtCheckoutCentavos: 0,
        outstandingCentavos: 0,
        lastActivityAt: '',
      })
    }
    return map.get(key)
  }

  for (const customer of customers || []) {
    const id = customer.serverId || customer.id
    ensureGroup(id, customer.name, {
      contact: customer.contact || '',
      address: customer.address || '',
      creditLimitCentavos: customer.creditLimitCentavos ?? null,
    })
  }

  for (const record of records || []) {
    const group = ensureGroup(record.customerId, record.name)
    if (record.createdAt && (!group.lastActivityAt || record.createdAt > group.lastActivityAt)) {
      group.lastActivityAt = record.createdAt
    }
    if (record.kind === 'payment') {
      group.payments.push(record)
      group.paidCentavos += record.amountCentavos || 0
    } else {
      group.debts.push(record)
      const creditPrincipal = record.amountCentavos || 0
      group.issuedCentavos += creditPrincipal
      group.totalPurchaseCentavos += record.saleTotalCentavos ?? (creditPrincipal + (record.initialPaymentCentavos || 0))
      group.initialPaidAtCheckoutCentavos += record.initialPaymentCentavos || 0
    }
  }

  return [...map.values()]
    .map((group) => {
      const legacyPaid = group.debts.reduce((sum, d) => sum + (d.paidCentavos || 0), 0)
      const totalSettled = Math.max(group.paidCentavos, legacyPaid)
      const outstandingCentavos = Math.max(0, group.issuedCentavos - totalSettled)
      const sortedDebts = [...group.debts].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      const sortedPayments = [...group.payments].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))

      // Chronological timeline with running balance
      const timelineRaw = [
        ...sortedDebts.map((d) => ({
          id: `debt-${d.id}`,
          sourceId: d.id,
          entryKind: 'debt',
          createdAt: d.createdAt,
          creditAmountCentavos: d.amountCentavos || 0,
          saleTotalCentavos: d.saleTotalCentavos ?? ((d.amountCentavos || 0) + (d.initialPaymentCentavos || 0)),
          initialPaymentCentavos: d.initialPaymentCentavos || 0,
          initialPaymentMethod: d.initialPaymentMethod || null,
          initialPaymentReference: d.initialPaymentReference || '',
          changeCentavos: d.changeCentavos || 0,
          items: d.items || [],
          receiptNumber: d.receiptNumber || '',
          actorId: d.actorId || null,
          cashier: d.cashier || null,
          store: d.store || null,
          dueOn: d.dueOn || null,
        })),
        ...sortedPayments.map((p) => ({
          id: `pay-${p.id}`,
          sourceId: p.id,
          entryKind: 'payment',
          createdAt: p.createdAt,
          amountCentavos: p.amountCentavos || 0,
          method: p.method || 'cash',
          reference: p.reference || '',
          receiptNumber: `UP-${String(p.id || '').slice(-6).toUpperCase()}`,
          actorId: p.actorId || null,
        })),
      ].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))

      let running = 0
      const timeline = timelineRaw.map((entry) => {
        const previousBalanceCentavos = running
        if (entry.entryKind === 'debt') {
          running += entry.creditAmountCentavos
        } else {
          running = Math.max(0, running - entry.amountCentavos)
        }
        return {
          ...entry,
          previousBalanceCentavos,
          runningBalanceCentavos: running,
        }
      })

      const itemNames = sortedDebts.flatMap((d) => d.items || []).map((i) => i.name || '').join(' ')
      const searchText = `${group.name || ''} ${group.contact || ''} ${group.address || ''} ${itemNames}`.toLowerCase()
      return {
        ...group,
        debts: sortedDebts,
        payments: sortedPayments,
        timeline,
        paidCentavos: totalSettled,
        outstandingCentavos,
        searchText,
      }
    })
    .sort((a, b) => b.outstandingCentavos - a.outstandingCentavos || a.name.localeCompare(b.name))
}

export default function UtangLedger() {
  const { products, refreshProducts } = usePOS()
  const { user } = useAuth()
  const storeProfile = useStoreProfile(user)
  const timezone = storeProfile?.timezone || 'Asia/Manila'
  const transportEnabled = isHostedSyncEnabled()

  const [records, setRecords] = useState([])
  const [customers, setCustomers] = useState([])
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [balanceFilter, setBalanceFilter] = useState('all') // all | unpaid | settled
  const [page, setPage] = useState(1)
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  const canRecordUtang = isOnline && transportEnabled

  // Add Utang Modal
  const [cartOpen, setCartOpen] = useState(false)
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [creatingCustomer, setCreatingCustomer] = useState(false)
  const [newCustomer, setNewCustomer] = useState({ name: '', contact: '', address: '', creditLimit: '' })
  const [savingCustomer, setSavingCustomer] = useState(false)
  const [cart, setCart] = useState([])
  const [productQuery, setProductQuery] = useState('')
  const [debouncedProductQuery, setDebouncedProductQuery] = useState('')

  useEffect(() => {
    if (!query) {
      setDebouncedQuery('')
      return undefined
    }
    const timer = setTimeout(() => setDebouncedQuery(query), 180)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!productQuery) {
      setDebouncedProductQuery('')
      return undefined
    }
    const timer = setTimeout(() => setDebouncedProductQuery(productQuery), 160)
    return () => clearTimeout(timer)
  }, [productQuery])

  useEffect(() => {
    setPage(1)
  }, [debouncedQuery, balanceFilter])
  const [initialPayment, setInitialPayment] = useState('')
  const [initialPaymentMethod, setInitialPaymentMethod] = useState('cash')
  const [initialTendered, setInitialTendered] = useState('')
  const [initialGcashRef, setInitialGcashRef] = useState('')
  const [initialGcashConfirmed, setInitialGcashConfirmed] = useState(false)
  const [dueOn, setDueOn] = useState('')
  const [saleOperationId, setSaleOperationId] = useState(() => createSecureUuid())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const saleSubmitLock = useRef(false)

  // Payment Modal
  const [payingCustomer, setPayingCustomer] = useState(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [paymentGcashRef, setPaymentGcashRef] = useState('')
  const [paymentGcashConfirmed, setPaymentGcashConfirmed] = useState(false)
  const [paymentOperationId, setPaymentOperationId] = useState(() => createSecureUuid())
  const [paymentError, setPaymentError] = useState('')
  const [savingPayment, setSavingPayment] = useState(false)
  const paySubmitLock = useRef(false)

  // Customer Ledger Drawer / Detail Modal & Thermal Receipt
  const [detailCustomerKey, setDetailCustomerKey] = useState(null)
  const [receiptDoc, setReceiptDoc] = useState(null)

  const load = useCallback(async () => {
    const { records: mergedRecords, customers: mergedCustomers } = await loadMergedUtangRecords({ user })
    setRecords(mergedRecords)
    setCustomers(mergedCustomers)
  }, [user])

  useEffect(() => {
    void load()
    const onSync = () => { void load() }
    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener('grosari:sync-completed', onSync)
    window.addEventListener('grosari:remote-sync', onSync)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('grosari:sync-completed', onSync)
      window.removeEventListener('grosari:remote-sync', onSync)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [load])

  const allGroups = useMemo(() => buildGroups({ records, customers }), [records, customers])
  const detailCustomer = useMemo(
    () => (detailCustomerKey ? allGroups.find((g) => g.key === detailCustomerKey) || null : null),
    [allGroups, detailCustomerKey],
  )

  const visibleGroups = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase()
    return allGroups.filter((group) => {
      if (balanceFilter === 'unpaid' && group.outstandingCentavos <= 0) return false
      if (balanceFilter === 'settled' && (group.outstandingCentavos > 0 || (group.debts.length === 0 && group.payments.length === 0))) return false
      if (!q) return true
      return group.searchText.includes(q)
    })
  }, [allGroups, balanceFilter, debouncedQuery])

  const totalGroupPages = Math.max(1, Math.ceil(visibleGroups.length / 25))
  const safeGroupPage = Math.min(page, totalGroupPages)
  const pagedGroups = useMemo(
    () => visibleGroups.slice((safeGroupPage - 1) * 25, safeGroupPage * 25),
    [visibleGroups, safeGroupPage],
  )

  const filteredProducts = useMemo(() => {
    const q = debouncedProductQuery.trim().toLowerCase()
    const matched = !q
      ? products
      : products.filter((p) => `${p.name} ${p.sku || ''} ${p.barcode || ''} ${p.category || ''}`.toLowerCase().includes(q))
    return matched.length > 30 ? matched.slice(0, 30) : matched
  }, [products, debouncedProductQuery])

  const cartTotalCentavos = useMemo(
    () => cart.reduce((sum, item) => sum + lineSubtotal(item), 0),
    [cart],
  )

  const parsedInitialCentavos = useMemo(() => {
    if (!String(initialPayment || '').trim()) return 0
    try {
      return pesosToCentavos(initialPayment)
    } catch {
      return NaN
    }
  }, [initialPayment])

  const remainingToUtangCentavos = Number.isSafeInteger(parsedInitialCentavos)
    ? Math.max(0, cartTotalCentavos - parsedInitialCentavos)
    : cartTotalCentavos

  const totalOutstanding = useMemo(
    () => allGroups.reduce((sum, g) => sum + g.outstandingCentavos, 0),
    [allGroups],
  )
  const totalCreditIssued = useMemo(
    () => allGroups.reduce((sum, g) => sum + g.issuedCentavos, 0),
    [allGroups],
  )
  const totalRepaid = useMemo(
    () => allGroups.reduce((sum, g) => sum + g.paidCentavos, 0),
    [allGroups],
  )
  const customersWithDebtCount = useMemo(
    () => allGroups.filter((g) => g.outstandingCentavos > 0).length,
    [allGroups],
  )

  const openCreditSaleModal = (preselectCustomerId = '') => {
    setError('')
    setCart([])
    setProductQuery('')
    setInitialPayment('')
    setInitialPaymentMethod('cash')
    setInitialTendered('')
    setInitialGcashRef('')
    setInitialGcashConfirmed(false)
    setDueOn('')
    setCreatingCustomer(false)
    setNewCustomer({ name: '', contact: '', address: '', creditLimit: '' })
    setSelectedCustomerId(preselectCustomerId || '')
    setSaleOperationId(createSecureUuid())
    setCartOpen(true)
  }

  const openPaymentModal = (group) => {
    setPaymentError('')
    setPayingCustomer(group)
    setPaymentAmount((group.outstandingCentavos / 100).toFixed(2))
    setPaymentMethod('cash')
    setPaymentGcashRef('')
    setPaymentGcashConfirmed(false)
    setPaymentOperationId(createSecureUuid())
  }

  const addProduct = (product) => {
    const unit = defaultSellingUnit(product)
    if (!unit) return
    const check = validateCartAddition({
      product,
      unit,
      addQuantity: 1,
      cart: { items: cart },
    })
    if (!check.ok) {
      setError(check.message)
      return
    }
    setError('')
    setSaleOperationId(createSecureUuid())
    setCart((current) => {
      const existing = current.find((item) => item.productId === product.id && item.unitId === unit.id)
      if (existing) {
        return current.map((item) =>
          item.key === existing.key ? { ...item, quantity: item.quantity + 1 } : item,
        )
      }
      return [
        ...current,
        {
          key: `${product.id}:${unit.id}`,
          productId: product.id,
          name: product.name,
          unitId: unit.id,
          unitLabel: unit.label,
          unitPriceCentavos: unit.priceCentavos,
          conversionFactor: unit.factor,
          allowFraction: unit.allowFraction,
          quantity: 1,
        },
      ]
    })
  }

  const changeUnit = (lineKey, nextUnitId) => {
    const line = cart.find((item) => item.key === lineKey)
    const product = products.find((item) => item.id === line?.productId)
    const unit = findUnit(product, nextUnitId)
    if (!line || !unit) return
    const nextQty = unit.allowFraction ? line.quantity : Math.max(1, Math.floor(line.quantity))
    const check = validateCartQuantityUpdate({
      product,
      unit,
      nextQuantity: nextQty,
      cart: { items: cart },
      lineKey,
    })
    if (!check.ok) {
      setError(check.message)
      return
    }
    setError('')
    setSaleOperationId(createSecureUuid())
    setCart((current) =>
      current.map((item) =>
        item.key === lineKey
          ? {
              ...item,
              unitId: unit.id,
              unitLabel: unit.label,
              unitPriceCentavos: unit.priceCentavos,
              conversionFactor: unit.factor,
              allowFraction: unit.allowFraction,
              quantity: check.normalizedQuantity,
            }
          : item,
      ),
    )
  }

  const setQuantity = (lineKey, rawQty) => {
    const nextQty = Number(rawQty)
    if (Number.isNaN(nextQty) || nextQty <= 0) {
      setCart((current) => current.filter((item) => item.key !== lineKey))
      return
    }
    const line = cart.find((item) => item.key === lineKey)
    const product = products.find((item) => item.id === line?.productId)
    const unit = findUnit(product, line?.unitId)
    const check = validateCartQuantityUpdate({
      product,
      unit,
      nextQuantity: nextQty,
      cart: { items: cart },
      lineKey,
    })
    if (!check.ok) {
      setError(check.message)
      return
    }
    setError('')
    setSaleOperationId(createSecureUuid())
    setCart((current) =>
      current.map((item) => (item.key === lineKey ? { ...item, quantity: check.normalizedQuantity } : item)),
    )
  }

  const createInlineCustomer = async () => {
    if (savingCustomer) return
    setError('')
    if (!newCustomer.name.trim()) {
      setError('Customer name is required.')
      return
    }
    const contactCheck = validatePhMobileInput(newCustomer.contact, { required: false })
    if (!contactCheck.valid) {
      setError(contactCheck.error)
      return
    }
    let creditLimitCentavos = null
    if (String(newCustomer.creditLimit || '').trim()) {
      try {
        creditLimitCentavos = pesosToCentavos(newCustomer.creditLimit)
      } catch (cause) {
        setError(cause.message)
        return
      }
    }
    setSavingCustomer(true)
    try {
      const saved = await saveStoreCustomer({
        user,
        name: newCustomer.name,
        contact: contactCheck.value || '',
        address: newCustomer.address,
        creditLimitCentavos,
      })
      const id = saved.serverId || saved.id
      await load()
      setSelectedCustomerId(id)
      setCreatingCustomer(false)
      setNewCustomer({ name: '', contact: '', address: '', creditLimit: '' })
    } catch (cause) {
      setError(cause.message || 'Could not save this customer.')
    } finally {
      setSavingCustomer(false)
    }
  }

  const submitCreditSale = async (event) => {
    event.preventDefault()
    if (saleSubmitLock.current) return
    setError('')

    if (!canRecordUtang) {
      setError(transportEnabled
        ? 'An active internet connection is required to record Utang purchases.'
        : 'Utang purchases require an active shared database service. Local-only mode does not support shared credit balances.')
      return
    }
    if (!cart.length) {
      setError('Add at least one product to create a credit purchase.')
      return
    }
    if (!Number.isSafeInteger(parsedInitialCentavos) || parsedInitialCentavos < 0) {
      setError('Enter a valid initial payment amount (or leave 0).')
      return
    }
    if (parsedInitialCentavos >= cartTotalCentavos) {
      setError('Initial payment equals the full amount. Use POS Checkout for full Cash or GCash sales.')
      return
    }

    let tenderedCentavos = parsedInitialCentavos
    if (parsedInitialCentavos > 0 && initialPaymentMethod === 'cash' && String(initialTendered || '').trim()) {
      try {
        tenderedCentavos = pesosToCentavos(initialTendered)
      } catch (cause) {
        setError(cause.message)
        return
      }
      if (tenderedCentavos < parsedInitialCentavos) {
        setError('Cash tendered cannot be less than the initial payment amount.')
        return
      }
    }

    const selectedGroup = allGroups.find((g) => g.customerId === selectedCustomerId)
    if (!selectedGroup && !creatingCustomer) {
      setError('Select a customer or create a new customer first.')
      return
    }
    if (creatingCustomer && !newCustomer.name.trim()) {
      setError('Enter the new customer name.')
      return
    }

    saleSubmitLock.current = true
    setSaving(true)
    try {
      let targetCustomerId = selectedCustomerId
      let targetCustomerName = selectedGroup?.name || ''
      let targetCustomerContact = selectedGroup?.contact || ''
      let targetCustomerAddress = selectedGroup?.address || ''

      if (creatingCustomer) {
        let creditLimitCentavos = null
        if (String(newCustomer.creditLimit || '').trim()) {
          creditLimitCentavos = pesosToCentavos(newCustomer.creditLimit)
        }
        const savedCust = await saveStoreCustomer({
          user,
          name: newCustomer.name,
          contact: newCustomer.contact,
          address: newCustomer.address,
          creditLimitCentavos,
        })
        targetCustomerId = savedCust.serverId || savedCust.id
        targetCustomerName = savedCust.name
        targetCustomerContact = savedCust.contact || ''
        targetCustomerAddress = savedCust.address || ''
      }

      const previousBalanceCentavos = selectedGroup?.outstandingCentavos || 0
      const createdSale = await createUtang({
        user,
        store: storeProfile,
        customerId: targetCustomerId,
        customerName: targetCustomerName,
        customerContact: targetCustomerContact,
        customerAddress: targetCustomerAddress,
        items: cart,
        products,
        initialPaymentCentavos: parsedInitialCentavos,
        initialPaymentMethod,
        initialPaymentReference: initialGcashRef,
        initialPaymentConfirmed: initialGcashConfirmed,
        amountTenderedCentavos: tenderedCentavos,
        dueOn: dueOn || null,
        operationId: saleOperationId,
      })

      setCartOpen(false)
      await Promise.all([load(), refreshProducts().catch(() => {})])
      setReceiptDoc({
        ...createdSale,
        type: 'credit-sale',
        customerContact: targetCustomerContact,
        customerAddress: targetCustomerAddress,
        newBalanceCentavos: previousBalanceCentavos + createdSale.creditPrincipalCentavos,
      })
    } catch (cause) {
      setError(cause.message || 'Could not record this credit sale.')
    } finally {
      saleSubmitLock.current = false
      setSaving(false)
    }
  }

  const submitPayment = async (event) => {
    event.preventDefault()
    if (paySubmitLock.current || !payingCustomer) return
    setPaymentError('')

    if (!canRecordUtang) {
      setPaymentError(transportEnabled
        ? 'An active internet connection is required to collect Utang payments.'
        : 'Utang payments require an active shared database service. Local-only mode does not support shared credit balances.')
      return
    }

    let amountCentavos
    try {
      amountCentavos = pesosToCentavos(paymentAmount)
    } catch (cause) {
      setPaymentError(cause.message)
      return
    }
    if (amountCentavos <= 0) {
      setPaymentError('Enter a payment amount greater than zero.')
      return
    }
    if (amountCentavos > payingCustomer.outstandingCentavos) {
      setPaymentError(`Payment cannot exceed ${formatPeso(payingCustomer.outstandingCentavos)}.`)
      return
    }

    paySubmitLock.current = true
    setSavingPayment(true)
    try {
      const receipt = await recordUtangPayment({
        user,
        customerId: payingCustomer.customerId,
        customerName: payingCustomer.name,
        amountCentavos,
        method: paymentMethod,
        reference: paymentGcashRef,
        confirmed: paymentGcashConfirmed,
        previousOutstandingCentavos: payingCustomer.outstandingCentavos,
        operationId: paymentOperationId,
      })

      const custContact = payingCustomer.contact
      const custAddress = payingCustomer.address
      setPayingCustomer(null)
      await load()
      setReceiptDoc({
        ...receipt,
        type: 'payment',
        customerContact: custContact,
        customerAddress: custAddress,
      })
    } catch (cause) {
      setPaymentError(cause.message || 'Could not record this Utang payment.')
    } finally {
      paySubmitLock.current = false
      setSavingPayment(false)
    }
  }

  const openCustomerStatement = (group) => {
    setReceiptDoc({
      type: 'statement',
      customerId: group.customerId,
      customerName: group.name,
      customerContact: group.contact,
      customerAddress: group.address,
      entries: group.timeline,
      totalCreditCentavos: group.issuedCentavos,
      totalRepaidCentavos: group.paidCentavos,
      outstandingCentavos: group.outstandingCentavos,
      createdAt: new Date().toISOString(),
    })
  }

  const openHistoryCreditSaleReceipt = (group, entry) => {
    setReceiptDoc({
      type: 'credit-sale',
      customerId: group.customerId,
      customerName: group.name,
      customerContact: group.contact,
      customerAddress: group.address,
      receiptNumber: entry.receiptNumber,
      createdAt: entry.createdAt,
      items: entry.items || [],
      totalCentavos: entry.saleTotalCentavos,
      initialPaymentCentavos: entry.initialPaymentCentavos || 0,
      initialPaymentMethod: entry.initialPaymentMethod || 'cash',
      initialPaymentReference: entry.initialPaymentReference || '',
      changeCentavos: entry.changeCentavos || 0,
      creditPrincipalCentavos: entry.creditAmountCentavos,
      newBalanceCentavos: entry.runningBalanceCentavos,
      dueOn: entry.dueOn || null,
      actorId: entry.actorId,
      cashier: entry.cashier,
      store: entry.store,
    })
  }

  const openHistoryPaymentReceipt = (group, entry) => {
    setReceiptDoc({
      type: 'payment',
      customerId: group.customerId,
      customerName: group.name,
      customerContact: group.contact,
      customerAddress: group.address,
      receiptNumber: entry.receiptNumber,
      createdAt: entry.createdAt,
      amountCentavos: entry.amountCentavos,
      method: entry.method,
      reference: entry.reference,
      previousOutstandingCentavos: entry.previousBalanceCentavos,
      remainingOutstandingCentavos: entry.runningBalanceCentavos,
      actorId: entry.actorId,
    })
  }

  return (
    <main className="mx-auto max-w-[1320px] p-4 pb-24 lg:p-8 lg:pb-8">
      <PageHeader
        title="Utang Ledger"
        description="Manage customer credit purchases, initial partial payments, Utang collections, and customer receipts."
        action={
          <button
            type="button"
            disabled={!canRecordUtang}
            onClick={() => openCreditSaleModal()}
            className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-sari-700 px-5 py-2.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            <Plus size={18} />
            New Credit / Utang
          </button>
        }
      />

      {!canRecordUtang && (
        <div role="status" className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-amber-700" />
          <p>{!transportEnabled
            ? 'Local-only mode: new Utang purchases and payments need a shared database service to keep balances and stock consistent. This browser can show its existing local records, but they are not shared with your phone or other devices.'
            : 'Offline mode: new Utang purchases and collections are paused until the server can confirm balances and stock. Previously synced customer records stay visible below.'}</p>
        </div>
      )}

      {/* KPI Cards */}
      <section className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <article className="rounded-2xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-extrabold uppercase tracking-wider text-amber-800">Outstanding Utang</p>
            <Wallet size={17} className="text-amber-700" />
          </div>
          <p className="mt-2 text-2xl font-black tabular-nums text-amber-950">{formatPeso(totalOutstanding)}</p>
        </article>
        <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Customers with Utang</p>
            <Users size={17} className="text-slate-500" />
          </div>
          <p className="mt-2 text-2xl font-black tabular-nums text-slate-900">
            {customersWithDebtCount} <span className="text-xs font-semibold text-slate-400">/ {allGroups.length} total</span>
          </p>
        </article>
        <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Total Credit Issued</p>
            <ShoppingBag size={17} className="text-sari-700" />
          </div>
          <p className="mt-2 text-2xl font-black tabular-nums text-slate-900">{formatPeso(totalCreditIssued)}</p>
        </article>
        <article className="rounded-2xl bg-gradient-to-br from-sari-700 to-emerald-800 p-4 text-white shadow-soft">
          <div className="flex items-center justify-between">
            <p className="text-xs font-extrabold uppercase tracking-wider text-emerald-100">Payments Collected</p>
            <CheckCircle2 size={17} className="text-amber-300" />
          </div>
          <p className="mt-2 text-2xl font-black tabular-nums">{formatPeso(totalRepaid)}</p>
        </article>
      </section>

      {/* Search & Filter */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="flex min-h-11 max-w-lg flex-1 items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 shadow-sm focus-within:border-sari-600 focus-within:ring-2 focus-within:ring-sari-100">
          <Search size={18} className="text-slate-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full py-2.5 text-base outline-none sm:text-sm"
            placeholder="Search customer name, mobile, or purchased product"
          />
        </label>
        <div className="flex gap-1.5">
          {[
            { id: 'all', label: 'All customers' },
            { id: 'unpaid', label: 'With balance' },
            { id: 'settled', label: 'Settled' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setBalanceFilter(tab.id)}
              className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                balanceFilter === tab.id
                  ? 'bg-sari-700 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Customer Cards */}
      <div className="space-y-4">
        {pagedGroups.length ? pagedGroups.map((group) => (
          <article key={group.key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-slate-900">{group.name}</h2>
                  {group.outstandingCentavos === 0 && group.debts.length > 0 && (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">Settled</span>
                  )}
                  {group.creditLimitCentavos != null && group.creditLimitCentavos > 0 && (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                      Limit {formatPeso(group.creditLimitCentavos)}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {group.contact ? `${group.contact} · ` : ''}
                  {group.debts.length} credit purchase{group.debts.length === 1 ? '' : 's'} · {group.payments.length} repayment{group.payments.length === 1 ? '' : 's'}
                </p>
              </div>
              <div className="text-left sm:text-right">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Current Balance</p>
                <p className={`text-xl font-black tabular-nums ${group.outstandingCentavos > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                  {formatPeso(group.outstandingCentavos)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!canRecordUtang || !group.customerId}
                  onClick={() => openCreditSaleModal(group.customerId)}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Plus size={15} />
                  Add Utang
                </button>
                {group.outstandingCentavos > 0 && (
                  <button
                    type="button"
                    disabled={!canRecordUtang || !group.customerId}
                    onClick={() => openPaymentModal(group)}
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-sari-700 px-3 py-2 text-xs font-bold text-white hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-400"
                  >
                    <CreditCard size={15} />
                    Record Payment
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailCustomerKey(group.key)}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-sari-200 bg-sari-50 px-3 py-2 text-xs font-bold text-sari-800 hover:bg-sari-100"
                >
                  <History size={15} />
                  History &amp; Statement
                </button>
              </div>
            </div>

            {group.debts.length > 0 && (
              <div className="mt-4 space-y-2">
                {group.debts.slice(0, 3).map((debt) => {
                  const saleTotal = debt.saleTotalCentavos ?? ((debt.amountCentavos || 0) + (debt.initialPaymentCentavos || 0))
                  const due = Math.max(0, (debt.amountCentavos || 0) - (debt.paidCentavos || 0))
                  return (
                    <div key={debt.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-700">
                          {new Date(debt.createdAt).toLocaleString('en-PH', { timeZone: timezone })}
                          {debt.dueOn && <span className="ml-2 text-amber-700">· Due {debt.dueOn}</span>}
                        </p>
                        <p className="mt-0.5 truncate text-slate-500">
                          {debt.items?.length
                            ? debt.items.map((it) => `${it.quantity}× ${it.name} (${it.unitLabel})`).join(', ')
                            : 'Customer credit transaction'}
                          {debt.initialPaymentCentavos > 0 && ` · Initial paid ${formatPeso(debt.initialPaymentCentavos)}`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-slate-900">
                          Purchase {formatPeso(saleTotal)} → Utang {formatPeso(debt.amountCentavos || 0)}
                        </p>
                        <p className={`font-bold ${due > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                          {due > 0 ? `${formatPeso(due)} unpaid` : 'Allocated paid'}
                        </p>
                      </div>
                    </div>
                  )
                })}
                {group.debts.length > 3 && (
                  <button
                    type="button"
                    onClick={() => setDetailCustomerKey(group.key)}
                    className="text-xs font-bold text-sari-700 hover:underline"
                  >
                    View all {group.debts.length} credit purchases and payments…
                  </button>
                )}
              </div>
            )}
          </article>
        )) : (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center text-sm text-slate-500">
            No matching customer Utang records yet. Click &ldquo;New Credit / Utang&rdquo; to create a customer credit sale.
          </div>
        )}
      </div>

      {totalGroupPages > 1 && (
        <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs">
          <span className="text-slate-500">Page {safeGroupPage} of {totalGroupPages} · {visibleGroups.length} customers</span>
          <div className="flex gap-2">
            <button type="button" disabled={safeGroupPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
            <button type="button" disabled={safeGroupPage >= totalGroupPages} onClick={() => setPage((p) => Math.min(totalGroupPages, p + 1))} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
          </div>
        </div>
      )}

      {/* NEW CREDIT / UTANG POS MODAL */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4">
          <form onSubmit={submitCreditSale} className="flex max-h-[96dvh] w-full max-w-6xl flex-col rounded-t-3xl bg-slate-50 shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-4 sm:rounded-t-3xl sm:px-6">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Customer Credit Sale</p>
                <h2 className="text-xl font-black">Add products to Utang</h2>
              </div>
              <button type="button" onClick={() => setCartOpen(false)} aria-label="Close utang form" className="rounded-xl bg-slate-100 p-2 text-slate-500">
                <X />
              </button>
            </div>

            <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-[1.2fr_0.8fr] lg:p-6">
              {/* Left: Customer selector + POS products */}
              <section className="min-w-0 space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-700">Customer</span>
                    <button
                      type="button"
                      onClick={() => setCreatingCustomer((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-sari-200 bg-sari-50 px-2.5 py-1 text-xs font-bold text-sari-800 hover:bg-sari-100"
                    >
                      <UserPlus size={14} />
                      {creatingCustomer ? 'Choose existing' : 'New customer'}
                    </button>
                  </div>

                  {creatingCustomer ? (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <input
                        required
                        placeholder="Customer full name *"
                        value={newCustomer.name}
                        onChange={(e) => setNewCustomer((c) => ({ ...c, name: e.target.value }))}
                        className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-sari-600"
                      />
                      <div className="min-w-0">
                        <input
                          type="tel"
                          inputMode="numeric"
                          maxLength={getPhMobileMaxLength(newCustomer.contact)}
                          placeholder="Mobile number (09... or 63..., optional)"
                          value={newCustomer.contact}
                          onChange={(e) => {
                            const s = sanitizePhMobileInput(e.target.value)
                            setNewCustomer((c) => ({ ...c, contact: s.value, contactError: s.error || '' }))
                          }}
                          className={`w-full rounded-xl border px-3 py-2.5 text-sm outline-none ${newCustomer.contactError ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-sari-600'}`}
                        />
                        {newCustomer.contactError && (
                          <p role="alert" className="mt-1 text-xs font-semibold text-rose-600">{newCustomer.contactError}</p>
                        )}
                      </div>
                      <input
                        placeholder="Address / Purok (optional)"
                        value={newCustomer.address}
                        onChange={(e) => setNewCustomer((c) => ({ ...c, address: e.target.value }))}
                        className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-sari-600"
                      />
                      <div className="flex gap-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Credit limit (₱, opt)"
                          value={newCustomer.creditLimit}
                          onChange={(e) => setNewCustomer((c) => ({ ...c, creditLimit: e.target.value }))}
                          className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-sari-600"
                        />
                        <button
                          type="button"
                          disabled={savingCustomer}
                          onClick={createInlineCustomer}
                          className="shrink-0 rounded-xl bg-sari-700 px-3 py-2 text-xs font-bold text-white hover:bg-sari-800 disabled:opacity-50"
                        >
                          {savingCustomer ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <select
                      aria-label="Customer"
                      required
                      value={selectedCustomerId}
                      onChange={(e) => setSelectedCustomerId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm outline-none focus:border-sari-600"
                    >
                      <option value="">Select a customer…</option>
                      {allGroups
                        .filter((g) => Boolean(g.customerId))
                        .map((g) => (
                          <option key={g.customerId} value={g.customerId}>
                            {g.name}{g.contact ? ` (${g.contact})` : ''} — Balance: {formatPeso(g.outstandingCentavos)}
                          </option>
                        ))}
                    </select>
                  )}
                </div>

                <label className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4">
                  <Search size={18} className="text-slate-400" />
                  <input
                    value={productQuery}
                    onChange={(event) => setProductQuery(event.target.value)}
                    className="w-full py-3 text-sm outline-none"
                    placeholder="Search products by name, barcode, or category"
                  />
                </label>

                {products.length ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {filteredProducts.map((product) => (
                      <ProductCard
                        key={product.id}
                        product={product}
                        onAdd={addProduct}
                        inCartBaseMilli={getCartProductBaseMilli({ items: cart }, product.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
                    Add products in Inventory before creating an utang.
                  </p>
                )}
              </section>

              {/* Right: Utang Cart + Initial Partial Payment */}
              <section className="flex flex-col rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-center gap-2 border-b border-slate-100 p-4">
                  <ShoppingBag className="text-sari-700" />
                  <div>
                    <h3 className="font-black">Utang cart</h3>
                    <p className="text-xs text-slate-500">
                      {cart.length} product line{cart.length === 1 ? '' : 's'}
                    </p>
                  </div>
                </div>

                <div className="max-h-64 flex-1 space-y-3 overflow-y-auto p-3">
                  {cart.length ? cart.map((line) => {
                    const product = products.find((item) => item.id === line.productId)
                    return (
                      <article key={line.key} className="rounded-xl border border-slate-100 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-bold">{line.name}</p>
                            <select
                              value={line.unitId}
                              onChange={(event) => changeUnit(line.key, event.target.value)}
                              className="mt-1 max-w-full rounded-lg bg-slate-100 px-2 py-1 text-xs font-semibold"
                            >
                              {product?.units.map((unit) => (
                                <option key={unit.id} value={unit.id}>
                                  {unit.label} · {formatPeso(unit.priceCentavos)}
                                </option>
                              ))}
                            </select>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove ${line.name}`}
                            onClick={() => {
                              setSaleOperationId(createSecureUuid())
                              setCart((current) => current.filter((item) => item.key !== line.key))
                            }}
                            className="p-1 text-rose-500"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-2">
                          <div className="flex items-center rounded-lg border border-slate-200">
                            <button
                              type="button"
                              aria-label={`Decrease ${line.name}`}
                              onClick={() => setQuantity(line.key, line.quantity - (line.allowFraction ? 0.25 : 1))}
                              className="p-2 text-slate-600"
                            >
                              <Minus size={15} />
                            </button>
                            <input
                              aria-label={`${line.name} quantity`}
                              type="number"
                              min="0"
                              step={line.allowFraction ? 0.25 : 1}
                              value={line.quantity}
                              onChange={(event) => setQuantity(line.key, event.target.value)}
                              className="w-14 border-x border-slate-200 py-2 text-center text-sm font-bold outline-none"
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${line.name}`}
                              onClick={() => setQuantity(line.key, line.quantity + (line.allowFraction ? 0.25 : 1))}
                              className="p-2 text-slate-600"
                            >
                              <Plus size={15} />
                            </button>
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-black">{formatPeso(lineSubtotal(line))}</p>
                            {product && (
                              <p className="text-[10px] text-slate-400">
                                Stock: {formatStockQuantity(product.stockBase)} {product.baseUnit}
                              </p>
                            )}
                          </div>
                        </div>
                      </article>
                    )
                  }) : (
                    <div className="grid h-28 place-items-center text-center text-sm text-slate-500">
                      Tap products to add them to this customer’s utang.
                    </div>
                  )}
                </div>

                <div className="space-y-3 border-t border-slate-100 p-4 text-sm">
                  <div className="flex justify-between text-base font-black">
                    <span>Purchase Total</span>
                    <span className="text-slate-900">{formatPeso(cartTotalCentavos)}</span>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-bold text-slate-600">
                      Initial Payment Now (₱)
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={initialPayment}
                        onChange={(e) => {
                          setSaleOperationId(createSecureUuid())
                          setInitialPayment(e.target.value)
                        }}
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold outline-none focus:border-sari-600"
                      />
                    </label>
                    <label className="block text-xs font-bold text-slate-600">
                      Due Date (optional)
                      <input
                        type="date"
                        value={dueOn}
                        onChange={(e) => {
                          setSaleOperationId(createSecureUuid())
                          setDueOn(e.target.value)
                        }}
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal outline-none focus:border-sari-600"
                      />
                    </label>
                  </div>

                  {Number.isSafeInteger(parsedInitialCentavos) && parsedInitialCentavos > 0 && parsedInitialCentavos < cartTotalCentavos && (
                    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                      <div className="flex gap-2">
                        {['cash', 'gcash'].map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => {
                              setSaleOperationId(createSecureUuid())
                              setInitialPaymentMethod(m)
                            }}
                            className={`flex-1 rounded-lg py-1.5 font-bold uppercase ${
                              initialPaymentMethod === m
                                ? 'bg-sari-700 text-white'
                                : 'border border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            {m === 'gcash' ? 'GCash' : 'Cash'}
                          </button>
                        ))}
                      </div>
                      {initialPaymentMethod === 'cash' ? (
                        <label className="block font-bold text-slate-600">
                          Cash Tendered (₱, optional)
                          <input
                            type="number"
                            inputMode="decimal"
                            min={(parsedInitialCentavos / 100).toFixed(2)}
                            step="0.01"
                            placeholder={(parsedInitialCentavos / 100).toFixed(2)}
                            value={initialTendered}
                            onChange={(e) => {
                              setSaleOperationId(createSecureUuid())
                              setInitialTendered(e.target.value)
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm outline-none"
                          />
                        </label>
                      ) : (
                        <>
                          <input
                            required
                            placeholder="GCash reference number *"
                            value={initialGcashRef}
                            onChange={(e) => {
                              setSaleOperationId(createSecureUuid())
                              setInitialGcashRef(e.target.value)
                            }}
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm outline-none"
                          />
                          <label className="flex items-center gap-2 text-slate-700">
                            <input
                              type="checkbox"
                              checked={initialGcashConfirmed}
                              onChange={(e) => setInitialGcashConfirmed(e.target.checked)}
                            />
                            Verified GCash transfer in GCash app
                          </label>
                        </>
                      )}
                    </div>
                  )}

                  <div className="rounded-xl bg-amber-50 p-3">
                    <div className="flex justify-between font-black text-amber-950">
                      <span>Added to Customer Utang</span>
                      <span>{formatPeso(remainingToUtangCentavos)}</span>
                    </div>
                    {selectedCustomerId && (
                      <p className="mt-1 text-xs text-amber-800">
                        New Balance:{' '}
                        <strong>
                          {formatPeso(
                            (allGroups.find((g) => g.customerId === selectedCustomerId)?.outstandingCentavos || 0) + remainingToUtangCentavos,
                          )}
                        </strong>
                      </p>
                    )}
                  </div>
                </div>
              </section>
            </div>

            <div className="border-t border-slate-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-b-3xl sm:px-6">
              {error && <p role="alert" className="mb-3 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{error}</p>}
              <button
                disabled={saving || !canRecordUtang || !cart.length}
                aria-busy={saving}
                className="w-full rounded-xl bg-sari-700 py-3 font-bold text-white hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-400"
              >
                {saving
                  ? 'Saving credit sale…'
                  : `Record Utang (${formatPeso(remainingToUtangCentavos)} credit)`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RECORD UTANG REPAYMENT MODAL */}
      {payingCustomer && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4">
          <form onSubmit={submitPayment} className="w-full max-w-md rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Utang Payment</p>
                <h2 className="text-xl font-black">{payingCustomer.name}</h2>
              </div>
              <button type="button" onClick={() => setPayingCustomer(null)} aria-label="Close payment form" className="rounded-xl bg-slate-100 p-2">
                <X />
              </button>
            </div>

            <div className="mb-4 flex items-center justify-between rounded-xl bg-amber-50 p-3 text-sm">
              <span className="font-semibold text-amber-900">Outstanding balance</span>
              <strong className="text-base font-black text-amber-950">{formatPeso(payingCustomer.outstandingCentavos)}</strong>
            </div>

            <div className="mb-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setPaymentOperationId(createSecureUuid())
                  setPaymentAmount((Math.max(100, Math.floor(payingCustomer.outstandingCentavos / 2)) / 100).toFixed(2))
                }}
                className="flex-1 rounded-xl border border-slate-200 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Half ({formatPeso(Math.floor(payingCustomer.outstandingCentavos / 2))})
              </button>
              <button
                type="button"
                onClick={() => {
                  setPaymentOperationId(createSecureUuid())
                  setPaymentAmount((payingCustomer.outstandingCentavos / 100).toFixed(2))
                }}
                className="flex-1 rounded-xl border border-sari-200 bg-sari-50 py-2 text-xs font-bold text-sari-800 hover:bg-sari-100"
              >
                Full ({formatPeso(payingCustomer.outstandingCentavos)})
              </button>
            </div>

            <label className="block text-sm font-bold text-slate-700">
              Payment amount (₱)
              <input
                autoFocus
                type="number"
                min="0.01"
                max={(payingCustomer.outstandingCentavos / 100).toFixed(2)}
                step="0.01"
                required
                value={paymentAmount}
                onChange={(event) => {
                  setPaymentOperationId(createSecureUuid())
                  setPaymentAmount(event.target.value)
                }}
                className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-base font-bold tabular-nums outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>

            <div className="mt-4">
              <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">Payment Method</p>
              <div className="flex gap-2">
                {['cash', 'gcash'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setPaymentOperationId(createSecureUuid())
                      setPaymentMethod(m)
                    }}
                    className={`flex-1 rounded-xl py-2.5 text-sm font-bold ${
                      paymentMethod === m
                        ? 'bg-sari-700 text-white'
                        : 'border border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {m === 'gcash' ? 'GCash' : 'Cash'}
                  </button>
                ))}
              </div>
            </div>

            {paymentMethod === 'gcash' && (
              <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <input
                  required
                  placeholder="GCash reference number *"
                  value={paymentGcashRef}
                  onChange={(e) => {
                    setPaymentOperationId(createSecureUuid())
                    setPaymentGcashRef(e.target.value)
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none"
                />
                <label className="flex items-center gap-2 text-slate-700">
                  <input
                    type="checkbox"
                    checked={paymentGcashConfirmed}
                    onChange={(e) => setPaymentGcashConfirmed(e.target.checked)}
                  />
                  Confirmed GCash payment in GCash app
                </label>
              </div>
            )}

            {paymentError && <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{paymentError}</p>}

            <button
              disabled={savingPayment || !canRecordUtang}
              aria-busy={savingPayment}
              className="mt-5 w-full rounded-xl bg-sari-700 py-3 font-bold text-white hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {savingPayment ? 'Recording payment…' : 'Confirm Utang Payment'}
            </button>
          </form>
        </div>
      )}

      {/* CUSTOMER LEDGER TIMELINE & STATEMENT DRAWER */}
      {detailCustomer && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
            <div className="flex items-start justify-between border-b border-slate-200 p-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-sari-700">Customer Credit Ledger</p>
                <h2 className="text-xl font-black text-slate-900">{detailCustomer.name}</h2>
                <p className="mt-1 text-xs text-slate-500">
                  {detailCustomer.contact || 'No mobile number'}
                  {detailCustomer.address ? ` · ${detailCustomer.address}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openCustomerStatement(detailCustomer)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sari-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-sari-800"
                >
                  <FileText size={15} />
                  Print Statement
                </button>
                <button
                  type="button"
                  onClick={() => setDetailCustomerKey(null)}
                  aria-label="Close customer ledger"
                  className="rounded-xl bg-slate-100 p-2 text-slate-600"
                >
                  <X />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 border-b border-slate-100 bg-slate-50 p-4 text-xs">
              <div>
                <p className="text-slate-500">Total Utang Added</p>
                <p className="mt-0.5 text-base font-black text-slate-900">{formatPeso(detailCustomer.issuedCentavos)}</p>
              </div>
              <div>
                <p className="text-slate-500">Payments Collected</p>
                <p className="mt-0.5 text-base font-black text-emerald-700">{formatPeso(detailCustomer.paidCentavos)}</p>
              </div>
              <div>
                <p className="text-slate-500">Current Balance</p>
                <p className={`mt-0.5 text-base font-black ${detailCustomer.outstandingCentavos > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                  {formatPeso(detailCustomer.outstandingCentavos)}
                </p>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-4 sm:p-5">
              {detailCustomer.timeline.length ? [...detailCustomer.timeline].reverse().map((entry) => (
                <article key={entry.id} className="rounded-xl border border-slate-200 p-3.5 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        entry.entryKind === 'debt' ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'
                      }`}>
                        {entry.entryKind === 'debt' ? 'Credit Purchase' : `Payment (${entry.method})`}
                      </span>
                      <p className="mt-1 text-xs text-slate-500">
                        {new Date(entry.createdAt).toLocaleString('en-PH', { timeZone: timezone })}
                        {entry.receiptNumber ? ` · ${entry.receiptNumber}` : ''}
                      </p>
                      {entry.entryKind === 'debt' && entry.items?.length > 0 && (
                        <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
                          {entry.items.map((it, idx) => (
                            <li key={idx}>
                              {it.quantity} × {it.name} ({it.unitLabel}) — {formatPeso(it.subtotalCentavos ?? lineSubtotal(it))}
                            </li>
                          ))}
                        </ul>
                      )}
                      {entry.entryKind === 'debt' && entry.initialPaymentCentavos > 0 && (
                        <p className="mt-1 text-xs text-slate-600">
                          Purchase {formatPeso(entry.saleTotalCentavos)} · Initial pay {formatPeso(entry.initialPaymentCentavos)} ({entry.initialPaymentMethod})
                        </p>
                      )}
                      {entry.reference && (
                        <p className="mt-1 text-xs text-slate-600">GCash Ref: {entry.reference}</p>
                      )}
                    </div>

                    <div className="text-right">
                      <p className={`font-black ${entry.entryKind === 'debt' ? 'text-amber-800' : 'text-emerald-700'}`}>
                        {entry.entryKind === 'debt' ? `+${formatPeso(entry.creditAmountCentavos)}` : `−${formatPeso(entry.amountCentavos)}`}
                      </p>
                      <p className="mt-0.5 text-xs font-semibold text-slate-500">
                        Balance: {formatPeso(entry.runningBalanceCentavos)}
                      </p>
                      <button
                        type="button"
                        onClick={() => (
                          entry.entryKind === 'debt'
                            ? openHistoryCreditSaleReceipt(detailCustomer, entry)
                            : openHistoryPaymentReceipt(detailCustomer, entry)
                        )}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                      >
                        <Printer size={12} />
                        Print Receipt
                      </button>
                    </div>
                  </div>
                </article>
              )) : (
                <p className="py-12 text-center text-sm text-slate-500">No credit purchases or payments recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      <UtangReceiptModal
        receiptDocument={receiptDoc}
        storeProfile={storeProfile}
        user={user}
        onClose={() => setReceiptDoc(null)}
      />
    </main>
  )
}
