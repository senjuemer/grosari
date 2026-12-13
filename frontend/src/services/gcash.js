import { addScopedRecord, getStoreAppRecords } from '../database/localDb'
import { createSecureUuid, getLocalScope } from '../database/localScope'
import {
  DUPLICATE_GCASH_REFERENCE_MESSAGE,
  normalizeGcashReference,
  syncGcashRecordToCloud,
} from './cloudLedgers'

export async function saveGcashService({
  user,
  kind,
  name,
  phone,
  amountCentavos,
  serviceFeeCentavos = 0,
  reference,
  transactionAt,
  client,
  allowHosted,
}) {
  const scope = getLocalScope(user)
  if (!['cash-in', 'cash-out'].includes(kind)) throw new Error('Choose Cash In or Cash Out.')
  if (!String(name || '').trim()) throw new Error('Customer name is required.')
  if (!Number.isSafeInteger(amountCentavos) || amountCentavos <= 0) throw new Error('Enter a valid amount greater than zero.')
  if (!Number.isSafeInteger(serviceFeeCentavos) || serviceFeeCentavos < 0) throw new Error('Enter a valid non-negative service fee.')
  const trimmedRef = String(reference || '').trim()
  if (!trimmedRef) throw new Error('GCash reference number is required.')
  const parsedDate = new Date(transactionAt)
  if (!transactionAt || Number.isNaN(parsedDate.getTime())) throw new Error('Enter the GCash transaction date and time.')

  const normalizedRef = normalizeGcashReference(trimmedRef)
  const existingLocal = await getStoreAppRecords(scope, 'gcash')
  if (existingLocal.some((row) => normalizeGcashReference(row.reference) === normalizedRef)) {
    throw new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }

  const record = {
    operationId: createSecureUuid(),
    storeId: scope.storeId,
    userId: scope.userId,
    actorId: scope.userId,
    scopeKey: scope.scopeKey,
    type: 'gcash',
    kind,
    name: String(name).trim(),
    phone: String(phone || '').trim(),
    amountCentavos,
    serviceFeeCentavos,
    reference: trimmedRef,
    transactionAt: parsedDate.toISOString(),
    createdAt: new Date().toISOString(),
    status: 'recorded',
    syncStatus: 'PENDING_SYNC',
  }
  record.id = await addScopedRecord('appRecords', record, scope)
  const synced = await syncGcashRecordToCloud({ record, user: scope, client, allowHosted }).catch(() => ({ record }))
  if (synced?.status === 'duplicate') {
    throw new Error(DUPLICATE_GCASH_REFERENCE_MESSAGE)
  }
  return synced?.record || record
}
