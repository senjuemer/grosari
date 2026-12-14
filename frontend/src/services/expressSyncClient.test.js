// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearApiSessionToken, setApiSessionToken } from './mobilePinAuth'
import { createMysqlSyncClient, listMysqlSyncClients } from './mysqlSyncClients'
import { adjustSupabaseStock, createSupabaseProduct } from './supabaseInventory'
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

  it('routes createSupabaseProduct, adjustSupabaseStock, and mysqlSyncClients through Express without direct anon RLS or Supabase RPC', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com')
    setApiSessionToken('owner.jwt.token')

    const requests = []
    const fetchMock = vi.fn(async (url, init) => {
      requests.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null })
      if (url.endsWith('/products')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { product_id: 404, store_id: 10, name: 'Sardines', quantity: 12, reorder_level: 3 },
          }),
        }
      }
      if (url.endsWith('/stock-adjustments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { inventory_id: 8, product_id: 404, quantity: 17 } }),
        }
      }
      if (url.endsWith('/sync/clients')) {
        return {
          ok: true,
          status: init?.method === 'POST' ? 201 : 200,
          json: async () => init?.method === 'POST'
            ? { id: 'client-1', token: 'grosari_sync_tok', config: { host: '127.0.0.1', port: 3306, database: 'grosari_local' } }
            : { clients: [{ id: 'client-1', label: 'MySQL Bridge' }] },
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })

    // Ensure createSupabaseProduct works through Express when default client is active
    const owner = { id: '1', storeId: '10', storeRole: 'owner' }
    const created = await createSupabaseProduct({
      user: owner,
      product: { name: 'Sardines', selling_price: 25, initial_quantity: 12, reorder_level: 3 },
      client: createExpressSyncClient({ user: owner, fetchImpl: fetchMock }),
    })
    expect(created.product_id).toBe(404)
    expect(created.quantity).toBe(12)

    const adjusted = await adjustSupabaseStock({
      user: owner,
      productId: 404,
      quantityDelta: 5,
      fetchImpl: fetchMock,
    })
    expect(adjusted.quantity).toBe(17)

    const clients = await listMysqlSyncClients({ storeId: '10', fetchImpl: fetchMock })
    expect(clients[0].id).toBe('client-1')

    const createdSync = await createMysqlSyncClient({ storeId: '10', label: 'Workbench Bridge', fetchImpl: fetchMock })
    expect(createdSync.token).toBe('grosari_sync_tok')

    expect(requests.map((r) => `${r.method || 'GET'} ${r.url}`)).toEqual([
      'POST https://grosari-backend.onrender.com/api/stores/10/products',
      'POST https://grosari-backend.onrender.com/api/stores/10/stock-adjustments',
      'GET https://grosari-backend.onrender.com/api/stores/10/sync/clients',
      'POST https://grosari-backend.onrender.com/api/stores/10/sync/clients',
    ])
  })

  it('persists Express API token across sessionStorage clears and never falls back to anon RLS when token is missing', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    setApiSessionToken('persisted.express.jwt')
    sessionStorage.clear()

    // Token still survives mobile PWA suspension via localStorage
    const { getApiSessionToken } = await import('./mobilePinAuth')
    expect(getApiSessionToken()).toBe('persisted.express.jwt')

    // Clearing token completely rejects cleanly before hitting anon Supabase RLS
    clearApiSessionToken()
    const owner = { id: '1', storeId: '10', storeRole: 'owner' }
    await expect(
      createSupabaseProduct({ user: owner, product: { name: 'Milk', selling_price: 20 } }),
    ).rejects.toThrow('Your session has expired. Please sign out and sign in again.')
  })

  it('wakes Render via GET /api/health on cold-start 503/timeout, attaches Bearer token, and reports clear 401 session errors', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com')
    setApiSessionToken('wakeup.express.jwt')

    const trace = []
    let saleAttempt = 0
    const fetchMock = vi.fn(async (url, init) => {
      trace.push({ url, method: init?.method, auth: init?.headers?.Authorization })
      if (url.endsWith('/sync/complete_sale')) {
        saleAttempt += 1
        if (saleAttempt === 1) {
          throw new Error('Request timed out')
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { status: 'applied', sale_id: 77, receipt_number: 'R-77', total: '45.00' },
          }),
        }
      }
      if (url.endsWith('/api/health')) {
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) }
      }
      if (url.endsWith('/gcash')) {
        return { ok: false, status: 401, json: async () => ({ message: 'Token expired' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const client = createExpressSyncClient({
      user: { id: '1', storeId: '10', storeRole: 'owner' },
      fetchImpl: fetchMock,
    })

    const saleRes = await client.rpc('complete_sale', { target_store: '10', device: '1', operation: '2', payload: {} })
    expect(saleRes.error).toBeNull()
    expect(saleRes.data).toMatchObject({ status: 'applied', sale_id: 77, receipt_number: 'R-77' })
    expect(trace.map((t) => `${t.method} ${t.url}`)).toEqual([
      'POST https://grosari-backend.onrender.com/api/stores/10/sync/complete_sale',
      'GET https://grosari-backend.onrender.com/api/health',
      'POST https://grosari-backend.onrender.com/api/stores/10/sync/complete_sale',
    ])
    expect(trace[0].auth).toBe('Bearer wakeup.express.jwt')
    expect(trace[2].auth).toBe('Bearer wakeup.express.jwt')

    const unauth = await client.from('gcash').insert({ option: 'cash_in', reference_number: 'ABC' }).select('*').single()
    expect(unauth.error).toMatchObject({
      code: 'AUTH_REQUIRED',
      status: 401,
      message: 'Your login session expired. Please sign out and sign in again to finish syncing.',
    })
  })
})
