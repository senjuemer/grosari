// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import { clearApiSessionToken, setApiSessionToken } from './mobilePinAuth'
import { supabase } from './supabase'
import {
  AVATAR_MAX_BYTES,
  buildAvatarObjectPath,
  deleteUserAvatar,
  getCachedAvatarLocally,
  removeProfileAvatar,
  resolveAvatarUrl,
  resolveUserAvatarUrl,
  uploadProfileAvatar,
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
    clearApiSessionToken()
    vi.unstubAllEnvs()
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

  it('routes self-avatar upload & delete through Express /api/auth/profile/avatar (never browser Storage anon RLS)', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test')
    setApiSessionToken('cashier.jwt.token')

    const storageSpy = vi.spyOn(supabase.storage, 'from')
    const calls = []
    const fetchMock = vi.fn(async (url, init) => {
      calls.push({ url, method: init?.method, auth: init?.headers?.Authorization })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          avatarPath: '10/avatars/22/avatar-1.png',
          avatarUrl: 'https://cdn.example/signed-avatar.png',
          user: { user_id: 22, profile_picture: '10/avatars/22/avatar-1.png' },
        }),
      }
    })

    const file = new File(['png-bytes'], 'cashier.png', { type: 'image/png' })
    const uploaded = await uploadUserAvatar({
      user: { id: '22', storeId: '10', storeRole: 'cashier', role: 'cashier' },
      file,
      fetchImpl: fetchMock,
    })

    expect(storageSpy).not.toHaveBeenCalled()
    expect(calls[0]).toEqual({
      url: 'https://api.example.test/api/auth/profile/avatar',
      method: 'POST',
      auth: 'Bearer cashier.jwt.token',
    })
    expect(uploaded.avatarPath).toBe('10/avatars/22/avatar-1.png')

    await deleteUserAvatar({
      user: { id: '22', storeId: '10', storeRole: 'cashier', role: 'cashier' },
      avatarPath: uploaded.avatarPath,
      fetchImpl: fetchMock,
    })
    expect(calls[1].url).toBe('https://api.example.test/api/auth/profile/avatar')
    expect(calls[1].method).toBe('DELETE')
  })

  it('compresses large (>2 MB) phone camera photos via canvas before uploading to /api/auth/profile/avatar', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test')
    setApiSessionToken('owner.jwt.token')

    const largeBytes = new Uint8Array(3 * 1024 * 1024)
    const bigCameraFile = new File([largeBytes], 'camera.jpg', { type: 'image/jpeg' })

    const origCreateElement = document.createElement.bind(document)
    const drawImageSpy = vi.fn()
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: drawImageSpy }),
          toDataURL: () => `data:image/jpeg;base64,${btoa('compressed-avatar-jpeg')}`,
        }
      }
      return origCreateElement(tag)
    })

    const origImage = globalThis.Image
    globalThis.Image = class FakeImage {
      constructor() {
        this.width = 4032
        this.height = 3024
        this.onload = null
        this.onerror = null
      }
      set src(_val) {
        setTimeout(() => this.onload?.(), 0)
      }
    }
    const origCreateObjectUrl = URL.createObjectURL
    const origRevokeObjectUrl = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-camera')
    URL.revokeObjectURL = vi.fn()

    try {
      const fetchMock = vi.fn(async (_url, init) => {
        const body = JSON.parse(init.body)
        expect(body.imageDataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            avatarPath: '10/avatars/1/avatar-compressed.jpg',
            avatarUrl: 'https://cdn.example/avatar-compressed.jpg',
          }),
        }
      })

      const uploaded = await uploadUserAvatar({
        user: { id: '1', storeId: '10', storeRole: 'owner', role: 'owner' },
        file: bigCameraFile,
        fetchImpl: fetchMock,
      })

      expect(drawImageSpy).toHaveBeenCalled()
      expect(uploaded.avatarPath).toBe('10/avatars/1/avatar-compressed.jpg')
      expect(uploaded.avatarUrl).toBe('https://cdn.example/avatar-compressed.jpg')
    } finally {
      globalThis.Image = origImage
      URL.createObjectURL = origCreateObjectUrl
      URL.revokeObjectURL = origRevokeObjectUrl
    }
  })

  it('guards undefined response and error.response.status safely without throwing Cannot read properties of undefined', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test')
    setApiSessionToken('owner.jwt.token')
    expect(uploadProfileAvatar).toBe(uploadUserAvatar)
    expect(removeProfileAvatar).toBe(deleteUserAvatar)
    expect(resolveAvatarUrl).toBe(resolveUserAvatarUrl)

    const file = new File(['png-bytes'], 'safe.png', { type: 'image/png' })
    const user = { id: '1', storeId: '10', storeRole: 'owner', role: 'owner' }

    // 1. fetchImpl resolves undefined
    await expect(
      uploadProfileAvatar({ user, file, fetchImpl: async () => undefined }),
    ).rejects.toThrow(/Could not upload profile picture/i)

    // 2. fetchImpl rejects with plain Error (no .response)
    await expect(
      uploadProfileAvatar({ user, file, fetchImpl: async () => { throw new Error('Connection reset') } }),
    ).rejects.toThrow('Connection reset')

    // 3. fetchImpl returns { data, error } unwrapped style without .status
    await expect(
      uploadProfileAvatar({ user, file, fetchImpl: async () => ({ error: { message: 'Storage quota exceeded' } }) }),
    ).rejects.toThrow('Storage quota exceeded')

    // 4. Valid response returns avatarPath, avatarUrl, and user object cleanly
    const okResult = await uploadProfileAvatar({
      user,
      file,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          avatarPath: '10/avatars/1/avatar-ok.png',
          avatarUrl: 'https://cdn.example/avatar-ok.png',
          user: { user_id: 1, store_id: 10, profile_picture: '10/avatars/1/avatar-ok.png' },
        }),
      }),
    })
    expect(okResult.avatarPath).toBe('10/avatars/1/avatar-ok.png')
    expect(okResult.avatarUrl).toBe('https://cdn.example/avatar-ok.png')
    expect(okResult.user?.avatarUrl).toBe('https://cdn.example/avatar-ok.png')
  })
})
