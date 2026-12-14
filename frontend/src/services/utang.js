import { db, getStoreCatalog } from '../database/localDb'
import { isEntityId, toBigIntId } from '../database/deviceIdentity'
import { belongsToScope, createSecureUuid, getLocalScope, scopedFields } from '../database/localScope'
import { calculateDiscount } from '../utils/currency'
import { fromDbPhMobile, toDbPhMobile } from '../utils/phMobile'
import { lineSubtotal } from '../utils/units'
import { getLocalStockShortages } from './sales'
import { supabase } from './supabase'
import { ensureRegisteredStoreDevice, isHostedSyncEnabled } from './sync'
import { DUPLICATE_GCASH_REFERENCE_MESSAGE, saveStoreCustomer } from './cloudLedgers'
import { createExpressSyncClient, emitLocalMutation, shouldUseExpressSyncClient } from './expressSyncClient'

function toDbId(value) {
  return toBigIntId(value) ?? value
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100
}

function roundQty(value) {
  return Math.round(Number(value || 0) * 1000) / 1000
}

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

function pesosNumber(centavos) {
  return Number((Number(centavos || 0) / 100).toFixed(2))
}

function toCentavosSafe(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0
}

function resolveCatalogItems(items, products) {
  if (!Array.isArray(items) || !items.length) {
    throw new Error('Add at least one product before saving an utang.')
  }
  const productsById = new Map((products || []).map((product) => [product.id, product]))
  const resolved = []
  const deductions = new Map()

  for (const item of items) {
    const product = productsById.get(item?.productId)
    const unit = product?.units?.find((candidate) => candidate.id === item?.unitId)
    if (!product || !unit) {
      throw new Error(`Product unit unavailable for ${item?.name || 'selected item'}. Refresh inventory and try again.`)
    }
    const serverProductId = product.serverProductId || product.serverVariantId || product.id
    const serverUnitId = unit.serverUnitId || unit.id
    if (!isEntityId(serverProductId)) {
      throw new Error(`${product.name} is still syncing with the store catalog. Sync once and try again.`)
    }
    const qty = Number(item.quantity)
    const factor = Number(unit.factor)
    if (!Number.isFinite(qty) || qty <= 0) throw new Error(`Invalid quantity for ${product.name}.`)
    if (!unit.allowFraction && !Number.isInteger(qty)) {
      throw new Error(`${unit.label} must use a whole quantity.`)
    }
    const baseMilli = Math.round(qty * factor * 1000)
    const prev = deductions.get(product.id)
    deductions.set(product.id, {
      productId: product.id,
      name: product.name,
      baseQuantityMilli: baseMilli + (prev?.baseQuantityMilli || 0),
    })

    const unitPriceCentavos = unit.priceCentavos ?? item.unitPriceCentavos
    resolved.push({
      key: item.key || `${product.id}:${unit.id}`,
      productId: serverProductId,
      localProductId: product.id,
      name: product.name,
      unitId: unit.id,
      unitLabel: unit.label,
      serverUnitId,
      serverVariantId: serverProductId,
      conversionFactor: factor,
      baseCostCentavos: Number.isSafeInteger(product.costCentavos) ? product.costCentavos : null,
      quantity: Math.round(qty * 1000) / 1000,
      unitPriceCentavos,
      subtotalCentavos: lineSubtotal({ quantity: qty, unitPriceCentavos }),
    })
  }

  return { resolvedItems: resolved, deductions: [...deductions.values()] }
}

function mapCreditSaleError(error) {
  const message = String(error?.message || error || '')
  if (/credit limit exceeded/i.test(message)) {
    return new Error('This credit purchase exceeds the customer’s credit limit.')
  }
  if (/STOCK_CONFLICT|EXPIRY_OR_LOT_CONFLICT/i.test(message)) {
    return new Error('Insufficient live store stock. Refresh inventory and try again.')
  }
  if (/PRICE_CONFLICT/i.test(message)) {
    return new Error('Product prices changed on the server. Refresh products and review the cart before saving.')
  }
  if (/UNIT_MAPPING_CONFLICT|Product unit unavailable/i.test(message)) {
    return new Error('Catalog units changed on the server. Sync once and try again.')
  }
  if (/Full payment must use cash or gcash/i.test(message)) {
    return new Error('Full payment is already settled; record full cash or GCash sales in POS Checkout.')
  }
  if (/23505|duplicate key|payment_reference_unique|gcash_reference_claims/i.test(String(error?.code || '') + message)) {
    return new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }
  if (/Confirm GCash/i.test(message)) {
    return new Error('Enter and confirm the GCash reference number for the initial payment.')
  }
  if (/Customer unavailable/i.test(message)) {
    return new Error('Customer record could not be found in this store.')
  }
  if (/Access denied|42501/i.test(String(error?.code || '') + message)) {
    return new Error('Your account or device no longer has permission to record credit sales.')
  }
  return new Error(message || 'Could not save this credit sale. Please try again.')
}

