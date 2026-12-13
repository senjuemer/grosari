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
  resolveCashierDisplayName,
  saveStoreProfile,
} from './storeProfile'

const ownerUser = { id: 1, storeId: 10, storeRole: 'owner', role: 'admin', storeName: 'Old Name' }
const cashierUser = { id: 2, storeId: 10, storeRole: 'cashier', role: 'cashier', storeName: 'Old Name', email: 'cashier@example.com' }

function createMockSupabase(initialStore, { updateError = null } = {}) {
  let cloudStore = { ...initialStore }
  return {
    getCloudStore: () => ({ ...cloudStore }),
    setCloudStore: (patch) => { cloudStore = { ...cloudStore, ...patch } },
    from: vi.fn((table) => {
      let op = 'select'
      let updatePayload = null
      let eqVal = null
      const chain = {
        select: () => chain,
        update: (patch) => {
          op = 'update'
          updatePayload = patch
          return chain
        },
        eq: (_col, val) => {
          eqVal = val
          return chain
        },
        maybeSingle: async () => ({
          data: table === 'store' && String(eqVal) === String(cloudStore.store_id) ? cloudStore : null,
          error: null,
        }),
        single: async () => {
          if (op === 'update') {
            if (updateError) return { data: null, error: updateError }
            if (table === 'store' && String(eqVal) === String(cloudStore.store_id)) {
              cloudStore = { ...cloudStore, ...updatePayload }
              return { data: cloudStore, error: null }
            }
          }
          return {
            data: String(eqVal) === String(cloudStore.store_id) ? cloudStore : null,
            error: null,
          }
        },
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

describe('storeProfile 10-table cloud sync, offline queue & cashier resolution', () => {
  it('saves Owner edits to `store` table immediately with 12-digit BIGINT contact, syncs across Cashier sessions, and blocks Cashier writes', async () => {
    const client = createMockSupabase({
      store_id: 10,
      store_name: 'Initial Store',
      owner_name: '',
      address: '',
      contact_number: null,
      receipt_message: 'Maraming salamat po!',
      timezone: 'Asia/Manila',
      currency: 'PHP',
    })

    // 1. Mobile Owner saves store details -> reaches Supabase `store` table directly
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
    expect(client.getCloudStore().contact_number).toBe(639171234567)

    // 2. Cashier / Desktop device clears cache & fetches cloud profile (formats back to +639171234567)
    await db.storeProfiles.clear()
    localStorage.clear()
    const cashierFetched = await fetchAndCacheCloudStoreProfile({ user: cashierUser, client, allowHosted: true })
    expect(cashierFetched).toMatchObject({
      storeName: "Emer's Grocery",
      owner: 'Store Owner',
      address: 'San Roque, Northern Samar',
      contact: '+639171234567',
      receiptMessage: 'Thank you for shopping with us!',
    })

    // 3. Realtime update arrives on desktop/cashier immediately when Owner updates on another device
    const realtimeUpdated = await applyRealtimeStoreProfileUpdate(cashierUser, {
      ...client.getCloudStore(),
      store_name: "Emer's Supermart",
      receipt_message: 'Salamat po!',
    })
    expect(realtimeUpdated?.storeName).toBe("Emer's Supermart")
    expect(realtimeUpdated?.receiptMessage).toBe('Salamat po!')
    expect(realtimeUpdated?.conflictCloud).toBeNull()

    // 4. Cashiers are rejected if trying to edit Owner-only store settings
    await expect(
      saveStoreProfile({ user: cashierUser, values: { storeName: 'Hijacked Store' }, client }),
    ).rejects.toThrow(/Only an active Store Owner/i)
  })

  it('queues offline settings changes cleanly and flushes them to `store` when online', async () => {
    const client = createMockSupabase({
      store_id: 10,
      store_name: 'Store A',
      owner_name: 'Owner A',
      address: 'Manila',
      contact_number: 639171111111,
      receipt_message: 'Old receipt',
    })
    await fetchAndCacheCloudStoreProfile({ user: ownerUser, client, allowHosted: true })

    // Go offline and save a change locally
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const offlineRes = await saveStoreProfile({
      user: ownerUser,
      values: { storeName: 'Store A Edited Offline', owner: 'Owner A', address: 'Manila', contact: '+639171111111', receiptMessage: 'Old receipt' },
      client,
      allowHosted: true,
    })
    expect(offlineRes.status).toBe('offline')
    expect(offlineRes.message).toBe("You're offline. Changes are saved locally and will be uploaded when the configured sync service is available.")

    // Reconnect and flush pending update cleanly
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    const flushed = await flushPendingStoreProfileSync({ user: ownerUser, client, allowHosted: true })
    expect(flushed.status).toBe('synced')
    expect((await getCachedStoreProfile(ownerUser)).storeName).toBe('Store A Edited Offline')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('reports online Supabase `store` update failure truthfully without faking success', async () => {
    const client = createMockSupabase(
      {
        store_id: 10,
        store_name: 'Store A',
        owner_name: 'Owner A',
        address: 'Manila',
        contact_number: 639171111111,
        receipt_message: 'Old receipt',
      },
      { updateError: { message: 'Could not find column settings_version in schema cache' } },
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

    cacheStoreStaffNames('10', [{ user_id: 'c-1', display_name: 'Noemi Esmenda' }])
    expect(resolveCashierDisplayName({ actorId: 'c-1', rawName: 'noemi@gmail.com', storeId: '10' })).toBe('Noemi Esmenda')
    expect(resolveCashierDisplayName({ actorId: 'c-missing', rawName: 'cashier@example.com', storeId: '10' })).toBe('Cashier')
  })
})
