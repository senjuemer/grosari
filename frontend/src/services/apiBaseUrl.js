export const DEFAULT_PRODUCTION_API_URL = 'https://grosari-backend.onrender.com'

export function normalizeApiBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' && typeof rawUrl !== 'number') return ''
  return String(rawUrl)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '')
    .replace(/\/+$/, '')
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
}

/**
 * Resolves the backend API origin for all frontend HTTP calls.
 *
 * Reads `VITE_API_BASE_URL` or `VITE_API_URL`, strips trailing slashes and a
 * trailing `/api` segment so paths never duplicate `/api/api/`, and falls back
 * to the live Render backend when running in production or on `*.vercel.app`
 * so POST requests never hit Vercel's static CDN and fail with 405.
 */
export function resolveApiBaseUrl({
  env = import.meta.env,
  locationObj = typeof window !== 'undefined' ? window.location : globalThis.location,
} = {}) {
  const configured = normalizeApiBaseUrl(env?.VITE_API_BASE_URL || env?.VITE_API_URL || '')
  if (configured) return configured

  const hostname = String(locationObj?.hostname || '').trim().toLowerCase()
  const isVercelHost = hostname === 'vercel.app' || hostname.endsWith('.vercel.app')
  const isLocalOnly = String(env?.VITE_LOCAL_ONLY || '').trim() === 'true'
  const isNonLocalProd = Boolean(env?.PROD) && !isLocalOnly && Boolean(hostname) && !isLoopbackHost(hostname)

  if (isVercelHost || isNonLocalProd) {
    return DEFAULT_PRODUCTION_API_URL
  }
  return ''
}

export function buildApiUrl(path, options) {
  const raw = String(path || '')
  const cleanPath = raw.startsWith('/') ? raw : `/${raw}`
  const baseUrl = resolveApiBaseUrl(options)
  return baseUrl ? `${baseUrl}${cleanPath}` : cleanPath
}

function createTimeoutSignal(timeoutMs = 60_000) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs)
  }
  return undefined
}

/**
 * Executes an API fetch with a 60s timeout and automatic `/api/health` cold-start
 * wake-up retry when Render is sleeping or returns a 502/503/504 gateway response.
 */
export async function fetchWithColdStartWakeup(
  path,
  init = {},
  {
    timeoutMs = 60_000,
    healthTimeoutMs = 55_000,
    hintDelayMs = 3_500,
    fetchImpl = globalThis.fetch,
    onWakingUp = null,
    dispatchProgress = false,
  } = {},
) {
  const url = /^https?:\/\//i.test(String(path || '')) ? String(path) : buildApiUrl(path)
  const isWakeupStatus = (res) => Boolean(res && typeof res.status === 'number' && [502, 503, 504].includes(res.status))
  const notifyWaking = (message = 'Connecting to cloud server…') => {
    try { onWakingUp?.(message) } catch { /* ignore */ }
    if (dispatchProgress && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('grosari:sync-progress', { detail: { phase: 'wakeup', step: message } }))
    }
  }

  let hintTimer = null
  if (import.meta.env?.MODE !== 'test' && (typeof onWakingUp === 'function' || dispatchProgress)) {
    hintTimer = setTimeout(() => notifyWaking('Connecting to cloud server…'), hintDelayMs)
  }

  try {
    let firstError = null
    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: init.signal || createTimeoutSignal(timeoutMs),
      })
      if (!isWakeupStatus(response)) {
        return response
      }
    } catch (err) {
      if (err?.name === 'AbortError' && init.signal?.aborted) throw err
      firstError = err
    }

    notifyWaking('Connecting to cloud server…')
    try {
      await fetchImpl(buildApiUrl('/api/health'), {
        method: 'GET',
        credentials: 'omit',
        signal: createTimeoutSignal(healthTimeoutMs),
      }).catch(() => null)
    } catch {
      /* proceed to final retry attempt */
    }

    try {
      return await fetchImpl(url, {
        ...init,
        signal: init.signal || createTimeoutSignal(timeoutMs),
      })
    } catch (retryErr) {
      throw retryErr || firstError
    }
  } finally {
    if (hintTimer) clearTimeout(hintTimer)
  }
}
