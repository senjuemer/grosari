import { apiUrl } from './api'
import { resolveApiBaseUrl } from './apiBaseUrl'
import { supabase } from './supabase'

const PROCESSED_SCANS_PREFIX = 'grosari:processed-scan-ids:v2:'
const MAX_PROCESSED_SCAN_IDS = 200
const POLL_INTERVAL_MS = 800

const memoryProcessedByStore = new Map()

function createScanId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function storeBucket(storeId) {
  let set = memoryProcessedByStore.get(storeId)
  if (!set) {
    set = new Set()
    memoryProcessedByStore.set(storeId, set)
  }
  return set
}

function loadProcessedIds(storeId) {
  try {
    const raw = globalThis.sessionStorage?.getItem(`${PROCESSED_SCANS_PREFIX}${storeId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

function hasProcessedScan(storeId, scanId) {
  if (!storeId || !scanId) return false
  const mem = storeBucket(storeId)
  if (mem.has(scanId)) return true
  const persisted = loadProcessedIds(storeId)
  if (persisted.includes(scanId)) {
    mem.add(scanId)
    return true
  }
  return false
}

function markScanProcessed(storeId, scanId) {
  if (!storeId || !scanId) return
  const mem = storeBucket(storeId)
  mem.add(scanId)
  if (mem.size > MAX_PROCESSED_SCAN_IDS) {
    const oldest = mem.values().next().value
    mem.delete(oldest)
  }
  try {
    const next = [...new Set([...loadProcessedIds(storeId), scanId])].slice(-MAX_PROCESSED_SCAN_IDS)
    globalThis.sessionStorage?.setItem(`${PROCESSED_SCANS_PREFIX}${storeId}`, JSON.stringify(next))
  } catch {
    /* ignore storage limits */
  }
}

export function clearProcessedScanCache(storeId = null) {
  if (storeId) {
    memoryProcessedByStore.delete(storeId)
    try {
      globalThis.sessionStorage?.removeItem(`${PROCESSED_SCANS_PREFIX}${storeId}`)
    } catch {
      /* ignore */
    }
    return
  }
  memoryProcessedByStore.clear()
  try {
    const keys = []
    for (let i = 0; i < (globalThis.sessionStorage?.length || 0); i++) {
      const key = globalThis.sessionStorage.key(i)
      if (key && key.startsWith(PROCESSED_SCANS_PREFIX)) keys.push(key)
    }
    keys.forEach((key) => globalThis.sessionStorage.removeItem(key))
  } catch {
    /* ignore */
  }
}

async function resolveAccessToken(getAccessToken) {
  if (typeof getAccessToken === 'function') {
    const token = await getAccessToken()
    if (typeof token === 'string' && token.trim()) return token.trim()
  } else if (typeof supabase?.auth?.getSession === 'function') {
    const { data } = await supabase.auth.getSession()
    const token = data?.session?.access_token
    if (typeof token === 'string' && token.trim()) return token.trim()
  }
  throw new Error('Your session is missing or expired. Sign in again.')
}

export function resolveScannerUrl(storeId, subpath, apiOrigin = resolveApiBaseUrl()) {
  if (typeof storeId !== 'string' || !storeId.trim()) {
    throw new Error('An active store is required for scanner relay requests.')
  }
  const cleanSubpath = subpath.startsWith('/') ? subpath : `/${subpath}`
  return apiUrl(`/api/stores/${encodeURIComponent(storeId.trim())}/scanner${cleanSubpath}`, apiOrigin)
}

async function relayRequest(
  storeId,
  subpath,
  { method = 'GET', body, timeoutMs = 4500, getAccessToken, apiOrigin = resolveApiBaseUrl(), fetchImpl = globalThis.fetch } = {},
) {
  const token = await resolveAccessToken(getAccessToken)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(resolveScannerUrl(storeId, subpath, apiOrigin), {
      method,
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      throw new Error(data?.message || `Scanner request failed (${response.status})`)
    }
    return data
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchScannerInfo({ storeId, getAccessToken, apiOrigin, fetchImpl } = {}) {
  return relayRequest(storeId, '/info', { getAccessToken, apiOrigin, fetchImpl })
}

export async function fetchScannerCatalog({ storeId, getAccessToken, apiOrigin, fetchImpl } = {}) {
  return relayRequest(storeId, '/catalog', { getAccessToken, apiOrigin, fetchImpl })
}

export async function fetchPendingScans({ storeId, since = null, getAccessToken, apiOrigin, fetchImpl } = {}) {
  const query = since ? `?since=${encodeURIComponent(since)}` : ''
  return relayRequest(storeId, `/pending${query}`, { timeoutMs: 2500, getAccessToken, apiOrigin, fetchImpl })
}

export async function sendPhoneScan({ storeId, scanId = null, barcode = null, code = null, getAccessToken, apiOrigin, fetchImpl } = {}) {
  const cleanCode = String(barcode ?? code ?? '').trim()
  if (!cleanCode) {
    throw new Error('Barcode or SKU code is required.')
  }
  const resolvedScanId = scanId || createScanId()

  return relayRequest(storeId, '/scan', {
    method: 'POST',
    getAccessToken,
    apiOrigin,
    fetchImpl,
    body: {
      scanId: resolvedScanId,
      barcode: cleanCode,
      code: cleanCode,
    },
  })
}

export function subscribeToPhoneScans(
  { storeId, getAccessToken, apiOrigin = resolveApiBaseUrl(), fetchImpl = globalThis.fetch, pollIntervalMs = POLL_INTERVAL_MS } = {},
  onScan,
  onStatusChange = null,
) {
  if (typeof window === 'undefined' || !storeId) {
    onStatusChange?.('unsupported')
    return () => {}
  }

  let closed = false
  let sinceIso = new Date(Date.now() - 2000).toISOString()
  let pollInFlight = false
  let sseController = null

  const deliverScan = (event) => {
    if (closed || !event) return
    const id = String(event.scanId || event.eventId || '').trim()
    if (id && hasProcessedScan(storeId, id)) return
    if (id) markScanProcessed(storeId, id)
    if (event.createdAt && event.createdAt > sinceIso) {
      sinceIso = event.createdAt
    }
    onScan?.(event)
  }

  onStatusChange?.('connecting')

  const connectSse = async () => {
    if (closed || typeof fetchImpl !== 'function') return
    try {
      const token = await resolveAccessToken(getAccessToken)
      if (closed) return
      sseController = new AbortController()
      const response = await fetchImpl(resolveScannerUrl(storeId, '/stream', apiOrigin), {
        method: 'GET',
        credentials: 'omit',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal: sseController.signal,
      })
      if (!response?.ok || !response.body || typeof response.body.getReader !== 'function') {
        return
      }
      onStatusChange?.('connected')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() || ''
        for (const frame of frames) {
          let eventName = 'message'
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (eventName === 'scan' && dataLines.length) {
            try {
              deliverScan(JSON.parse(dataLines.join('\n')))
            } catch {
              /* ignore malformed SSE payload */
            }
          }
        }
      }
    } catch {
      if (!closed) onStatusChange?.('reconnecting')
    }
  }

  void connectSse()

  const pollPending = async () => {
    if (closed || pollInFlight || typeof fetchImpl !== 'function') return
    pollInFlight = true
    try {
      const data = await fetchPendingScans({ storeId, since: sinceIso, getAccessToken, apiOrigin, fetchImpl })
      if (closed) return
      if (data?.ok) {
        onStatusChange?.('connected')
        const scans = Array.isArray(data.scans) ? data.scans : []
        for (const scan of scans) {
          deliverScan(scan)
        }
        if (data.serverTime && scans.length > 0) {
          sinceIso = data.serverTime
        }
      }
    } catch {
      /* ignore transient offline/network errors */
    } finally {
      pollInFlight = false
    }
  }

  const pollTimer = setInterval(() => {
    void pollPending()
  }, pollIntervalMs)

  return () => {
    closed = true
    clearInterval(pollTimer)
    sseController?.abort()
  }
}
