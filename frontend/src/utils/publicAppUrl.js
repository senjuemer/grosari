export const DEFAULT_PUBLIC_APP_URL = 'http://localhost:5173'

export function getPublicAppOrigin(explicitOrigin) {
  const explicit = String(explicitOrigin || '').trim().replace(/\/+$/, '')
  if (explicit) return explicit

  const envUrl = String(import.meta.env?.VITE_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '')
  if (envUrl) return envUrl

  const runtimeOrigin = String(globalThis.location?.origin || '').trim().replace(/\/+$/, '')
  if (/^https?:\/\//i.test(runtimeOrigin)) {
    return runtimeOrigin
  }

  return DEFAULT_PUBLIC_APP_URL
}

export function buildPublicAppUrl(path = '/', explicitOrigin) {
  const base = getPublicAppOrigin(explicitOrigin)
  const cleanPath = String(path || '/').startsWith('/') ? String(path || '/') : `/${path}`
  return `${base}${cleanPath}`
}
