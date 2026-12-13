import { useEffect, useState } from 'react'
import { db } from '../database/localDb'
import { supabase } from './supabase'
import { isHostedSyncEnabled } from './sync'
import { listStaff } from './staffManagement'

const ACTOR_NAME_PREFIX = 'grosari:actor-name:v1:'
const STAFF_NAMES_PREFIX = 'grosari:staff-names:v1:'
const LEGACY_SETTINGS_PREFIX = 'sari-pos-settings:'
const PROFILE_MIGRATION_DONE_PREFIX = 'grosari:store-profile-migrated:v1:'
const STORE_PROFILE_SNAPSHOT_PREFIX = 'grosari:store-profile-cache:v1:'
const DEFAULT_RECEIPT_MESSAGE = 'Maraming salamat po!'
export const STORE_PROFILE_FIELDS = ['storeName', 'owner', 'address', 'contact', 'receiptMessage']

const inFlightSaveByStore = new Map()
const inFlightFetchByStore = new Map()

function isEmailLike(value) {
  return typeof value === 'string' && value.includes('@')
}

function cleanText(value, maxLen = 500) {
  return String(value || '').trim().slice(0, maxLen)
}

function readJson(key, fallback = null) {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try {
    if (value === null || value === undefined) {
      globalThis.localStorage?.removeItem(key)
    } else {
      globalThis.localStorage?.setItem(key, JSON.stringify(value))
    }
  } catch {
    /* ignore storage quota errors */
  }
}

function emitStoreProfileUpdated(storeId, profile) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:store-profile-updated', { detail: { storeId, profile } }))
  }
}

export function extractProfileFields(raw = {}) {
  return {
    storeName: cleanText(raw?.storeName ?? raw?.name ?? '', 160),
    owner: cleanText(raw?.owner ?? raw?.ownerName ?? raw?.owner_name ?? '', 160),
    address: cleanText(raw?.address ?? '', 500),
    contact: cleanText(raw?.contact ?? raw?.contactNumber ?? raw?.contact_number ?? '', 120),
    receiptMessage: cleanText(raw?.receiptMessage ?? raw?.receipt_message ?? raw?.footerNote ?? raw?.message ?? '', 300) || DEFAULT_RECEIPT_MESSAGE,
  }
}

export function profilesEqual(a, b) {
  const left = extractProfileFields(a)
  const right = extractProfileFields(b)
  return STORE_PROFILE_FIELDS.every((field) => left[field] === right[field])
}

export function resolveThreeWayConflict(baseRaw, localRaw, cloudRaw) {
  const local = extractProfileFields(localRaw)
  const cloud = extractProfileFields(cloudRaw)

  if (!baseRaw) {
    const differingFields = STORE_PROFILE_FIELDS.filter((field) => local[field] !== cloud[field])
    return {
      merged: { ...cloud, ...local },
      conflictingFields: differingFields,
    }
  }

  const base = extractProfileFields(baseRaw)
  const merged = { ...cloud }
  const conflictingFields = []

  for (const field of STORE_PROFILE_FIELDS) {
    if (local[field] === cloud[field]) {
      merged[field] = cloud[field]
      continue
    }
    const localChanged = local[field] !== base[field]
    const cloudChanged = cloud[field] !== base[field]
    if (localChanged && !cloudChanged) {
      merged[field] = local[field]
    } else if (!localChanged && cloudChanged) {
      merged[field] = cloud[field]
    } else if (localChanged && cloudChanged) {
      conflictingFields.push(field)
      merged[field] = local[field]
    }
  }

  return { merged, conflictingFields }
}

