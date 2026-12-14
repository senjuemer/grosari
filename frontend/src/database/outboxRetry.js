import { OUTBOX_STATUS, transitionOutboxState } from './outboxState'

export const OUTBOX_SCHEMA_VERSION = 2

export const SYNC_ERROR_CLASS = Object.freeze({
  TRANSIENT: 'transient',
  UNKNOWN_OUTCOME: 'unknown_outcome',
  PERMANENT: 'permanent',
  CONFLICT: 'conflict',
})

export const DEFAULT_RETRY_POLICY = Object.freeze({
  baseDelayMs: 1000,
  maxDelayMs: 5 * 60 * 1000,
  maxAttempts: 5,
})

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer.`)
  return value
}

export function calculateRetryDelayMs(attempt, policy = DEFAULT_RETRY_POLICY) {
  const safeAttempt = positiveInteger(attempt, 'Retry attempt')
  const baseDelayMs = positiveInteger(policy.baseDelayMs, 'Retry base delay')
  const maxDelayMs = positiveInteger(policy.maxDelayMs, 'Retry maximum delay')
  if (maxDelayMs < baseDelayMs) throw new Error('Retry maximum delay must not be below the base delay.')
  return Math.min(maxDelayMs, baseDelayMs * (2 ** (safeAttempt - 1)))
}

export function classifySyncError(error) {
  if (['AUTH_REQUIRED', 'STORE_SCOPE_MISMATCH', 'INVALID_ACKNOWLEDGEMENT'].includes(error?.code)) return SYNC_ERROR_CLASS.UNKNOWN_OUTCOME
  if (error?.classification && Object.values(SYNC_ERROR_CLASS).includes(error.classification)) return error.classification
  if (error?.code === 'UNKNOWN_OUTCOME' || error?.code === 'TIMEOUT') return SYNC_ERROR_CLASS.UNKNOWN_OUTCOME
  if (['STOCK_CONFLICT', 'STOCK_VERSION_CONFLICT', 'PRICE_CONFLICT', 'PRODUCT_ARCHIVED', 'EXPIRY_OR_LOT_CONFLICT', 'UNIT_MAPPING_CONFLICT', 'OPERATION_PAYLOAD_CONFLICT', 'SALE_EVIDENCE_CONFLICT'].includes(error?.code)) return SYNC_ERROR_CLASS.CONFLICT
  if (['TRANSPORT_DISABLED', 'UNMAPPED_PRODUCT_UNIT', 'PRODUCT_NOT_MATCHED', 'PRODUCT_UNAVAILABLE'].includes(error?.code)) return SYNC_ERROR_CLASS.PERMANENT
  if (error?.code === 'AUTH_REQUIRED' || error?.code === 'DEVICE_REVOKED' || error?.code === 'DEVICE_UNKNOWN' || error?.code === 'DEVICE_SCOPE_MISMATCH' || error?.code === 'STORE_ACCESS_DENIED' || error?.code === 'PERMISSION_DENIED' || error?.code === 'STORE_SCOPE_MISMATCH' || error?.code === 'INVALID_PAYLOAD' || error?.code === 'INVALID_ACKNOWLEDGEMENT') return SYNC_ERROR_CLASS.PERMANENT
  return SYNC_ERROR_CLASS.TRANSIENT
}

export function scheduleOutboxRetry(event, {
  errorCode = 'SYNC_RETRY',
  errorClass = classifySyncError({ code: errorCode }),
  now = new Date(),
  policy = DEFAULT_RETRY_POLICY,
} = {}) {
  if (!event?.eventId || !event?.payload || !event?.operationId) throw new Error('A versioned outbox event is required.')
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error('A valid retry time is required.')
  if (!Object.values(SYNC_ERROR_CLASS).includes(errorClass)) throw new Error('Unknown synchronization error classification.')

  const attempts = Number.isSafeInteger(event.attempts) && event.attempts >= 0 ? event.attempts : 0
  if (errorClass === SYNC_ERROR_CLASS.CONFLICT) {
    return transitionOutboxState(event, OUTBOX_STATUS.CONFLICT, { errorCode, errorClass, nextRetryAt: null })
  }
  if (errorClass === SYNC_ERROR_CLASS.PERMANENT || (errorClass !== SYNC_ERROR_CLASS.UNKNOWN_OUTCOME && attempts >= positiveInteger(policy.maxAttempts, 'Maximum retry attempts'))) {
    return transitionOutboxState(event, OUTBOX_STATUS.FAILED_REVIEW, { errorCode, errorClass, nextRetryAt: null })
  }

  const nextAttempt = attempts + 1
  const retryAt = new Date(now.getTime() + calculateRetryDelayMs(nextAttempt, policy)).toISOString()
  return {
    ...transitionOutboxState(event, OUTBOX_STATUS.RETRY_PENDING, {
    errorCode,
    errorClass,
    nextRetryAt: retryAt,
    }),
    attempts: nextAttempt,
  }
}
