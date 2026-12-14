import { addScopedRecord, db, deleteScopedRecord, getStoreAppRecords, updateScopedRecord } from '../database/localDb'
import { belongsToScope, createSecureUuid, getLocalScope } from '../database/localScope'
import { isEntityId } from '../database/deviceIdentity'
import { fromDbPhMobile, toDbPhMobile } from '../utils/phMobile'
import { createExpressSyncClient, emitLocalMutation, shouldUseExpressSyncClient } from './expressSyncClient'
import { supabase } from './supabase'
import { isHostedSyncEnabled } from './sync'

function toDbId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : value.trim()
  }
  return value
}

function toCentavosSafe(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

function pesosNumber(centavos) {
  return Number((Number(centavos || 0) / 100).toFixed(2))
}

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

export const DUPLICATE_GCASH_REFERENCE_MESSAGE = 'This GCash reference number has already been recorded. Please review the existing transaction.'

export function normalizeGcashReference(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase()
}

export function isDuplicateGcashError(error) {
  if (!error) return false
  if (String(error.code || '') === '23505') return true
  const msg = String(error.message || error.details || error.hint || error || '')
  return /DUPLICATE_GCASH_REFERENCE|reference_number|duplicate key/i.test(msg)
}

export async function syncGcashRecordToCloud({ record, user, client = supabase, allowHosted } = {}) {
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  if (!record || !user?.storeId || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !activeClient?.from) {
    return { status: 'pending', record }
  }
  const scope = user?.scopeKey ? user : getLocalScope(user)
  if (
    (record.storeId && String(record.storeId) !== scope.storeId)
    || (record.userId && String(record.userId) !== scope.userId)
    || (record.scopeKey && !belongsToScope(record, scope))
  ) {
    return { status: 'pending', error: 'Account scope mismatch', record }
  }
  const canMutateLocal = record.id !== undefined && (!record.scopeKey || belongsToScope(record, scope))
  const operationId = record.operationId || createSecureUuid()
  const nowIso = new Date().toISOString()

  try {
    const cleanRef = String(record.reference || '').trim().slice(0, 64)
    let existingRef = null
    try {
      const precheck = await activeClient
        .from('gcash')
        .select('gcash_id')
        .eq('reference_number', cleanRef)
        .limit(1)
        .maybeSingle()
      existingRef = precheck?.data ?? null
    } catch {
      existingRef = null
    }

    if (existingRef?.gcash_id) {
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

    const dbMobile = record.phone ? toDbPhMobile(record.phone) : null
    const option = String(record.kind || 'cash-in').toLowerCase().replace('-', '_') === 'cash_out' ? 'cash_out' : 'cash_in'
    const { data, error } = await activeClient
      .from('gcash')
      .insert({
        option,
        customer_name: String(record.name || 'Customer').trim().slice(0, 120),
        mobile_number: dbMobile,
        principal_amount: pesosNumber(record.amountCentavos),
        service_fee: pesosNumber(record.serviceFeeCentavos || 0),
        reference_number: cleanRef,
        occurred_at: record.transactionAt || record.createdAt || nowIso,
        created_at: nowIso,
        ...(activeClient.isExpressSyncClient ? { operation_id: operationId } : {}),
      })
      .select('*')
      .single()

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
    if (!data?.gcash_id) {
      return { status: 'pending', error: 'Cloud sync deferred', record }
    }

    await activeClient.from('sync').insert({
      store_id: toDbId(scope.storeId),
      pos_id: null,
      entity_type: 'gcash',
      status: 'synced',
      created_at: nowIso,
      synced_at: nowIso,
    }).catch(() => {})

    const patch = { serverId: data.gcash_id, operationId, syncStatus: 'SYNCED' }
    if (canMutateLocal) {
      await updateScopedRecord('appRecords', record.id, patch, scope).catch(() => {})
    }
    emitLocalMutation('gcash')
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

export async function saveStoreCustomer({ user, name, contact = '', address = '', creditLimitCentavos = null, id = null } = {}) {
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
    syncStatus: isHostedSyncEnabled() ? 'SYNCED' : 'PENDING_SYNC',
    ...(isEntityId(id) ? { serverId: id } : {}),
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)
  return localRecord
}

export async function saveStoreEload({ user, network, mobileNumber, promoName = '', amountCentavos, costCentavos = null, serviceFeeCentavos = 0, reference = '', client = supabase, allowHosted } = {}) {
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
    promoName: String(promoName || '').trim(),
    amountCentavos,
    ...(Number.isSafeInteger(costCentavos) && costCentavos >= 0 ? { costCentavos } : {}),
    serviceFeeCentavos: Number.isSafeInteger(serviceFeeCentavos) && serviceFeeCentavos >= 0 ? serviceFeeCentavos : 0,
    reference: String(reference || '').trim(),
    createdAt: now,
    status: 'recorded',
    syncStatus: 'PENDING_SYNC',
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)
  emitLocalMutation('eload')

  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && activeClient?.from) {
    try {
      const dbMobile = toDbPhMobile(cleanMobile)
      if (!dbMobile) return localRecord
      const { data, error } = await activeClient
        .from('eload')
        .insert({
          network: cleanNetwork.slice(0, 24),
          mobile_number: dbMobile,
          promo_name: localRecord.promoName ? localRecord.promoName.slice(0, 80) : null,
          load_amount: pesosNumber(amountCentavos),
          cost: Number.isSafeInteger(costCentavos) && costCentavos >= 0 ? pesosNumber(costCentavos) : 0,
          service_fee: pesosNumber(localRecord.serviceFeeCentavos),
          reference_number: localRecord.reference.slice(0, 64),
          created_at: now,
          ...(activeClient.isExpressSyncClient ? { operation_id: operationId } : {}),
        })
        .select('*')
        .single()
      if (!error && data?.eload_id) {
        await activeClient.from('sync').insert({
          store_id: toDbId(scope.storeId),
          pos_id: null,
          entity_type: 'eload',
          status: 'synced',
          created_at: now,
          synced_at: now,
        }).catch(() => {})
        const patch = { serverId: data.eload_id, syncStatus: 'SYNCED' }
        await updateScopedRecord('appRecords', localRecord.id, patch, scope).catch(() => {})
        return { ...localRecord, ...patch }
      }
    } catch {
      /* retain PENDING_SYNC offline */
    }
  }
  return localRecord
}

export async function saveStoreExpense({ user, category = 'Other', description, amountCentavos, note = '', incurredOn = null } = {}) {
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
    syncStatus: 'LOCAL_ONLY',
  }
  localRecord.id = await addScopedRecord('appRecords', localRecord, scope)
  return localRecord
}