export function normalizeStoreProfile(raw, fallbackStore = {}) {
  const storeId = raw?.storeId || raw?.id || fallbackStore?.storeId || fallbackStore?.id || null
  return {
    storeId,
    storeName: cleanText(raw?.storeName ?? raw?.name ?? fallbackStore?.storeName ?? fallbackStore?.name ?? '', 160),
    owner: cleanText(raw?.owner ?? raw?.ownerName ?? raw?.owner_name ?? fallbackStore?.owner ?? '', 160),
    address: cleanText(raw?.address ?? fallbackStore?.address ?? '', 500),
    contact: cleanText(raw?.contact ?? raw?.contactNumber ?? raw?.contact_number ?? fallbackStore?.contact ?? fallbackStore?.contactNumber ?? '', 120),
    receiptMessage: cleanText(raw?.receiptMessage ?? raw?.receipt_message ?? raw?.footerNote ?? raw?.message ?? fallbackStore?.receiptMessage ?? fallbackStore?.footerNote ?? '', 300) || DEFAULT_RECEIPT_MESSAGE,
    timezone: raw?.timezone || fallbackStore?.timezone || 'Asia/Manila',
    currency: raw?.currency || fallbackStore?.currency || 'PHP',
    settingsVersion: Number.isSafeInteger(raw?.settingsVersion ?? raw?.settings_version)
      ? (raw.settingsVersion ?? raw.settings_version)
      : 1,
    updatedAt: raw?.updatedAt || raw?.updated_at || new Date().toISOString(),
    source: raw?.source || 'local',
    pendingSync: Boolean(raw?.pendingSync),
    pendingPayload: raw?.pendingPayload || null,
    baseProfile: raw?.baseProfile || null,
    expectedVersion: raw?.expectedVersion ?? null,
    conflictCloud: raw?.conflictCloud || null,
    conflictFields: Array.isArray(raw?.conflictFields) ? raw.conflictFields : [],
  }
}

export function readCachedStoreProfileSync(user) {
  if (!user?.storeId) return normalizeStoreProfile({}, {})
  const cached = readJson(`${STORE_PROFILE_SNAPSHOT_PREFIX}${user.storeId}`, null)
  if (cached && cached.storeId === user.storeId) {
    return normalizeStoreProfile(cached, { storeId: user.storeId, storeName: user.storeName || '' })
  }
  return normalizeStoreProfile(
    { storeId: user.storeId, storeName: user.storeName || '' },
    { storeId: user.storeId, storeName: user.storeName || '' },
  )
}

export async function getCachedStoreProfile(user) {
  if (!user?.storeId) return normalizeStoreProfile({}, {})
  try {
    const row = await db.storeProfiles?.get(user.storeId)
    if (row) {
      const normalized = normalizeStoreProfile(row, { storeId: user.storeId, storeName: user.storeName || '' })
      writeJson(`${STORE_PROFILE_SNAPSHOT_PREFIX}${user.storeId}`, normalized)
      return normalized
    }
  } catch {
    /* ignore Dexie not open yet */
  }
  return readCachedStoreProfileSync(user)
}

async function saveCachedStoreProfile(profile) {
  if (!profile?.storeId) return profile
  writeJson(`${STORE_PROFILE_SNAPSHOT_PREFIX}${profile.storeId}`, profile)
  try {
    const existing = await db.storeProfiles?.get(profile.storeId)
    await db.storeProfiles?.put({ ...existing, ...profile })
  } catch {
    /* ignore Dexie not ready */
  }
  return profile
}

export function getLegacyDeviceSettingsCandidate(user) {
  if (!user?.storeId || !user?.id) return null
  if (globalThis.localStorage?.getItem(`${PROFILE_MIGRATION_DONE_PREFIX}${user.storeId}:${user.id}`)) {
    return null
  }
  const scopeKey = `${user.storeId}:${user.id}`
  const legacy = readJson(`${LEGACY_SETTINGS_PREFIX}${scopeKey}`, null)
  if (!legacy || typeof legacy !== 'object') return null

  const storeName = cleanText(legacy.storeName, 160)
  const owner = cleanText(legacy.owner, 160)
  const address = cleanText(legacy.address, 500)
  const contact = cleanText(legacy.contact, 120)
  const receiptMessage = cleanText(legacy.receiptMessage, 300)

  const hasCustomContent = Boolean(
    storeName ||
    owner ||
    address ||
    contact ||
    (receiptMessage && receiptMessage !== DEFAULT_RECEIPT_MESSAGE),
  )
  if (!hasCustomContent) return null

  return {
    storeName,
    owner,
    address,
    contact,
    receiptMessage: receiptMessage || DEFAULT_RECEIPT_MESSAGE,
  }
}

