import { db } from './localDb'
import { belongsToScope, getLocalScope } from './localScope'
import { OUTBOX_STATUS, transitionOutboxState } from './outboxState'
import { scheduleOutboxRetry } from './outboxRetry'

export { OUTBOX_STATUS, transitionOutboxState } from './outboxState'
export { OUTBOX_SCHEMA_VERSION, DEFAULT_RETRY_POLICY, SYNC_ERROR_CLASS, calculateRetryDelayMs, classifySyncError, scheduleOutboxRetry } from './outboxRetry'

export async function updateOutboxState({ user, eventId, nextStatus, errorCode }) {
  if (nextStatus === OUTBOX_STATUS.SYNCING || nextStatus === OUTBOX_STATUS.SYNCED) {
    throw new Error('Cloud transport is disabled; local events cannot enter a network sync state.')
  }
  const scope = getLocalScope(user)
  return db.transaction('rw', db.pendingSync, async () => {
    const event = await db.pendingSync.get(eventId)
    if (!belongsToScope(event, scope)) throw new Error('The pending sale event is not available in this account.')
    const next = transitionOutboxState(event, nextStatus, { errorCode })
    await db.pendingSync.put(next)
    return next
  })
}

export async function scheduleScopedOutboxRetry({ user, eventId, errorCode, errorClass, now, policy }) {
  const scope = getLocalScope(user)
  return db.transaction('rw', db.pendingSync, async () => {
    const event = await db.pendingSync.get(eventId)
    if (!belongsToScope(event, scope)) throw new Error('The pending sale event is not available in this account.')
    const next = scheduleOutboxRetry(event, { errorCode, errorClass, now, policy })
    await db.pendingSync.put(next)
    return next
  })
}
