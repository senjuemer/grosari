import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearProductImageCache, dataUrlToBlob, packDescriptionWithImage, prepareProductImage, resolveProductImageFromStorage, unpackDescriptionAndImage, uploadProductImageToStorage } from './productImage'

describe('product image preparation', () => {
  afterEach(() => {
    clearProductImageCache()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resizes supported images and returns a compact JPEG data URL', async () => {
    const bitmap = { width: 2400, height: 1200, close: vi.fn() }
    const context = { drawImage: vi.fn() }
    const canvas = {
      getContext: vi.fn(() => context),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,small'),
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) })

    const result = await prepareProductImage({ type: 'image/png', size: 1024 })

    expect(result).toBe('data:image/jpeg;base64,small')
    expect(canvas.width).toBe(1200)
    expect(canvas.height).toBe(600)
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1200, 600)
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('accepts mobile image files without a reported MIME type', async () => {
    const bitmap = { width: 400, height: 300, close: vi.fn() }
    const canvas = {
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,small'),
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) })

    await expect(prepareProductImage({ type: '', size: 1024, name: 'photo.jpg' }))
      .resolves.toBe('data:image/jpeg;base64,small')
  })

  it('rejects non-image files', async () => {
    await expect(prepareProductImage({ type: 'text/plain', size: 8 })).rejects.toThrow('Choose an image file.')
  })

  it('rejects images that exceed the source limit', async () => {
    await expect(prepareProductImage({ type: 'image/jpeg', size: 13 * 1024 * 1024 })).rejects.toThrow('smaller than 12 MB')
  })

  it('converts data URLs to blobs, uploads to store-scoped product-images storage, and unpacks metadata', async () => {
    const dataUrl = 'data:image/jpeg;base64,' + btoa('fake-jpeg-bytes')
    const blob = dataUrlToBlob(dataUrl)
    expect(blob).toBeTruthy()
    expect(blob.type).toBe('image/jpeg')

    const upload = vi.fn().mockResolvedValue({ data: { path: 'store-1/prod-1/product.jpg' }, error: null })
    const download = vi.fn().mockResolvedValue({ data: blob, error: null })
    const client = {
      storage: {
        from: vi.fn(() => ({ upload, download })),
      },
    }

    const uploadedPath = await uploadProductImageToStorage({
      client,
      storeId: 'store-1',
      productId: 'prod-1',
      dataUrl,
    })
    expect(uploadedPath).toBe('store-1/prod-1/product.jpg')
    expect(upload).toHaveBeenCalledWith('store-1/prod-1/product.jpg', expect.any(Blob), { contentType: 'image/jpeg', upsert: true })

    const packed = packDescriptionWithImage('Creamy Coffee', dataUrl, uploadedPath)
    const unpacked = unpackDescriptionAndImage(packed)
    expect(unpacked).toEqual({
      description: 'Creamy Coffee',
      image: dataUrl,
      imagePath: 'store-1/prod-1/product.jpg',
    })

    // Also verifies resolveProductImageFromStorage does not throw when FileReader is absent in Node
    await expect(resolveProductImageFromStorage({ client, storeId: 'store-1', productId: 'prod-1', imagePath: uploadedPath })).resolves.toBeNull()
  })

  it('skips Supabase Storage probing when imagePath is null and caches 404 misses for 10 minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'))

    const download = vi.fn().mockResolvedValue({ data: null, error: { statusCode: 404, message: 'Not found' } })
    const from = vi.fn(() => ({ download }))
    const client = { storage: { from } }

    // Null imagePath never touches Supabase Storage
    await expect(resolveProductImageFromStorage({ client, storeId: 'store-1', productId: 'prod-null', imagePath: null })).resolves.toBeNull()
    expect(from).not.toHaveBeenCalled()

    // Non-null missing path probes once, then returns cached null within 10-minute TTL
    await expect(resolveProductImageFromStorage({ client, storeId: 'store-1', productId: 'prod-miss', imagePath: 'store-1/prod-miss/product.jpg' })).resolves.toBeNull()
    expect(download).toHaveBeenCalledTimes(1)

    await expect(resolveProductImageFromStorage({ client, storeId: 'store-1', productId: 'prod-miss', imagePath: 'store-1/prod-miss/product.jpg' })).resolves.toBeNull()
    expect(download).toHaveBeenCalledTimes(1)

    // After 10 minutes + 1ms, cache expires and Storage is queried again
    vi.advanceTimersByTime(10 * 60_000 + 1)
    await expect(resolveProductImageFromStorage({ client, storeId: 'store-1', productId: 'prod-miss', imagePath: 'store-1/prod-miss/product.jpg' })).resolves.toBeNull()
    expect(download).toHaveBeenCalledTimes(2)
  })
})
