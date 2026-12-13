import { supabase } from './supabase'

export async function listMysqlSyncClients({ storeId, client = supabase } = {}) {
  if (!storeId || !client?.rpc) return []
  const { data, error } = await client.rpc('list_mysql_sync_clients', { target_store: storeId })
  if (error) throw new Error(error.message || 'Could not load MySQL mirror sync clients.')
  return Array.isArray(data) ? data : []
}

export async function createMysqlSyncClient({ storeId, label, ttlDays = 90, client = supabase } = {}) {
  if (!storeId || !client?.rpc) throw new Error('Store ID required.')
  const { data, error } = await client.rpc('create_mysql_sync_client', {
    target_store: storeId,
    client_label: String(label || 'Local MySQL Mirror').trim(),
    ttl_days: ttlDays,
  })
  if (error) throw new Error(error.message || 'Could not create MySQL mirror client token.')
  return data
}

export async function revokeMysqlSyncClient({ storeId, clientId, client = supabase } = {}) {
  if (!storeId || !clientId || !client?.rpc) throw new Error('Store and client IDs are required.')
  const { error } = await client.rpc('revoke_mysql_sync_client', {
    target_store: storeId,
    target_client: clientId,
  })
  if (error) throw new Error(error.message || 'Could not revoke MySQL mirror client.')
  return true
}