export function markLegacyDeviceSettingsResolved(user) {
  if (!user?.storeId || !user?.id) return
  try {
    globalThis.localStorage?.setItem(`${PROFILE_MIGRATION_DONE_PREFIX}${user.storeId}:${user.id}`, new Date().toISOString())
  } catch {
    /* ignore */
  }
}

export function classifyLegacyMigration(legacy, cloudProfile) {
  if (!legacy || !cloudProfile) return null
  const differs = STORE_PROFILE_FIELDS.some((field) => {
    const l = cleanText(legacy[field])
    const c = cleanText(cloudProfile[field])
    if (!l) return false
    return l !== c
  })
  if (!differs) return { action: 'none' }

  const cloudHasDetails = Boolean(
    cleanText(cloudProfile.owner) ||
    cleanText(cloudProfile.address) ||
    cleanText(cloudProfile.contact) ||
    (cleanText(cloudProfile.receiptMessage) && cleanText(cloudProfile.receiptMessage) !== DEFAULT_RECEIPT_MESSAGE),
  )

  return {
    action: cloudHasDetails ? 'conflict' : 'offer_migrate',
    legacy,
    cloud: cloudProfile,
  }
}

export function cacheActorDisplayName(userId, displayName) {
  if (!userId || !displayName || isEmailLike(displayName)) return
  const cleaned = cleanText(displayName, 120)
  if (!cleaned) return
  writeJson(`${ACTOR_NAME_PREFIX}${userId}`, cleaned)
}

export function cacheStoreStaffNames(storeId, memberships) {
  if (!storeId || !Array.isArray(memberships)) return
  const map = readJson(`${STAFF_NAMES_PREFIX}${storeId}`, {}) || {}
  for (const m of memberships) {
    if (m?.user_id && m?.display_name && !isEmailLike(m.display_name)) {
      map[m.user_id] = cleanText(m.display_name, 120)
    }
  }
  writeJson(`${STAFF_NAMES_PREFIX}${storeId}`, map)
}

export function resolveCashierDisplayName({ actorId, rawName, user, storeId } = {}) {
  const candidate = cleanText(rawName, 120)
  if (candidate && candidate !== 'Staff' && !isEmailLike(candidate)) {
    return candidate
  }

  const effectiveStoreId = storeId || user?.storeId
  if (effectiveStoreId && actorId) {
    const staffMap = readJson(`${STAFF_NAMES_PREFIX}${effectiveStoreId}`, null)
    const mapped = staffMap?.[actorId]
    if (mapped && !isEmailLike(mapped)) return mapped
  }

  if (actorId) {
    const cachedActor = readJson(`${ACTOR_NAME_PREFIX}${actorId}`, null)
    if (cachedActor && !isEmailLike(cachedActor)) return cachedActor
  }

  if (user && (!actorId || actorId === user.id)) {
    const metaName = cleanText(user.displayName, 120)
    if (metaName && !isEmailLike(metaName)) return metaName
  }

  return 'Cashier'
}

export async function fetchAndCacheActorProfile({ user, client = supabase, allowHosted } = {}) {
  if (!user?.id || !isHostedSyncEnabled({ allowHosted }) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return null
  }
  try {
    const { data } = await client
      .from('profiles')
      .select('user_id, display_name')
      .eq('user_id', user.id)
      .maybeSingle()
    if (data?.display_name && !isEmailLike(data.display_name)) {
      cacheActorDisplayName(user.id, data.display_name)
    }
    if (user.storeRole === 'owner' && user.storeId) {
      const staff = await listStaff({ user, client }).catch(() => null)
      if (Array.isArray(staff?.memberships)) {
        cacheStoreStaffNames(user.storeId, staff.memberships)
      }
    }
    return data?.display_name || null
  } catch {
    return null
  }
}

