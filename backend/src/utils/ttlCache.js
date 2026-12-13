/**
 * Bounded TTL + LRU in-memory cache with prefix invalidation.
 * Designed for long-running single-host shifts with flat memory usage.
 */
export function createTtlCache({ maxEntries = 500, defaultTtlMs = 10_000, now = () => Date.now() } = {}) {
  const store = new Map()
  let hits = 0
  let misses = 0

  function pruneExpired(currentTime = now()) {
    for (const [key, entry] of store.entries()) {
      if (currentTime >= entry.expiresAt) {
        store.delete(key)
      }
    }
  }

  function get(key) {
    const entry = store.get(key)
    if (!entry) {
      misses += 1
      return undefined
    }
    const currentTime = now()
    if (currentTime >= entry.expiresAt) {
      store.delete(key)
      misses += 1
      return undefined
    }
    // Refresh insertion order for LRU eviction.
    store.delete(key)
    store.set(key, entry)
    hits += 1
    return entry.value
  }

  function set(key, value, ttlMs = defaultTtlMs) {
    const currentTime = now()
    const safeTtl = Math.max(1, Number(ttlMs) || defaultTtlMs)
    if (store.has(key)) {
      store.delete(key)
    } else if (store.size >= maxEntries) {
      pruneExpired(currentTime)
      while (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value
        if (oldestKey === undefined) break
        store.delete(oldestKey)
      }
    }
    store.set(key, { value, expiresAt: currentTime + safeTtl })
    return value
  }

  function del(key) {
    return store.delete(key)
  }

  function invalidatePrefix(prefix) {
    const target = String(prefix || '')
    if (!target) return 0
    let removed = 0
    for (const key of store.keys()) {
      if (String(key).startsWith(target)) {
        store.delete(key)
        removed += 1
      }
    }
    return removed
  }

  function clear() {
    store.clear()
  }

  function stats() {
    pruneExpired()
    return {
      size: store.size,
      maxEntries,
      hits,
      misses,
    }
  }

  return {
    get,
    set,
    delete: del,
    invalidatePrefix,
    clear,
    pruneExpired,
    stats,
  }
}
