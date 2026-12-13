import { describe, expect, it } from 'vitest'
import { OUTBOX_STATUS, transitionOutboxState } from './outboxState'

const event = (overrides = {}) => ({
  eventId: 'event-1',
  status: OUTBOX_STATUS.LOCAL_PENDING,
  attempts: 0,
  lastAttemptAt: null,
  lastErrorCode: null,
  ...overrides,
})

describe('durable outbox state machine', () => {
  it('permits only the intended local-to-ready transition', () => {
    expect(transitionOutboxState(event(), OUTBOX_STATUS.READY_FOR_SYNC)).toMatchObject({
      status: OUTBOX_STATUS.READY_FOR_SYNC,
      attempts: 0,
      lastErrorCode: null,
    })
    expect(() => transitionOutboxState(event(), OUTBOX_STATUS.SYNCING)).toThrow('Invalid outbox state transition')
  })

  it('increments attempts only when dispatch enters syncing', () => {
    const ready = event({ status: OUTBOX_STATUS.READY_FOR_SYNC })
    const syncing = transitionOutboxState(ready, OUTBOX_STATUS.SYNCING, { attemptedAt: '2026-11-10T00:00:00.000Z' })
    expect(syncing).toMatchObject({ status: OUTBOX_STATUS.SYNCING, attempts: 1, lastAttemptAt: '2026-11-10T00:00:00.000Z' })
  })

  it('requires a matching applied acknowledgement before synced', () => {
    const syncing = event({ status: OUTBOX_STATUS.SYNCING, attempts: 1 })
    expect(() => transitionOutboxState(syncing, OUTBOX_STATUS.SYNCED)).toThrow('verified server acknowledgement')
    const acknowledged = transitionOutboxState(syncing, OUTBOX_STATUS.SYNCED, {
      acknowledgement: {
        status: 'applied',
        eventId: syncing.eventId,
        serverSaleId: 'sale-1',
        acknowledgedAt: '2026-11-10T00:00:00.000Z',
      },
    })
    expect(acknowledged.acknowledgement).toMatchObject({ status: 'applied', eventId: syncing.eventId })
  })

  it('rejects mismatched or malformed acknowledgements', () => {
    const syncing = event({ status: OUTBOX_STATUS.SYNCING })
    for (const acknowledgement of [
      { status: 'applied', eventId: 'other', serverSaleId: 'sale-1', acknowledgedAt: new Date().toISOString() },
      { status: 'failed', eventId: syncing.eventId, serverSaleId: 'sale-1', acknowledgedAt: new Date().toISOString() },
      { status: 'applied', eventId: syncing.eventId, serverSaleId: '', acknowledgedAt: new Date().toISOString() },
      { status: 'applied', eventId: syncing.eventId, serverSaleId: 'sale-1', acknowledgedAt: 'not-a-date' },
    ]) {
      expect(() => transitionOutboxState(syncing, OUTBOX_STATUS.SYNCED, { acknowledgement }))
        .toThrow('verified server acknowledgement')
    }
  })

  it('allows retry and conflict states but never reopens terminal review', () => {
    const ready = event({ status: OUTBOX_STATUS.READY_FOR_SYNC })
    const retry = transitionOutboxState(ready, OUTBOX_STATUS.RETRY_PENDING, { errorCode: 'TIMEOUT' })
    expect(retry).toMatchObject({ status: OUTBOX_STATUS.RETRY_PENDING, lastErrorCode: 'TIMEOUT' })
    const conflict = transitionOutboxState(retry, OUTBOX_STATUS.CONFLICT, { errorCode: 'STOCK_CONFLICT' })
    expect(conflict.status).toBe(OUTBOX_STATUS.CONFLICT)
    const review = transitionOutboxState(conflict, OUTBOX_STATUS.FAILED_REVIEW, { errorCode: 'OWNER_REVIEW' })
    expect(review.status).toBe(OUTBOX_STATUS.FAILED_REVIEW)
    expect(() => transitionOutboxState(review, OUTBOX_STATUS.READY_FOR_SYNC)).toThrow('Invalid outbox state transition')
  })
})
