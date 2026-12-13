// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../database/localDb'
import {
  flushPendingLedgerRecords,
  loadMergedLedgerRecords,
  saveStoreCustomer,
  saveStoreEload,
  saveStoreExpense,
  syncGcashRecordToCloud,
} from './cloudLedgers'

const ownerUser = { id: 1, storeId: 10, storeRole: 'owner', role: 'admin' }
const cashierUser = { id: 2, storeId: 10, storeRole: 'cashier', role: 'cashier' }
const secondCashierUser = { id: 3, storeId: 10, storeRole: 'cashier', role: 'cashier' }

function createMockSupabase() {
  const tables = {
    gcash: [],
    eload: [],
    utang: [],
    sync: [],
  }
  let seq = 0
  return {
    tables,
    from: vi.fn((table) => {
      let op = 'select'
      let payload = null
      const filters = []
      const chain = {
        select: () => chain,
        insert: (row) => { op = 'insert'; payload = row; return chain },
        eq: (col, val) => { filters.push([col, val]); return chain },
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'gcash') {
            const ref = filters.find(([c]) => c === 'reference_number')?.[1]
            const match = tables.gcash.find((r) => r.reference_number === ref) || null
            return { data: match, error: null }
          }
          return { data: null, error: null }
        },
        single: async () => {
          if (op === 'insert') {
            seq += 1
            if (table === 'gcash') {
              if (tables.gcash.some((r) => r.reference_number && r.reference_number === payload.reference_number)) {
                return { data: null, error: { code: '23505', message: 'duplicate key' } }
              }
              const row = { gcash_id: seq, ...payload }
              tables.gcash.push(row)
              return { data: row, error: null }
            }
            if (table === 'eload') {
              const row = { eload_id: seq, ...payload }
              tables.eload.push(row)
              return { data: row, error: null }
            }
          }
          return { data: null, error: null }
        },
        then: (resolve, reject) => {
          if (op === 'insert' && table === 'sync') {
            seq += 1
            tables.sync.push({ sync_id: seq, ...payload })
            return Promise.resolve({ data: null, error: null }).then(resolve, reject)
          }
          if (table === 'utang') {
            return Promise.resolve({
              data: tables.utang.filter((u) => {
                const sf = filters.find(([c]) => c === 'sales.pos.store_id')?.[1]
                return !sf || u.sales?.pos?.store_id === sf
              }),
              error: null,
            }).then(resolve, reject)
          }
          return Promise.resolve({ data: tables[table] || [], error: null }).then(resolve, reject)
        },
        catch: () => Promise.resolve({ data: null, error: null }),
      }
      return chain
    }),
  }
}

beforeEach(async () => {
  await db.open()
})

afterEach(async () => {
  await db.delete()
})

