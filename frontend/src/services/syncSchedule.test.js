// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SYNC_INTERVAL_MINUTES,
  MAX_SYNC_INTERVAL_MINUTES,
  MIN_SYNC_INTERVAL_MINUTES,
  SYNC_INTERVAL_PRESETS,
  getStoreSyncSchedule,
  isLocalDesktopMysqlEnvironment,
  saveStoreSyncSchedule,
  toSyncIntervalMinutes,
  validateSyncIntervalMinutes,
} from './syncSchedule'

describe('syncSchedule service and MySQL environment visibility', () => {
  afterEach(() => {
    localStorage.clear()
    vi.unstubAllEnvs()
  })

  it('enforces sync intervals between 10 minutes and 24 hours (1440 minutes)', () => {
    expect(MIN_SYNC_INTERVAL_MINUTES).toBe(10)
    expect(MAX_SYNC_INTERVAL_MINUTES).toBe(1440)
    expect(DEFAULT_SYNC_INTERVAL_MINUTES).toBe(10)
    expect(SYNC_INTERVAL_PRESETS.map((p) => p.minutes)).toEqual([10, 30, 60, 360, 720, 1440])

    expect(() => validateSyncIntervalMinutes(9)).toThrow(/10 minutes and 24 hours/i)
    expect(() => validateSyncIntervalMinutes(0)).toThrow(/10 minutes and 24 hours/i)
    expect(() => validateSyncIntervalMinutes(1441)).toThrow(/10 minutes and 24 hours/i)
    expect(() => validateSyncIntervalMinutes(toSyncIntervalMinutes(25, 'hours'))).toThrow(/10 minutes and 24 hours/i)

    expect(validateSyncIntervalMinutes(10)).toBe(10)
    expect(validateSyncIntervalMinutes(toSyncIntervalMinutes(2, 'hours'))).toBe(120)
    expect(validateSyncIntervalMinutes(toSyncIntervalMinutes(24, 'hours'))).toBe(1440)
  })

  it('persists store schedule locally and dispatches update events', async () => {
    const listener = vi.fn()
    window.addEventListener('grosari:sync-schedule-updated', listener)
    const saved = await saveStoreSyncSchedule({
      storeId: 'store-9',
      enabled: false,
      intervalMinutes: 180,
      syncRemote: false,
    })
    expect(saved.enabled).toBe(false)
    expect(saved.intervalMinutes).toBe(180)
    expect(getStoreSyncSchedule('store-9')).toMatchObject({ enabled: false, intervalMinutes: 180 })
    expect(listener).toHaveBeenCalledTimes(1)
    window.removeEventListener('grosari:sync-schedule-updated', listener)
  })

  it('shows Local MySQL Mirror only on local desktop localhost + enabled backend, never on hosted Render', () => {
    expect(isLocalDesktopMysqlEnvironment({ isLocalDesktopMysqlEnv: false, mysqlMirrorEnabled: false }, 'https://grosari-backend.onrender.com')).toBe(false)
    expect(isLocalDesktopMysqlEnvironment({ isLocalDesktopMysqlEnv: true, mysqlMirrorEnabled: true }, 'https://grosari-backend.onrender.com')).toBe(false)
    expect(isLocalDesktopMysqlEnvironment({ isLocalDesktopMysqlEnv: false, mysqlMirrorEnabled: false }, 'http://localhost:4000')).toBe(false)
    expect(isLocalDesktopMysqlEnvironment({ isLocalDesktopMysqlEnv: true, mysqlMirrorEnabled: true }, 'http://localhost:4000')).toBe(true)
    expect(isLocalDesktopMysqlEnvironment({ isLocalDesktopMysqlEnv: true, mysqlMirrorEnabled: true }, 'http://127.0.0.1:4000')).toBe(true)
  })
})
