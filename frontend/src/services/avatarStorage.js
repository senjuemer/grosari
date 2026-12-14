import { useCallback, useEffect, useState } from 'react'
import { db } from '../database/localDb'
import { buildApiUrl } from './apiBaseUrl'
import { shouldUseExpressSyncClient } from './expressSyncClient'
import { getApiSessionToken } from './mobilePinAuth'
import { isLocalOnlyMode, supabase } from './supabase'
import { formatFullName } from '../utils/name'

export const AVATAR_BUCKET = 'store-avatars'
export const AVATAR_ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024 // 2 MB uploaded limit
export const AVATAR_RAW_MAX_BYTES = 15 * 1024 * 1024 // 15 MB pre-compression camera limit

function extractSafeStatus(target) {
  if (!target || typeof target !== 'object') return 0
  return Number(target?.status ?? target?.response?.status ?? target?.error?.status ?? 0) || 0
}

function shouldRouteAvatarThroughExpress(client) {
  if (shouldUseExpressSyncClient(client, supabase)) return true
  if (client === supabase && Boolean(getApiSessionToken()) && !isLocalOnlyMode()) return true
  return false
}
export function avatarCacheKey(storeId, userId) {
  return `avatar:${storeId}:${userId}`
}

export function getProfileInitials(profile = {}) {
  const { mobileNumber, username, role } = profile
  const name = formatFullName(profile)
  if (name && !name.includes('@')) {
    const parts = name.split(/\s+/).filter(Boolean)
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
    return name.slice(0, 2).toUpperCase()
  }
  if (username) {
    return String(username).slice(0, 2).toUpperCase()
  }
  if (mobileNumber) {
    return String(mobileNumber).slice(-2)
  }
  return role === 'admin' || role === 'owner' ? 'OW' : 'CA'
}

export function validateAvatarFile(file) {
  if (!file) throw new Error('Choose a photo to upload.')
  const mime = String(file.type || '').toLowerCase()
  if (!AVATAR_ALLOWED_MIMES.has(mime)) {
    throw new Error('Only PNG, JPEG, or WebP images are allowed.')
  }
  if (Number(file.size || 0) <= 0 || Number(file.size || 0) > AVATAR_MAX_BYTES) {
    throw new Error('Profile picture must be 2 MB or smaller.')
  }
  return mime
}

export function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      resolve(null)
      return
    }
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => reject(new Error('Could not read the selected image file.'))
    reader.readAsDataURL(blob)
  })
}

export async function compressAvatarToDataUrl(file, { maxDimension = 512, quality = 0.82 } = {}) {
  const fallback = () => fileToDataUrl(file)
  if (!file || typeof document === 'undefined') return fallback()
  const canvas = document.createElement('canvas')
  const ctx = typeof canvas?.getContext === 'function' ? canvas.getContext('2d') : null
  if (!ctx) return fallback()

  let source = null
  let objectUrl = null
  try {
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(file).catch(() => null)
    }
    if (!source && typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      objectUrl = URL.createObjectURL(file)
      source = await new Promise((resolve) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = () => resolve(null)
        img.src = objectUrl
      })
    }
    if (!source || !source.width || !source.height) {
      return fallback()
    }
    const scale = Math.min(1, maxDimension / Math.max(source.width, source.height))
    canvas.width = Math.max(1, Math.round(source.width * scale))
    canvas.height = Math.max(1, Math.round(source.height * scale))
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    let q = quality
    let encoded = canvas.toDataURL('image/jpeg', q)
    while (encoded.length * 0.75 > 120 * 1024 && q > 0.45) {
      q -= 0.1
      encoded = canvas.toDataURL('image/jpeg', q)
    }
    return encoded.startsWith('data:image/') ? encoded : fallback()
  } catch {
    return fallback()
  } finally {
    if (typeof source?.close === 'function') source.close()
    if (objectUrl && typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl)
  }
}

function extFromMime(mime) {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  return 'jpg'
}

export function buildAvatarObjectPath(storeId, userId, mime, uniqueId = Date.now()) {
  if (!storeId || !userId) throw new Error('Store ID and User ID are required for avatar paths.')
  const cleanUid = String(uniqueId).replace(/[^a-zA-Z0-9_-]/g, '')
  return `${storeId}/avatars/${userId}/avatar-${cleanUid}.${extFromMime(mime)}`
}

