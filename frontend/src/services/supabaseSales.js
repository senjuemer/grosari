import { createExpressSyncClient, shouldUseExpressSyncClient } from './expressSyncClient'
import { supabase } from './supabase'
import { isEntityId } from '../database/deviceIdentity'
import { calculateDiscount } from '../utils/currency'
import { lineSubtotal } from '../utils/units'

function toDbId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : value.trim()
  }
  return value
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100
}

function roundQty(value) {
  return Math.round(Number(value || 0) * 1000) / 1000
}

export async function completeSupabaseSale({
  user,
  deviceId,
  operationId,
  cart,
  payment,
  client = supabase,
}) {
  if (!user?.storeId || !['owner', 'cashier'].includes(user.storeRole)) {
    throw new Error('An active Owner or Cashier store membership is required for checkout.')
  }
  if (!isEntityId(deviceId)) {
    throw new Error('A valid device ID is required for Supabase checkout.')
  }
  if (!isEntityId(operationId)) {
    throw new Error('A valid idempotency key is required for Supabase checkout.')
  }
  if (!Array.isArray(cart?.items) || cart.items.length < 1 || cart.items.length > 200) {
    throw new Error('Checkout requires between 1 and 200 sale items.')
  }
  if (!['cash', 'gcash', 'credit'].includes(payment?.method)) {
    throw new Error('Choose a supported payment method.')
  }

  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const sid = toDbId(user.storeId)
  const uid = user.id != null ? toDbId(user.id) : null
  const nowIso = new Date().toISOString()
  const receiptNumber = `R-${nowIso.slice(0, 10).replaceAll('-', '')}-${String(operationId).slice(-6).toUpperCase()}`

  const subtotalCentavos = cart.items.reduce((sum, item) => sum + lineSubtotal(item), 0)
  const discountCentavos = calculateDiscount(subtotalCentavos, cart.discount)
  const totalCentavos = Math.max(0, subtotalCentavos - discountCentavos)
  const subtotal = roundMoney(subtotalCentavos / 100)
  const discountAmount = roundMoney(discountCentavos / 100)
  const totalAmount = roundMoney(totalCentavos / 100)
  const tendered = roundMoney((payment.method === 'cash' ? payment.amountReceivedCentavos : totalCentavos) / 100)
  const changeAmount = payment.method === 'cash' ? roundMoney(Math.max(0, tendered - totalAmount)) : 0

  if (activeClient.isExpressSyncClient) {
    const rpcPayload = {
      paymentMethod: payment.method,
      discountType: cart.discount?.type === 'percent' ? 'percent' : 'fixed',
      discountAmount,
      amountTendered: tendered,
      gcashReference: payment.method === 'gcash' ? (payment.reference?.trim() || null) : null,
      receiptNumber,
      items: cart.items.map((item) => ({
        product_id: toDbId(item.productId ?? item.unitId),
        name: item.name,
        unit_label: item.unitLabel || 'Piece',
        quantity: item.quantity,
        conversion_factor: Number(item.conversionFactor || 1),
        unit_price: roundMoney(Number(item.unitPriceCentavos || 0) / 100),
        base_unit_cost: item.baseCostCentavos != null ? roundMoney(item.baseCostCentavos / 100) : null,
      })),
    }
    const { data, error } = await activeClient.rpc('complete_sale', {
      target_store: sid,
      device: deviceId,
      operation: operationId,
      payload: rpcPayload,
    })
    if (error || !data?.sale_id) {
      throw new Error(`Supabase checkout failed: ${error?.message || 'Checkout could not be confirmed'}`)
    }
    return data
  }

  let firstSale = null
  let firstPosId = null

  for (const item of cart.items) {
    const pid = toDbId(item.productId ?? item.unitId)
    if (!isEntityId(pid) || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error('Checkout contains an invalid item quantity or product ID.')
    }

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
        throw new Error(`Supabase checkout failed: ${insertedPos.error?.message || 'POS link failed'}`)
      }
      posId = insertedPos.data.pos_id
    }
    if (firstPosId == null) firstPosId = posId

    const factor = Number(item.conversionFactor || 1)
    const baseQty = roundQty(item.quantity * factor)
    const unitPrice = roundMoney(Number(item.unitPriceCentavos || 0) / 100)
    const lineTotal = roundMoney(item.quantity * unitPrice)

    const saleRes = await activeClient
      .from('sales')
      .insert({
        pos_id: posId,
        receipt_number: receiptNumber,
        product_name_snapshot: String(item.name || 'Item').slice(0, 160),
        unit_label_snapshot: String(item.unitLabel || 'Piece').slice(0, 40),
        quantity: item.quantity,
        conversion_factor: factor,
        base_quantity: baseQty,
        unit_price: unitPrice,
        base_unit_cost_snapshot: item.baseCostCentavos != null ? roundMoney(item.baseCostCentavos / 100) : null,
        line_total: lineTotal,
        subtotal,
        discount_type: cart.discount?.type === 'percent' ? 'percent' : 'fixed',
        discount_amount: discountAmount,
        total_amount: totalAmount,
        amount_tendered: tendered,
        change_amount: changeAmount,
        payment_method: payment.method,
        gcash_reference: payment.method === 'gcash' ? (payment.reference?.trim() || null) : null,
        status: 'completed',
        created_at: nowIso,
      })
      .select('*')
      .single()

    if (saleRes.error || !saleRes.data) {
      throw new Error(`Supabase checkout failed: ${saleRes.error?.message || 'Sale insert failed'}`)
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
        .update({ quantity: nextQty, updated_at: nowIso })
        .eq('inventory_id', invRes.data.inventory_id)
        .eq('store_id', sid)
    }
  }

  await activeClient.from('sync').insert({
    store_id: sid,
    pos_id: firstPosId,
    entity_type: 'sale',
    status: 'synced',
    created_at: nowIso,
    synced_at: nowIso,
  }).catch(() => {})

  return {
    status: 'applied',
    sale_id: firstSale.sale_id,
    receipt_number: receiptNumber,
    total: totalAmount.toFixed(2),
  }
}
