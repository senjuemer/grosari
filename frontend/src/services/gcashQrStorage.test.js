// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  buildGcashQrObjectPath,
  decodeQrFromImageData,
  deleteStoreGcashQr,
  getCachedStoreGcashQr,
  saveStoreGcashQr,
  validateQrImageReadable,
} from './gcashQrStorage'

vi.mock('jsqr', () => ({
  default: vi.fn((data) => {
    // Simple test fixture: first byte === 77 simulates a readable QR matrix
    if (data && data[0] === 77) {
      return { data: '00020101021126370011ph.ppmi.p2m' }
    }
    return null
  }),
}))

const owner = { id: 'owner-qr-1', storeId: 'store-qr-1', storeRole: 'owner', role: 'admin' }

function makeClient() {
  const bucket = {
    upload: vi.fn().mockResolvedValue({ error: null }),
    remove: vi.fn().mockResolvedValue({ error: null }),
  }
  return {
    bucket,
    client: {
      storage: { from: vi.fn(() => bucket) },
      rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
    },
  }
}

describe('gcashQrStorage QR decode validation, Storage CRUD & Dexie offline cache', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await db.delete()
  })

  it('rejects blurry/non-QR image data and accepts readable QR payloads', async () => {
    const blurryImageData = { data: new Uint8ClampedArray([10, 10, 10, 255]), width: 1, height: 1 }
    const blurryRes = await validateQrImageReadable(blurryImageData)
    expect(blurryRes.readable).toBe(false)
    expect(blurryRes.warning).toMatch(/No readable QR code/i)

    const validQrImageData = { data: new Uint8ClampedArray([77, 0, 0, 255]), width: 1, height: 1 }
    const validRes = decodeQrFromImageData(validQrImageData)
    expect(validRes.readable).toBe(true)
    expect(validRes.qrPayload).toContain('ph.ppmi')
  })

  it('saves and replaces GCash QR locally without cloud calls, and preserves the account name when removing the image', async () => {
    const { client, bucket } = makeClient()
    const path1 = buildGcashQrObjectPath(owner.storeId, 'image/png', 'qr1')
    expect(path1).toBe(`${owner.storeId}/gcash-qr/qr-qr1.png`)

    // Requires account name
    await expect(saveStoreGcashQr({ user: owner, accountName: '', client })).rejects.toThrow(/Account Name/i)

    const file1 = new File(['qr-img-1'], 'qr1.png', { type: 'image/png' })
    // Rejects when unreadable unless allowUnverifiedQr is checked
    await expect(saveStoreGcashQr({ user: owner, accountName: 'Elena Store', file: file1, client })).rejects.toMatchObject({
      code: 'UNREADABLE_QR',
    })

    const saved = await saveStoreGcashQr({
      user: owner,
      accountName: 'Elena Store',
      file: file1,
      allowUnverifiedQr: true,
      client,
    })
    expect(client.storage.from).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()

    const cached = await getCachedStoreGcashQr(owner.storeId)
    expect(cached?.accountName).toBe('Elena Store')

    // Replace QR without making cloud Storage requests.
    const file2 = new File(['qr-img-2'], 'qr2.jpg', { type: 'image/jpeg' })
    const replaced = await saveStoreGcashQr({
      user: owner,
      accountName: 'Elena Store Updated',
      file: file2,
      previousQrPath: saved.qrPath,
      allowUnverifiedQr: true,
      client,
    })
    expect(bucket.remove).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()

    // Removing the image keeps the account name in the local configuration.
    await deleteStoreGcashQr({ user: owner, qrPath: replaced.qrPath, client })
    expect(bucket.remove).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()
    expect(await getCachedStoreGcashQr(owner.storeId)).toMatchObject({
      accountName: 'Elena Store Updated',
      qrPath: null,
      dataUrl: null,
    })
  })
})
