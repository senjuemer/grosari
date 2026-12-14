// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, getStoreAppRecords, getStoreCatalog, getStoreSales } from '../database/localDb'
import { loadMergedLedgerRecords, loadMergedUtangRecords } from './cloudLedgers'
import { clearApiSessionToken, setApiSessionToken } from './mobilePinAuth'
import { bootstrapStoreFromCloud } from './storeBootstrap'

const ownerUser = {
  id: '1',
  storeId: '10',
  storeRole: 'owner',
  role: 'admin',
  username: 'owner1',
  displayName: 'Maria Santos',
}

describe('storeBootstrap cross-device synchronization', () => {
  beforeEach(async () => {
    await Promise.all([
      db.products.clear(),
      db.storeProducts.clear(),
      db.transactions.clear(),
      db.storeTransactions.clear(),
      db.appRecords.clear(),
      db.storeProfiles.clear(),
      db.pendingInventoryOps.clear(),
      db.pendingSync.clear(),
    ])
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_API_BASE_URL', 'https://grosari-backend.onrender.com')
    setApiSessionToken('mobile.jwt.token')
  })

  afterEach(() => {
    clearApiSessionToken()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('hydrates Device B cleanly from GET /api/stores/:storeId/bootstrap across products, inventory, sales, utang, gcash, and eload without duplicating records', async () => {
    // Seed stale data on Device B plus 1 unsynced offline sale on product 501 (qty 2)
    await db.storeProducts.put({
      id: '999',
      storeId: '10',
      name: 'Deleted Old Item',
      stockBase: 4,
      units: [{ id: '999', label: 'Piece', factor: 1, priceCentavos: 1000 }],
      version: 0,
    })
    await db.pendingSync.put({
      id: 'evt-local-1',
      eventId: 'evt-local-1',
      operationId: 'op-local-1',
      saleId: 'local-sale-1',
      storeId: '10',
      userId: '1',
      scopeKey: '1:10',
      status: 'READY_FOR_SYNC',
      inventoryDeductions: [{ productId: '501', name: 'Milo Sachet', baseQuantityMilli: 2000 }],
    })

    const fetchMock = vi.fn(async (url, init) => {
      if (url.endsWith('/api/stores/10/bootstrap')) {
        expect(init?.headers?.Authorization).toBe('Bearer mobile.jwt.token')
        return {
          ok: true,
          status: 200,
          json: async () => ({
            storeId: '10',
            syncedAt: '2026-12-14T08:00:00.000Z',
            store: {
              store_id: 10,
              store_name: 'Maria Sari-Sari',
              owner_name: 'Maria Santos',
              address: 'Manila',
              contact_number: '+639171234567',
              receipt_message: 'Salamat!',
            },
            users: [
              { user_id: 1, store_id: 10, username: 'owner1', first_name: 'Maria', last_name: 'Santos', role: 'owner', status: 'active' },
            ],
            products: [
              {
                product_id: 501,
                store_id: 10,
                name: 'Milo Sachet',
                category: 'Beverages',
                unit_code: 'pc',
                unit_label: 'Sachet',
                conversion_factor: 1,
                purchase_cost: 6,
                selling_price: 8,
                quantity: 20,
                reorder_level: 5,
                image_path: '10/501/product.jpg',
                imageUrl: 'https://cdn.example/product-images/10/501/product.jpg?sig=mobile',
                image_url: 'https://cdn.example/product-images/10/501/product.jpg?sig=mobile',
                updated_at: '2026-12-14T08:00:00.000Z',
              },
            ],
            inventory: [
              { inventory_id: 91, product_id: 501, store_id: 10, quantity: 20, reorder_level: 5 },
            ],
            sales: [
              {
                sale_id: 701,
                pos_id: 801,
                receipt_number: 'R-20261214-001',
                product_name_snapshot: 'Milo Sachet',
                unit_label_snapshot: 'Sachet',
                quantity: 2,
                conversion_factor: 1,
                unit_price: 8,
                line_total: 16,
                subtotal: 16,
                discount_amount: 0,
                total_amount: 16,
                amount_tendered: 20,
                change_amount: 4,
                payment_method: 'cash',
                status: 'completed',
                created_at: '2026-12-14T07:50:00.000Z',
                pos: { pos_id: 801, store_id: 10, user_id: 1, product_id: 501 },
              },
            ],
            utang: [
              {
                utang_id: 301,
                sale_id: 702,
                customer_name: 'Mang Juan',
                contact_number: '+639181112222',
                principal_amount: 50,
                paid_amount: 0,
                status: 'unpaid',
                created_at: '2026-12-14T07:55:00.000Z',
                sales: {
                  sale_id: 702,
                  receipt_number: 'R-UTANG-301',
                  total_amount: 50,
                  subtotal: 50,
                  discount_amount: 0,
                  product_name_snapshot: 'Milo Sachet',
                  unit_label_snapshot: 'Sachet',
                  quantity: 5,
                  conversion_factor: 1,
                  unit_price: 10,
                  line_total: 50,
                  pos: { store_id: 10, user_id: 1, product_id: 501 },
                },
              },
            ],
            gcash: [
              {
                gcash_id: 401,
                option: 'cash_in',
                customer_name: 'Pedro',
                mobile_number: '+639191112233',
                principal_amount: 500,
                service_fee: 10,
                reference_number: 'REF1234567890',
                occurred_at: '2026-12-14T07:45:00.000Z',
                created_at: '2026-12-14T07:45:00.000Z',
              },
            ],
            eload: [
              {
                eload_id: 601,
                network: 'Globe',
                mobile_number: '+639171110000',
                promo_name: 'Go50',
                load_amount: 50,
                cost: 48,
                service_fee: 3,
                reference_number: 'EL-1',
                created_at: '2026-12-14T07:40:00.000Z',
              },
            ],
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })

    const result = await bootstrapStoreFromCloud({ user: ownerUser, fetchImpl: fetchMock })
    expect(result.hydrated).toBe(true)
    expect(result.products).toBe(1)
    expect(result.transactions).toBe(1)

    // Stale deleted product 999 was removed and Desktop product 501 is present with pending local deduction (20 - 2 = 18) and resolved image URL
    const catalog = await getStoreCatalog(ownerUser)
    expect(catalog.map((p) => p.id)).toEqual(['501'])
    expect(catalog[0].stockBase).toBe(18)
    expect(catalog[0].image).toBe('https://cdn.example/product-images/10/501/product.jpg?sig=mobile')
    expect(catalog[0].imageUrl).toBe('https://cdn.example/product-images/10/501/product.jpg?sig=mobile')

    // Sales receipts hydrated into storeTransactions
    const sales = await getStoreSales(ownerUser)
    expect(sales).toHaveLength(1)
    expect(sales[0].receiptNumber).toBe('R-20261214-001')
    expect(sales[0].totalCentavos).toBe(1600)

    // GCash, eLoad, Utang hydrated into local appRecords
    const gcashLocal = await getStoreAppRecords(ownerUser, 'gcash')
    const eloadLocal = await getStoreAppRecords(ownerUser, 'eload')
    const utangLocal = await getStoreAppRecords(ownerUser, 'utang')
    expect(gcashLocal).toHaveLength(1)
    expect(eloadLocal).toHaveLength(1)
    expect(utangLocal).toHaveLength(1)

    // Re-running offline/online merge does NOT duplicate utang or gcash records
    const mergedUtang = await loadMergedUtangRecords({ user: ownerUser, client: { isLocalStub: true }, allowHosted: false })
    expect(mergedUtang.records).toHaveLength(1)
    expect(mergedUtang.records[0].name).toBe('Mang Juan')

    const mergedGcash = await loadMergedLedgerRecords({ user: ownerUser, type: 'gcash', client: { isLocalStub: true }, allowHosted: false })
    expect(mergedGcash).toHaveLength(1)
    expect(mergedGcash[0].reference).toBe('REF1234567890')
  })
})
