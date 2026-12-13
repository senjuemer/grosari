// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  AVATAR_MAX_BYTES,
  buildAvatarObjectPath,
  deleteUserAvatar,
  getCachedAvatarLocally,
  resolveUserAvatarUrl,
  uploadUserAvatar,
  validateAvatarFile,
} from './avatarStorage'

const user = { id: 'user-av-1', storeId: 'store-av-1', storeRole: 'cashier', role: 'cashier' }

function makeMockClient() {
  const storageBucket = {
    upload: vi.fn().mockResolvedValue({ error: null }),
    remove: vi.fn().mockResolvedValue({ error: null }),
    download: vi.fn().mockResolvedValue({ data: new Blob(['img'], { type: 'image/png' }), error: null }),
    createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl: 'https://cdn.example/signed.png' }, error: null }),
  }
  return {
    storageBucket,
    client: {
      storage: { from: vi.fn(() => storageBucket) },
      rpc: vi.fn().mockResolvedValue({ data: { avatar_path: 'ok' }, error: null }),
    },
  }
}

describe('avatarStorage MIME/size validation, replace, delete & offline cache', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await db.delete()
  })

  it('enforces MIME types and 2 MB limit', () => {
    const validFile = new File(['png-bytes'], 'avatar.png', { type: 'image/png' })
    expect(validateAvatarFile(validFile)).toBe('image/png')

    const badMime = new File(['svg'], 'avatar.svg', { type: 'image/svg+xml' })
    expect(() => validateAvatarFile(badMime)).toThrow(/PNG, JPEG, or WebP/i)

    const tooBig = new File([new Uint8Array(AVATAR_MAX_BYTES + 1)], 'huge.jpg', { type: 'image/jpeg' })
    expect(() => validateAvatarFile(tooBig)).toThrow(/2 MB or smaller/i)
  })

  it('stores, replaces, resolves, and deletes profile photos locally without cloud calls', async () => {
    const { client, storageBucket } = makeMockClient()
    const pathPattern = buildAvatarObjectPath(user.storeId, user.id, 'image/webp', 'abc')
    expect(pathPattern).toBe(`${user.storeId}/avatars/${user.id}/avatar-abc.webp`)

    const file1 = new File(['photo1'], 'p1.png', { type: 'image/png' })
    const uploaded1 = await uploadUserAvatar({ user, file: file1, client })
    expect(uploaded1.avatarPath.startsWith(`${user.storeId}/avatars/${user.id}/`)).toBe(true)
    expect(client.storage.from).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()

    const cachedAfterUpload = await getCachedAvatarLocally(user.storeId, user.id)
    expect(cachedAfterUpload?.avatarPath).toBe(uploaded1.avatarPath)

    // Replace photo in the local cache.
    const file2 = new File(['photo2'], 'p2.jpeg', { type: 'image/jpeg' })
    const uploaded2 = await uploadUserAvatar({
      user,
      file: file2,
      previousAvatarPath: uploaded1.avatarPath,
      client,
    })
    expect(storageBucket.remove).not.toHaveBeenCalled()

    // Offline cache resolves URL
    const resolved = await resolveUserAvatarUrl({
      storeId: user.storeId,
      userId: user.id,
      avatarPath: uploaded2.avatarPath,
      client,
    })
    expect(resolved).toMatch(/^data:image\//)

    // Delete purges the local Dexie cache without contacting cloud services.
    await deleteUserAvatar({ user, avatarPath: uploaded2.avatarPath, client })
    expect(storageBucket.remove).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()
    expect(await getCachedAvatarLocally(user.storeId, user.id)).toBeNull()
  })
})