export async function removeLocalUnsyncedRecord({ user, id }) {
  const scope = getLocalScope(user)
  const existing = await db.appRecords.get(id)
  if (!existing || String(existing.storeId) !== scope.storeId) return false
  if (existing.serverId || existing.syncStatus === 'SYNCED') {
    throw new Error('Cloud-confirmed records are preserved for financial and customer audit integrity.')
  }
  await deleteScopedRecord('appRecords', id, scope)
  return true
}

export async function flushPendingLedgerRecords({ user, client = supabase, allowHosted } = {}) {
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  if (!user?.storeId || !isHostedSyncEnabled({ allowHosted }) || !isOnline() || !activeClient?.from) {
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
      && ['gcash', 'eload'].includes(row.type))

  let synced = 0
  for (const row of pendingRows) {
    if (row.type === 'gcash') {
      const res = await syncGcashRecordToCloud({ record: row, user: scope, client: activeClient, allowHosted: true })
      if (res.status === 'synced') synced += 1
    } else if (row.type === 'eload' && row.amountCentavos > 0) {
      const dbMobile = toDbPhMobile(row.name)
      if (!dbMobile) continue
      const nowIso = new Date().toISOString()
      const { data, error } = await activeClient
        .from('eload')
        .insert({
          network: String(row.kind || 'Globe').slice(0, 24),
          mobile_number: dbMobile,
          promo_name: row.promoName ? String(row.promoName).slice(0, 80) : null,
          load_amount: pesosNumber(row.amountCentavos),
          cost: Number.isSafeInteger(row.costCentavos) && row.costCentavos >= 0 ? pesosNumber(row.costCentavos) : 0,
          service_fee: pesosNumber(row.serviceFeeCentavos || 0),
          reference_number: String(row.reference || '').slice(0, 64),
          created_at: row.createdAt || nowIso,
          ...(activeClient.isExpressSyncClient ? { operation_id: row.operationId || createSecureUuid() } : {}),
        })
        .select('*')
        .single()
        .catch(() => ({ error: true }))
      if (!error && data?.eload_id) {
        await updateScopedRecord('appRecords', row.id, { serverId: data.eload_id, syncStatus: 'SYNCED' }, scope).catch(() => {})
        synced += 1
      }
    }
  }
  return { synced }
}