async function queryCloudStoreRow({ storeId, client }) {
  let response = await client
    .from('stores')
    .select('id, name, owner_name, address, contact, receipt_message, timezone, currency, settings_version, updated_at')
    .eq('id', storeId)
    .single()

  if (response?.error && /owner_name|settings_version|column/i.test(response.error.message || '')) {
    response = await client
      .from('stores')
      .select('id, name, address, contact, receipt_message, timezone, currency, updated_at')
      .eq('id', storeId)
      .single()
  }

  if (response?.error || !response?.data) {
    return null
  }
  return response.data
}

async function reconcileIncomingCloudProfile({ user, cloudRow }) {
  const existing = await getCachedStoreProfile(user)
  const cloudProfile = normalizeStoreProfile(
    { ...cloudRow, storeId: user.storeId, source: 'cloud', pendingSync: false, conflictCloud: null, conflictFields: [] },
    { storeId: user.storeId, storeName: user.storeName || '' },
  )

  if (existing.pendingSync && existing.pendingPayload) {
    if (profilesEqual(existing.pendingPayload, cloudProfile)) {
      await saveCachedStoreProfile(cloudProfile)
      markLegacyDeviceSettingsResolved(user)
      emitStoreProfileUpdated(user.storeId, cloudProfile)
      return cloudProfile
    }

    const baseFields = existing.baseProfile || extractProfileFields(existing)
    const cloudVersionMoved =
      (Number.isSafeInteger(existing.expectedVersion) && existing.expectedVersion !== cloudProfile.settingsVersion) ||
      (existing.baseProfile && !profilesEqual(existing.baseProfile, cloudProfile))

    if (!cloudVersionMoved) {
      const cleanPending = normalizeStoreProfile(
        {
          ...cloudProfile,
          ...existing.pendingPayload,
          storeId: user.storeId,
          source: 'pending',
          pendingSync: true,
          pendingPayload: existing.pendingPayload,
          baseProfile: baseFields,
          expectedVersion: existing.expectedVersion ?? cloudProfile.settingsVersion,
          conflictCloud: null,
          conflictFields: [],
        },
        { storeId: user.storeId },
      )
      await saveCachedStoreProfile(cleanPending)
      emitStoreProfileUpdated(user.storeId, cleanPending)
      return cleanPending
    }

    const { merged, conflictingFields } = resolveThreeWayConflict(existing.baseProfile, existing.pendingPayload, cloudProfile)
    if (conflictingFields.length === 0) {
      const mergedMatchesCloud = profilesEqual(merged, cloudProfile)
      const autoMerged = normalizeStoreProfile(
        {
          ...cloudProfile,
          ...merged,
          storeId: user.storeId,
          source: mergedMatchesCloud ? 'cloud' : 'pending',
          pendingSync: !mergedMatchesCloud,
          pendingPayload: mergedMatchesCloud ? null : merged,
          baseProfile: mergedMatchesCloud ? null : extractProfileFields(cloudProfile),
          expectedVersion: cloudProfile.settingsVersion,
          conflictCloud: null,
          conflictFields: [],
        },
        { storeId: user.storeId },
      )
      await saveCachedStoreProfile(autoMerged)
      emitStoreProfileUpdated(user.storeId, autoMerged)
      return autoMerged
    }

    const conflicted = normalizeStoreProfile(
      {
        ...cloudProfile,
        ...existing.pendingPayload,
        storeId: user.storeId,
        source: 'pending',
        pendingSync: true,
        pendingPayload: existing.pendingPayload,
        baseProfile: baseFields,
        expectedVersion: existing.expectedVersion ?? cloudProfile.settingsVersion,
        conflictCloud: cloudProfile,
        conflictFields: conflictingFields,
      },
      { storeId: user.storeId },
    )
    await saveCachedStoreProfile(conflicted)
    emitStoreProfileUpdated(user.storeId, conflicted)
    return conflicted
  }

  const unchanged =
    existing.source === 'cloud' &&
    !existing.pendingSync &&
    !existing.conflictCloud &&
    existing.settingsVersion === cloudProfile.settingsVersion &&
    profilesEqual(existing, cloudProfile)

  await saveCachedStoreProfile(cloudProfile)
  if (!unchanged) {
    emitStoreProfileUpdated(user.storeId, cloudProfile)
  }
  return cloudProfile
}

