import { useCallback, useEffect, useState } from 'react'
import jsQR from 'jsqr'
import { db } from '../database/localDb'
import { buildApiUrl } from './apiBaseUrl'
import { shouldUseExpressSyncClient } from './expressSyncClient'
import { getApiSessionToken } from './mobilePinAuth'
import { isLocalOnlyMode, supabase } from './supabase'
import { fileToDataUrl, validateAvatarFile } from './avatarStorage'

export const GCASH_QR_BUCKET = 'store-gcash-qr'
export const GCASH_QR_ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
export const GCASH_QR_MAX_BYTES = 2 * 1024 * 1024 // 2 MB

export function gcashQrCacheKey(storeId) {
  return `gcash-qr:${storeId}`
}

export function validateGcashQrFile(file) {
  try {
    return validateAvatarFile(file)
  } catch (err) {
    throw new Error(err.message.replace(/Profile picture/i, 'GCash QR image'))
  }
}

export function decodeQrFromImageData(imageData) {
  if (!imageData?.data || !imageData.width || !imageData.height) {
    return { readable: false, qrPayload: null, warning: 'Could not read image pixels. Upload a clearer QR code image.' }
  }
  const result = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  })
  if (result?.data) {
    return { readable: true, qrPayload: result.data, warning: '' }
  }
  return {
    readable: false,
    qrPayload: null,
    warning: 'No readable QR code was detected. Make sure the QR code is uncropped, centered, and not blurry.',
  }
}

async function fileToCanvasImageData(file) {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  const probeCtx = typeof canvas.getContext === 'function' ? canvas.getContext('2d', { willReadFrequently: true }) : null
  if (!probeCtx) {
    canvas.width = 0
    canvas.height = 0
    return null
  }
  let bitmap = null
  if (typeof createImageBitmap === 'function') {
    bitmap = await createImageBitmap(file).catch(() => null)
  }
  if (bitmap) {
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx?.drawImage(bitmap, 0, 0)
    bitmap.close?.()
    const data = ctx?.getImageData(0, 0, canvas.width, canvas.height) || null
    canvas.width = 0
    canvas.height = 0
    return data
  }
  if (typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(file)
    try {
      const img = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Image decode timed out')), 250)
        const el = new Image()
        el.onload = () => {
          clearTimeout(timer)
          resolve(el)
        }
        el.onerror = () => {
          clearTimeout(timer)
          reject(new Error('Image decode failed'))
        }
        el.src = objectUrl
      })
      canvas.width = img.naturalWidth || img.width || 1
      canvas.height = img.naturalHeight || img.height || 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx?.drawImage(img, 0, 0)
      const data = ctx?.getImageData(0, 0, canvas.width, canvas.height) || null
      canvas.width = 0
      canvas.height = 0
      return data
    } catch {
      return null
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }
  return null
}

/**
 * Validates that an uploaded file contains a readable QR code using native BarcodeDetector
 * (when supported) or jsQR. Returns `{ readable, qrPayload, warning }`.
 */
export async function validateQrImageReadable(fileOrImageData) {
  if (!fileOrImageData) {
    return { readable: false, qrPayload: null, warning: 'Upload a GCash QR code image.' }
  }

  // Allow direct ImageData in unit tests
  if (fileOrImageData?.data && Number.isFinite(fileOrImageData.width) && Number.isFinite(fileOrImageData.height)) {
    return decodeQrFromImageData(fileOrImageData)
  }

  if (typeof globalThis.BarcodeDetector === 'function') {
    try {
      const detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] })
      const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(fileOrImageData).catch(() => null) : null
      if (bitmap) {
        const detected = await detector.detect(bitmap).catch(() => [])
        bitmap.close?.()
        const rawValue = detected?.[0]?.rawValue
        if (rawValue) {
          return { readable: true, qrPayload: rawValue, warning: '' }
        }
      }
    } catch {
      /* fall through to jsQR */
    }
  }

  const imageData = await fileToCanvasImageData(fileOrImageData)
  if (!imageData) {
    return {
      readable: false,
      qrPayload: null,
      warning: 'Could not decode image in this browser. Verify the QR photo is sharp before saving.',
    }
  }
  return decodeQrFromImageData(imageData)
}

function extFromMime(mime) {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  return 'jpg'
}

export function buildGcashQrObjectPath(storeId, mime, uniqueId = Date.now()) {
  if (!storeId) throw new Error('Store ID is required for GCash QR storage.')
  const cleanUid = String(uniqueId).replace(/[^a-zA-Z0-9_-]/g, '')
  return `${storeId}/gcash-qr/qr-${cleanUid}.${extFromMime(mime)}`
}

function toDbId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : value.trim()
  }
  return value
}

export async function cacheStoreGcashQrLocally({
  storeId,
  accountName,
  qrPath,
  qrDataUrl,
}) {
  if (!storeId) return
  await db.mediaCache.put({
    key: gcashQrCacheKey(storeId),
    storeId,
    kind: 'gcash-qr',
    accountName: String(accountName || '').trim(),
    qrPath: qrPath || null,
    dataUrl: qrDataUrl || null,
    updatedAt: new Date().toISOString(),
  })
}