export async function loadMergedLedgerRecords({ user, type, client = supabase, allowHosted } = {}) {
  const scope = getLocalScope(user)
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const localRows = await getStoreAppRecords(user, type)
  const merged = new Map()

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && activeClient?.from) {
    try {
      if (type === 'gcash') {
        const { data, error } = await activeClient
          .from('gcash')
          .select('gcash_id,option,customer_name,mobile_number,principal_amount,service_fee,reference_number,occurred_at,created_at')
          .order('gcash_id', { ascending: false })
        if (!error && Array.isArray(data)) {
          for (const g of data) {
            const idStr = String(g.gcash_id)
            merged.set(`gcash:${idStr}`, {
              id: idStr,
              serverId: g.gcash_id,
              type: 'gcash',
              kind: g.option === 'cash_out' ? 'cash-out' : 'cash-in',
              name: g.customer_name,
              phone: fromDbPhMobile(g.mobile_number) || '',
              amountCentavos: toCentavosSafe(g.principal_amount),
              serviceFeeCentavos: toCentavosSafe(g.service_fee),
              reference: g.reference_number || '',
              transactionAt: g.occurred_at || g.created_at,
              createdAt: g.created_at,
              syncStatus: 'SYNCED',
              source: 'cloud',
            })
          }
        }
      } else if (type === 'eload') {
        const { data, error } = await activeClient
          .from('eload')
          .select('eload_id,network,mobile_number,promo_name,load_amount,cost,service_fee,reference_number,created_at')
          .order('eload_id', { ascending: false })
        if (!error && Array.isArray(data)) {
          for (const e of data) {
            const idStr = String(e.eload_id)
            merged.set(`eload:${idStr}`, {
              id: idStr,
              serverId: e.eload_id,
              type: 'eload',
              kind: e.network,
              name: fromDbPhMobile(e.mobile_number) || String(e.mobile_number || ''),
              promoName: e.promo_name || '',
              amountCentavos: toCentavosSafe(e.load_amount),
              costCentavos: toCentavosSafe(e.cost),
              serviceFeeCentavos: toCentavosSafe(e.service_fee),
              reference: e.reference_number || '',
              createdAt: e.created_at,
              syncStatus: 'SYNCED',
              source: 'cloud',
            })
          }
        }
      } else if (type === 'customer') {
        const { data, error } = await activeClient
          .from('utang')
          .select('utang_id,customer_name,contact_number,address,credit_limit,created_at,sales!inner(pos!inner(store_id))')
          .eq('sales.pos.store_id', toDbId(scope.storeId))
        if (!error && Array.isArray(data)) {
          for (const u of data) {
            const nameKey = `cust:${String(u.customer_name || '').toLowerCase()}`
            if (!merged.has(nameKey)) {
              merged.set(nameKey, {
                id: String(u.utang_id),
                serverId: u.utang_id,
                type: 'customer',
                name: u.customer_name,
                contact: fromDbPhMobile(u.contact_number) || '',
                address: u.address || '',
                creditLimitCentavos: u.credit_limit != null ? toCentavosSafe(u.credit_limit) : null,
                createdAt: u.created_at,
                syncStatus: 'SYNCED',
                source: 'cloud',
              })
            }
          }
        }
      }
    } catch {
      /* retain local view offline */
    }
  }

  const cloudRefs = new Set(
    [...merged.values()].map((item) => normalizeGcashReference(item.reference)).filter(Boolean),
  )

  for (const row of localRows) {
    if (row.type === 'gcash' && row.reference && cloudRefs.has(normalizeGcashReference(row.reference))) continue
    const key = row.serverId ? `${type}:${row.serverId}` : `local:${row.id}`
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
  const activeClient = shouldUseExpressSyncClient(client, supabase)
    ? createExpressSyncClient({ user })
    : client
  const [localUtang, mergedCustomers] = await Promise.all([
    getStoreAppRecords(user, 'utang'),
    loadMergedLedgerRecords({ user, type: 'customer', client: activeClient, allowHosted }),
  ])
  const deduped = new Map()
  const putRecord = (row) => {
    const key = row.kind === 'payment'
      ? `pay:${row.utangId ?? row.serverId ?? row.id}:${row.createdAt || ''}`
      : (row.utangId != null || row.serverId != null
          ? `debt:${row.utangId ?? row.serverId}`
          : `local:${row.id}`)
    deduped.set(key, row)
  }
  for (const row of localUtang) putRecord(row)

  if (isHostedSyncEnabled({ allowHosted }) && isOnline() && activeClient?.from) {
    try {
      const { data: utangRows, error } = await activeClient
        .from('utang')
        .select('utang_id,sale_id,customer_name,contact_number,address,credit_limit,principal_amount,paid_amount,payment_amount,payment_method,reference_number,paid_at,status,due_date,notes,created_at,updated_at,sales!inner(sale_id,receipt_number,subtotal,discount_amount,total_amount,product_name_snapshot,unit_label_snapshot,quantity,conversion_factor,unit_price,line_total,status,created_at,pos!inner(store_id,user_id,product_id))')
        .eq('sales.pos.store_id', toDbId(scope.storeId))
        .order('utang_id', { ascending: false })

      if (!error && Array.isArray(utangRows)) {
        for (const u of utangRows) {
          const s = u.sales || {}
          const principalCentavos = toCentavosSafe(u.principal_amount)
          const paidCentavos = toCentavosSafe(u.paid_amount)
          const idStr = String(u.utang_id)
          putRecord({
            id: idStr,
            utangId: u.utang_id,
            saleId: u.sale_id,
            receiptNumber: s.receipt_number || `R-${u.sale_id || idStr}`,
            type: 'utang',
            kind: 'debt',
            customerId: idStr,
            name: u.customer_name || 'Customer',
            contact: fromDbPhMobile(u.contact_number) || '',
            address: u.address || '',
            amountCentavos: principalCentavos,
            creditPrincipalCentavos: principalCentavos,
            saleTotalCentavos: s.total_amount != null ? toCentavosSafe(s.total_amount) : principalCentavos,
            subtotalCentavos: s.subtotal != null ? toCentavosSafe(s.subtotal) : principalCentavos,
            discountCentavos: s.discount_amount != null ? toCentavosSafe(s.discount_amount) : 0,
            paidCentavos,
            status: u.status || 'unpaid',
            dueOn: u.due_date || null,
            notes: u.notes || '',
            items: s.product_name_snapshot
              ? [{
                  key: String(s.sale_id || idStr),
                  productId: s.pos?.product_id != null ? String(s.pos.product_id) : null,
                  name: s.product_name_snapshot,
                  unitLabel: s.unit_label_snapshot || 'Piece',
                  quantity: Number(s.quantity || 1),
                  conversionFactor: Number(s.conversion_factor || 1),
                  unitPriceCentavos: toCentavosSafe(s.unit_price),
                  subtotalCentavos: toCentavosSafe(s.line_total),
                }]
              : [],
            actorId: s.pos?.user_id != null ? String(s.pos.user_id) : null,
            createdAt: u.created_at,
            source: 'cloud',
            syncStatus: 'SYNCED',
          })

          if (paidCentavos > 0 && u.paid_at) {
            putRecord({
              id: `pay-${idStr}`,
              utangId: u.utang_id,
              type: 'utang',
              kind: 'payment',
              customerId: idStr,
              name: u.customer_name || 'Customer',
              amountCentavos: toCentavosSafe(u.payment_amount || u.paid_amount),
              method: u.payment_method || 'cash',
              reference: u.reference_number || '',
              createdAt: u.paid_at,
              source: 'cloud',
              syncStatus: 'SYNCED',
            })
          }
        }
      }
    } catch {
      /* retain local records offline */
    }
  }

  return {
    records: [...deduped.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
    customers: mergedCustomers.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))),
  }
}
