import { buildApiUrl, fetchWithColdStartWakeup, resolveApiBaseUrl } from './apiBaseUrl'
import { getApiSessionToken } from './mobilePinAuth'

export function emitLocalMutation(entityType = 'all') {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('grosari:local-mutation', { detail: { entityType } }))
  }
}

export function shouldUseExpressSyncClient(client, defaultClient) {
  const localOnly = String(import.meta.env?.VITE_LOCAL_ONLY || '').trim() === 'true'
  return Boolean(
    client === defaultClient
    && !(client?.isLocalStub && localOnly)
    && getApiSessionToken()
    && resolveApiBaseUrl({}),
  )
}

export async function warmUpBackendHealth({ fetchImpl = globalThis.fetch, onWakingUp = null } = {}) {
  if (!resolveApiBaseUrl({}) && import.meta.env?.MODE === 'test') return { ok: true, skipped: true }
  try {
    const response = await fetchWithColdStartWakeup('/api/health', {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    }, {
      timeoutMs: 25_000,
      healthTimeoutMs: 55_000,
      fetchImpl,
      onWakingUp,
      dispatchProgress: true,
    })
    return { ok: Boolean(response?.ok), status: response?.status ?? 0 }
  } catch {
    return { ok: false, status: 0 }
  }
}

async function apiJson(path, { method = 'GET', body = null, fetchImpl = globalThis.fetch, onWakingUp = null } = {}) {
  const token = getApiSessionToken()
  if (!token) {
    return {
      data: null,
      error: {
        code: 'AUTH_REQUIRED',
        status: 401,
        message: 'Your login session expired. Please sign out and sign in again to finish syncing.',
      },
    }
  }
  try {
    const response = await fetchWithColdStartWakeup(path, {
      method,
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    }, {
      timeoutMs: 60_000,
      fetchImpl,
      onWakingUp,
      dispatchProgress: true,
    })
    if (!response || typeof response.ok !== 'boolean') {
      const status = response?.status ?? response?.response?.status ?? 0
      return {
        data: null,
        error: {
          code: 'SERVER_WAKING',
          status,
          message: response?.error?.message || response?.message || 'Cloud server did not respond. Tap Sync Now again in a moment.',
        },
      }
    }
    const status = response?.status ?? 0
    const payload = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
    if (!response.ok) {
      if (status === 401) {
        return {
          data: null,
          error: {
            code: 'AUTH_REQUIRED',
            status: 401,
            message: 'Your login session expired. Please sign out and sign in again to finish syncing.',
          },
        }
      }
      if (status === 403) {
        return {
          data: null,
          error: {
            code: 'STORE_ACCESS_DENIED',
            status: 403,
            message: payload?.error?.message || payload?.message || 'Store access permission was denied.',
          },
        }
      }
      if ([502, 503, 504].includes(status)) {
        return {
          data: null,
          error: {
            code: payload?.error?.code || 'SERVER_WAKING',
            status,
            message: payload?.error?.message || payload?.message || 'Cloud server is waking up. Tap Sync Now again in a few seconds.',
          },
        }
      }
      return {
        data: null,
        error: {
          code: payload?.error?.code || payload?.error || (status === 409 ? '23505' : 'API_ERROR'),
          status,
          message: payload?.error?.message || payload?.message || `Request failed (${status})`,
        },
      }
    }
    return { data: payload?.data ?? payload, error: null }
  } catch (err) {
    return {
      data: null,
      error: {
        code: 'SERVER_WAKING',
        status: 0,
        message: err?.name === 'AbortError' || /timeout/i.test(String(err?.message || ''))
          ? 'Cloud server took too long to wake up. Tap Sync Now again in a moment.'
          : (err?.message || 'Network unavailable while connecting to cloud server.'),
      },
    }
  }
}

/**
 * PostgREST & RPC adapter backed by the authenticated Grosari Express API
 * (`/api/stores/:storeId/...`), bypassing anonymous-RLS restrictions cleanly
 * while mirroring writes across both Supabase and MySQL.
 */
