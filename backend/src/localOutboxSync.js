const fail = code => Object.assign(new Error(code), { code })
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)

/**
 * Transactional sync adapter for local MySQL outbox records.
 * Manages the state machine (pending -> syncing -> acknowledged / conflict)
 * without activating background workers or making live network calls.
 */
export function createLocalOutboxSync({ pool }) {
  if (!pool?.getConnection) throw new TypeError('MySQL connection pool required.')

  return Object.freeze({
    async listPendingOperations({ storeId, limit = 50 }) {
      if (!uuid(storeId) || !Number.isInteger(limit) || limit < 1 || limit > 100) throw fail('INVALID_PAYLOAD')
      let connection
      try {
        connection = await pool.getConnection()
        const [rows] = await connection.execute(
          `SELECT store_id, operation_id, payload, status, created_at
           FROM local_outbox
           WHERE store_id = ? AND status = 'pending'
           ORDER BY created_at ASC
           LIMIT ?`,
          [storeId, limit]
        )
        return rows.map(row => ({
          storeId: row.store_id,
          operationId: row.operation_id,
          payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
          status: row.status,
          createdAt: row.created_at,
        }))
      } finally {
        if (connection) connection.release()
      }
    },

    formatCloudSyncRequest(outboxRecord) {
      if (!outboxRecord || !uuid(outboxRecord.storeId) || !uuid(outboxRecord.operationId) || !outboxRecord.payload) {
        throw fail('INVALID_PAYLOAD')
      }
      const { storeId, operationId, payload } = outboxRecord
      return Object.freeze({
        target_store: storeId,
        device: payload.deviceId,
        operation: operationId,
        payload: {
          version: payload.version || 1,
          storeId,
          userId: payload.userId,
          deviceId: payload.deviceId,
          operationId,
          items: payload.items,
          tenderedCentavos: payload.tenderedCentavos,
        },
      })
    },

    async markSyncing({ storeId, operationId }) {
      if (!uuid(storeId) || !uuid(operationId)) throw fail('INVALID_PAYLOAD')
      let connection
      try {
        connection = await pool.getConnection()
        const [res] = await connection.execute(
          `UPDATE local_outbox
           SET status = 'syncing'
           WHERE store_id = ? AND operation_id = ? AND status = 'pending'`,
          [storeId, operationId]
        )
        return res.affectedRows === 1
      } finally {
        if (connection) connection.release()
      }
    },

    async applyAcknowledgement({ storeId, operationId, acknowledgement }) {
      if (!uuid(storeId) || !uuid(operationId) || !acknowledgement) throw fail('INVALID_PAYLOAD')
      const ackJson = typeof acknowledgement === 'string' ? acknowledgement : JSON.stringify(acknowledgement)
      let connection
      try {
        connection = await pool.getConnection()
        const [res] = await connection.execute(
          `UPDATE local_outbox
           SET status = 'acknowledged', acknowledgement = ?
           WHERE store_id = ? AND operation_id = ? AND status IN ('pending', 'syncing')`,
          [ackJson, storeId, operationId]
        )
        return res.affectedRows === 1
      } finally {
        if (connection) connection.release()
      }
    },

    async applyConflict({ storeId, operationId, errorDetails }) {
      if (!uuid(storeId) || !uuid(operationId)) throw fail('INVALID_PAYLOAD')
      const errJson = typeof errorDetails === 'string' ? errorDetails : JSON.stringify(errorDetails || { code: 'SYNC_CONFLICT' })
      let connection
      try {
        connection = await pool.getConnection()
        const [res] = await connection.execute(
          `UPDATE local_outbox
           SET status = 'conflict', acknowledgement = ?
           WHERE store_id = ? AND operation_id = ? AND status IN ('pending', 'syncing')`,
          [errJson, storeId, operationId]
        )
        return res.affectedRows === 1
      } finally {
        if (connection) connection.release()
      }
    },
  })
}