function mapCollectCreditError(error) {
  const message = String(error?.message || error || '')
  if (/exceeds outstanding balance/i.test(message)) {
    return new Error('Payment amount cannot exceed the customer’s outstanding balance.')
  }
  if (/23505|duplicate key|credit_gcash_reference|gcash_reference_claims/i.test(String(error?.code || '') + message)) {
    return new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }
  if (/Confirm GCash/i.test(message)) {
    return new Error('Enter and confirm the GCash reference number before collecting payment.')
  }
  if (/Customer unavailable/i.test(message)) {
    return new Error('Customer record is not available in this store.')
  }
  if (/Access denied|42501/i.test(String(error?.code || '') + message)) {
    return new Error('Your account or device does not have permission to collect Utang payments.')
  }
  return new Error(message || 'Could not record this Utang payment. Please try again.')
}

async function applyLocalSaleMirror({ scope, saleRecord, deductions }) {
  try {
    await db.transaction('rw', db.storeProducts, db.products, db.transactions, db.storeTransactions, async () => {
      for (const deduction of deductions) {
        const shared = await db.storeProducts.get([scope.storeId, deduction.productId])
        if (shared) {
          const nextMilli = Math.max(0, Math.round(Number(shared.stockBase || 0) * 1000) - deduction.baseQuantityMilli)
          await db.storeProducts.update([scope.storeId, deduction.productId], {
            stockBase: nextMilli / 1000,
            updatedAt: saleRecord.createdAt,
          })
        }
        const localProduct = await db.products.get(deduction.productId)
        if (belongsToScope(localProduct, scope)) {
          const nextMilli = Math.max(0, Math.round(Number(localProduct.stockBase || 0) * 1000) - deduction.baseQuantityMilli)
          await db.products.update(deduction.productId, {
            stockBase: nextMilli / 1000,
            updatedAt: saleRecord.createdAt,
          })
        }
      }
      await db.transactions.put({ ...saleRecord, ...scopedFields(scope) })
      await db.storeTransactions.put({ ...saleRecord, storeId: scope.storeId, actorId: scope.userId })
    })
  } catch {
    /* server truth will reconcile on next snapshot sync */
  }
}