function toDbId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : value.trim()
  }
  return value
}

export async function cacheAvatarLocally({ storeId, userId, avatarPath, dataUrl }) {
  if (!storeId || !userId || !dataUrl) return
  try {
    await db.mediaCache.put({
      key: avatarCacheKey(storeId, userId),
      storeId,
      userId,
      kind: 'avatar',
      avatarPath: avatarPath || null,
      dataUrl,
      updatedAt: new Date().toISOString(),
    })
  } catch {
    /* ignore Dexie cache errors */
  }
}

export async function getCachedAvatarLocally(storeId, userId) {
  if (!storeId || !userId) return null
  try {
    return (await db.mediaCache.get(avatarCacheKey(storeId, userId))) || null
  } catch {
    return null
  }
}

export async function purgeCachedAvatarLocally(storeId, userId) {
  if (!storeId || !userId) return
  try {
    await db.mediaCache.delete(avatarCacheKey(storeId, userId))
  } catch {
    /* ignore Dexie cache errors */
  }
}

export async function resolveUserAvatarUrl({
  storeId,
  userId,
  avatarPath,
  client = supabase,
} = {}) {
  if (!storeId || !userId) return null
  const cached = await getCachedAvatarLocally(storeId, userId)
  if (cached?.dataUrl && (!avatarPath || cached.avatarPath === avatarPath)) {
    return cached.dataUrl
  }
  const normalizedPath = typeof avatarPath === 'string' ? avatarPath.trim() : ''
  if (!normalizedPath || !client?.storage) return cached?.dataUrl || null

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (!isOnline) return cached?.dataUrl || null

  try {
    const { data: blob, error } = await client.storage.from(AVATAR_BUCKET).download(normalizedPath)
    if (!error && blob) {
      const dataUrl = await fileToDataUrl(blob)
      if (dataUrl) {
        await cacheAvatarLocally({ storeId, userId, avatarPath: normalizedPath, dataUrl })
        return dataUrl
      }
    }
  } catch {
    /* fallback to signedUrl or cached */
  }

  try {
    const { data: signed } = await client.storage.from(AVATAR_BUCKET).createSignedUrl(normalizedPath, 3600)
    if (signed?.signedUrl) return signed.signedUrl
  } catch {
    /* ignore */
  }

  return cached?.dataUrl || null
}

