// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  applyRealtimeStoreProfileUpdate,
  cacheStoreStaffNames,
  classifyLegacyMigration,
  fetchAndCacheCloudStoreProfile,
  flushPendingStoreProfileSync,
  getCachedStoreProfile,
  getLegacyDeviceSettingsCandidate,
  keepCloudStoreProfile,
  resolveCashierDisplayName,
  saveStoreProfile,
} from './storeProfile'

const ownerUser = { id: 'owner-1', storeId: 'store-sync-a', storeRole: 'owner', role: 'admin', storeName: 'Old Name' }
const cashierUser = { id: 'cashier-1', storeId: 'store-sync-a', storeRole: 'cashier', role: 'cashier', storeName: 'Old Name', email: 'cashier@example.com' }

function createMockSupabase(initialStore, { rpcError = null } = {}) {
  let cloudStore = { ...initialStore }
  return {
    getCloudStore: () => ({ ...cloudStore }),
    rpc: vi.fn(async (fn, args) => {
      if (rpcError) return { data: null, error: rpcError }
      if (fn !== 'update_store_profile') return { data: null, error: { message: 'Unknown RPC' } }
      if (args.target_store !== cloudStore.id) return { data: null, error: { message: 'Access denied' } }
      if (args.payload.expected_version && args.payload.expected_version !== cloudStore.settings_version) {
        return { data: null, error: { message: 'STORE_SETTINGS_CONFLICT' } }
      }
      cloudStore = {
        ...cloudStore,
        name: args.payload.name,
        owner_name: args.payload.owner_name,
        address: args.payload.address,
        contact: args.payload.contact,
        receipt_message: args.payload.receipt_message,
        settings_version: cloudStore.settings_version + 1,
        updated_at: new Date().toISOString(),
      }
      return { data: cloudStore, error: null }
    }),
    from: vi.fn(() => {
      const chain = {
        select: () => chain,
        eq: (_col, val) => {
          chain._eqVal = val
          return chain
        },
        single: async () => ({
          data: chain._eqVal === cloudStore.id ? cloudStore : null,
          error: null,
        }),
      }
      return chain
    }),
  }
}

beforeEach(async () => {
  localStorage.clear()
  await db.open()
})

afterEach(async () => {
  localStorage.clear()
  await db.delete()
})