export async function createUtang({
  user,
  cashier = null,
  store = null,
  customerId = null,
  customerName = '',
  customerContact = '',
  customerAddress = '',
  items = [],
  products = null,
  discount = null,
  initialPaymentCentavos = 0,
  initialPaymentMethod = 'cash',
  initialPaymentReference = '',
  initialPaymentConfirmed = false,
  amountTenderedCentavos = null,
  dueOn = null,
  notes = '',
  operationId = createSecureUuid(),
  client = supabase,
  allowHosted,
  now = new Date(),
}) {
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const scope = getLocalScope(user)
  if (!isHostedSyncEnabled({ allowHosted })) {
    throw new Error('Utang sales require an online connection and an active shared database service. Local-only mode cannot keep balances and stock consistent across devices.')
  }
  if (!isOnline() || !activeClient?.from) {
    throw new Error('Utang sales require an active internet connection and server confirmation so balances and stock remain consistent across devices.')
  }

  const catalog = Array.isArray(products) && products.length ? products : await getStoreCatalog(scope)
  const { resolvedItems, deductions } = resolveCatalogItems(items, catalog)
  const shortages = getLocalStockShortages({ cart: { items: resolvedItems }, products: catalog })
  if (shortages.length > 0) {
    const first = shortages[0]
    throw new Error(`Insufficient stock for ${first.name}. Refresh inventory and reduce quantity.`)
  }

  const subtotalCentavos = resolvedItems.reduce((sum, item) => sum + item.subtotalCentavos, 0)
  const discountCentavos = discount ? calculateDiscount(subtotalCentavos, discount) : 0
  const totalCentavos = subtotalCentavos - discountCentavos
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos <= 0) {
    throw new Error('Credit sale total must be greater than zero.')
  }

  const cleanInitialCentavos = Number(initialPaymentCentavos || 0)
  if (!Number.isSafeInteger(cleanInitialCentavos) || cleanInitialCentavos < 0) {
    throw new Error('Enter a valid initial payment amount.')
  }
  if (cleanInitialCentavos >= totalCentavos) {
    throw new Error('Full payment is already settled. Use POS Checkout for Cash or GCash sales.')
  }

  const cleanMethod = cleanInitialCentavos > 0 ? String(initialPaymentMethod || 'cash').toLowerCase() : 'cash'
  if (!['cash', 'gcash'].includes(cleanMethod)) {
    throw new Error('Initial payment method must be Cash or GCash.')
  }
  const cleanRef = String(initialPaymentReference || '').trim()
  if (cleanInitialCentavos > 0 && cleanMethod === 'gcash' && (!cleanRef || !initialPaymentConfirmed)) {
    throw new Error('Enter and confirm the GCash reference number for the initial payment.')
  }

  const effectiveTenderedCentavos = cleanInitialCentavos > 0 && cleanMethod === 'cash'
    ? (amountTenderedCentavos != null ? Number(amountTenderedCentavos) : cleanInitialCentavos)
    : cleanInitialCentavos
  if (
    !Number.isSafeInteger(effectiveTenderedCentavos) ||
    (cleanInitialCentavos > 0 && cleanMethod === 'cash' && effectiveTenderedCentavos < cleanInitialCentavos)
  ) {
    throw new Error('Initial cash tendered must be at least the initial payment amount.')
  }

  let resolvedCustomerId = isEntityId(customerId) ? customerId : null
  let resolvedCustomerName = String(customerName || '').trim()
  let resolvedCustomerContact = String(customerContact || '').trim()
  let resolvedCustomerAddress = String(customerAddress || '').trim()
  if (!resolvedCustomerId) {
    if (!resolvedCustomerName) throw new Error('Select a customer or create a new customer profile.')
    const savedCustomer = await saveStoreCustomer({
      user,
      name: resolvedCustomerName,
      contact: resolvedCustomerContact,
      address: resolvedCustomerAddress,
      client,
      allowHosted: true,
    })
    resolvedCustomerId = savedCustomer.serverId || savedCustomer.id || createSecureUuid()
    resolvedCustomerName = savedCustomer.name
    resolvedCustomerContact = savedCustomer.contact || resolvedCustomerContact
    resolvedCustomerAddress = savedCustomer.address || resolvedCustomerAddress
  } else if (!resolvedCustomerName) {
    resolvedCustomerName = 'Customer'
  }

  const device = await ensureRegisteredStoreDevice({ user, client: activeClient, allowHosted: true })
  const deviceId = device?.deviceId
  if (!isEntityId(deviceId)) {
    throw new Error('Register this device in Store Settings or Sync Center before recording credit sales.')
  }

  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString()
  const sid = toDbId(scope.storeId)
  const uid = scope.userId != null ? toDbId(scope.userId) : null
  const receiptNumber = `R-${createdAt.slice(0, 10).replaceAll('-', '')}-${String(operationId).slice(-6).toUpperCase()}`
  const subtotalPesos = pesosNumber(subtotalCentavos)
  const discountPesos = pesosNumber(discountCentavos)
  const totalPesos = pesosNumber(totalCentavos)
  const tenderedPesos = pesosNumber(effectiveTenderedCentavos)
  const changeCentavos = cleanInitialCentavos > 0 && cleanMethod === 'cash'
    ? effectiveTenderedCentavos - cleanInitialCentavos
    : 0
  const changePesos = pesosNumber(changeCentavos)

  let firstSale = null
  let firstPosId = null
  let utangResData = null

  if (activeClient.isExpressSyncClient) {
    const { data: rpcData, error: rpcErr } = await activeClient.rpc('complete_sale', {
      target_store: scope.storeId,
      device: deviceId,
      operation: operationId,
      payload: {
        items: resolvedItems.map((line) => ({
          productId: line.productId,
          unitLabel: line.unitLabel,
          quantity: line.quantity,
          conversionFactor: line.conversionFactor,
          unitPriceCentavos: line.unitPriceCentavos,
          baseUnitCostCentavos: line.baseCostCentavos,
        })),
        payment_method: 'credit',
        discount_type: discount?.type === 'percent' ? 'percent' : 'fixed',
        discount: discountPesos,
        tendered: tenderedPesos,
        receipt_number: receiptNumber,
        utang: {
          customerName: resolvedCustomerName.slice(0, 120),
          contactNumber: resolvedCustomerContact,
          address: resolvedCustomerAddress || '',
          paidAmount: pesosNumber(cleanInitialCentavos),
          paymentMethod: cleanInitialCentavos > 0 ? cleanMethod : 'cash',
          referenceNumber: cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? cleanRef : null,
          dueDate: dueOn || null,
          notes: notes ? String(notes).slice(0, 300) : null,
        },
      },
    })
    if (rpcErr || !rpcData?.sale_id) {
      throw mapCreditSaleError(rpcErr || new Error('Credit sale could not be confirmed by the server.'))
    }
    firstSale = { sale_id: rpcData.sale_id, receipt_number: rpcData.receipt_number || receiptNumber }
    utangResData = rpcData.utang || { utang_id: rpcData.sale_id }
  } else {
  for (const line of resolvedItems) {
    const pid = toDbId(line.productId)
    let posQuery = activeClient
      .from('pos')
      .select('pos_id')
      .eq('store_id', sid)
      .eq('product_id', pid)
    if (uid != null) posQuery = posQuery.eq('user_id', uid)
    const existingPos = await posQuery.limit(1).maybeSingle()
    let posId = existingPos?.data?.pos_id ?? null
    if (posId == null) {
      const insertedPos = await activeClient
        .from('pos')
        .insert({ store_id: sid, user_id: uid, product_id: pid })
        .select('pos_id')
        .single()
      if (insertedPos.error || !insertedPos.data) {
        throw mapCreditSaleError(insertedPos.error || new Error('POS link could not be created for credit sale.'))
      }
      posId = insertedPos.data.pos_id
    }
    if (firstPosId == null) firstPosId = posId

    const unitPrice = pesosNumber(line.unitPriceCentavos)
    const baseQty = roundQty(line.quantity * line.conversionFactor)
    const lineTotal = roundMoney(line.quantity * unitPrice)

    const saleRes = await activeClient
      .from('sales')
      .insert({
        pos_id: posId,
        receipt_number: receiptNumber,
        product_name_snapshot: String(line.name || 'Item').slice(0, 160),
        unit_label_snapshot: String(line.unitLabel || 'Piece').slice(0, 40),
        quantity: line.quantity,
        conversion_factor: line.conversionFactor,
        base_quantity: baseQty,
        unit_price: unitPrice,
        base_unit_cost_snapshot: line.baseCostCentavos != null ? pesosNumber(line.baseCostCentavos) : null,
        line_total: lineTotal,
        subtotal: subtotalPesos,
        discount_type: discount?.type === 'percent' ? 'percent' : 'fixed',
        discount_amount: discountPesos,
        total_amount: totalPesos,
        amount_tendered: tenderedPesos,
        change_amount: changePesos,
        payment_method: 'credit',
        gcash_reference: cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? cleanRef : null,
        status: 'completed',
        created_at: createdAt,
      })
      .select('*')
      .single()

    if (saleRes.error || !saleRes.data?.sale_id) {
      throw mapCreditSaleError(saleRes.error || new Error('Credit sale could not be confirmed by the server.'))
    }
    if (!firstSale) firstSale = saleRes.data

    const invRes = await activeClient
      .from('inventory')
      .select('inventory_id,quantity')
      .eq('store_id', sid)
      .eq('product_id', pid)
      .maybeSingle()
    if (invRes.data) {
      const nextQty = roundQty(Math.max(0, Number(invRes.data.quantity || 0) - baseQty))
      await activeClient
        .from('inventory')
        .update({ quantity: nextQty, updated_at: createdAt })
        .eq('inventory_id', invRes.data.inventory_id)
        .eq('store_id', sid)
    }
  }

  const dbContact = toDbPhMobile(resolvedCustomerContact)
  const utangRes = await activeClient
    .from('utang')
    .insert({
      sale_id: firstSale.sale_id,
      customer_name: resolvedCustomerName.slice(0, 120),
      contact_number: dbContact,
      address: resolvedCustomerAddress || null,
      principal_amount: totalPesos,
      paid_amount: pesosNumber(cleanInitialCentavos),
      payment_amount: cleanInitialCentavos > 0 ? pesosNumber(cleanInitialCentavos) : 0,
      payment_method: cleanInitialCentavos > 0 ? cleanMethod : null,
      reference_number: cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? cleanRef : null,
      paid_at: cleanInitialCentavos > 0 ? createdAt : null,
      status: cleanInitialCentavos > 0 ? 'partial' : 'unpaid',
      due_date: dueOn || null,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .select('*')
    .single()

  if (utangRes.error || !utangRes.data?.utang_id) {
    throw mapCreditSaleError(utangRes.error || new Error('Utang ledger record could not be confirmed by the server.'))
  }
  utangResData = utangRes.data

  await activeClient.from('sync').insert({
    store_id: sid,
    pos_id: firstPosId,
    entity_type: 'utang',
    status: 'synced',
    created_at: createdAt,
    synced_at: createdAt,
  }).catch(() => {})
  }

  const creditPrincipalCentavos = totalCentavos - cleanInitialCentavos

  const saleRecord = {
    id: firstSale.sale_id,
    serverSaleId: firstSale.sale_id,
    utangId: utangResData.utang_id,
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    operationId,
    createdAt,
    receiptNumber,
    serverReceiptNumber: receiptNumber,
    subtotalCentavos,
    discountCentavos,
    totalCentavos,
    paymentMethod: 'credit',
    amountReceivedCentavos: effectiveTenderedCentavos,
    changeCentavos,
    customerId: String(utangResData.utang_id),
    customerName: resolvedCustomerName || 'Customer',
    initialPaymentCentavos: cleanInitialCentavos,
    initialPaymentMethod: cleanInitialCentavos > 0 ? cleanMethod : null,
    initialPaymentReference: cleanInitialCentavos > 0 && cleanMethod === 'gcash' ? cleanRef : '',
    creditPrincipalCentavos,
    dueOn: dueOn || null,
    cashier: { ...(cashier || {}), id: scope.userId },
    store: { ...(store || {}), id: scope.storeId },
    items: resolvedItems,
    syncStatus: 'SYNCED',
  }

  await applyLocalSaleMirror({ scope, saleRecord, deductions })
  emitLocalMutation('utang')
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
  }
  return saleRecord
}