export function createExpressSyncClient({ user, fetchImpl = globalThis.fetch } = {}) {
  const storeId = user?.storeId
  const userId = user?.id

  return {
    isExpressSyncClient: true,
    auth: {
      async getUser() {
        return { data: { user: userId != null ? { id: userId } : null }, error: null }
      },
      async getSession() {
        const token = getApiSessionToken()
        return {
          data: {
            session: token && userId != null ? { access_token: token, user: { id: userId } } : null,
          },
          error: null,
        }
      },
    },
    async rpc(method, args = {}) {
      if (method === 'list_mysql_sync_clients') {
        const res = await apiJson(`/api/stores/${encodeURIComponent(args.target_store || storeId)}/sync/clients`, { fetchImpl })
        if (res.error) return res
        return { data: res.data?.clients ?? res.data ?? [], error: null }
      }
      if (method === 'create_mysql_sync_client') {
        const res = await apiJson(`/api/stores/${encodeURIComponent(args.target_store || storeId)}/sync/clients`, {
          method: 'POST',
          body: {
            label: args.client_label || args.label || 'Local MySQL Mirror',
            ttlDays: args.ttl_days ?? args.ttlDays ?? 90,
          },
          fetchImpl,
        })
        if (res.error) return res
        return { data: res.data, error: null }
      }
      if (method === 'revoke_mysql_sync_client') {
        const res = await apiJson(
          `/api/stores/${encodeURIComponent(args.target_store || storeId)}/sync/clients/${encodeURIComponent(args.target_client || args.clientId)}`,
          { method: 'DELETE', fetchImpl },
        )
        return res
      }
      if (method === 'register_store_device') {
        const deviceId = args.operation || (typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : String(Date.now()))
        return { data: deviceId, error: null }
      }
      if (method === 'assert_store_device') {
        return {
          data: {
            status: 'active',
            store_id: String(args.target_store || storeId || ''),
            user_id: userId != null ? String(userId) : '',
            device_id: args.device,
            role: user?.storeRole || 'owner',
          },
          error: null,
        }
      }
      if (method === 'check_gcash_reference_used') {
        const res = await apiJson(`/api/stores/${encodeURIComponent(args.target_store || storeId)}/gcash`, { fetchImpl })
        if (res.error) return { data: { used: false }, error: res.error }
        const list = Array.isArray(res.data?.rows) ? res.data.rows : (Array.isArray(res.data) ? res.data : [])
        const targetRef = String(args.raw_reference || '').replace(/\s+/g, '').toUpperCase()
        const used = list.some((r) => String(r.reference_number || '').replace(/\s+/g, '').toUpperCase() === targetRef)
        return { data: { used }, error: null }
      }
      const targetStore = args.target_store || storeId
      const res = await apiJson(`/api/stores/${encodeURIComponent(targetStore)}/sync/${encodeURIComponent(method)}`, {
        method: 'POST',
        body: args,
        fetchImpl,
      })
      if (res.error) return res
      if (method === 'complete_sale' && res.data && typeof res.data === 'object') {
        // Normalize strict ack contract expected by hostedSyncAdapter.acknowledgement()
        return {
          data: {
            status: res.data.status,
            sale_id: res.data.sale_id,
            receipt_number: res.data.receipt_number,
            total: res.data.total,
            ...(res.data.utang ? { utang: res.data.utang } : {}),
          },
          error: null,
        }
      }
      return res
    },
    from(table) {
      const state = {
        op: 'select',
        payload: null,
        filters: [],
        singleMode: null,
      }
      const run = async () => {
        const sid = encodeURIComponent(storeId || '')
        const wrapSingle = (val, err = null) => {
          if (err) return { data: null, error: err }
          if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
            return { data: Array.isArray(val) ? (val[0] ?? null) : val, error: null }
          }
          return { data: val, error: null }
        }

        if (table === 'store') {
          if (state.op === 'update') {
            const res = await apiJson(`/api/stores/${sid}/profile`, { method: 'PATCH', body: state.payload, fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          const res = await apiJson(`/api/stores/${sid}/store`, { fetchImpl })
          return wrapSingle(res.data?.store ?? res.data, res.error)
        }

        if (table === 'products') {
          if (state.op === 'insert') {
            const res = await apiJson(`/api/stores/${sid}/products`, { method: 'POST', body: state.payload, fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          if (state.op === 'update') {
            const pid = state.filters.find(([k]) => k === 'product_id')?.[1]
            const res = await apiJson(`/api/stores/${sid}/products/${encodeURIComponent(pid)}`, { method: 'PATCH', body: state.payload, fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          if (state.op === 'delete') {
            const pid = state.filters.find(([k]) => k === 'product_id')?.[1]
            const res = await apiJson(`/api/stores/${sid}/products/${encodeURIComponent(pid)}`, { method: 'DELETE', fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          const res = await apiJson(`/api/stores/${sid}/products`, { fetchImpl })
          return wrapSingle(res.data?.rows ?? res.data ?? [], res.error)
        }

        if (table === 'inventory') {
          if (state.op === 'insert') {
            return wrapSingle(state.payload, null)
          }
          if (state.op === 'update') {
            const pid = state.filters.find(([k]) => k === 'product_id')?.[1]
            if (pid != null && (state.payload?.quantity !== undefined || state.payload?.reorder_level !== undefined)) {
              const res = await apiJson(`/api/stores/${sid}/products/${encodeURIComponent(pid)}`, {
                method: 'PATCH',
                body: {
                  ...(state.payload?.quantity !== undefined ? { quantity: state.payload.quantity } : {}),
                  ...(state.payload?.reorder_level !== undefined ? { reorder_level: state.payload.reorder_level } : {}),
                },
                fetchImpl,
              })
              return wrapSingle(res.data || state.payload, res.error)
            }
            return wrapSingle(state.payload, null)
          }
          if (state.op === 'delete') {
            return wrapSingle({ deleted: true }, null)
          }
          const res = await apiJson(`/api/stores/${sid}/inventory`, { fetchImpl })
          return wrapSingle(res.data?.rows ?? res.data ?? [], res.error)
        }

        if (table === 'sales') {
          const res = await apiJson(`/api/stores/${sid}/sales`, { fetchImpl })
          let rows = Array.isArray(res.data?.rows) ? res.data.rows : (Array.isArray(res.data) ? res.data : [])
          const statusEq = state.filters.find(([k]) => k === 'status')?.[1]
          if (statusEq) rows = rows.filter((r) => r.status === statusEq)
          return wrapSingle(rows, res.error)
        }

        if (table === 'users') {
          const res = await apiJson('/api/auth/profile', { fetchImpl })
          const u = res.data?.user ?? null
          return wrapSingle(state.singleMode ? u : (u ? [u] : []), res.error)
        }

        if (table === 'gcash') {
          if (state.op === 'insert') {
            const res = await apiJson(`/api/stores/${sid}/gcash`, { method: 'POST', body: state.payload, fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          const res = await apiJson(`/api/stores/${sid}/gcash`, { fetchImpl })
          const rows = Array.isArray(res.data?.rows) ? res.data.rows : (Array.isArray(res.data) ? res.data : [])
          const refEq = state.filters.find(([k]) => k === 'reference_number')?.[1]
          const filtered = refEq ? rows.filter((r) => String(r.reference_number || '') === String(refEq)) : rows
          return wrapSingle(filtered, res.error)
        }

        if (table === 'eload') {
          if (state.op === 'insert') {
            const res = await apiJson(`/api/stores/${sid}/eload`, { method: 'POST', body: state.payload, fetchImpl })
            return wrapSingle(res.data, res.error)
          }
          const res = await apiJson(`/api/stores/${sid}/eload`, { fetchImpl })
          return wrapSingle(res.data?.rows ?? res.data ?? [], res.error)
        }

        if (table === 'utang') {
          if (state.op === 'update') {
            const uid = state.filters.find(([k]) => k === 'utang_id')?.[1]
            const res = await apiJson(`/api/stores/${sid}/utang/${encodeURIComponent(uid)}/pay`, {
              method: 'POST',
              body: {
                payment_amount: state.payload?.payment_amount ?? state.payload?.paid_amount,
                payment_method: state.payload?.payment_method || 'cash',
                reference_number: state.payload?.reference_number ?? null,
              },
              fetchImpl,
            })
            return wrapSingle(res.data, res.error)
          }
          const res = await apiJson(`/api/stores/${sid}/utang`, { fetchImpl })
          let rows = Array.isArray(res.data?.rows) ? res.data.rows : (Array.isArray(res.data) ? res.data : [])
          const uidFilter = state.filters.find(([k]) => k === 'utang_id')?.[1]
          const nameFilter = state.filters.find(([k]) => k === 'customer_name')?.[1]
          const statusIn = state.filters.find(([k]) => k === 'status')?.[1]
          if (uidFilter != null) rows = rows.filter((r) => String(r.utang_id) === String(uidFilter))
          if (nameFilter != null) rows = rows.filter((r) => String(r.customer_name || '') === String(nameFilter))
          if (Array.isArray(statusIn)) rows = rows.filter((r) => statusIn.includes(r.status))
          return wrapSingle(rows, res.error)
        }

        if (table === 'sync') {
          if (state.op === 'insert') {
            return wrapSingle({ sync_id: Date.now(), ...state.payload }, null)
          }
          const res = await apiJson(`/api/stores/${sid}/sync`, { fetchImpl })
          return wrapSingle(res.data?.rows ?? res.data ?? [], res.error)
        }

        return { data: state.singleMode ? null : [], error: null }
      }

      const builder = {
        select() { return builder },
        insert(payload) { state.op = 'insert'; state.payload = payload; return builder },
        update(payload) { state.op = 'update'; state.payload = payload; return builder },
        delete() { state.op = 'delete'; return builder },
        eq(k, v) { state.filters.push([k, v]); return builder },
        is(k, v) { state.filters.push([k, v]); return builder },
        in(k, v) { state.filters.push([k, v]); return builder },
        order() { return builder },
        limit() { return builder },
        range() { return builder },
        single() { state.singleMode = 'single'; return run() },
        maybeSingle() { state.singleMode = 'maybeSingle'; return run() },
        then(resolve, reject) { return run().then(resolve, reject) },
        catch(fn) { return run().catch(fn) },
      }
      return builder
    },
  }
}

export async function triggerBackendDualDbSync(storeId = null, { fetchImpl = globalThis.fetch } = {}) {
  const origin = resolveApiBaseUrl({})
  if (!origin && import.meta.env?.MODE === 'test') return { skipped: 'test_mode' }
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null
    try {
      const response = await fetchImpl(buildApiUrl('/api/sync/now'), {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(storeId != null ? { storeId } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!response.ok) return { ok: false, status: response.status }
      return await response.json().catch(() => ({ ok: true }))
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch {
    return { ok: false, skipped: 'unreachable' }
  }
}

export async function fetchBackendDualDbStatus({ fetchImpl = globalThis.fetch } = {}) {
  const origin = resolveApiBaseUrl({})
  if (!origin && import.meta.env?.MODE === 'test') return null
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null
    try {
      const response = await fetchImpl(buildApiUrl('/api/sync/status'), {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!response.ok) return null
      return await response.json().catch(() => null)
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch {
    return null
  }
}
