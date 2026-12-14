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
