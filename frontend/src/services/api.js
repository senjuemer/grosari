import { resolveApiBaseUrl } from './apiBaseUrl.js'

function cleanPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new TypeError('API paths must be absolute paths beginning with /.')
  }
  return path
}

export function normalizeApiOrigin(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('VITE_API_URL must be a valid HTTP(S) origin.')
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('VITE_API_URL must be a credential-free HTTP(S) origin.')
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error('VITE_API_URL must not include an API path.')
  }
  return parsed.origin
}

export function apiUrl(path, apiOrigin = resolveApiBaseUrl()) {
  const normalizedPath = cleanPath(path)
  const origin = normalizeApiOrigin(apiOrigin)
  return origin ? `${origin}${normalizedPath}` : normalizedPath
}

export function apiRequest(path, options = {}, apiOrigin = resolveApiBaseUrl()) {
  return fetch(apiUrl(path, apiOrigin), options)
}

