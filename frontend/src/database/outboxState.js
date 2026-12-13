export const OUTBOX_STATUS = Object.freeze({
  LOCAL_PENDING: 'LOCAL_PENDING',
  READY_FOR_SYNC: 'READY_FOR_SYNC',
  SYNCING: 'SYNCING',
  SYNCED: 'SYNCED',
  RETRY_PENDING: 'RETRY_PENDING',
  CONFLICT: 'CONFLICT',
  FAILED_REVIEW: 'FAILED_REVIEW',
})

const transitions = Object.freeze({
  LOCAL_PENDING: ['READY_FOR_SYNC'],
  READY_FOR_SYNC: ['SYNCING', 'RETRY_PENDING', 'CONFLICT', 'FAILED_REVIEW'],
  SYNCING: ['SYNCED', 'RETRY_PENDING', 'CONFLICT', 'FAILED_REVIEW'],
  RETRY_PENDING: ['READY_FOR_SYNC', 'SYNCING', 'CONFLICT', 'FAILED_REVIEW'],
  CONFLICT: ['FAILED_REVIEW'],
  FAILED_REVIEW: [],
  SYNCED: [],
})

export function transitionOutboxState(event, nextStatus, { acknowledgement, errorCode, errorClass, attemptedAt, nextRetryAt } = {}) {
  if (!event || !transitions[event.status]?.includes(nextStatus)) {
    throw new Error(`Invalid outbox state transition: ${event?.status || 'unknown'} -> ${nextStatus}.`)
  }
  if (nextStatus === OUTBOX_STATUS.SYNCED) {
    if (
      acknowledgement?.status !== 'applied' ||
      acknowledgement.eventId !== event.eventId ||
      typeof acknowledgement.serverSaleId !== 'string' ||
      !acknowledgement.serverSaleId ||
      typeof acknowledgement.acknowledgedAt !== 'string' ||
      Number.isNaN(Date.parse(acknowledgement.acknowledgedAt))
    ) {
      throw new Error('A verified server acknowledgement is required before marking an event synced.')
    }
  }

  return {
    ...event,
    status: nextStatus,
    attempts: nextStatus === OUTBOX_STATUS.SYNCING ? (event.attempts || 0) + 1 : (event.attempts || 0),
    lastAttemptAt: nextStatus === OUTBOX_STATUS.SYNCING ? attemptedAt || new Date().toISOString() : event.lastAttemptAt || null,
    lastErrorCode: errorCode || null,
    lastErrorClass: errorClass || event.lastErrorClass || null,
    nextRetryAt: nextStatus === OUTBOX_STATUS.RETRY_PENDING ? nextRetryAt || event.nextRetryAt || null : nextStatus === OUTBOX_STATUS.READY_FOR_SYNC ? null : event.nextRetryAt || null,
    ...(nextStatus === OUTBOX_STATUS.SYNCED ? { acknowledgement } : {}),
  }
}