describe('storeProfile cloud sync, offline queue, conflict handling & cashier resolution', () => {
  it('saves Owner edits to Supabase immediately, syncs across mobile/desktop/Cashier sessions, and blocks Cashier writes', async () => {
    const client = createMockSupabase({
      id: 'store-sync-a',
      name: 'Initial Store',
      owner_name: '',
      address: '',
      contact: '',
      receipt_message: 'Maraming salamat po!',
      timezone: 'Asia/Manila',
      currency: 'PHP',
      settings_version: 1,
    })

    // 1. Mobile Owner saves store details -> reaches Supabase with confirmation message
    const res = await saveStoreProfile({
      user: ownerUser,
      values: {
        storeName: "Emer's Grocery",
        owner: 'Store Owner',
        address: 'San Roque, Northern Samar',
        contact: '09171234567',
        receiptMessage: 'Thank you for shopping with us!',
      },
      client,
      allowHosted: true,
    })
    expect(res.status).toBe('synced')
    expect(res.message).toBe('Changes saved successfully.')
    expect(client.getCloudStore().settings_version).toBe(2)

    // 2. Cashier / Desktop device clears cache & fetches cloud profile
    await db.storeProfiles.clear()
    localStorage.clear()
    const cashierFetched = await fetchAndCacheCloudStoreProfile({ user: cashierUser, client, allowHosted: true })
    expect(cashierFetched).toMatchObject({
      storeName: "Emer's Grocery",
      owner: 'Store Owner',
      address: 'San Roque, Northern Samar',
      contact: '09171234567',
      receiptMessage: 'Thank you for shopping with us!',
      settingsVersion: 2,
    })

    // 3. Realtime update arrives on desktop/cashier immediately when Owner updates on another device
    const realtimeUpdated = await applyRealtimeStoreProfileUpdate(cashierUser, {
      ...client.getCloudStore(),
      name: "Emer's Supermart",
      receipt_message: 'Salamat po!',
      settings_version: 3,
    })
    expect(realtimeUpdated?.storeName).toBe("Emer's Supermart")
    expect(realtimeUpdated?.receiptMessage).toBe('Salamat po!')
    expect(realtimeUpdated?.settingsVersion).toBe(3)
    expect(realtimeUpdated?.conflictCloud).toBeNull()

    // 4. Cashiers are rejected if trying to edit Owner-only store settings
    await expect(
      saveStoreProfile({ user: cashierUser, values: { storeName: 'Hijacked Store' }, client }),
    ).rejects.toThrow(/Only an active Store Owner/i)
  })

  it('does NOT report a false conflict when pending settings exist and cloud version has not changed', async () => {
    const client = createMockSupabase({
      id: 'store-sync-a',
      name: 'Store A',
      owner_name: 'Owner A',
      address: 'Manila',
      contact: '0911',
      receipt_message: 'Old receipt',
      settings_version: 1,
    })
    await fetchAndCacheCloudStoreProfile({ user: ownerUser, client, allowHosted: true })

    // Go offline and save a change locally
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const offlineRes = await saveStoreProfile({
      user: ownerUser,
      values: { storeName: 'Store A Edited Offline', owner: 'Owner A', address: 'Manila', contact: '0911', receiptMessage: 'Old receipt' },
      client,
      allowHosted: true,
    })
    expect(offlineRes.status).toBe('offline')
    expect(offlineRes.message).toBe("You're offline. Changes are saved locally and will be uploaded when the configured sync service is available.")
    expect(offlineRes.profile.conflictCloud).toBeNull()

    // Reconnect and fetch cloud profile BEFORE flushing -> cloud is still v1 -> NO false conflict!
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    const refreshed = await fetchAndCacheCloudStoreProfile({ user: ownerUser, client, allowHosted: true })
    expect(refreshed.pendingSync).toBe(true)
    expect(refreshed.conflictCloud).toBeNull()
    expect(refreshed.conflictFields).toEqual([])

    // Now flush pending update cleanly
    const flushed = await flushPendingStoreProfileSync({ user: ownerUser, client, allowHosted: true })
    expect(flushed.status).toBe('synced')
    expect((await getCachedStoreProfile(ownerUser)).storeName).toBe('Store A Edited Offline')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('auto-merges non-overlapping concurrent edits and flags only real same-field conflicts', async () => {
    const client = createMockSupabase({
      id: 'store-sync-a',
      name: 'Store A',
      owner_name: 'Owner A',
      address: 'Manila',
      contact: '0911',
      receipt_message: 'Old receipt',
      settings_version: 1,
    })

    // Both devices start at v1
    await fetchAndCacheCloudStoreProfile({ user: ownerUser, client, allowHosted: true })

    // Phone updates ONLY contact (v1 -> v2)
    await client.rpc('update_store_profile', {
      target_store: 'store-sync-a',
      payload: { name: 'Store A', owner_name: 'Owner A', address: 'Manila', contact: '09998887777', receipt_message: 'Old receipt' },
    })

    // Desktop (stale v1) updates ONLY address -> non-overlapping -> auto-merges cleanly!
    const mergedRes = await saveStoreProfile({
      user: ownerUser,
      values: { storeName: 'Store A', owner: 'Owner A', address: 'Catarman', contact: '0911', receiptMessage: 'Old receipt' },
      client,
      allowHosted: true,
    })
    expect(mergedRes.status).toBe('synced')
    expect(mergedRes.merged).toBe(true)
    expect(mergedRes.message).toBe('Changes saved successfully.')
    expect(client.getCloudStore()).toMatchObject({
      address: 'Catarman',
      contact: '09998887777',
      settings_version: 3,
    })

    // Now simulate true SAME-FIELD conflict: phone changes storeName (v3 -> v4), stale desktop (v3) changes storeName
    await client.rpc('update_store_profile', {
      target_store: 'store-sync-a',
      payload: { name: 'Newer Phone Edit', owner_name: 'Owner A', address: 'QC', contact: '0922', receipt_message: 'Phone msg' },
    })
    await db.storeProfiles.update('store-sync-a', { settingsVersion: 3, expectedVersion: 3 })
    const conflictRes = await saveStoreProfile({
      user: ownerUser,
      values: { storeName: 'Stale Desktop Edit', owner: 'Owner A', address: 'Catarman', contact: '09998887777', receiptMessage: 'Old receipt' },
      client,
      allowHosted: true,
    })
    expect(conflictRes.status).toBe('conflict')
    expect(conflictRes.message).toBe('These settings were changed on another device. Review the differences.')
    expect(conflictRes.cloudProfile.storeName).toBe('Newer Phone Edit')
    expect(conflictRes.conflictFields).toContain('storeName')

    // Resolving clears the conflict automatically
    const resolved = await keepCloudStoreProfile({ user: ownerUser, client, allowHosted: true })
    expect(resolved.conflictCloud).toBeNull()
    expect(resolved.pendingSync).toBe(false)
    expect(resolved.storeName).toBe('Newer Phone Edit')
  })

  it('reports online RPC save failure truthfully without overwriting edits or returning fake success', async () => {
    const client = createMockSupabase(
      {
        id: 'store-sync-a',
        name: 'Store A',
        owner_name: 'Owner A',
        address: 'Manila',
        contact: '0911',
        receipt_message: 'Old receipt',
        settings_version: 1,
      },
      { rpcError: { message: 'Could not find the function public.update_store_profile(target_store, payload) in the schema cache' } },
    )
    const res = await saveStoreProfile({
      user: ownerUser,
      values: { storeName: 'Attempted Save' },
      client,
      allowHosted: true,
    })
    expect(res.status).toBe('error')
    expect(res.reason).toBe('migration_required')
    expect(res.message).toMatch(/Could not save changes/i)
    expect(res.profile.conflictCloud).toBeNull()
  })

  it('offers safe legacy device settings recovery without silent overwrite and resolves cashier full names without emails', () => {
    localStorage.setItem(
      `sari-pos-settings:${ownerUser.storeId}:${ownerUser.id}`,
      JSON.stringify({ storeName: 'Phone Local Store', address: 'Baranggay 1', contact: '0999' }),
    )
    const legacy = getLegacyDeviceSettingsCandidate(ownerUser)
    expect(legacy?.storeName).toBe('Phone Local Store')
    expect(classifyLegacyMigration(legacy, { storeName: 'Store', owner: '', address: '', contact: '', receiptMessage: 'Maraming salamat po!' })?.action).toBe('offer_migrate')
    expect(classifyLegacyMigration(legacy, { storeName: 'Cloud Store', owner: 'Maria', address: 'Manila', contact: '0911', receiptMessage: 'Thanks!' })?.action).toBe('conflict')

    cacheStoreStaffNames('store-sync-a', [{ user_id: 'c-1', display_name: 'Noemi Esmenda' }])
    expect(resolveCashierDisplayName({ actorId: 'c-1', rawName: 'noemi@gmail.com', storeId: 'store-sync-a' })).toBe('Noemi Esmenda')
    expect(resolveCashierDisplayName({ actorId: 'c-missing', rawName: 'cashier@example.com', storeId: 'store-sync-a' })).toBe('Cashier')
  })
})
