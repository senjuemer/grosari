import { buildApiUrl } from '../services/apiBaseUrl'
import { shouldUseExpressSyncClient } from '../services/expressSyncClient'
import { getApiSessionToken } from '../services/mobilePinAuth'
import { supabase } from '../services/supabase'

const MAX_SOURCE_BYTES = 12 * 1024 * 1024
const MAX_IMAGE_DIMENSION = 1200
const MAX_OUTPUT_BYTES = 700 * 1024
const IMAGE_MARKER_PREFIX = '\n<!--grosari-image:'
const IMAGE_MARKER_SUFFIX = '-->'

export function packDescriptionWithImage(description, image, imagePath) {
  const cleanDescription = unpackDescriptionAndImage(description).description
  const payload = {}
  if (typeof image === 'string' && image.startsWith('data:image/') && image.length <= 950_000) {
    payload.image = image
  }
  if (typeof imagePath === 'string' && imagePath.trim()) {
    payload.imagePath = imagePath.trim()
  }
  if (!payload.image && !payload.imagePath) return cleanDescription
  const serialized = `${cleanDescription}${IMAGE_MARKER_PREFIX}${JSON.stringify(payload)}${IMAGE_MARKER_SUFFIX}`
  return serialized
}

export function unpackDescriptionAndImage(rawDescription, existingImage = null, existingImagePath = null) {
  const text = typeof rawDescription === 'string' ? rawDescription : ''
  const markerIndex = text.indexOf(IMAGE_MARKER_PREFIX)
  if (markerIndex === -1) {
    return {
      description: text,
      image: existingImage || null,
      imagePath: existingImagePath || null,
    }
  }
  const cleanDescription = text.slice(0, markerIndex)
  const rest = text.slice(markerIndex + IMAGE_MARKER_PREFIX.length)
  const endIndex = rest.lastIndexOf(IMAGE_MARKER_SUFFIX)
  if (endIndex === -1) {
    return {
      description: cleanDescription,
      image: existingImage || null,
      imagePath: existingImagePath || null,
    }
  }
  try {
    const parsed = JSON.parse(rest.slice(0, endIndex))
    return {
      description: cleanDescription,
      image: (typeof parsed?.image === 'string' && parsed.image.startsWith('data:image/') ? parsed.image : null) || existingImage || null,
      imagePath: (typeof parsed?.imagePath === 'string' && parsed.imagePath.trim() ? parsed.imagePath.trim() : null) || existingImagePath || null,
    }
  } catch {
    return {
      description: cleanDescription,
      image: existingImage || null,
      imagePath: existingImagePath || null,
    }
  }
}

export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null
  const [header, base64] = dataUrl.split(',')
  if (!header || !base64) return null
  const mimeMatch = header.match(/^data:(image\/[a-z0-9.+-]+);base64$/i)
  const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg'
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  } catch {
    return null
  }
}

export async function uploadProductImageToStorage({ client = supabase, storeId, productId, dataUrl, fetchImpl = globalThis.fetch }) {
  if (!storeId || !productId || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return null
  }
  if (shouldUseExpressSyncClient(client, supabase)) {
    try {
      const response = await fetchImpl(
        buildApiUrl(`/api/stores/${encodeURIComponent(storeId)}/products/${encodeURIComponent(productId)}/image`),
        {
          method: 'POST',
          credentials: 'omit',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${getApiSessionToken()}`,
          },
          body: JSON.stringify({ imageDataUrl: dataUrl }),
        },
      )
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) return null
      const imagePath = payload?.imagePath || payload?.data?.image_path || null
      if (imagePath) signedUrlCache.delete(imagePath)
      return imagePath
    } catch {
      return null
    }
  }
  if (!client?.storage) {
    return null
  }
  const blob = dataUrlToBlob(dataUrl)
  if (!blob) return null
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
  const objectPath = `${storeId}/${productId}/product.${ext}`
  try {
    const { error } = await client.storage
      .from('product-images')
      .upload(objectPath, blob, { contentType: blob.type, upsert: true })
    if (error) return null
    signedUrlCache.delete(objectPath)
    return objectPath
  } catch {
    return null
  }
}

const signedUrlCache = new Map()
const POSITIVE_IMAGE_TTL_MS = 30 * 60_000
const NULL_IMAGE_TTL_MS = 10 * 60_000

export function clearProductImageCache() {
  signedUrlCache.clear()
}

export async function resolveProductImageFromStorage({ client, storeId, productId, imagePath }) {
  const normalizedPath = typeof imagePath === 'string' ? imagePath.trim() : ''
  if (!client?.storage || !storeId || !productId || !normalizedPath) return null

  const cached = signedUrlCache.get(normalizedPath)
  const now = Date.now()
  if (cached) {
    if (cached.dataUrl === null && cached.expiresAt > now) {
      return null
    }
    if (cached.dataUrl && cached.expiresAt > now + 60_000) {
      return { image: cached.dataUrl, imagePath: normalizedPath }
    }
  }

  try {
    const { data: blob, error } = await client.storage.from('product-images').download(normalizedPath)
    if (!error && blob && typeof FileReader !== 'undefined') {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null)
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(blob)
      })
      if (dataUrl && dataUrl.startsWith('data:image/')) {
        signedUrlCache.set(normalizedPath, { dataUrl, expiresAt: Date.now() + POSITIVE_IMAGE_TTL_MS })
        return { image: dataUrl, imagePath: normalizedPath }
      }
      if (typeof FileReader !== 'undefined') {
        signedUrlCache.set(normalizedPath, { dataUrl: null, expiresAt: Date.now() + NULL_IMAGE_TTL_MS })
      }
      return null
    }
  } catch {
    // Fall through to null cache
  }
  signedUrlCache.set(normalizedPath, { dataUrl: null, expiresAt: Date.now() + NULL_IMAGE_TTL_MS })
  return null
}

async function loadImageElement(file) {
  const objectUrl = URL.createObjectURL(file)
  const image = new Image()
  image.src = objectUrl

  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve
      image.onerror = () => reject(new Error('This image format is not supported by your browser. Choose JPG, PNG, or WebP.'))
    })
    return { image, objectUrl }
  } catch (error) {
    URL.revokeObjectURL(objectUrl)
    throw error
  }
}

export async function prepareProductImage(file) {
  if (file.type && !file.type.startsWith('image/')) throw new Error('Choose an image file.')
  if (file.size > MAX_SOURCE_BYTES) throw new Error('Choose an image smaller than 12 MB.')

  let bitmap
  let image
  let objectUrl

  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file)
      } catch {
        const fallback = await loadImageElement(file)
        image = fallback.image
        objectUrl = fallback.objectUrl
      }
    } else {
      const fallback = await loadImageElement(file)
      image = fallback.image
      objectUrl = fallback.objectUrl
    }

    const source = bitmap || image
    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(source.width, source.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.width * scale))
    canvas.height = Math.max(1, Math.round(source.height * scale))

    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare the image on this device.')

    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    let quality = 0.82
    let dataUrl = canvas.toDataURL('image/jpeg', quality)

    while (dataUrl.length * 0.75 > MAX_OUTPUT_BYTES && quality > 0.42) {
      quality -= 0.1
      dataUrl = canvas.toDataURL('image/jpeg', quality)
    }

    if (dataUrl.length * 0.75 > MAX_OUTPUT_BYTES) {
      throw new Error('Could not reduce this image enough. Try a smaller image.')
    }

    return dataUrl
  } catch (error) {
    if (error instanceof Error && error.message) throw error
    throw new Error('Could not open this image. Choose a JPG, PNG, or WebP image.')
  } finally {
    bitmap?.close()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}
