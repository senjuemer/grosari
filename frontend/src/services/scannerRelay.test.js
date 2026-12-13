import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearProcessedScanCache,
  fetchPendingScans,
  fetchScannerCatalog,
  resolveScannerUrl,
  sendPhoneScan,
  subscribeToPhoneScans,
} from './scannerRelay'

describe('scannerRelay authenticated store-scoped client', () => {
  beforeEach(() => {
    clearProcessedScanCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearProcessedScanCache()
  })

  it('builds store-scoped URLs using VITE_API_URL origin', () => {
    expect(resolveScannerUrl('store-1', '/scan', 'https://api.example.test')).toBe(
      'https://api.example.test/api/stores/store-1/scanner/scan',
    )
    expect(resolveScannerUrl('store-1', '/catalog', '')).toBe('/api/stores/store-1/scanner/catalog')
  })

  it('sends Bearer authorization on catalog, pending, and scan POST without client timestamps', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, products: [], scans: [], event: { scanId: 's1' } }),
    })
    const getAccessToken = vi.fn().mockResolvedValue('jwt-token-123')

    await fetchScannerCatalog({
      storeId: 'store-1',
      getAccessToken,
      apiOrigin: 'https://api.example.test',
      fetchImpl,
    })
    await fetchPendingScans({
      storeId: 'store-1',
      since: '2026-12-13T00:00:00Z',
      getAccessToken,
      apiOrigin: 'https://api.example.test',
      fetchImpl,
    })
    await sendPhoneScan({
      storeId: 'store-1',
      scanId: 'scan-1',
      barcode: ' 480001 ',
      getAccessToken,
      apiOrigin: 'https://api.example.test',
      fetchImpl,
    })

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init.headers.Authorization).toBe('Bearer jwt-token-123')
      expect(init.credentials).toBe('omit')
    }
    const postBody = JSON.parse(fetchImpl.mock.calls[2][1].body)
    expect(postBody).toEqual({ scanId: 'scan-1', barcode: '480001', code: '480001' })
    expect(postBody).not.toHaveProperty('timestamp')
  })

  it('deduplicates scanId per store in subscribeToPhoneScans', async () => {
    const received = []
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/stream')) {
        return { ok: false, body: null }
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          serverTime: '2026-12-13T01:00:00Z',
          scans: [
            { scanId: 'dup-1', barcode: '4801', createdAt: '2026-12-13T00:59:59Z' },
            { scanId: 'dup-1', barcode: '4801', createdAt: '2026-12-13T00:59:59Z' },
          ],
        }),
      }
    })

    const origWindow = globalThis.window
    globalThis.window = globalThis
    const unsubscribe = subscribeToPhoneScans(
      {
        storeId: 'store-a',
        getAccessToken: async () => 'tok-a',
        apiOrigin: 'https://api.example.test',
        fetchImpl,
        pollIntervalMs: 15,
      },
      (event) => received.push(event.scanId),
    )

    await new Promise((r) => setTimeout(r, 60))
    unsubscribe()
    globalThis.window = origWindow
    expect(received).toEqual(['dup-1'])
  })
})