export async function getCachedStoreGcashQr(storeId) {
  if (!storeId) return null
  try {
    const cached = await db.mediaCache.get(gcashQrCacheKey(storeId))
    return cached || null
  } catch {
    return null
  }
}

export async function purgeCachedStoreGcashQr(storeId) {
  if (!storeId) return
  try {
    await db.mediaCache.delete(gcashQrCacheKey(storeId))
  } catch {
    /* ignore Dexie errors */
  }
}

export async function fetchStoreGcashQr({ user, client = supabase, fetchImpl = globalThis.fetch } = {}) {
  if (!user?.storeId) return null
  const cached = await getCachedStoreGcashQr(user.storeId)

  if (isLocalOnlyMode()) {
    return cached
      ? {
        accountName: cached.accountName || '',
        qrPath: cached.qrPath || null,
        qrUrl: cached.dataUrl || null,
      }
      : null
  }

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (!isOnline) {
    return cached
      ? {
        accountName: cached.accountName || '',
        qrPath: cached.qrPath || null,
        qrUrl: cached.dataUrl || null,
      }
      : null
  }

  if (shouldUseExpressSyncClient(client, supabase)) {
    try {
      const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(user.storeId)}/gcash-qr`), {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json', Authorization: `Bearer ${getApiSessionToken()}` },
      })
      if (response.ok) {
        const data = await response.json().catch(() => ({}))
        const accountName = data.accountName || ''
        const qrPath = data.qrPath || null
        const qrUrl = data.qrUrl || (cached?.qrPath === qrPath ? cached?.dataUrl || null : null)
        await cacheStoreGcashQrLocally({ storeId: user.storeId, accountName, qrPath, qrDataUrl: qrUrl })
        return { accountName, qrPath, qrUrl }
      }
    } catch {
      /* fallback cleanly */
    }
    return cached
      ? { accountName: cached.accountName || '', qrPath: cached.qrPath || null, qrUrl: cached.dataUrl || null }
      : null
  }

  if (!client?.from) {
    return cached
      ? {
        accountName: cached.accountName || '',
        qrPath: cached.qrPath || null,
        qrUrl: cached.dataUrl || null,
      }
      : null
  }

  try {
    const { data, error } = await client
      .from('store')
      .select('gcash_account_name, gcash_qr_path')
      .eq('store_id', toDbId(user.storeId))
      .maybeSingle()

    if (error || !data) {
      return cached
        ? {
          accountName: cached.accountName || '',
          qrPath: cached.qrPath || null,
          qrUrl: cached.dataUrl || null,
        }
        : null
    }

    const accountName = data.gcash_account_name || ''
    const qrPath = data.gcash_qr_path || null
    let qrUrl = cached?.qrPath === qrPath ? cached?.dataUrl || null : null

    if (qrPath && !qrUrl && client?.storage) {
      const { data: blob, error: dlError } = await client.storage.from(GCASH_QR_BUCKET).download(qrPath)
      if (!dlError && blob) {
        qrUrl = await fileToDataUrl(blob).catch(() => null)
      }
      if (!qrUrl) {
        const { data: signed } = await client.storage.from(GCASH_QR_BUCKET).createSignedUrl(qrPath, 3600).catch(() => ({}))
        qrUrl = signed?.signedUrl || null
      }
    }

    await cacheStoreGcashQrLocally({
      storeId: user.storeId,
      accountName,
      qrPath,
      qrDataUrl: qrUrl,
    })

    return { accountName, qrPath, qrUrl }
  } catch {
    return cached
      ? {
        accountName: cached.accountName || '',
        qrPath: cached.qrPath || null,
        qrUrl: cached.dataUrl || null,
      }
      : null
  }
}

export async function saveStoreGcashQr({
  user,
  accountName,
  file = null,
  previousQrPath = null,
  allowUnverifiedQr = false,
  client = supabase,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user?.storeId || user.storeRole !== 'owner') {
    throw new Error('Only a Store Owner can update store GCash QR settings.')
  }
  const cleanAccountName = String(accountName || '').trim()
  if (!cleanAccountName || cleanAccountName.length > 120) {
    throw new Error('GCash Account Name is required (1–120 characters).')
  }

  const cached = await getCachedStoreGcashQr(user.storeId)
  let nextQrPath = previousQrPath || cached?.qrPath || null
  let nextDataUrl = cached?.dataUrl || null
  let qrValidation = null

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  const useExpress = !isLocalOnlyMode() && isOnline && shouldUseExpressSyncClient(client, supabase)

  if (file) {
    const mime = validateGcashQrFile(file)
    qrValidation = await validateQrImageReadable(file)
    if (!qrValidation.readable && !allowUnverifiedQr) {
      const err = new Error(qrValidation.warning || 'Could not detect a readable QR code in this image.')
      err.code = 'UNREADABLE_QR'
      throw err
    }

    const objectPath = buildGcashQrObjectPath(user.storeId, mime)
    nextDataUrl = await fileToDataUrl(file).catch(() => null)

    if (useExpress) {
      // Handled atomically via backend Express route below
      nextQrPath = objectPath
    } else if (!isLocalOnlyMode() && isOnline && client?.storage) {
      const { error: uploadError } = await client.storage
        .from(GCASH_QR_BUCKET)
        .upload(objectPath, file, { contentType: mime, upsert: true })
      if (uploadError) {
        throw new Error(uploadError.message || 'Could not upload GCash QR image.')
      }
      nextQrPath = objectPath
    } else {
      nextQrPath = objectPath
    }
  }

  if (useExpress) {
    const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(user.storeId)}/gcash-qr`), {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify({
        accountName: cleanAccountName,
        ...(file && nextDataUrl ? { imageDataUrl: nextDataUrl } : {}),
        ...(previousQrPath ? { previousQrPath } : {}),
      }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(payload?.message || 'Could not save GCash QR settings.')
    }
    const savedStore = payload?.data || payload
    if (savedStore?.gcash_qr_path !== undefined) {
      nextQrPath = savedStore.gcash_qr_path
    }
  } else if (!isLocalOnlyMode() && isOnline && typeof client?.from === 'function') {
    const { error: dbError } = await client
      .from('store')
      .update({
        gcash_account_name: cleanAccountName,
        gcash_qr_path: nextQrPath,
        updated_at: new Date().toISOString(),
      })
      .eq('store_id', toDbId(user.storeId))
    if (dbError) {
      if (file && nextQrPath && client?.storage) {
        await client.storage.from(GCASH_QR_BUCKET).remove([nextQrPath]).catch(() => { })
      }
      throw new Error(dbError.message || 'Could not save GCash QR settings.')
    }
    if (file && previousQrPath && previousQrPath !== nextQrPath && client?.storage) {
      await client.storage.from(GCASH_QR_BUCKET).remove([previousQrPath]).catch(() => { })
    }
  }

  await cacheStoreGcashQrLocally({
    storeId: user.storeId,
    accountName: cleanAccountName,
    qrPath: nextQrPath,
    qrDataUrl: nextDataUrl,
  })

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:gcash-qr-updated'))
  }

  return {
    accountName: cleanAccountName,
    qrPath: nextQrPath,
    qrUrl: nextDataUrl,
    qrValidation,
  }
}