export async function applyRealtimeStoreProfileUpdate(user, cloudRow) {
  if (!user?.storeId || !cloudRow || cloudRow.id !== user.storeId) return null
  return reconcileIncomingCloudProfile({ user, cloudRow })
}

export async function fetchAndCacheCloudStoreProfile({ user, client = supabase, allowHosted } = {}) {
  if (!user?.storeId) return null
  const existing = await getCachedStoreProfile(user)

  if (!isHostedSyncEnabled({ allowHosted }) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return existing
  }

  const key = `${user.storeId}:${client === supabase ? 'default' : 'custom'}`
  if (inFlightFetchByStore.has(key)) {
    return inFlightFetchByStore.get(key)
  }

  const task = (async () => {
    try {
      const cloudRow = await queryCloudStoreRow({ storeId: user.storeId, client })
      if (!cloudRow) return existing
      return reconcileIncomingCloudProfile({ user, cloudRow })
    } catch {
      return existing
    } finally {
      inFlightFetchByStore.delete(key)
    }
  })()

  inFlightFetchByStore.set(key, task)
  return task
}

function buildRpcPayload(draft, expectedVersion = null) {
  return {
    name: draft.storeName,
    owner_name: draft.owner || '',
    address: draft.address || '',
    contact: draft.contact || '',
    receipt_message: draft.receiptMessage || DEFAULT_RECEIPT_MESSAGE,
    ...(expectedVersion ? { expected_version: expectedVersion } : {}),
  }
}

export async function flushPendingStoreProfileSync({ user, client = supabase, allowHosted } = {}) {
  if (!user?.storeId || user?.storeRole !== 'owner') return { status: 'skipped' }
  const current = await getCachedStoreProfile(user)
  if (!current?.pendingSync || !current?.pendingPayload) {
    if (current?.conflictCloud) {
      const cleared = normalizeStoreProfile({ ...current, conflictCloud: null, conflictFields: [] }, { storeId: user.storeId })
      await saveCachedStoreProfile(cleared)
      emitStoreProfileUpdated(user.storeId, cleared)
      return { status: 'clean', profile: cleared }
    }
    return { status: 'clean', profile: current }
  }

  if (!isHostedSyncEnabled({ allowHosted }) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return { status: 'offline', profile: current }
  }

  if (current.conflictCloud && Array.isArray(current.conflictFields) && current.conflictFields.length > 0) {
    return {
      status: 'conflict',
      profile: current,
      cloudProfile: current.conflictCloud,
      conflictFields: current.conflictFields,
    }
  }

  const draft = extractProfileFields(current.pendingPayload)

  const runRpc = async (draftValues, expectedVer) =>
    client.rpc('update_store_profile', {
      target_store: user.storeId,
      payload: buildRpcPayload(draftValues, expectedVer),
    })

  try {
    let { data, error } = await runRpc(draft, current.expectedVersion || current.settingsVersion || null)

    if (error && String(error.message || '').includes('STORE_SETTINGS_CONFLICT')) {
      const cloudRow = await queryCloudStoreRow({ storeId: user.storeId, client })
      if (cloudRow) {
        const cloudProfile = normalizeStoreProfile(
          { ...cloudRow, storeId: user.storeId, source: 'cloud', pendingSync: false },
          { storeId: user.storeId, storeName: user.storeName || '' },
        )
        const { merged, conflictingFields } = resolveThreeWayConflict(current.baseProfile, draft, cloudProfile)
        if (conflictingFields.length === 0) {
          if (profilesEqual(merged, cloudProfile)) {
            await saveCachedStoreProfile(cloudProfile)
            markLegacyDeviceSettingsResolved(user)
            emitStoreProfileUpdated(user.storeId, cloudProfile)
            return { status: 'synced', profile: cloudProfile }
          }
          const retryRes = await runRpc(merged, cloudProfile.settingsVersion)
          data = retryRes.data
          error = retryRes.error
        } else {
          const conflicted = normalizeStoreProfile(
            {
              ...current,
              conflictCloud: cloudProfile,
              conflictFields: conflictingFields,
            },
            { storeId: user.storeId },
          )
          await saveCachedStoreProfile(conflicted)
          emitStoreProfileUpdated(user.storeId, conflicted)
          return { status: 'conflict', profile: conflicted, cloudProfile, conflictFields: conflictingFields }
        }
      } else {
        return { status: 'conflict', profile: current, cloudProfile: current.conflictCloud }
      }
    }

    if (error) {
      return { status: 'pending', error: String(error.message || ''), profile: current }
    }

    const syncedProfile = normalizeStoreProfile(
      { ...(data || {}), storeId: user.storeId, source: 'cloud', pendingSync: false, conflictCloud: null, conflictFields: [] },
      { storeId: user.storeId },
    )
    await saveCachedStoreProfile(syncedProfile)
    markLegacyDeviceSettingsResolved(user)
    emitStoreProfileUpdated(user.storeId, syncedProfile)
    return { status: 'synced', profile: syncedProfile }
  } catch (err) {
    return { status: 'pending', error: err.message, profile: current }
  }
}

