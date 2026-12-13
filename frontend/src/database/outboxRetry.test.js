import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RETRY_POLICY,
  OUTBOX_SCHEMA_VERSION,
  SYNC_ERROR_CLASS,
  calculateRetryDelayMs,
  classifySyncError,
  scheduleOutboxRetry,
} from './outboxRetry'
import { OUTBOX_STATUS } from './outboxState'

const event = (overrides = {}) => ({
  eventId: 'event-1',
  operationId: 'event-1',
  saleId: 'sale-1',
  payload: { totalCentavos: 1000, items: [{ unitId: 'unit-1', quantity: 1 }] },
  status: OUTBOX_STATUS.READY_FOR_SYNC,
  attempts: 0,
  nextRetryAt: null,
  lastErrorCode: null,
  lastErrorClass: null,
  ...overrides,
})

describe('local outbox retry contract', () => {
  it('calculates bounded deterministic exponential delays', () => {
    expect(calculateRetryDelayMs(1)).toBe(1000)
    expect(calculateRetryDelayMs(3)).toBe(4000)
    expect(calculateRetryDelayMs(99)).toBe(DEFAULT_RETRY_POLICY.maxDelayMs)
    expect(() => calculateRetryDelayMs(0)).toThrow('positive integer')
  })

  it('schedules transient retries without mutating the immutable payload or operation ID', () => {
    const original = event()
    const next = scheduleOutboxRetry(original, {
      errorCode: 'TIMEOUT',
      errorClass: SYNC_ERROR_CLASS.UNKNOWN_OUTCOME,
      now: new Date('2026-11-10T00:00:00.000Z'),
    })
    expect(next).toMatchObject({
      status: OUTBOX_STATUS.RETRY_PENDING,
      operationId: original.operationId,
      eventId: original.eventId,
      lastErrorCode: 'TIMEOUT',
      lastErrorClass: SYNC_ERROR_CLASS.UNKNOWN_OUTCOME,
      nextRetryAt: '2026-11-10T00:00:01.000Z',
      attempts: 1,
    })
    expect(next.payload).toEqual(original.payload)
    expect(original).toMatchObject({ status: OUTBOX_STATUS.READY_FOR_SYNC, nextRetryAt: null })
  })

  it('stops at the configured retry limit and preserves the event for review', () => {
    const next = scheduleOutboxRetry(event({ attempts: 3 }), {
      errorCode: 'NETWORK',
      policy: { ...DEFAULT_RETRY_POLICY, maxAttempts: 3 },
      now: new Date('2026-11-10T00:00:00.000Z'),
    })
    expect(next).toMatchObject({ status: OUTBOX_STATUS.FAILED_REVIEW, lastErrorCode: 'NETWORK', nextRetryAt: null })
  })

  it('routes permanent errors and business conflicts without retrying forever', () => {
    expect(scheduleOutboxRetry(event(), { errorCode: 'AUTH_REQUIRED', errorClass: SYNC_ERROR_CLASS.PERMANENT }).status)
      .toBe(OUTBOX_STATUS.FAILED_REVIEW)
    expect(scheduleOutboxRetry(event(), { errorCode: 'STOCK_CONFLICT', errorClass: SYNC_ERROR_CLASS.CONFLICT }).status)
      .toBe(OUTBOX_STATUS.CONFLICT)
  })

  it('classifies only known permanent/conflict outcomes specially', () => {
    expect(classifySyncError({ code: 'TIMEOUT' })).toBe(SYNC_ERROR_CLASS.UNKNOWN_OUTCOME)
    expect(classifySyncError({ code: 'STOCK_CONFLICT' })).toBe(SYNC_ERROR_CLASS.CONFLICT)
    expect(classifySyncError({ code: 'DEVICE_REVOKED' })).toBe(SYNC_ERROR_CLASS.PERMANENT)
    expect(classifySyncError({ code: 'OTHER' })).toBe(SYNC_ERROR_CLASS.TRANSIENT)
  })

  it('requires a versioned event with operation identity and payload', () => {
    expect(() => scheduleOutboxRetry({ status: OUTBOX_STATUS.READY_FOR_SYNC })).toThrow('versioned outbox event')
    expect(OUTBOX_SCHEMA_VERSION).toBe(2)
  })
})