describe('cloudLedgers 10-table persistence, phone conversion & offline flush', () => {
  it('persists GCash and E-Load with 12-digit BIGINT mobile_number, derives customers from utang, and blocks Cashier expenses', async () => {
    const client = createMockSupabase()
    client.tables.utang.push({
      utang_id: 70,
      customer_name: 'Maria Santos',
      contact_number: 639171234567,
      address: 'Barangay 1',
      credit_limit: 500,
      created_at: '2026-11-24T00:00:00Z',
      sales: { pos: { store_id: 10 } },
    })

    const customer = await saveStoreCustomer({ user: cashierUser, name: 'Local Customer', contact: '09171234567', client, allowHosted: true })
    expect(customer.name).toBe('Local Customer')

    const eload = await saveStoreEload({
      user: cashierUser,
      network: 'Smart',
      mobileNumber: '+639991112222',
      amountCentavos: 5000,
      costCentavos: 4800,
      client,
      allowHosted: true,
    })
    expect(eload.syncStatus).toBe('SYNCED')
    expect(client.tables.eload[0].mobile_number).toBe(639991112222)

    await expect(saveStoreExpense({ user: cashierUser, description: 'Ice', amountCentavos: 10000, client, allowHosted: true }))
      .rejects.toThrow(/Only a Store Owner/i)

    const expense = await saveStoreExpense({ user: ownerUser, category: 'Utilities', description: 'Electricity', amountCentavos: 250000, client, allowHosted: true })
    expect(expense.syncStatus).toBe('LOCAL_ONLY')

    const mergedCustomers = await loadMergedLedgerRecords({ user: ownerUser, type: 'customer', client, allowHosted: true })
    expect(mergedCustomers.some((c) => c.name === 'Maria Santos' && c.contact === '+639171234567' && c.source === 'cloud')).toBe(true)
  })

  it('queues offline GCash and E-Load writes cleanly and flushes them to 10 tables when online', async () => {
    const client = createMockSupabase()
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })

    const offlineEload = await saveStoreEload({ user: ownerUser, network: 'Globe', mobileNumber: '09170001111', amountCentavos: 3000, client, allowHosted: true })
    const offlineGcashRes = await syncGcashRecordToCloud({
      record: { kind: 'cash-in', name: 'Juan', phone: '09171234567', amountCentavos: 100000, serviceFeeCentavos: 2000, reference: 'REF-1', transactionAt: '2026-11-24T00:00:00Z' },
      user: ownerUser,
      client,
      allowHosted: true,
    })

    expect(offlineEload.syncStatus).toBe('PENDING_SYNC')
    expect(offlineGcashRes.status).toBe('pending')

    await db.appRecords.add({
      operationId: 'op-gcash-offline-1',
      storeId: String(ownerUser.storeId),
      userId: String(ownerUser.id),
      actorId: String(ownerUser.id),
      scopeKey: `${ownerUser.storeId}:${ownerUser.id}`,
      type: 'gcash',
      kind: 'cash-in',
      name: 'Juan',
      phone: '+639171234567',
      amountCentavos: 100000,
      serviceFeeCentavos: 2000,
      reference: 'REF-1',
      transactionAt: '2026-11-24T00:00:00Z',
      createdAt: '2026-11-24T00:00:00Z',
      status: 'recorded',
      syncStatus: 'PENDING_SYNC',
    })

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    const flushed = await flushPendingLedgerRecords({ user: ownerUser, client, allowHosted: true })
    expect(flushed.synced).toBe(2)
    expect(client.tables.eload).toHaveLength(1)
    expect(client.tables.eload[0].mobile_number).toBe(639170001111)
    expect(client.tables.gcash).toHaveLength(1)
    expect(client.tables.gcash[0].mobile_number).toBe(639171234567)

    const loadedGcash = await loadMergedLedgerRecords({ user: cashierUser, type: 'gcash', client, allowHosted: true })
    expect(loadedGcash).toHaveLength(1)
    expect(loadedGcash[0]).toMatchObject({ reference: 'REF-1', phone: '+639171234567', source: 'cloud' })

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('prevents cross-account offline appRecords replay on a shared device', async () => {
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })

    const offlineEload = await saveStoreEload({ user: cashierUser, network: 'Smart', mobileNumber: '09981112222', amountCentavos: 5000, client: createMockSupabase(), allowHosted: true })
    const client = createMockSupabase()

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    const ownerFlush = await flushPendingLedgerRecords({ user: ownerUser, client, allowHosted: true })
    expect(ownerFlush.synced).toBe(0)

    const secondCashierFlush = await flushPendingLedgerRecords({ user: secondCashierUser, client, allowHosted: true })
    expect(secondCashierFlush.synced).toBe(0)

    const crossAccountGcash = await syncGcashRecordToCloud({
      record: { id: offlineEload.id, storeId: String(cashierUser.storeId), userId: String(cashierUser.id), scopeKey: `${cashierUser.storeId}:${cashierUser.id}`, kind: 'cash-in', name: 'X', amountCentavos: 10000, reference: 'REF-CROSS', createdAt: '2026-11-27T00:00:00Z' },
      user: secondCashierUser,
      client,
      allowHosted: true,
    })
    expect(crossAccountGcash.status).toBe('pending')
    expect(client.tables.gcash).toHaveLength(0)

    const cashierFlush = await flushPendingLedgerRecords({ user: cashierUser, client, allowHosted: true })
    expect(cashierFlush.synced).toBe(1)
    expect(client.tables.eload).toHaveLength(1)

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('loads merged 10-table GCash and E-Load records with E.164 phone formatting across devices', async () => {
    const client = createMockSupabase()

    await syncGcashRecordToCloud({
      record: { operationId: 'op-gcash-c1', kind: 'cash-in', name: 'Cashier1 Client', phone: '09171234567', amountCentavos: 50000, serviceFeeCentavos: 1000, reference: 'C1-REF', transactionAt: '2026-11-27T01:00:00Z' },
      user: cashierUser,
      client,
      allowHosted: true,
    })
    await saveStoreEload({ user: cashierUser, network: 'Globe', mobileNumber: '09170001111', amountCentavos: 10000, costCentavos: 9500, reference: 'EL-C1', client, allowHosted: true })

    await db.appRecords.clear()
    const cashierGcash = await loadMergedLedgerRecords({ user: cashierUser, type: 'gcash', client, allowHosted: true })
    const cashierEload = await loadMergedLedgerRecords({ user: cashierUser, type: 'eload', client, allowHosted: true })
    expect(cashierGcash).toHaveLength(1)
    expect(cashierGcash[0]).toMatchObject({ reference: 'C1-REF', amountCentavos: 50000, phone: '+639171234567', source: 'cloud' })
    expect(cashierEload).toHaveLength(1)
    expect(cashierEload[0]).toMatchObject({ reference: 'EL-C1', amountCentavos: 10000, name: '+639170001111', source: 'cloud' })
  })
})
