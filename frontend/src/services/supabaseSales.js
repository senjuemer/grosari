import { supabase } from './supabase'
import { calculateDiscount } from '../utils/currency'
import { lineSubtotal } from '../utils/units'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function requiredUuid(value, label) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new Error(`A valid ${label} UUID is required for Supabase checkout.`)
  }
}

function toPesos(centavos) {
  if (!Number.isSafeInteger(centavos) || centavos < 0) {
    throw new Error('Checkout contains an invalid amount.')
  }
  return (centavos / 100).toFixed(2)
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
  requiredUuid(deviceId, 'device')
  requiredUuid(operationId, 'idempotency key')
  if (!Array.isArray(cart?.items) || cart.items.length < 1 || cart.items.length > 200) {
    throw new Error('Checkout requires between 1 and 200 sale items.')
  }
  if (!['cash', 'gcash', 'credit'].includes(payment?.method)) {
    throw new Error('Choose a supported payment method.')
  }

  const subtotalCentavos = cart.items.reduce((sum, item) => sum + lineSubtotal(item), 0)
  const discountCentavos = calculateDiscount(subtotalCentavos, cart.discount)
  const items = cart.items.map((item) => {
    requiredUuid(item.unitId, 'product unit')
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error('Checkout contains an invalid item quantity.')
    }
    return {
      unit_id: item.unitId,
      quantity: item.quantity,
      expected_price: toPesos(item.unitPriceCentavos),
    }
  })

  const payload = {
    items,
    payment_method: payment.method,
    discount: toPesos(discountCentavos),
    tendered: toPesos(payment.method === 'cash' ? payment.amountReceivedCentavos : subtotalCentavos - discountCentavos),
    occurred_at: new Date().toISOString(),
  }
  if (payment.method === 'gcash') {
    payload.reference = payment.reference?.trim()
    payload.confirmed = payment.confirmed === true
  }
  if (payment.method === 'credit') {
    payload.customer_id = payment.customerId
    payload.due_on = payment.dueOn || null
  }

  const { data, error } = await client.rpc('complete_sale', {
    target_store: user.storeId,
    device: deviceId,
    operation: operationId,
    payload,
  })
  if (error) throw new Error(`Supabase checkout failed: ${error.message}`)
  if (!data || data.status !== 'applied' || !data.sale_id || !data.receipt_number) {
    throw new Error('Supabase checkout returned an invalid transaction result.')
  }
  return data
}
