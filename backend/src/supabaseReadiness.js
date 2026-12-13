import { createPublicKey } from 'node:crypto'

// No session or tenant data is required. PostgreSQL's permission denial proves
// that PostgREST reached the database with the anonymous role.
export function createSupabaseReadiness({ supabase, supabasePublishableKey }, fetchImpl = fetch) {
  let pending, last, expires = 0
  async function check() {
    const [keys, database] = await Promise.allSettled([
      (async () => {
        const response = await fetchImpl(supabase.jwksUrl, { signal: AbortSignal.timeout(3500), redirect: 'error' })
        if (!response.ok) return false
        const jwks = await response.json()
        return jwks.keys.some(key => key.alg === 'ES256' && key.kty === 'EC' && key.crv === 'P-256' && key.kid && !key.d
          && createPublicKey({ key, format: 'jwk' }).asymmetricKeyType === 'ec')
      })(),
      (async () => {
        const apiKey = supabasePublishableKey || supabase?.serviceRoleKey || ''
        const response = await fetchImpl(supabase.url + '/rest/v1/store?select=store_id&limit=0', {
          headers: { apikey: apiKey }, signal: AbortSignal.timeout(3500), redirect: 'error',
        })
        if (response.ok) {
          const data = await response.json().catch(() => null)
          return Array.isArray(data)
        }
        return [401, 403].includes(response.status) && (await response.json().catch(() => ({}))).code === '42501'
      })(),
    ])
    last = { jwks: keys.value === true, database: database.value === true }
    expires = Date.now() + 10_000
    return last
  }
  return () => {
    if (Date.now() < expires) return Promise.resolve(last)
    pending ||= check().finally(() => { pending = null })
    return pending
  }
}