export async function saveStoreProfile({ user, values, client = supabase, forceOverwrite = false, allowHosted } = {}) {
  if (!user?.storeId || user?.storeRole !== 'owner') {
    throw new Error('Only an active Store Owner can update store settings.')
  }

  const cleanedName = cleanText(values?.storeName, 160)
  if (!cleanedName) {
    throw new Error('Store name is required.')
  }

  const lockKey = user.storeId
  if (inFlightSaveByStore.has(lockKey)) {
    return inFlightSaveByStore.get(lockKey)
  }

  const draft = extractProfileFields({
    storeName: cleanedName,
    owner: values?.owner,
    address: values?.address,
    contact: values?.contact,
    receiptMessage: values?.receiptMessage,
  })

  const executeSave = (async () => {
    let current = await getCachedStoreProfile(user)
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false
    const hosted = isHostedSyncEnabled({ allowHosted })

    if (online && hosted && !forceOverwrite && current.source === 'local' && !current.pendingSync) {
      const fresh = await queryCloudStoreRow({ storeId: user.storeId, client }).catch(() => null)
      if (fresh) {
        current = normalizeStoreProfile(
          { ...fresh, storeId: user.storeId, source: 'cloud' },
          { storeId: user.storeId, storeName: user.storeName || '' },
        )
      }
    }

    const baseFields = current.baseProfile || extractProfileFields(current)
    const expectedVersion = forceOverwrite ? null : (current?.expectedVersion || current?.settingsVersion || null)
    const pendingRecord = normalizeStoreProfile(
      {
        ...current,
        ...draft,
        storeId: user.storeId,
        source: 'pending',
        pendingSync: true,
        pendingPayload: draft,
        baseProfile: baseFields,
        expectedVersion,
        conflictCloud: null,
        conflictFields: [],
        updatedAt: new Date().toISOString(),
      },
      { storeId: user.storeId },
    )

      if (!hosted) {
        const localProfile = normalizeStoreProfile(
          {
            ...current,
            ...draft,
            storeId: user.storeId,
            source: 'local',
            pendingSync: false,
            pendingPayload: null,
            baseProfile: null,
            expectedVersion: null,
            conflictCloud: null,
            conflictFields: [],
            updatedAt: new Date().toISOString(),
          },
          { storeId: user.storeId },
        )
        await saveCachedStoreProfile(localProfile)
        emitStoreProfileUpdated(user.storeId, localProfile)
        return {
          status: 'local',
          message: 'Changes saved on this device. Local-only mode does not sync settings to other devices.',
          profile: localProfile,
        }
      }

      if (!online) {
      await saveCachedStoreProfile(pendingRecord)
      emitStoreProfileUpdated(user.storeId, pendingRecord)
      return {
        status: 'offline',
          message: "You're offline. Changes are saved locally and will be uploaded when the configured sync service is available.",
        profile: pendingRecord,
      }
    }

    const callSaveRpc = async (draftValues, versionToExpect) =>
      client.rpc('update_store_profile', {
        target_store: user.storeId,
        payload: buildRpcPayload(draftValues, versionToExpect),
      })

    try {
      let wasAutoMerged = false
      let { data, error } = await callSaveRpc(draft, expectedVersion)

      if (error && String(error.message || '').includes('STORE_SETTINGS_CONFLICT') && !forceOverwrite) {
        const cloudRow = await queryCloudStoreRow({ storeId: user.storeId, client }).catch(() => null)
        const freshCloud = cloudRow
          ? normalizeStoreProfile(
              { ...cloudRow, storeId: user.storeId, source: 'cloud', pendingSync: false },
              { storeId: user.storeId, storeName: user.storeName || '' },
            )
          : null

        if (freshCloud) {
          const { merged, conflictingFields } = resolveThreeWayConflict(baseFields, draft, freshCloud)
          if (conflictingFields.length === 0) {
            if (profilesEqual(merged, freshCloud)) {
              await saveCachedStoreProfile(freshCloud)
              markLegacyDeviceSettingsResolved(user)
              emitStoreProfileUpdated(user.storeId, freshCloud)
              return {
                status: 'synced',
                merged: true,
                message: 'Changes saved successfully.',
                profile: freshCloud,
              }
            }
            wasAutoMerged = true
            const retryRes = await callSaveRpc(merged, freshCloud.settingsVersion)
            data = retryRes.data
            error = retryRes.error
          } else {
            const conflictedRecord = normalizeStoreProfile(
              {
                ...pendingRecord,
                conflictCloud: freshCloud,
                conflictFields: conflictingFields,
              },
              { storeId: user.storeId },
            )
            await saveCachedStoreProfile(conflictedRecord)
            emitStoreProfileUpdated(user.storeId, conflictedRecord)
            return {
              status: 'conflict',
              message: 'These settings were changed on another device. Review the differences.',
              profile: conflictedRecord,
              cloudProfile: freshCloud,
              conflictFields: conflictingFields,
            }
          }
        } else {
          await saveCachedStoreProfile(pendingRecord)
          return {
            status: 'conflict',
            message: 'These settings were changed on another device. Review the differences.',
            profile: pendingRecord,
            cloudProfile: current.conflictCloud || null,
            conflictFields: STORE_PROFILE_FIELDS,
          }
        }
      }

      if (error) {
        const msg = String(error.message || '')
        if (/owner permission|access denied|42501/i.test(msg)) {
          throw new Error('Only an authorized Store Owner can save store settings.')
        }
        await saveCachedStoreProfile(pendingRecord)
        emitStoreProfileUpdated(user.storeId, pendingRecord)
        const isMissingMigration = /could not find the function|schema cache|update_store_profile/i.test(msg)
        return {
          status: 'error',
          reason: isMissingMigration ? 'migration_required' : 'server_error',
          message: isMissingMigration
            ? 'Could not save changes — cloud database migration is pending approval.'
            : 'Could not save changes. Please try again.',
          errorDetail: msg,
          profile: pendingRecord,
        }
      }

      const syncedProfile = normalizeStoreProfile(
        {
          ...(data || {}),
          storeId: user.storeId,
          source: 'cloud',
          pendingSync: false,
          pendingPayload: null,
          baseProfile: null,
          conflictCloud: null,
          conflictFields: [],
        },
        { storeId: user.storeId },
      )
      await saveCachedStoreProfile(syncedProfile)
      markLegacyDeviceSettingsResolved(user)
      emitStoreProfileUpdated(user.storeId, syncedProfile)
      return {
        status: 'synced',
        ...(wasAutoMerged ? { merged: true } : {}),
        message: 'Changes saved successfully.',
        profile: syncedProfile,
      }
    } catch (err) {
      if (/Only an authorized Store Owner|Store name is required/i.test(err.message)) {
        throw err
      }
      await saveCachedStoreProfile(pendingRecord)
      emitStoreProfileUpdated(user.storeId, pendingRecord)
      return {
        status: 'error',
        reason: 'network_error',
        message: 'Could not save changes. Please try again.',
        profile: pendingRecord,
      }
    } finally {
      inFlightSaveByStore.delete(lockKey)
    }
  })()

  inFlightSaveByStore.set(lockKey, executeSave)
  try {
    return await executeSave
  } finally {
    inFlightSaveByStore.delete(lockKey)
  }
}

