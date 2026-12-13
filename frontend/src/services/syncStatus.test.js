// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../database/localDb'
import { applyStoreSnapshot } from './storeReconciliation'
import { deriveSyncStatusSummary, describeSyncError } from './syncStatus'

const ownerUser = { id: 'owner-sync-1', storeId: 'store-sync-check', storeRole: 'owner', role: 'admin' }

beforeEach(async () => {
  await db.delete()
  await db.open()
})

afterEach(async () => {
  await db.delete()
})

describe('syncStatus state machine and SNAPSHOT_CONTENT_CONFLICT healing', () => {
  it('distinguishes Up to date, Offline, Pending Settings, and Cloud refresh failed with zero pending ops', () => {
    expect(
      deriveSyncStatusSummary({
        online: true,
        hosted: true,
        pendingSales: 0,
        failedCount: 0,
        diagnostics: {
          lastSyncedAt: '2026-11-23T14:00:00Z',
          lastErrorCode: null,
          phases: { upload: 'ok', download: 'ok', reconcile: 'ok', settings: 'ok' },
        },
      }).headline,
    ).toBe('Up to date — No sync needed')

    const zeroQueueCloudErr = deriveSyncStatusSummary({
      online: true,
      hosted: true,
      pendingSales: 0,
      failedCount: 0,
      diagnostics: {
        lastSyncedAt: '2026-11-23T14:25:08Z',
        lastErrorCode: 'SNAPSHOT_CONTENT_CONFLICT',
        lastErrorPhase: 'reconcile',
      },
    })
    expect(zeroQueueCloudErr.key).toBe('cloud_refresh_failed')
    expect(zeroQueueCloudErr.headline).toBe('No local changes pending — Cloud refresh failed.')
    expect(zeroQueueCloudErr.pillText).toBe('Cloud refresh failed')

    const pendingSettingsStatus = deriveSyncStatusSummary({
      online: true,
      hosted: true,
      pendingSales: 0,
      failedCount: 0,
      pendingSettings: true,
      diagnostics: { lastSyncedAt: '2026-11-23T14:00:00Z', phases: { download: 'ok', reconcile: 'ok' } },
    })
    expect(pendingSettingsStatus.key).toBe('pending')
    expect(pendingSettingsStatus.headline).toBe('Changes waiting to synchronize')

    const offlineStatus = deriveSyncStatusSummary({ online: false, hosted: true, pendingSales: 2 })
    expect(offlineStatus.headline).toBe('Offline — Changes will sync when connected')
    expect(describeSyncError('SNAPSHOT_CONTENT_CONFLICT', 'reconcile').title).toMatch(/conflicted/i)
  })

  it('heals stuck Inventory stockIn state where stockBase matches server at same version while still blocking true equivocation', async () => {
    // 1. Stuck Android phone state produced by pre-fix Inventory.jsx stockIn:
    // stockVersion & stockBase updated to 5 & 2, but authoritativeStockBase remained stale at 2.
    await db.storeProducts.put({
      id: 'prod-kopiko',
      storeId: ownerUser.storeId,
      name: 'KOPIKO Blanca',
      stockBase: 5,
      stockVersion: 2,
      authoritativeStockBase: 2,
      pendingDeductionMilli: 0,
    })

    // Sync receives authoritative server snapshot with stockBase=5, stockVersion=2 -> heals cleanly!
    const healed = await applyStoreSnapshot(
      {
        products: [{ id: 'prod-kopiko', storeId: ownerUser.storeId, name: 'KOPIKO Blanca', stockBase: 5, stockVersion: 2 }],
        transactions: [],
        appliedOperationIds: [],
      },
      ownerUser,
    )
    expect(healed.products).toBe(1)
    const rowAfter = await db.storeProducts.get([ownerUser.storeId, 'prod-kopiko'])
    expect(rowAfter.authoritativeStockBase).toBe(5)
    expect(rowAfter.stockBase).toBe(5)

    // 2. Genuine same-version equivocation (server claims 12 when local cached stockBase & authoritative are both 5 at v2) -> STILL REJECTS!
    await expect(
      applyStoreSnapshot(
        {
          products: [{ id: 'prod-kopiko', storeId: ownerUser.storeId, name: 'KOPIKO Blanca', stockBase: 12, stockVersion: 2 }],
          transactions: [],
          appliedOperationIds: [],
        },
        ownerUser,
      ),
    ).rejects.toMatchObject({ code: 'SNAPSHOT_CONTENT_CONFLICT' })
  })
})
