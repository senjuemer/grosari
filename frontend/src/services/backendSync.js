import { createHostedSyncAdapter } from './hostedSyncAdapter'
import { createSyncEngine } from './syncEngine'

export function createBackendRequest({ origin, fetchImpl }) {
  const url = new URL(origin)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || !['http:', 'https:'].includes(url.protocol) || typeof fetchImpl !== 'function') throw new TypeError('Explicit API origin and fetch implementation required')
  return async (path, options) => {
    if (!path.startsWith('/api/stores/') || path.includes('://')) throw new Error('Invalid API path')
    const response = await fetchImpl(`${url.origin}${path}`, { ...options, cache: 'no-store', credentials: 'omit', redirect: 'error' })
    let result
    try { result = await response.json() } catch { throw Object.assign(new Error('Unknown server outcome'), { code: 'UNKNOWN_OUTCOME' }) }
    if (!response.ok) return { error: { code: result?.error?.code || (response.status === 401 ? 'PGRST301' : 'UNKNOWN_OUTCOME'), message: result?.error?.message || 'Request unavailable', status: response.status } }
    return result
  }
}

// Local/test composition. No environment switch or automatic app registration.
export function createBackendSync({ request, getSession, getActiveUser, verifyUser, enabled = false, ...engineOptions }) {
  if (typeof request !== 'function' || typeof verifyUser !== 'function') throw new TypeError('Explicit transport and identity verification required')
  const adapter = createHostedSyncAdapter({ enabled, getSession, getActiveUser,
    clientFactory: async ({ accessToken }) => ({
      auth: { getUser: () => verifyUser(accessToken) },
      rpc: (method, args) => request(`/api/stores/${encodeURIComponent(args.target_store)}/sync/${encodeURIComponent(method)}`, {
        method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
      }),
    }),
  })
  const engine = createSyncEngine({ ...engineOptions, transport: adapter })
  let active = null, activeScope = null, stopped = false
  return Object.freeze({
    ...engine,
    run(user) {
      if (stopped) return Promise.reject(new Error('Synchronization stopped'))
      const scope = JSON.stringify([user?.id, user?.storeId, user?.storeRole])
      if (active) return activeScope === scope ? active : Promise.reject(new Error('Synchronization scope changed'))
      activeScope = scope
      active = engine.sync({ ...user }).finally(() => { active = null; activeScope = null })
      return active
    },
    async stop() { stopped = true; await active },
  })
}
