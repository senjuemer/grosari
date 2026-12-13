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

const ownerUser = { id: 'owner-1', storeId: 'store-1', storeRole: 'owner', role: 'admin' }
const cashierUser = { id: 'cashier-1', storeId: 'store-1', storeRole: 'cashier', role: 'cashier' }
const secondCashierUser = { id: 'cashier-2', storeId: 'store-1', storeRole: 'cashier', role: 'cashier' }

function createMockSupabase(actorRef = { current: ownerUser.id }) {
  const tables = {
    customers: [],
    gcash_transactions: [],
    eload_transactions: [],
    expenses: [],
  }
  let seq = 0
  return {
    tables,
    rpc: vi.fn(async (fn, args) => {
      if (fn === 'upsert_store_customer') {
        const opId = args.payload.operation_id || null
        if (opId) {
          const existing = tables.customers.find((c) => c.store_id === args.target_store && c.operation_id === opId)
          if (existing) return { data: existing, error: null }
        }
        seq += 1
        const row = {
          id: `cust-uuid-${seq}`,
          store_id: args.target_store,
          operation_id: opId,
          name: args.payload.name,
          contact: args.payload.contact || '',
          address: args.payload.address || '',
          created_at: '2026-11-24T00:00:00Z',
        }
        tables.customers.push(row)
        return { data: row, error: null }
      }
      if (fn === 'record_gcash_transaction') {
        const existing = tables.gcash_transactions.find((r) => r.store_id === args.target_store && r.operation_id === args.operation)
        if (existing) return { data: { id: existing.id, status: 'applied' }, error: null }
        seq += 1
        const row = {
          id: `gcash-uuid-${seq}`,
          store_id: args.target_store,
          operation_id: args.operation,
          kind: args.payload.kind === 'cash-in' ? 'cash_in' : 'cash_out',
          customer_name: args.payload.customer_name,
          phone: args.payload.phone || '',
          principal: args.payload.principal,
          service_fee: args.payload.service_fee || 0,
          reference: args.payload.reference,
          occurred_at: args.payload.occurred_at,
          recorded_by: actorRef.current,
          created_at: '2026-11-24T00:00:00Z',
        }
        tables.gcash_transactions.push(row)
        return { data: { id: row.id, status: 'applied' }, error: null }
      }
      if (fn === 'record_eload_transaction') {
        const existing = tables.eload_transactions.find((r) => r.store_id === args.target_store && r.operation_id === args.operation)
        if (existing) return { data: { id: existing.id, status: 'applied' }, error: null }
        seq += 1
        const row = {
          id: `eload-uuid-${seq}`,
          store_id: args.target_store,
          operation_id: args.operation,
          network: args.payload.network,
          mobile_number: args.payload.mobile_number,
          amount: args.payload.amount,
          cost: args.payload.cost ?? args.payload.amount,
          reference: args.payload.reference || '',
          recorded_by: actorRef.current,
          created_at: '2026-11-24T00:00:00Z',
        }
        tables.eload_transactions.push(row)
        return { data: { id: row.id, status: 'applied' }, error: null }
      }
      if (fn === 'record_store_expense') {
        seq += 1
        const row = {
          id: `exp-uuid-${seq}`,
          store_id: args.target_store,
          operation_id: args.operation,
          category: args.payload.category,
          description: args.payload.description,
          amount: args.payload.amount,
          recorded_by: actorRef.current,
          created_at: '2026-11-24T00:00:00Z',
        }
        tables.expenses.push(row)
        return { data: { id: row.id, status: 'applied' }, error: null }
      }
      return { data: null, error: { message: 'Unknown RPC' } }
    }),
    from: vi.fn((table) => {
      const chain = {
        select: () => chain,
        eq: async (_col, storeId) => {
          if (!(table in tables)) {
            return { data: null, error: { message: 'legacy fallback mock' } }
          }
          const rows = tables[table].filter((r) => r.store_id === storeId)
          if (table === 'gcash_transactions' || table === 'eload_transactions') {
            return {
              data: rows.filter((r) => actorRef.current === ownerUser.id || r.recorded_by === actorRef.current),
              error: null,
            }
          }
          return { data: rows, error: null }
        },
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

describe('cloudLedgers multi-device persistence, offline flush & Owner/Cashier merging', () => {
  it('persists Customers, GCash, E-Load, and Expenses to Supabase RPCs and blocks Cashier expenses', async () => {
    const client = createMockSupabase()

    const customer = await saveStoreCustomer({ user: cashierUser, name: 'Maria Santos', contact: '09171234567', client, allowHosted: true })
    expect(customer.syncStatus).toBe('SYNCED')
    expect(customer.serverId).toBe('cust-uuid-1')

    const eload = await saveStoreEload({ user: cashierUser, network: 'Smart', mobileNumber: '09991112222', amountCentavos: 5000, costCentavos: 4800, client, allowHosted: true })
    expect(eload.syncStatus).toBe('SYNCED')

    await expect(saveStoreExpense({ user: cashierUser, description: 'Ice', amountCentavos: 10000, client, allowHosted: true }))
      .rejects.toThrow(/Only a Store Owner/i)

    const expense = await saveStoreExpense({ user: ownerUser, category: 'Utilities', description: 'Electricity', amountCentavos: 250000, client, allowHosted: true })
    expect(expense.syncStatus).toBe('SYNCED')

    const mergedCustomers = await loadMergedLedgerRecords({ user: ownerUser, type: 'customer', client, allowHosted: true })
    expect(mergedCustomers).toHaveLength(1)
    expect(mergedCustomers[0]).toMatchObject({ name: 'Maria Santos', source: 'cloud' })
  })

  it('queues offline Customer, GCash, E-Load, and Expense writes cleanly and flushes them when online', async () => {
    const client = createMockSupabase()
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })

    const offlineCust = await saveStoreCustomer({ user: ownerUser, name: 'Offline Customer', client, allowHosted: true })
    const offlineEload = await saveStoreEload({ user: ownerUser, network: 'Globe', mobileNumber: '09170001111', amountCentavos: 3000, client, allowHosted: true })
    const offlineExp = await saveStoreExpense({ user: ownerUser, category: 'Supplies', description: 'Bags', amountCentavos: 5000, client, allowHosted: true })
    const offlineGcashRes = await syncGcashRecordToCloud({
      record: { kind: 'cash-in', name: 'Juan', phone: '0917', amountCentavos: 100000, serviceFeeCentavos: 2000, reference: 'REF-1', transactionAt: '2026-11-24T00:00:00Z' },
      user: ownerUser,
      client,
      allowHosted: true,
    })

    expect(offlineCust.syncStatus).toBe('PENDING_SYNC')
    expect(offlineEload.syncStatus).toBe('PENDING_SYNC')
    expect(offlineExp.syncStatus).toBe('PENDING_SYNC')
    expect(offlineGcashRes.status).toBe('pending')

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    const flushed = await flushPendingLedgerRecords({ user: ownerUser, client, allowHosted: true })
    expect(flushed.synced).toBe(3)
    expect(client.tables.customers).toHaveLength(1)
    expect(client.tables.customers[0].operation_id).toBe(offlineCust.operationId)
    expect(client.tables.eload_transactions).toHaveLength(1)
    expect(client.tables.expenses).toHaveLength(1)

    // Cashiers can read back store GCash transactions
    await syncGcashRecordToCloud({
      record: { kind: 'cash-in', name: 'Juan', phone: '0917', amountCentavos: 100000, serviceFeeCentavos: 2000, reference: 'REF-1', transactionAt: '2026-11-24T00:00:00Z' },
      user: cashierUser,
      client,
      allowHosted: true,
    })
    const cashierGcash = await loadMergedLedgerRecords({ user: cashierUser, type: 'gcash', client, allowHosted: true })
    expect(cashierGcash).toHaveLength(1)
    expect(cashierGcash[0].reference).toBe('REF-1')

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('prevents cross-account offline appRecords replay on a shared device and keeps customer retries idempotent', async () => {
    const actorRef = { current: cashierUser.id }
    const client = createMockSupabase(actorRef)
    const origOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })

    const offlineCust = await saveStoreCustomer({ user: cashierUser, name: 'Shared Device Customer', client, allowHosted: true })
    const offlineEload = await saveStoreEload({ user: cashierUser, network: 'Smart', mobileNumber: '09981112222', amountCentavos: 5000, client, allowHosted: true })
    await db.appRecords.add({
      operationId: 'op-cashier-gcash-1',
      storeId: cashierUser.storeId,
      userId: cashierUser.id,
      actorId: cashierUser.id,
      scopeKey: `${cashierUser.storeId}:${cashierUser.id}`,
      type: 'gcash',
      kind: 'cash-in',
      name: 'Customer X',
      phone: '0917',
      amountCentavos: 20000,
      serviceFeeCentavos: 500,
      reference: 'GCASH-SHARED-1',
      transactionAt: '2026-11-27T00:00:00Z',
      createdAt: '2026-11-27T00:00:00Z',
      status: 'recorded',
      syncStatus: 'PENDING_SYNC',
    })

    // User B (Owner or another Cashier on same device/store) signs in when online
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    actorRef.current = ownerUser.id
    const ownerFlush = await flushPendingLedgerRecords({ user: ownerUser, client, allowHosted: true })
    expect(ownerFlush.synced).toBe(0)
    expect(client.rpc).not.toHaveBeenCalled()

    actorRef.current = secondCashierUser.id
    const secondCashierFlush = await flushPendingLedgerRecords({ user: secondCashierUser, client, allowHosted: true })
    expect(secondCashierFlush.synced).toBe(0)
    expect(client.rpc).not.toHaveBeenCalled()

    // Direct cross-account GCash call is also rejected without touching local DB
    const crossAccountGcash = await syncGcashRecordToCloud({
      record: { id: offlineEload.id, storeId: cashierUser.storeId, userId: cashierUser.id, scopeKey: `${cashierUser.storeId}:${cashierUser.id}`, kind: 'cash-in', name: 'X', amountCentavos: 10000, reference: 'REF-CROSS', createdAt: '2026-11-27T00:00:00Z' },
      user: secondCashierUser,
      client,
      allowHosted: true,
    })
    expect(crossAccountGcash.status).toBe('pending')
    expect(client.rpc).not.toHaveBeenCalled()

    // Cashier A returns and flushes cleanly once; retrying same operation_id does not duplicate customer
    actorRef.current = cashierUser.id
    const cashierFlush = await flushPendingLedgerRecords({ user: cashierUser, client, allowHosted: true })
    expect(cashierFlush.synced).toBe(3)
    expect(client.tables.customers).toHaveLength(1)
    expect(client.tables.customers[0].operation_id).toBe(offlineCust.operationId)

    const retryCustomerRpc = await client.rpc('upsert_store_customer', {
      target_store: cashierUser.storeId,
      payload: { operation_id: offlineCust.operationId, name: 'Shared Device Customer' },
    })
    expect(retryCustomerRpc.data.id).toBe(client.tables.customers[0].id)
    expect(client.tables.customers).toHaveLength(1)

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine })
  })

  it('loads Cashier own cloud-synced GCash and E-Load records across devices while Owners see all store records', async () => {
    const actorRef = { current: cashierUser.id }
    const client = createMockSupabase(actorRef)

    await syncGcashRecordToCloud({
      record: { operationId: 'op-gcash-c1', kind: 'cash-in', name: 'Cashier1 Client', phone: '0917', amountCentavos: 50000, serviceFeeCentavos: 1000, reference: 'C1-REF', transactionAt: '2026-11-27T01:00:00Z' },
      user: cashierUser,
      client,
      allowHosted: true,
    })
    await saveStoreEload({ user: cashierUser, network: 'Globe', mobileNumber: '09170001111', amountCentavos: 10000, costCentavos: 9500, reference: 'EL-C1', client, allowHosted: true })

    actorRef.current = secondCashierUser.id
    await syncGcashRecordToCloud({
      record: { operationId: 'op-gcash-c2', kind: 'cash-out', name: 'Cashier2 Client', phone: '0918', amountCentavos: 30000, serviceFeeCentavos: 500, reference: 'C2-REF', transactionAt: '2026-11-27T02:00:00Z' },
      user: secondCashierUser,
      client,
      allowHosted: true,
    })

    // Simulate Cashier 1 on a second device (fresh empty IndexedDB)
    await db.appRecords.clear()
    actorRef.current = cashierUser.id
    const cashierGcash = await loadMergedLedgerRecords({ user: cashierUser, type: 'gcash', client, allowHosted: true })
    const cashierEload = await loadMergedLedgerRecords({ user: cashierUser, type: 'eload', client, allowHosted: true })
    expect(cashierGcash).toHaveLength(1)
    expect(cashierGcash[0]).toMatchObject({ reference: 'C1-REF', amountCentavos: 50000, source: 'cloud', actorId: cashierUser.id })
    expect(cashierEload).toHaveLength(1)
    expect(cashierEload[0]).toMatchObject({ reference: 'EL-C1', amountCentavos: 10000, source: 'cloud', actorId: cashierUser.id })

    // Owner sees all store rows across every cashier
    actorRef.current = ownerUser.id
    const ownerGcash = await loadMergedLedgerRecords({ user: ownerUser, type: 'gcash', client, allowHosted: true })
    expect(ownerGcash).toHaveLength(2)
  })
})