export async function keepCloudStoreProfile({ user, client = supabase, allowHosted } = {}) {
  if (!user?.storeId) return null
  const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  let resolved = null
  if (online && isHostedSyncEnabled({ allowHosted })) {
    const cloudRow = await queryCloudStoreRow({ storeId: user.storeId, client }).catch(() => null)
    if (cloudRow) {
      resolved = normalizeStoreProfile(
        {
          ...cloudRow,
          storeId: user.storeId,
          source: 'cloud',
          pendingSync: false,
          pendingPayload: null,
          baseProfile: null,
          conflictCloud: null,
          conflictFields: [],
        },
        { storeId: user.storeId, storeName: user.storeName || '' },
      )
    }
  }
  if (!resolved) {
    const existing = await getCachedStoreProfile(user)
    resolved = normalizeStoreProfile(
      {
        ...(existing?.conflictCloud || existing),
        storeId: user.storeId,
        pendingSync: false,
        pendingPayload: null,
        baseProfile: null,
        conflictCloud: null,
        conflictFields: [],
        source: 'cloud',
      },
      { storeId: user.storeId },
    )
  }
  await saveCachedStoreProfile(resolved)
  markLegacyDeviceSettingsResolved(user)
  emitStoreProfileUpdated(user.storeId, resolved)
  return resolved
}

