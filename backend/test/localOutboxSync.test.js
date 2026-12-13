import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLocalOutboxSync } from '../src/localOutboxSync.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const storeId = id(1)
const operationId = id(2)
const deviceId = id(3)
const userId = id(4)

function fixture() {
  const calls = []
  const rows = [
    {
      store_id: storeId,
      operation_id: operationId,
      payload: JSON.stringify({
        version: 1,
        storeId,
        userId,
        deviceId,
        operationId,
        items: [{ productId: id(5), quantity: 1, priceCentavos: 1000 }],
        tenderedCentavos: 1000,
      }),
      status: 'pending',
      created_at: new Date().toISOString(),
    },
  ]

  const pool = {
    getConnection: async () => ({
      execute: async (sql, params) => {
        calls.push({ sql, params })
        if (sql.includes('SELECT store_id, operation_id')) return [rows]
        return [{ affectedRows: 1 }]
      },
      release: () => {},
    }),
  }
  const sync = createLocalOutboxSync({ pool })
  return { sync, calls, rows }
}

test('lists pending outbox operations for store', async () => {
  const { sync, calls } = fixture()
  const pending = await sync.listPendingOperations({ storeId, limit: 10 })
  assert.equal(pending.length, 1)
  assert.equal(pending[0].operationId, operationId)
  assert.equal(pending[0].payload.tenderedCentavos, 1000)
  assert.deepEqual(calls[0].params, [storeId, 10])
})

test('formats sync payload matching Supabase complete_sale contract', () => {
  const { sync, rows } = fixture()
  const record = {
    storeId: rows[0].store_id,
    operationId: rows[0].operation_id,
    payload: JSON.parse(rows[0].payload),
  }
  const formatted = sync.formatCloudSyncRequest(record)
  assert.deepEqual(formatted, {
    target_store: storeId,
    device: deviceId,
    operation: operationId,
    payload: {
      version: 1,
      storeId,
      userId,
      deviceId,
      operationId,
      items: [{ productId: id(5), quantity: 1, priceCentavos: 1000 }],
      tenderedCentavos: 1000,
    },
  })
})

test('transitions outbox status from pending to syncing', async () => {
  const { sync, calls } = fixture()
  const updated = await sync.markSyncing({ storeId, operationId })
  assert.equal(updated, true)
  const update = calls.find(c => c.sql.includes("SET status = 'syncing'"))
  assert.deepEqual(update.params, [storeId, operationId])
})

test('applies cloud acknowledgement and transitions to acknowledged', async () => {
  const { sync, calls } = fixture()
  const ack = { serverSaleId: 'cloud-sale-123', syncedAt: '2026-11-21T00:00:00Z' }
  const updated = await sync.applyAcknowledgement({ storeId, operationId, acknowledgement: ack })
  assert.equal(updated, true)
  const update = calls.find(c => c.sql.includes("SET status = 'acknowledged'"))
  assert.deepEqual(update.params, [JSON.stringify(ack), storeId, operationId])
})

test('applies sync conflict and transitions to conflict status', async () => {
  const { sync, calls } = fixture()
  const errorDetails = { code: 'STOCK_VERSION_CONFLICT', message: 'Version conflict on cloud' }
  const updated = await sync.applyConflict({ storeId, operationId, errorDetails })
  assert.equal(updated, true)
  const update = calls.find(c => c.sql.includes("SET status = 'conflict'"))
  assert.deepEqual(update.params, [JSON.stringify(errorDetails), storeId, operationId])
})
