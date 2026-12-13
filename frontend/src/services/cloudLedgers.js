import { addScopedRecord, db, deleteScopedRecord, getStoreAppRecords, updateScopedRecord } from '../database/localDb'
import { belongsToScope, createSecureUuid, getLocalScope } from '../database/localScope'
import { supabase } from './supabase'
import { isHostedSyncEnabled } from './sync'

function toCentavosSafe(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

function pesosString(centavos) {
  return Number((Number(centavos || 0) / 100).toFixed(2))
}

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

export const DUPLICATE_GCASH_REFERENCE_MESSAGE = 'This GCash reference number has already been recorded. Please review the existing transaction.'

export function normalizeGcashReference(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase()
}

export function isDuplicateGcashError(error) {
  if (!error) return false
  if (String(error.code || '') === '23505') return true
  const msg = String(error.message || error.details || error.hint || error || '')
  return /DUPLICATE_GCASH_REFERENCE|gcash_transactions_store_id_reference_key|duplicate key/i.test(msg)
}

export async function syncGcashRecordToCloud({ record, user, client = supabase, allowHosted } = {}) {
  if (!record || !user?.storeId || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !client?.rpc) {
    return { status: 'pending', record }
  }
  const scope = user?.scopeKey ? user : getLocalScope(user)
  if (
    (record.storeId && record.storeId !== scope.storeId)
    || (record.userId && record.userId !== scope.userId)
    || (record.scopeKey && !belongsToScope(record, scope))
  ) {
    return { status: 'pending', error: 'Account scope mismatch', record }
  }
  const canMutateLocal = record.id !== undefined && (!record.scopeKey || belongsToScope(record, scope))
  const operationId = record.operationId || createSecureUuid()
  try {
    const { data, error } = await client.rpc('record_gcash_transaction', {
      target_store: scope.storeId,
      operation: operationId,
      payload: {
        kind: record.kind,
        customer_name: record.name,
        phone: record.phone || '',
        principal: pesosString(record.amountCentavos),
        service_fee: pesosString(record.serviceFeeCentavos || 0),
        reference: record.reference,
        occurred_at: record.transactionAt || record.createdAt,
      },
    })
    if (error) {
      if (isDuplicateGcashError(error)) {
        if (canMutateLocal && record.syncStatus !== 'SYNCED') {
          await deleteScopedRecord('appRecords', record.id, scope).catch(() => {})
        }
        return {
          status: 'duplicate',
          code: 'DUPLICATE_GCASH_REFERENCE',
          error: DUPLICATE_GCASH_REFERENCE_MESSAGE,
          record,
        }
      }
      return { status: 'pending', error: error.message || 'Cloud sync deferred', record }
    }
    if (!data?.id) {
      return { status: 'pending', error: 'Cloud sync deferred', record }
    }
    const patch = { serverId: data.id, operationId, syncStatus: 'SYNCED' }
    if (canMutateLocal) {
      await updateScopedRecord('appRecords', record.id, patch, scope).catch(() => {})
    }
    return { status: 'synced', record: { ...record, ...patch } }
  } catch (err) {
    if (isDuplicateGcashError(err)) {
      if (canMutateLocal && record.syncStatus !== 'SYNCED') {
        await deleteScopedRecord('appRecords', record.id, scope).catch(() => {})
      }
      return {
        status: 'duplicate',
        code: 'DUPLICATE_GCASH_REFERENCE',
        error: DUPLICATE_GCASH_REFERENCE_MESSAGE,
        record,
      }
    }
    return { status: 'pending', error: err?.message, record }
  }
}

export async function saveStoreCustomer({ user, name, contact = '', address = '', creditLimitCentavos = null, id = null, client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  const cleanName = String(name || '').trim()
  if (!cleanName) throw new Error('Customer name is required.')
  const now = new Date().toISOString()
  const operationId = createSecureUuid()
  const normalizedCreditLimit = Number.isSafeInteger(creditLimitCentavos) && creditLimitCentavos >= 0 ? creditLimitCentavos : null
  const localRecord = {
    operationId,
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    scopeKey: scope.scopeKey,
    type: 'customer',
    name: cleanName,
    contact: String(contact || '').trim(),
    address: String(address || '').trim(),
    ...(normalizedCreditLimit !== null ? { creditLimitCentavos: normalizedCreditLimit } : {}),
    createdAt: now,
    status: 'recorded',
    syncStatus: 'PENDING_SYNC',
    ...(isUuid(id) ? { serverId: id } : {}),
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && client?.rpc) {
    try {
      const { data, error } = await client.rpc('upsert_store_customer', {
        target_store: scope.storeId,
        payload: {
          ...(isUuid(id) ? { id } : {}),
          operation_id: operationId,
          name: cleanName,
          contact: localRecord.contact,
          address: localRecord.address,
          ...(normalizedCreditLimit !== null ? { credit_limit: pesosString(normalizedCreditLimit) } : {}),
        },
      })
      if (!error && data?.id) {
        const patch = { serverId: data.id, syncStatus: 'SYNCED' }
        await updateScopedRecord('appRecords', localRecord.id, patch, scope).catch(() => { })
        return { ...localRecord, ...patch }
      }
    } catch {
      /* retain PENDING_SYNC offline */
    }
  }
  return localRecord
}

export async function saveStoreEload({ user, network, mobileNumber, amountCentavos, costCentavos = null, reference = '', client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  const cleanMobile = String(mobileNumber || '').trim()
  const cleanNetwork = String(network || 'Globe').trim() || 'Globe'
  if (!cleanMobile) throw new Error('Mobile number is required.')
  if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) throw new Error('Enter a valid load amount greater than zero.')

  const now = new Date().toISOString()
  const operationId = createSecureUuid()
  const localRecord = {
    operationId,
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    scopeKey: scope.scopeKey,
    type: 'eload',
    kind: cleanNetwork,
    name: cleanMobile,
    amountCentavos,
    ...(Number.isSafeInteger(costCentavos) && costCentavos >= 0 ? { costCentavos } : {}),
    reference: String(reference || '').trim(),
    createdAt: now,
    status: 'recorded',
    syncStatus: 'PENDING_SYNC',
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && client?.rpc) {
    try {
      const { data, error } = await client.rpc('record_eload_transaction', {
        target_store: scope.storeId,
        operation: operationId,
        payload: {
          network: cleanNetwork,
          mobile_number: cleanMobile,
          amount: pesosString(amountCentavos),
          ...(Number.isSafeInteger(costCentavos) && costCentavos >= 0 ? { cost: pesosString(costCentavos) } : {}),
          reference: localRecord.reference,
        },
      })
      if (!error && data?.id) {
        const patch = { serverId: data.id, syncStatus: 'SYNCED' }
        await updateScopedRecord('appRecords', localRecord.id, patch, scope).catch(() => { })
        return { ...localRecord, ...patch }
      }
    } catch {
      /* retain PENDING_SYNC offline */
    }
  }
  return localRecord
}

export async function saveStoreExpense({ user, category = 'Other', description, amountCentavos, note = '', incurredOn = null, client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  if (scope.storeRole !== 'owner') throw new Error('Only a Store Owner can record store expenses.')
  const cleanDesc = String(description || '').trim()
  const cleanCategory = String(category || 'Other').trim() || 'Other'
  if (!cleanDesc) throw new Error('Expense description is required.')
  if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) throw new Error('Enter a valid expense amount greater than zero.')

  const now = new Date().toISOString()
  const operationId = createSecureUuid()
  const localRecord = {
    operationId,
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    scopeKey: scope.scopeKey,
    type: 'expense',
    kind: cleanCategory,
    name: cleanDesc,
    amountCentavos,
    note: String(note || '').trim(),
    incurredOn: incurredOn || null,
    createdAt: now,
    status: 'recorded',
    syncStatus: 'PENDING_SYNC',
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && client?.rpc) {
    try {
      const { data, error } = await client.rpc('record_store_expense', {
        target_store: scope.storeId,
        operation: operationId,
        payload: {
          category: cleanCategory,
          description: cleanDesc,
          amount: pesosString(amountCentavos),
          ...(incurredOn ? { incurred_on: incurredOn } : {}),
        },
      })
      if (!error && data?.id) {
        const patch = { serverId: data.id, syncStatus: 'SYNCED' }
        await updateScopedRecord('appRecords', localRecord.id, patch, scope).catch(() => { })
        return { ...localRecord, ...patch }
      }
    } catch {
      /* retain PENDING_SYNC offline */
    }
  }
  return localRecord
}

export async function removeLocalUnsyncedRecord({ user, id }) {
  const scope = getLocalScope(user)
  const existing = await db.appRecords.get(id)
  if (!existing || existing.storeId !== scope.storeId) return false
  if (existing.serverId || existing.syncStatus === 'SYNCED') {
    throw new Error('Cloud-confirmed records are preserved for financial and customer audit integrity.')
  }
  await deleteScopedRecord('appRecords', id, scope)
  return true
}

export async function flushPendingLedgerRecords({ user, client = supabase, allowHosted } = {}) {
  if (!user?.storeId || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !client?.rpc) {
    return { synced: 0 }
  }
  const scope = getLocalScope(user)
  const pendingRows = (await db.appRecords
    .where('scopeKey')
    .equals(scope.scopeKey)
    .toArray())
    .filter((row) =>
      belongsToScope(row, scope)
      && row.syncStatus !== 'SYNCED'
      && !row.serverId
      && ['customer', 'gcash', 'eload', 'expense'].includes(row.type))

  let synced = 0
  for (const row of pendingRows) {
    if (row.type === 'customer') {
      const operationId = row.operationId || createSecureUuid()
      if (!row.operationId) {
        await updateScopedRecord('appRecords', row.id, { operationId }, scope).catch(() => {})
      }
      const { data, error } = await client.rpc('upsert_store_customer', {
        target_store: scope.storeId,
        payload: {
          ...(isUuid(row.serverId) ? { id: row.serverId } : {}),
          operation_id: operationId,
          name: row.name,
          contact: row.contact || '',
          address: row.address || '',
          ...(Number.isSafeInteger(row.creditLimitCentavos) && row.creditLimitCentavos >= 0
            ? { credit_limit: pesosString(row.creditLimitCentavos) }
            : {}),
        },
      }).catch(() => ({ error: true }))
      if (!error && data?.id) {
        await updateScopedRecord('appRecords', row.id, { serverId: data.id, operationId, syncStatus: 'SYNCED' }, scope).catch(() => { })
        synced += 1
      }
    } else if (row.type === 'gcash') {
      const res = await syncGcashRecordToCloud({ record: row, user: scope, client, allowHosted: true })
      if (res.status === 'synced') synced += 1
    } else if (row.type === 'eload' && row.amountCentavos > 0) {
      const operationId = row.operationId || createSecureUuid()
      const { data, error } = await client.rpc('record_eload_transaction', {
        target_store: scope.storeId,
        operation: operationId,
        payload: {
          network: row.kind || 'Globe',
          mobile_number: row.name,
          amount: pesosString(row.amountCentavos),
          ...(Number.isSafeInteger(row.costCentavos) && row.costCentavos >= 0 ? { cost: pesosString(row.costCentavos) } : {}),
          reference: row.reference || '',
        },
      }).catch(() => ({ error: true }))
      if (!error && data?.id) {
        await updateScopedRecord('appRecords', row.id, { serverId: data.id, operationId, syncStatus: 'SYNCED' }, scope).catch(() => { })
        synced += 1
      }
    } else if (row.type === 'expense' && scope.storeRole === 'owner' && row.amountCentavos > 0) {
      const operationId = row.operationId || createSecureUuid()
      const { data, error } = await client.rpc('record_store_expense', {
        target_store: scope.storeId,
        operation: operationId,
        payload: {
          category: row.kind || 'Other',
          description: row.name,
          amount: pesosString(row.amountCentavos),
          ...(row.incurredOn ? { incurred_on: row.incurredOn } : {}),
        },
      }).catch(() => ({ error: true }))
      if (!error && data?.id) {
        await updateScopedRecord('appRecords', row.id, { serverId: data.id, operationId, syncStatus: 'SYNCED' }, scope).catch(() => { })
        synced += 1
      }
    }
  }
  return { synced }
}

export async function loadMergedLedgerRecords({ user, type, client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  const localRows = await getStoreAppRecords(user, type)
  const merged = new Map()

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && client?.from) {
    try {
      if (type === 'customer') {
        const { data } = await client
          .from('customers')
          .select('id, store_id, operation_id, name, contact, address, credit_limit, archived_at, created_at')
          .eq('store_id', scope.storeId)
        for (const c of data || []) {
          if (c.store_id !== scope.storeId || c.archived_at) continue
          merged.set(c.id, {
            id: c.id,
            serverId: c.id,
            ...(c.operation_id ? { operationId: c.operation_id } : {}),
            type: 'customer',
            name: c.name,
            contact: c.contact || '',
            address: c.address || '',
            creditLimitCentavos: c.credit_limit != null ? toCentavosSafe(c.credit_limit) : null,
            createdAt: c.created_at,
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
      } else if (type === 'gcash') {
        const primary = await client
          .from('gcash')
          .select('id, store_id, operation_id, tx_type, customer_name, mobile_number, principal_amount, service_fee, reference_number, occurred_at, actor_id, created_at')
          .eq('store_id', scope.storeId)
        const rows = !primary.error && Array.isArray(primary.data)
          ? primary.data
          : (await client
            .from('gcash_transactions')
            .select('id, store_id, operation_id, kind, customer_name, phone, principal, service_fee, reference, occurred_at, recorded_by, created_at')
            .eq('store_id', scope.storeId)).data || []
        for (const g of rows) {
          const actorId = g.actor_id || g.recorded_by || null
          if (g.store_id !== scope.storeId) continue
          const k = g.operation_id || g.id
          const kind = g.tx_type || g.kind
          merged.set(k, {
            id: g.id,
            serverId: g.id,
            operationId: g.operation_id,
            actorId,
            type: 'gcash',
            kind: kind === 'cash_in' ? 'cash-in' : 'cash-out',
            name: g.customer_name,
            phone: g.mobile_number ?? g.phone ?? '',
            amountCentavos: toCentavosSafe(g.principal_amount ?? g.principal),
            serviceFeeCentavos: toCentavosSafe(g.service_fee),
            reference: g.reference_number ?? g.reference ?? '',
            transactionAt: g.occurred_at || g.created_at,
            createdAt: g.created_at,
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
      } else if (type === 'eload') {
        const isOwner = scope.storeRole === 'owner'
        const primary = await client
          .from('eload')
          .select('id, store_id, operation_id, network, mobile_number, total_charged, load_amount, service_fee, reference_number, actor_id, created_at')
          .eq('store_id', scope.storeId)
        const rows = !primary.error && Array.isArray(primary.data)
          ? primary.data
          : (await client
            .from('eload_transactions')
            .select('id, store_id, operation_id, network, mobile_number, amount, cost, reference, recorded_by, created_at')
            .eq('store_id', scope.storeId)).data || []
        for (const e of rows) {
          const actorId = e.actor_id || e.recorded_by || null
          if (e.store_id !== scope.storeId) continue
          if (!isOwner && actorId !== scope.userId) continue
          const k = e.operation_id || e.id
          merged.set(k, {
            id: e.id,
            serverId: e.id,
            operationId: e.operation_id,
            actorId,
            type: 'eload',
            kind: e.network,
            name: e.mobile_number,
            amountCentavos: toCentavosSafe(e.total_charged ?? e.amount),
            costCentavos: toCentavosSafe(e.load_amount ?? e.cost),
            reference: e.reference_number ?? e.reference ?? '',
            createdAt: e.created_at,
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
      } else if (type === 'expense' && scope.storeRole === 'owner') {
        const { data } = await client
          .from('expenses')
          .select('id, store_id, operation_id, category, description, amount, incurred_on, voided_at, created_at')
          .eq('store_id', scope.storeId)
        for (const ex of data || []) {
          if (ex.store_id !== scope.storeId || ex.voided_at) continue
          const k = ex.operation_id || ex.id
          merged.set(k, {
            id: ex.id,
            serverId: ex.id,
            operationId: ex.operation_id,
            type: 'expense',
            kind: ex.category,
            name: ex.description,
            amountCentavos: toCentavosSafe(ex.amount),
            createdAt: ex.incurred_on ? `${ex.incurred_on}T12:00:00+08:00` : ex.created_at,
            syncStatus: 'SYNCED',
            source: 'cloud',
          })
        }
      }
    } catch {
      /* retain local view offline */
    }
  }

  const cloudOperationIds = new Set(
    [...merged.values()].map((item) => item.operationId).filter(Boolean),
  )

  for (const row of localRows) {
    if (row.operationId && cloudOperationIds.has(row.operationId)) continue
    const key = type === 'customer'
      ? (row.serverId || row.operationId || `local:${row.id}`)
      : (row.operationId || row.serverId || `local:${row.id}`)
    if (!merged.has(key)) {
      merged.set(key, {
        ...row,
        syncStatus: row.syncStatus || (row.serverId ? 'SYNCED' : 'PENDING_SYNC'),
        source: row.serverId ? 'cloud' : 'local',
      })
    }
  }

  return [...merged.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
}

export async function loadMergedUtangRecords({ user, client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  const [localUtang, mergedCustomers] = await Promise.all([
    getStoreAppRecords(user, 'utang'),
    loadMergedLedgerRecords({ user, type: 'customer', client, allowHosted }),
  ])
  const customerById = new Map(mergedCustomers.map((c) => [c.id, c]))
  const records = [...localUtang]

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && client?.from) {
    try {
      const [debtsRes, paysRes, allocRes] = await Promise.all([
        client.from('credit_transactions').select('id, store_id, customer_id, sale_id, principal, due_on, created_at').eq('store_id', scope.storeId),
        client.from('credit_payments').select('id, store_id, customer_id, operation_id, amount, method, reference, received_by, created_at').eq('store_id', scope.storeId),
        client.from('credit_allocations').select('credit_transaction_id, credit_payment_id, amount').eq('store_id', scope.storeId),
      ])

      const saleIds = [...new Set((debtsRes.data || []).map((t) => t.sale_id).filter(Boolean))]
      const salesById = new Map()
      const itemsBySaleId = new Map()
      const paymentsBySaleId = new Map()

      if (saleIds.length > 0) {
        const [salesRes, itemsRes, salePayRes] = await Promise.all([
          client.from('sales').select('id, receipt_number, subtotal, discount, total, cashier_id, cashier_snapshot, store_snapshot, client_occurred_at, sold_at').eq('store_id', scope.storeId).in('id', saleIds),
          client.from('sale_items').select('id, sale_id, variant_id, product_unit_id, product_name, unit_name, quantity, conversion_factor, unit_price, line_total').eq('store_id', scope.storeId).in('sale_id', saleIds),
          client.from('payments').select('id, sale_id, method, amount, tendered, change, reference').eq('store_id', scope.storeId).in('sale_id', saleIds),
        ]).catch(() => [{ data: [] }, { data: [] }, { data: [] }])

        for (const s of salesRes?.data || []) {
          salesById.set(s.id, s)
        }
        for (const si of itemsRes?.data || []) {
          const list = itemsBySaleId.get(si.sale_id) || []
          list.push({
            key: si.id,
            productId: si.variant_id,
            unitId: si.product_unit_id,
            name: si.product_name,
            unitLabel: si.unit_name,
            quantity: Number(si.quantity),
            conversionFactor: Number(si.conversion_factor || 1),
            unitPriceCentavos: toCentavosSafe(si.unit_price),
            subtotalCentavos: toCentavosSafe(si.line_total),
          })
          itemsBySaleId.set(si.sale_id, list)
        }
        for (const sp of salePayRes?.data || []) {
          if (!paymentsBySaleId.has(sp.sale_id)) {
            paymentsBySaleId.set(sp.sale_id, sp)
          }
        }
      }

      const allocatedByTxId = new Map()
      for (const alloc of allocRes?.data || []) {
        allocatedByTxId.set(
          alloc.credit_transaction_id,
          (allocatedByTxId.get(alloc.credit_transaction_id) || 0) + toCentavosSafe(alloc.amount),
        )
      }

      for (const t of debtsRes.data || []) {
        if (t.store_id !== scope.storeId) continue
        const linkedSale = salesById.get(t.sale_id)
        const initialPay = paymentsBySaleId.get(t.sale_id)
        const principalCentavos = toCentavosSafe(t.principal)
        const initialPaymentCentavos = initialPay ? toCentavosSafe(initialPay.amount) : 0
        const saleTotalCentavos = linkedSale ? toCentavosSafe(linkedSale.total) : (principalCentavos + initialPaymentCentavos)
        const allocatedCentavos = allocatedByTxId.get(t.id) || 0
        records.push({
          id: t.id,
          saleId: t.sale_id,
          receiptNumber: linkedSale?.receipt_number || `R-${t.sale_id}`,
          type: 'utang',
          kind: 'debt',
          customerId: t.customer_id,
          name: customerById.get(t.customer_id)?.name || 'Customer',
          amountCentavos: principalCentavos,
          creditPrincipalCentavos: principalCentavos,
          saleTotalCentavos,
          subtotalCentavos: linkedSale ? toCentavosSafe(linkedSale.subtotal) : saleTotalCentavos,
          discountCentavos: linkedSale ? toCentavosSafe(linkedSale.discount) : 0,
          initialPaymentCentavos,
          initialPaymentMethod: initialPay?.method || null,
          initialPaymentReference: initialPay?.reference || '',
          amountReceivedCentavos: initialPay ? toCentavosSafe(initialPay.tendered) : 0,
          changeCentavos: initialPay ? toCentavosSafe(initialPay.change) : 0,
          paidCentavos: Math.min(principalCentavos, allocatedCentavos),
          items: itemsBySaleId.get(t.sale_id) || [],
          cashier: linkedSale?.cashier_snapshot || null,
          actorId: linkedSale?.cashier_id || null,
          store: linkedSale?.store_snapshot || null,
          dueOn: t.due_on || null,
          createdAt: linkedSale?.client_occurred_at || t.created_at,
          source: 'cloud',
          syncStatus: 'SYNCED',
        })
      }
      for (const p of paysRes.data || []) {
        if (p.store_id !== scope.storeId) continue
        records.push({
          id: p.id,
          operationId: p.operation_id,
          type: 'utang',
          kind: 'payment',
          customerId: p.customer_id,
          name: customerById.get(p.customer_id)?.name || 'Customer',
          amountCentavos: toCentavosSafe(p.amount),
          method: p.method,
          reference: p.reference || '',
          actorId: p.received_by || null,
          createdAt: p.created_at,
          source: 'cloud',
          syncStatus: 'SYNCED',
        })
      }
    } catch {
      /* retain local records offline */
    }
  }

  return {
    records: records.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
    customers: mergedCustomers.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))),
  }
}
