import { db } from './localDb'
import { belongsToScope, getLocalScope, scopedFields } from './localScope'

const REVIEW_STATES = new Set(['CONFLICT', 'FAILED_REVIEW'])

function clone(value) {
  return structuredClone(value)
}

function requiredNote(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 1000) throw new Error('A review note between 1 and 1000 characters is required.')
  return value.trim()
}

function publicEvent(event) {
  return {
    operationId: event.operationId || event.eventId || null,
    saleId: event.saleId || event.clientSaleId || event.transactionId || null,
    storeId: event.storeId || null,
    createdAt: event.createdAt || null,
    status: event.status || 'UNKNOWN',
    attempts: Number.isSafeInteger(event.attempts) ? event.attempts : 0,
    lastErrorCode: event.lastErrorCode || null,
    lastErrorClass: event.lastErrorClass || null,
    payloadFingerprint: event.payloadFingerprint || null,
    manualReviewRequired: REVIEW_STATES.has(event.status),
  }
}

export async function getScopedReconciliationEvents(user) {
  const scope = getLocalScope(user)
  const events = await db.pendingSync.where('scopeKey').equals(scope.scopeKey).filter((event) => belongsToScope(event, scope)).toArray()
  return events.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(publicEvent)
}

export async function removeScopedReconciliationEvent({ user, eventId }) {
  if (!user || !eventId) return false
  const scope = getLocalScope(user)
  const existing = await db.pendingSync.get(eventId)
  if (!existing || !belongsToScope(existing, scope)) {
    throw new Error('This queued item was not found in the active account.')
  }
  await db.pendingSync.delete(eventId)

  const remaining = (await db.pendingSync.where('scopeKey').equals(scope.scopeKey).filter((ev) => belongsToScope(ev, scope) && ev.status !== 'SYNCED').toArray())
  const hasFailedRemaining = remaining.some((ev) => ['FAILED_REVIEW', 'CONFLICT', 'RETRY_PENDING'].includes(ev.status))
  if (!hasFailedRemaining) {
    try {
      const metaKey = `grosari:sync-meta:v1:${scope.scopeKey}`
      const raw = globalThis.localStorage?.getItem(metaKey)
      if (raw) {
        const current = JSON.parse(raw)
        if (current?.lastErrorCode) {
          globalThis.localStorage?.setItem(metaKey, JSON.stringify({
            ...current,
            lastStatus: remaining.length ? 'pending' : 'synced',
            lastErrorCode: null,
            lastErrorPhase: null,
            lastErrorMessage: null,
          }))
        }
      }
    } catch {
      /* ignore storage access errors */
    }
  }
  return true
}

export async function addReconciliationNote({ user, eventId, note }) {
  const scope = getLocalScope(user)
  const event = await db.pendingSync.get(eventId)
  if (!belongsToScope(event, scope)) throw new Error('The reconciliation event is not available in this account.')
  const record = { ...scopedFields(scope), eventId, note: requiredNote(note), createdAt: new Date().toISOString() }
  const id = await db.reconciliationNotes.add(record)
  return { id, eventId, note: record.note, createdAt: record.createdAt }
}

export async function getReconciliationNotes({ user, eventId } = {}) {
  const scope = getLocalScope(user)
  const notes = await db.reconciliationNotes.where('scopeKey').equals(scope.scopeKey).filter((note) => belongsToScope(note, scope) && (!eventId || note.eventId === eventId)).toArray()
  return notes.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(({ id, eventId: noteEventId, note, createdAt }) => ({ id, eventId: noteEventId, note, createdAt }))
}

export function buildReconciliationExport(events) {
  if (!Array.isArray(events)) throw new TypeError('Reconciliation events are required.')
  return JSON.stringify({
    exportType: 'grosari-local-reconciliation-metadata',
    warning: 'This is not a backup and contains no original sale payload or payment data.',
    exportedAt: new Date().toISOString(),
    events: events.map(publicEvent),
  }, null, 2)
}

export async function quarantineLegacyRecord({ sourceTable, sourceId, record, reason = 'missing ownership metadata' } = {}) {
  if (typeof sourceTable !== 'string' || !sourceTable.trim() || sourceId === undefined) throw new TypeError('Legacy source identity is required.')
  if (!record || typeof record !== 'object') throw new TypeError('Legacy record is required.')
  if (record.userId || record.storeId || record.scopeKey) throw new Error('Owned records cannot be placed in the ambiguous legacy quarantine.')
  const entry = { sourceTable, sourceId: String(sourceId), record: clone(record), reason, status: 'needs_review', createdAt: new Date().toISOString() }
  const id = await db.legacyQuarantine.add(entry)
  return { id, sourceTable: entry.sourceTable, sourceId: entry.sourceId, status: entry.status, reason: entry.reason, createdAt: entry.createdAt }
}

export async function getLegacyQuarantine() {
  return db.legacyQuarantine.orderBy('createdAt').toArray()
}

export function buildLegacyRecoveryExport(records, { confirmed = false } = {}) {
  if (!confirmed) throw new Error('Explicit confirmation is required before exporting ambiguous legacy records.')
  if (!Array.isArray(records)) throw new TypeError('Legacy records are required.')
  return JSON.stringify({
    exportType: 'grosari-legacy-quarantine-review',
    warning: 'Ambiguous records have no assigned account or store. Do not import or synchronize automatically.',
    exportedAt: new Date().toISOString(),
    records: clone(records),
  }, null, 2)
}

export { publicEvent as toReconciliationMetadata }
