import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './localDb'
import { addReconciliationNote, buildLegacyRecoveryExport, buildReconciliationExport, getLegacyQuarantine, getReconciliationNotes, getScopedReconciliationEvents, quarantineLegacyRecord } from './reconciliation'

const user = { id: '11111111-1111-4111-8111-111111111111', storeId: '33333333-3333-4333-8333-333333333333', storeRole: 'owner' }
const other = { id: '22222222-2222-4222-8222-222222222222', storeId: '44444444-4444-4444-8444-444444444444', storeRole: 'owner' }

beforeEach(async () => { await db.delete(); await db.open(); await db.reconciliationNotes.clear(); await db.legacyQuarantine.clear() })

describe('local reconciliation and legacy recovery', () => {
  it('lists only scoped reconciliation metadata and marks review states', async () => {
    await db.pendingSync.add({ id: 'event-1', eventId: 'event-1', operationId: 'event-1', saleId: 'sale-1', storeId: user.storeId, userId: user.id, scopeKey: `${user.storeId}:${user.id}`, status: 'FAILED_REVIEW', attempts: 5, lastErrorClass: 'unknown_outcome', payloadFingerprint: 'fingerprint', createdAt: '2026-11-10T00:00:00.000Z', payload: { sensitive: true } })
    await db.pendingSync.add({ id: 'event-2', eventId: 'event-2', operationId: 'event-2', saleId: 'sale-2', storeId: other.storeId, userId: other.id, scopeKey: `${other.storeId}:${other.id}`, status: 'CONFLICT', createdAt: '2026-11-10T01:00:00.000Z' })
    const result = await getScopedReconciliationEvents(user)
    expect(result).toEqual([expect.objectContaining({ operationId: 'event-1', manualReviewRequired: true, lastErrorClass: 'unknown_outcome' })])
    expect(JSON.stringify(result)).not.toContain('sensitive')
  })

  it('persists review notes separately and preserves the immutable event', async () => {
    const event = { id: 'event-1', eventId: 'event-1', operationId: 'event-1', saleId: 'sale-1', storeId: user.storeId, userId: user.id, scopeKey: `${user.storeId}:${user.id}`, status: 'FAILED_REVIEW', payload: { total: 100 }, payloadFingerprint: 'same', createdAt: '2026-11-10T00:00:00.000Z' }
    await db.pendingSync.add(event)
    await addReconciliationNote({ user, eventId: 'event-1', note: 'Verify server outcome manually.' })
    expect(await getReconciliationNotes({ user, eventId: 'event-1' })).toHaveLength(1)
    expect(await db.pendingSync.get('event-1')).toEqual(event)
    await expect(addReconciliationNote({ user: other, eventId: 'event-1', note: 'leak' })).rejects.toThrow(/not available/)
  })

  it('exports metadata without payload/payment details and requires confirmation for legacy export', async () => {
    const metadata = buildReconciliationExport([{ operationId: 'event-1', saleId: 'sale-1', status: 'FAILED_REVIEW', payload: { card: 'secret' } }])
    expect(metadata).not.toContain('card')
    const quarantined = await quarantineLegacyRecord({ sourceTable: 'transactions', sourceId: 'legacy-1', record: { id: 'legacy-1', totalCentavos: 100 } })
    await expect(Promise.resolve().then(() => buildLegacyRecoveryExport([quarantined]))).rejects.toThrow(/confirmation/)
    const exported = buildLegacyRecoveryExport([quarantined], { confirmed: true })
    expect(exported).toContain('no assigned account or store')
    expect(await getLegacyQuarantine()).toHaveLength(1)
  })

  it('rejects automatic ownership assignment and owned cross-scope quarantine', async () => {
    await expect(quarantineLegacyRecord({ sourceTable: 'products', sourceId: 'p1', record: { id: 'p1', storeId: other.storeId } })).rejects.toThrow(/Owned records/)
    await expect(quarantineLegacyRecord({ sourceTable: 'products', sourceId: 'p1', record: { id: 'p1' } })).resolves.toMatchObject({ status: 'needs_review' })
  })
})
