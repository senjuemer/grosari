import { buildApiUrl, resolveApiBaseUrl } from './apiBaseUrl'
import { getApiSessionToken } from './mobilePinAuth'
import { supabase } from './supabase'

function isCustomRpcClient(client) {
  return Boolean(client && client !== supabase && typeof client.rpc === 'function' && !client.isExpressSyncClient)
}

async function requestSyncClientApi(path, { method = 'GET', body = null, fetchImpl = globalThis.fetch } = {}) {
  const token = getApiSessionToken()
  if (!token) {
    throw new Error('Your session has expired. Sign in again.')
  }
  const response = await fetchImpl(buildApiUrl(path), {
    method,
    credentials: 'omit',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body != null ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload?.message || payload?.error?.message || `Sync client request failed (${response.status}).`)
  }
  return payload
}

export async function listMysqlSyncClients({ storeId, client = supabase, fetchImpl = globalThis.fetch } = {}) {
  if (!storeId) return []
  if (isCustomRpcClient(client)) {
    const { data, error } = await client.rpc('list_mysql_sync_clients', { target_store: storeId })
    if (error) throw new Error(error.message || 'Could not load MySQL mirror sync clients.')
    return Array.isArray(data) ? data : []
  }
  if (!resolveApiBaseUrl({}) && import.meta.env?.MODE === 'test') return []
  const payload = await requestSyncClientApi(`/api/stores/${encodeURIComponent(storeId)}/sync/clients`, { fetchImpl })
  return Array.isArray(payload?.clients) ? payload.clients : []
}

export async function createMysqlSyncClient({ storeId, label, ttlDays = 90, client = supabase, fetchImpl = globalThis.fetch } = {}) {
  if (!storeId) throw new Error('Store ID required.')
  const cleanLabel = String(label || 'Local MySQL Mirror').trim()
  if (isCustomRpcClient(client)) {
    const { data, error } = await client.rpc('create_mysql_sync_client', {
      target_store: storeId,
      client_label: cleanLabel,
      ttl_days: ttlDays,
    })
    if (error) throw new Error(error.message || 'Could not create MySQL mirror client token.')
    return data
  }
  return requestSyncClientApi(`/api/stores/${encodeURIComponent(storeId)}/sync/clients`, {
    method: 'POST',
    body: { label: cleanLabel, ttlDays },
    fetchImpl,
  })
}

export async function revokeMysqlSyncClient({ storeId, clientId, client = supabase, fetchImpl = globalThis.fetch } = {}) {
  if (!storeId || !clientId) throw new Error('Store and client IDs are required.')
  if (isCustomRpcClient(client)) {
    const { error } = await client.rpc('revoke_mysql_sync_client', {
      target_store: storeId,
      target_client: clientId,
    })
    if (error) throw new Error(error.message || 'Could not revoke MySQL mirror client.')
    return true
  }
  await requestSyncClientApi(`/api/stores/${encodeURIComponent(storeId)}/sync/clients/${encodeURIComponent(clientId)}`, {
    method: 'DELETE',
    fetchImpl,
  })
  return true
}