export async function uploadUserAvatar({
  user,
  targetUserId,
  file,
  previousAvatarPath = null,
  client = supabase,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user?.storeId || !user?.id) throw new Error('Active store session is required.')
  if (!file) throw new Error('Choose a photo to upload.')
  const subjectId = targetUserId || user.id
  const rawMime = String(file.type || '').toLowerCase()
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime
  if (!AVATAR_ALLOWED_MIMES.has(mime)) {
    throw new Error('Only PNG, JPEG, or WebP images are allowed.')
  }
  if (Number(file.size || 0) <= 0 || Number(file.size || 0) > AVATAR_RAW_MAX_BYTES) {
    throw new Error('Profile picture source file must be 15 MB or smaller.')
  }

  const dataUrl = await compressAvatarToDataUrl(file).catch(() => null)
  const compressedBytes = dataUrl ? Math.ceil((dataUrl.split(',')[1]?.length || 0) * 0.75) : Number(file.size || 0)
  if (compressedBytes > AVATAR_MAX_BYTES && Number(file.size || 0) > AVATAR_MAX_BYTES) {
    throw new Error('Profile picture must be 2 MB or smaller.')
  }
  const effectiveMime = dataUrl?.startsWith('data:image/jpeg') ? 'image/jpeg' : mime
  const objectPath = buildAvatarObjectPath(user.storeId, subjectId, effectiveMime)

  let uploadedPath = objectPath
  let returnedAvatarUrl = dataUrl
  let returnedUser = null
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  const localOnly = isLocalOnlyMode()
  const useExpress = !localOnly && isOnline && shouldRouteAvatarThroughExpress(client)

  if (useExpress) {
    if (!dataUrl) throw new Error('Could not read the selected image file.')
    const token = getApiSessionToken()
    if (!token) throw new Error('Your session has expired. Please sign out and sign in again.')
    const isSelf = String(subjectId) === String(user.id)
    const endpoint = isSelf
      ? '/api/auth/profile/avatar'
      : `/api/stores/${encodeURIComponent(user.storeId)}/users/${encodeURIComponent(subjectId)}/avatar`
    let response
    try {
      response = await fetchImpl(buildApiUrl(endpoint), {
        method: 'POST',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          imageDataUrl: dataUrl,
          dataUrl,
          fileName: file.name || `avatar.${extFromMime(effectiveMime)}`,
          mimeType: effectiveMime,
          ...(previousAvatarPath ? { previousAvatarPath } : {}),
        }),
      })
    } catch (networkErr) {
      const errStatus = extractSafeStatus(networkErr)
      throw new Error(
        networkErr?.message
        || (errStatus ? `Could not upload profile picture (${errStatus}).` : 'Could not reach server to upload profile picture.'),
      )
    }

    const responseStatus = extractSafeStatus(response)
    if (!response || typeof response.ok !== 'boolean') {
      throw new Error(
        response?.error?.message
        || response?.message
        || (responseStatus ? `Could not upload profile picture (${responseStatus}).` : 'Could not upload profile picture.'),
      )
    }

    const payload = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
    if (!response.ok) {
      throw new Error(
        payload?.message
        || payload?.error?.message
        || (typeof payload?.error === 'string' ? payload.error : '')
        || `Could not upload profile picture (${responseStatus || 500}).`,
      )
    }
    uploadedPath = payload?.avatarPath || payload?.data?.profile_picture || payload?.user?.profile_picture || objectPath
    if (payload?.avatarUrl) returnedAvatarUrl = payload.avatarUrl
    if (payload?.user) {
      returnedUser = {
        ...payload.user,
        profile_picture: uploadedPath,
        ...(returnedAvatarUrl ? { avatarUrl: returnedAvatarUrl } : {}),
      }
    }
  } else if (!localOnly && isOnline && client?.storage) {
    validateAvatarFile(file)
    let uploadRes
    try {
      uploadRes = await client.storage
        .from(AVATAR_BUCKET)
        .upload(objectPath, file, { contentType: mime, upsert: true })
    } catch (storageErr) {
      const errStatus = extractSafeStatus(storageErr)
      throw new Error(storageErr?.message || (errStatus ? `Could not upload profile picture (${errStatus}).` : 'Could not upload profile picture.'))
    }
    if (uploadRes?.error) {
      throw new Error(uploadRes.error?.message || 'Could not upload profile picture.')
    }

    if (typeof client?.from === 'function') {
      const updateRes = await client
        .from('users')
        .update({ profile_picture: objectPath, updated_at: new Date().toISOString() })
        .eq('user_id', toDbId(subjectId))
        .eq('store_id', toDbId(user.storeId))
      if (updateRes?.error) {
        // Best-effort cleanup if DB update fails
        await client.storage.from(AVATAR_BUCKET).remove([objectPath]).catch(() => {})
        throw new Error(updateRes.error?.message || 'Could not save profile picture reference.')
      }
    }

    // Delete old storage object when replacing
    if (previousAvatarPath && previousAvatarPath !== objectPath) {
      await client.storage.from(AVATAR_BUCKET).remove([previousAvatarPath]).catch(() => {})
    }
  } else {
    uploadedPath = previousAvatarPath || objectPath
  }

  if (localOnly && subjectId === user.id && user.username) {
    const account = await db.localUserAuth.get(user.username)
    if (!account || account.userId !== user.id) throw new Error('The local profile account could not be verified.')
    await db.localUserAuth.update(user.username, { avatarPath: uploadedPath, updatedAt: new Date().toISOString() })
  } else if (localOnly && subjectId === user.id && user.mobileNumber) {
    const account = await db.localPinAuth.get(user.mobileNumber)
    if (!account || account.userId !== user.id) throw new Error('The local profile account could not be verified.')
    await db.localPinAuth.update(user.mobileNumber, { avatarPath: uploadedPath, updatedAt: new Date().toISOString() })
  }

  if (dataUrl || returnedAvatarUrl) {
    await cacheAvatarLocally({
      storeId: user.storeId,
      userId: subjectId,
      avatarPath: uploadedPath,
      dataUrl: dataUrl || returnedAvatarUrl,
    })
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:profile-updated', { detail: { userId: subjectId, avatarPath: uploadedPath } }))
  }

  return {
    avatarPath: uploadedPath,
    avatarUrl: returnedAvatarUrl || dataUrl,
    ...(returnedUser ? { user: returnedUser } : {}),
  }
}

