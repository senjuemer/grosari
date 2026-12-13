/**
 * Per-resource async write serializer and idempotent request deduplicator.
 * Serializes mutations for the same store/resource while allowing distinct stores to run concurrently.
 */
export function createResourceWriteQueue({
  dedupeTtlMs = 60_000,
  maxDedupeEntries = 2000,
  now = () => Date.now(),
} = {}) {
  const queues = new Map()
  const inFlight = new Map()
  const completed = new Map()

  function pruneDedupe(currentTime = now()) {
    for (const [key, entry] of completed.entries()) {
      if (currentTime >= entry.expiresAt) {
        completed.delete(key)
      }
    }
    while (completed.size > maxDedupeEntries) {
      const oldestKey = completed.keys().next().value
      if (oldestKey === undefined) break
      completed.delete(oldestKey)
    }
  }

  function enqueue(resourceKey, task) {
    const key = String(resourceKey || 'default')
    const previous = queues.get(key) || Promise.resolve()
    const next = previous.then(
      () => task(),
      () => task(),
    )
    const tail = next.then(
      () => {
        if (queues.get(key) === tail) queues.delete(key)
      },
      () => {
        if (queues.get(key) === tail) queues.delete(key)
      },
    )
    queues.set(key, tail)
    return next
  }

  async function deduplicate(dedupeKey, task, ttlMs = dedupeTtlMs) {
    const key = String(dedupeKey || '')
    if (!key) return task()

    const currentTime = now()
    const cached = completed.get(key)
    if (cached && currentTime < cached.expiresAt) {
      return { value: cached.value, deduplicated: true }
    }
    if (cached) {
      completed.delete(key)
    }

    if (inFlight.has(key)) {
      const value = await inFlight.get(key)
      return { value, deduplicated: true }
    }

    const promise = Promise.resolve().then(() => task())
    inFlight.set(key, promise)
    try {
      const value = await promise
      const finishedAt = now()
      pruneDedupe(finishedAt)
      completed.set(key, {
        value,
        expiresAt: finishedAt + Math.max(1, Number(ttlMs) || dedupeTtlMs),
      })
      return { value, deduplicated: false }
    } finally {
      inFlight.delete(key)
    }
  }

  function stats() {
    pruneDedupe()
    return {
      activeQueues: queues.size,
      inFlightDedupe: inFlight.size,
      completedDedupe: completed.size,
    }
  }

  return {
    enqueue,
    deduplicate,
    pruneDedupe,
    stats,
  }
}
