// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearApiSessionToken, setApiSessionToken } from './mobilePinAuth'
import {
  createExpressSyncClient,
  emitLocalMutation,
  shouldUseExpressSyncClient,
  triggerBackendDualDbSync,
} from './expressSyncClient'

describe('expressSyncClient', () => {
  afterEach(() => {
    clearApiSessionToken()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('activates only for the default Supabase client when an Express API session exists', () => {
    const defaultClient = { from: vi.fn() }
    const customMockClient = { from: vi.fn() }
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com')
    setApiSessionToken('jwt.session.token')

    expect(shouldUseExpressSyncClient(defaultClient, defaultClient)).toBe(true)
    expect(shouldUseExpressSyncClient(customMockClient, defaultClient)).toBe(false)
    clearApiSessionToken()
    expect(shouldUseExpressSyncClient(defaultClient, defaultClient)).toBe(false)
  })

  it('routes complete_sale RPC and ledger/store mutations through normalized Render/API URLs', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com/api/')
    setApiSessionToken('jwt.session.token')

    const calls = []
    const fetchMock = vi.fn(async (url, init) => {
      calls.push({ url, method: init?.method, auth: init?.headers?.Authorization })
      if (url.endsWith('/sync/complete_sale')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              status: 'applied',
              sale_id: 99,
              receipt_number: 'R-99',
              total: '25.00',
              lines: [{ sale_id: 99 }],
            },
          }),
        }
      }
      if (url.endsWith('/gcash')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({ data: { gcash_id: 12, reference_number: 'REF123' } }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })

    const client = createExpressSyncClient({
      user: { id: '1', storeId: '10', storeRole: 'owner' },
      fetchImpl: fetchMock,
    })

    const saleRes = await client.rpc('complete_sale', { target_store: '10', device: '1', operation: '2', payload: {} })
    expect(saleRes.error).toBeNull()
    expect(Object.keys(saleRes.data).sort()).toEqual(['receipt_number', 'sale_id', 'status', 'total'])

    const gcashRes = await client.from('gcash').insert({ option: 'cash_in', reference_number: 'REF123' }).select('*').single()
    expect(gcashRes.data.gcash_id).toBe(12)

    await triggerBackendDualDbSync('10', { fetchImpl: fetchMock })

    expect(calls.map((c) => c.url)).toEqual([
      'https://grosari-backend.onrender.com/api/stores/10/sync/complete_sale',
      'https://grosari-backend.onrender.com/api/stores/10/gcash',
      'https://grosari-backend.onrender.com/api/sync/now',
    ])
    expect(calls[0].auth).toBe('Bearer jwt.session.token')
  })

  it('dispatches grosari:local-mutation events safely in the browser', () => {
    const listener = vi.fn()
    window.addEventListener('grosari:local-mutation', listener)
    emitLocalMutation('sale')
    expect(listener).toHaveBeenCalledTimes(1)
    window.removeEventListener('grosari:local-mutation', listener)
  })
})