export async function deleteUserAvatar({
  user,
  targetUserId,
  avatarPath = null,
  client = supabase,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user?.storeId || !user?.id) throw new Error('Active store session is required.')
  const subjectId = targetUserId || user.id

  const cached = await getCachedAvatarLocally(user.storeId, subjectId)
  const pathToDelete = avatarPath || cached?.avatarPath || null

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  const localOnly = isLocalOnlyMode()
  const useExpress = !localOnly && isOnline && shouldRouteAvatarThroughExpress(client)

  if (useExpress) {
    const token = getApiSessionToken()
    if (!token) throw new Error('Your session has expired. Please sign out and sign in again.')
    const isSelf = String(subjectId) === String(user.id)
    const endpoint = isSelf
      ? '/api/auth/profile/avatar'
      : `/api/stores/${encodeURIComponent(user.storeId)}/users/${encodeURIComponent(subjectId)}/avatar`
    let response
    try {
      response = await fetchImpl(buildApiUrl(endpoint), {
        method: 'DELETE',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(pathToDelete ? { avatarPath: pathToDelete } : {}),
      })
    } catch (networkErr) {
      const errStatus = extractSafeStatus(networkErr)
      throw new Error(networkErr?.message || (errStatus ? `Could not remove profile picture (${errStatus}).` : 'Could not reach server.'))
    }
    const responseStatus = extractSafeStatus(response)
    if (!response || typeof response.ok !== 'boolean') {
      throw new Error(response?.error?.message || response?.message || 'Could not remove profile picture.')
    }
    const payload = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
    if (!response.ok) {
      throw new Error(payload?.message || payload?.error?.message || `Could not remove profile picture (${responseStatus || 500}).`)
    }
  } else if (!localOnly && isOnline && client) {
    if (pathToDelete && client.storage) {
      const { error: removeError } = await client.storage.from(AVATAR_BUCKET).remove([pathToDelete])
      if (removeError) {
        throw new Error(removeError.message || 'Could not delete photo from storage.')
      }
    }
    if (typeof client.from === 'function') {
      const { error: dbError } = await client
        .from('users')
        .update({ profile_picture: null, updated_at: new Date().toISOString() })
        .eq('user_id', toDbId(subjectId))
        .eq('store_id', toDbId(user.storeId))
      if (dbError) {
        throw new Error(dbError.message || 'Could not clear profile picture reference.')
      }
    }
  }

  if (localOnly && subjectId === user.id && user.username) {
    const account = await db.localUserAuth.get(user.username)
    if (!account || account.userId !== user.id) throw new Error('The local profile account could not be verified.')
    await db.localUserAuth.update(user.username, { avatarPath: null, updatedAt: new Date().toISOString() })
  } else if (localOnly && subjectId === user.id && user.mobileNumber) {
    const account = await db.localPinAuth.get(user.mobileNumber)
    if (!account || account.userId !== user.id) throw new Error('The local profile account could not be verified.')
    await db.localPinAuth.update(user.mobileNumber, { avatarPath: null, updatedAt: new Date().toISOString() })
  }

  await purgeCachedAvatarLocally(user.storeId, subjectId)

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:profile-updated', { detail: { userId: subjectId, avatarPath: null } }))
  }
  return { deleted: true }
}