export async function deleteStoreGcashQr({
  user,
  qrPath = null,
  client = supabase,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user?.storeId || user.storeRole !== 'owner') {
    throw new Error('Only a Store Owner can delete store GCash QR settings.')
  }
  const cached = await getCachedStoreGcashQr(user.storeId)
  const pathToDelete = qrPath || cached?.qrPath || null

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false
  if (!isLocalOnlyMode() && isOnline && shouldUseExpressSyncClient(client, supabase)) {
    const response = await fetchImpl(buildApiUrl(`/api/stores/${encodeURIComponent(user.storeId)}/gcash-qr`), {
      method: 'DELETE',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiSessionToken()}`,
      },
      body: JSON.stringify(pathToDelete ? { qrPath: pathToDelete } : {}),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(payload?.message || 'Could not delete store GCash QR settings.')
    }
  } else if (!isLocalOnlyMode() && isOnline && client) {
    if (pathToDelete && client.storage) {
      const { error: removeError } = await client.storage.from(GCASH_QR_BUCKET).remove([pathToDelete])
      if (removeError) {
        throw new Error(removeError.message || 'Could not remove GCash QR image from storage.')
      }
    }
    if (typeof client.from === 'function') {
      const { error: dbError } = await client
        .from('store')
        .update({ gcash_qr_path: null, updated_at: new Date().toISOString() })
        .eq('store_id', toDbId(user.storeId))
      if (dbError) {
        throw new Error(dbError.message || 'Could not delete store GCash QR settings.')
      }
    }
  }

  await cacheStoreGcashQrLocally({
    storeId: user.storeId,
    accountName: cached?.accountName || '',
    qrPath: null,
    qrDataUrl: null,
  })
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:gcash-qr-updated'))
  }
  return { deleted: true }
}

export function useStoreGcashQr(user, client = supabase) {
  const [state, setState] = useState({
    accountName: '',
    qrPath: null,
    qrUrl: null,
    loading: Boolean(user?.storeId),
  })

  const refresh = useCallback(async () => {
    if (!user?.storeId) {
      setState({ accountName: '', qrPath: null, qrUrl: null, loading: false })
      return
    }
    const fetched = await fetchStoreGcashQr({ user, client }).catch(() => null)
    setState({
      accountName: fetched?.accountName || '',
      qrPath: fetched?.qrPath || null,
      qrUrl: fetched?.qrUrl || null,
      loading: false,
    })
  }, [user, client])

  useEffect(() => {
    let active = true
    void Promise.resolve()
      .then(() => (active ? refresh() : undefined))
      .catch(() => { })
    const onUpdated = () => {
      void refresh().catch(() => { })
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('grosari:gcash-qr-updated', onUpdated)
    }
    return () => {
      active = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('grosari:gcash-qr-updated', onUpdated)
      }
    }
  }, [refresh])

  return { ...state, refresh }
}