export async function recordUtangPayment({
  user,
  utangId = null,
  customerId,
  customerName = 'Customer',
  amountCentavos,
  method = 'cash',
  reference = '',
  confirmed = false,
  previousOutstandingCentavos = null,
  operationId = createSecureUuid(),
  client = supabase,
  allowHosted,
  now = new Date(),
}) {
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const scope = getLocalScope(user)
  if (!isHostedSyncEnabled({ allowHosted })) {
    throw new Error('Utang payments require an online connection and an active shared database service. Local-only mode cannot keep balances consistent across devices.')
  }
  if (!isOnline() || !activeClient?.from) {
    throw new Error('Utang payments require an active internet connection and server confirmation so balances cannot diverge across devices.')
  }
  const targetUtangId = utangId ?? (isEntityId(customerId) ? customerId : null)
  if (!isEntityId(targetUtangId) && !String(customerName || '').trim()) {
    throw new Error('Select a valid synced customer before recording an Utang payment.')
  }
  if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) {
    throw new Error('Enter a valid payment amount greater than zero.')
  }
  const cleanMethod = String(method || 'cash').toLowerCase()
  if (!['cash', 'gcash'].includes(cleanMethod)) {
    throw new Error('Payment method must be Cash or GCash.')
  }
  const cleanRef = String(reference || '').trim()
  if (cleanMethod === 'gcash' && (!cleanRef || !confirmed)) {
    throw new Error('Enter and confirm the GCash reference number before collecting payment.')
  }

  const device = await ensureRegisteredStoreDevice({ user, client: activeClient, allowHosted: true })
  const deviceId = device?.deviceId
  if (!isEntityId(deviceId)) {
    throw new Error('Register this device before recording Utang payments.')
  }

  const sid = toDbId(scope.storeId)
  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString()

  let query = activeClient
    .from('utang')
    .select('utang_id,sale_id,customer_name,contact_number,principal_amount,paid_amount,status,sales!inner(sale_id,pos_id,pos!inner(store_id))')
    .eq('sales.pos.store_id', sid)
    .in('status', ['unpaid', 'partial'])
    .order('utang_id', { ascending: true })

  if (isEntityId(targetUtangId)) {
    query = query.eq('utang_id', toDbId(targetUtangId))
  } else {
    query = query.eq('customer_name', String(customerName).trim())
  }

  const { data: openRows, error: fetchError } = await query
  if (fetchError) {
    throw mapCollectCreditError(fetchError)
  }

  const rows = Array.isArray(openRows) ? openRows : []
  if (!rows.length) {
    throw mapCollectCreditError(new Error('Customer unavailable'))
  }

  const totalOutstandingCentavos = rows.reduce((sum, row) => {
    const remaining = Math.max(0, toCentavosSafe(row.principal_amount) - toCentavosSafe(row.paid_amount))
    return sum + remaining
  }, 0)

  if (amountCentavos > totalOutstandingCentavos) {
    throw mapCollectCreditError(new Error('Payment exceeds outstanding balance.'))
  }

  let remainingToApply = amountCentavos
  let lastUpdated = null
  let posIdForSync = null

  for (const row of rows) {
    if (remainingToApply <= 0) break
    const principalCentavos = toCentavosSafe(row.principal_amount)
    const paidCentavos = toCentavosSafe(row.paid_amount)
    const openCentavos = Math.max(0, principalCentavos - paidCentavos)
    if (openCentavos <= 0) continue

    const appliedCentavos = Math.min(remainingToApply, openCentavos)
    const nextPaidCentavos = paidCentavos + appliedCentavos
    const nextStatus = nextPaidCentavos >= principalCentavos ? 'paid' : 'partial'
    remainingToApply -= appliedCentavos

    const { data: updated, error: updateError } = await activeClient
      .from('utang')
      .update({
        paid_amount: pesosNumber(nextPaidCentavos),
        payment_amount: pesosNumber(appliedCentavos),
        payment_method: cleanMethod,
        reference_number: cleanMethod === 'gcash' ? cleanRef : null,
        paid_at: createdAt,
        status: nextStatus,
        updated_at: createdAt,
      })
      .eq('utang_id', row.utang_id)
      .select('*')
      .single()

    if (updateError || !updated) {
      throw mapCollectCreditError(updateError || new Error('Utang payment could not be confirmed by the server.'))
    }
    lastUpdated = updated
    if (posIdForSync == null) posIdForSync = row.sales?.pos_id ?? null
  }

  if (!lastUpdated) {
    throw mapCollectCreditError(new Error('Utang payment could not be confirmed by the server.'))
  }

  await activeClient.from('sync').insert({
    store_id: sid,
    pos_id: posIdForSync,
    entity_type: 'utang',
    status: 'synced',
    created_at: createdAt,
    synced_at: createdAt,
  }).catch(() => {})
  emitLocalMutation('utang')

  const remainingOutstandingCentavos = Math.max(0, totalOutstandingCentavos - amountCentavos)
  const paymentId = lastUpdated.utang_id

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
  }

  return {
    paymentId,
    utangId: paymentId,
    receiptNumber: `UP-${String(paymentId).slice(-6).toUpperCase()}`,
    operationId,
    customerId: customerId ?? String(paymentId),
    customerName: lastUpdated.customer_name || customerName,
    customerContact: fromDbPhMobile(lastUpdated.contact_number) || '',
    amountCentavos,
    method: cleanMethod,
    reference: cleanMethod === 'gcash' ? cleanRef : '',
    previousOutstandingCentavos: Number.isSafeInteger(previousOutstandingCentavos)
      ? previousOutstandingCentavos
      : totalOutstandingCentavos,
    remainingOutstandingCentavos,
    createdAt,
  }
}