export function useStoreProfile(user) {
  const userId = user?.id || null
  const storeId = user?.storeId || null
  const storeName = user?.storeName || ''
  const [profile, setProfile] = useState(() => readCachedStoreProfileSync(user))

  useEffect(() => {
    let active = true
    const actor = storeId ? { id: userId, storeId, storeName } : null
    if (!actor?.storeId) {
      setProfile(normalizeStoreProfile({}, {}))
      return () => { active = false }
    }
    setProfile(readCachedStoreProfileSync(actor))
    void getCachedStoreProfile(actor).then((cached) => {
      if (active && cached) setProfile(cached)
    })

    const onUpdated = (event) => {
      if (!active) return
      if (!event?.detail?.storeId || event.detail.storeId === storeId) {
        if (event?.detail?.profile) {
          setProfile(event.detail.profile)
        } else {
          void getCachedStoreProfile(actor).then((cached) => { if (active && cached) setProfile(cached) })
        }
      }
    }

    const onSync = () => {
      if (!active) return
      void getCachedStoreProfile(actor).then((cached) => { if (active && cached) setProfile(cached) })
    }

    window.addEventListener('grosari:store-profile-updated', onUpdated)
    window.addEventListener('grosari:sync-completed', onSync)
    return () => {
      active = false
      window.removeEventListener('grosari:store-profile-updated', onUpdated)
      window.removeEventListener('grosari:sync-completed', onSync)
    }
  }, [userId, storeId, storeName])

  return profile
}
