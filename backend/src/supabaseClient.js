import { createClient } from '@supabase/supabase-js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const INT_PATTERN = /^[1-9]\d{0,9}$/
export const MAX_INT32 = 2_147_483_647

/**
 * Normalizes SUPABASE_SERVICE_ROLE_KEY, supporting both modern `sb_secret_...`
 * keys and legacy `service_role` JWTs (`eyJ...`), and stripping accidental
 * placeholder prefixes (`sb_secret_YOUR_SECRET_KEY`) when followed by `sb_secret_`.
 */
export function normalizeSupabaseSecretKey(rawKey) {
  let key = String(rawKey || '').trim()
  if (!key) return ''
  if (key.startsWith('sb_secret_YOUR_SECRET_KEYsb_secret_')) {
    key = key.slice('sb_secret_YOUR_SECRET_KEY'.length)
  }
  return key
}

export function isValidPublishableKey(rawKey) {
  const key = String(rawKey || '').trim()
  if (!key || key === 'your_publishable_key' || key === 'your_anon_key' || /service[_-]?role|secret/i.test(key)) {
    return false
  }
  if (key.startsWith('sb_publishable_')) return key.length > 'sb_publishable_'.length
  const parts = key.split('.')
  return parts.length === 3 && parts.every((part) => part.length > 0)
}

export function isValidServiceRoleKey(rawKey) {
  const key = normalizeSupabaseSecretKey(rawKey)
  if (!key || key === 'sb_secret_YOUR_SECRET_KEY' || key === 'your_service_role_key_here') {
    return false
  }
  if (key.startsWith('sb_secret_')) return key.length > 'sb_secret_'.length
  const parts = key.split('.')
  return parts.length === 3 && parts.every((part) => part.length > 0)
}

export function isPositiveIntId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 && value <= MAX_INT32
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!INT_PATTERN.test(trimmed)) return false
    const num = Number(trimmed)
    return Number.isSafeInteger(num) && num > 0 && num <= MAX_INT32
  }
  return false
}

export function toIntId(value) {
  if (!isPositiveIntId(value)) return null
  return Number(value)
}

export const isPositiveBigIntId = isPositiveIntId
export const toBigIntId = toIntId

export function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim())
}

export function isSupportedEntityId(value) {
  return isPositiveIntId(value) || isUuid(value)
}

function createTimedFetch(fetchImpl = fetch) {
  return (input, init = {}) => {
    const deadline = AbortSignal.timeout(8000)
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    return fetchImpl(input, { ...init, signal, redirect: 'error' })
  }
}

/**
 * Creates a backend Supabase client using SUPABASE_SERVICE_ROLE_KEY (when valid,
 * supporting both `sb_secret_...` and legacy `service_role` JWTs) or falling back
 * to SUPABASE_PUBLISHABLE_KEY.
 */
export function createSupabaseBackendClient({
  supabaseUrl,
  serviceRoleKey = '',
  publishableKey = '',
  accessToken = '',
  createClientImpl = createClient,
  fetchImpl = fetch,
} = {}) {
  const cleanUrl = String(supabaseUrl || '').trim().replace(/\/$/, '')
  if (!cleanUrl || !cleanUrl.startsWith('https://')) {
    throw new TypeError('A valid HTTPS SUPABASE_URL is required.')
  }
  const normalizedServiceKey = normalizeSupabaseSecretKey(serviceRoleKey)
  const cleanPublishableKey = String(publishableKey || '').trim()
  const activeKey = isValidServiceRoleKey(normalizedServiceKey) ? normalizedServiceKey : cleanPublishableKey
  if (!activeKey) {
    throw new TypeError('SUPABASE_SERVICE_ROLE_KEY or SUPABASE_PUBLISHABLE_KEY is required.')
  }

  const headers = accessToken && activeKey === cleanPublishableKey
    ? { Authorization: `Bearer ${accessToken}` }
    : undefined

  return createClientImpl(cleanUrl, activeKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      ...(headers ? { headers } : {}),
      fetch: createTimedFetch(fetchImpl),
    },
  })
}