export function useUserProfile(user, client = supabase) {
  const [profile, setProfile] = useState({
    displayName: formatFullName(user),
    username: user?.username || '',
    mobileNumber: user?.mobileNumber || '',
    avatarPath: user?.avatarPath || null,
    avatarUrl: null,
    initials: getProfileInitials(user),
    loading: Boolean(user?.id && user?.storeId),
  })

  const refresh = useCallback(async () => {
    if (!user?.id || !user?.storeId) {
      setProfile({
        displayName: formatFullName(user),
        username: user?.username || '',
        mobileNumber: user?.mobileNumber || '',
        avatarPath: null,
        avatarUrl: null,
        initials: getProfileInitials(user),
        loading: false,
      })
      return
    }

    let nextDisplayName = formatFullName(user)
    let nextUsername = user.username || ''
    let nextMobile = user.mobileNumber || ''
    let nextAvatarPath = user.avatarPath || null
    let nextAvatarUrl = null

    try {
      const cachedMedia = await getCachedAvatarLocally(user.storeId, user.id)
      if (cachedMedia?.dataUrl) nextAvatarUrl = cachedMedia.dataUrl
      if (cachedMedia?.avatarPath && !nextAvatarPath) nextAvatarPath = cachedMedia.avatarPath
    } catch {
      /* ignore */
    }

    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
    if (!isLocalOnlyMode() && isOnline && shouldRouteAvatarThroughExpress(client)) {
      try {
        const response = await fetch(buildApiUrl('/api/auth/profile'), {
          method: 'GET',
          credentials: 'omit',
          headers: { Accept: 'application/json', Authorization: `Bearer ${getApiSessionToken()}` },
        })
        if (response?.ok) {
          const payload = typeof response.json === 'function' ? await response.json().catch(() => ({})) : {}
          const u = payload?.user
          if (u) {
            const full = formatFullName({ firstName: u.first_name, lastName: u.last_name })
            if (full) nextDisplayName = full
            if (u.username) nextUsername = String(u.username).toLowerCase()
            nextAvatarPath = u.profile_picture ?? payload.avatarPath ?? null
            if (payload.avatarUrl || u.avatarUrl) nextAvatarUrl = payload.avatarUrl || u.avatarUrl
          }
        }
      } catch {
        /* retain cached profile */
      }
      if (!nextAvatarPath) {
        nextAvatarUrl = null
      }
    } else if (!isLocalOnlyMode() && isOnline && client?.from) {
      try {
        const { data, error } = await client
          .from('users')
          .select('first_name, last_name, username, mobile_number, profile_picture')
          .eq('user_id', toDbId(user.id))
          .maybeSingle()
        if (!error && data) {
          const full = formatFullName({ firstName: data.first_name, lastName: data.last_name })
          if (full) nextDisplayName = full
          if (data.username) nextUsername = String(data.username).toLowerCase()
          if (data.mobile_number) {
            const digits = String(data.mobile_number)
            nextMobile = digits.startsWith('+') ? digits : `+${digits}`
          }
          nextAvatarPath = data.profile_picture || null
        }
      } catch {
        /* retain cached / mocked profile */
      }

      if (nextAvatarPath) {
        nextAvatarUrl = await resolveUserAvatarUrl({
          storeId: user.storeId,
          userId: user.id,
          avatarPath: nextAvatarPath,
          client,
        }).catch(() => nextAvatarUrl)
      } else {
        nextAvatarUrl = null
      }
    } else if (!nextAvatarPath) {
      nextAvatarUrl = null
    }

    setProfile({
      displayName: nextDisplayName,
      username: nextUsername,
      mobileNumber: nextMobile,
      avatarPath: nextAvatarPath,
      avatarUrl: nextAvatarUrl,
      initials: getProfileInitials({
        displayName: nextDisplayName,
        username: nextUsername,
        mobileNumber: nextMobile,
        role: user.role,
      }),
      loading: false,
    })
  }, [user, client])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) return refresh()
      return undefined
    }).catch(() => {})
    const onUpdated = () => {
      void refresh().catch(() => {})
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('grosari:profile-updated', onUpdated)
      window.addEventListener('grosari:remote-sync', onUpdated)
    }
    return () => {
      active = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('grosari:profile-updated', onUpdated)
        window.removeEventListener('grosari:remote-sync', onUpdated)
      }
    }
  }, [refresh])

  return { ...profile, refresh }
}

export const uploadProfileAvatar = uploadUserAvatar
export const removeProfileAvatar = deleteUserAvatar
export const resolveAvatarUrl = resolveUserAvatarUrl
