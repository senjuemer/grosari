import { createHash } from 'node:crypto'

const fail = code => Object.assign(new Error(code), { code })
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const json = value => typeof value === 'string' ? JSON.parse(value) : value

// Candidate local cash/base-unit checkout only. NOT a replacement for complete_sale.
// verifyIdentity MUST verify a session, not trust a request-body user ID or role.
// No HTTP route or startup wiring exposes this until real MySQL/auth acceptance.
export function createMysqlSaleRepository({ pool, verifyIdentity }) {
  if (!pool?.getConnection || typeof verifyIdentity !== 'function') throw new TypeError('Pool and verified session identity required.')
  return Object.freeze({
    async completeCashSale({ session, storeId, deviceId, operationId, items, tenderedCentavos }) {
      let identity
      try { identity = await verifyIdentity(session) } catch { throw fail('AUTH_REQUIRED') }
      if (!uuid(identity?.userId)) throw fail('AUTH_REQUIRED')
      if (![storeId, deviceId, operationId].every(uuid) || !Array.isArray(items) || items.length < 1 || items.length > 100
        || !integer(tenderedCentavos, 0, 1000000000000)) throw fail('INVALID_PAYLOAD')
      const lines = items.map(item => {
        if (!uuid(item?.productId) || !integer(item.quantity, 1, 1000000)
          || !integer(item.expectedVersion, 0, Number.MAX_SAFE_INTEGER - 1)
          || !integer(item.priceCentavos, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
        return { productId: item.productId, quantity: item.quantity, expectedVersion: item.expectedVersion, priceCentavos: item.priceCentavos }
      }).sort((a, b) => a.productId.localeCompare(b.productId))
      if (new Set(lines.map(line => line.productId)).size !== lines.length) throw fail('INVALID_PAYLOAD')
      const total = lines.reduce((sum, line) => sum + line.priceCentavos * line.quantity, 0)
      if (!integer(total, 0, 1000000000000) || tenderedCentavos < total) throw fail('INVALID_TENDER')
      const payload = { version: 1, storeId, userId: identity.userId, deviceId, operationId, items: lines, tenderedCentavos }
      const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
      let connection, committed = false, destroyed = false, committing = false
      try {
        connection = await pool.getConnection()
        await connection.query('SET SESSION innodb_lock_wait_timeout = 3')
        await connection.beginTransaction()
        // Lock authorization records through commit. Recheck even on replay.
        const [access] = await connection.execute(`SELECT m.role FROM stores s
          JOIN store_memberships m ON m.store_id=s.id
          JOIN devices d ON d.store_id=m.store_id AND d.user_id=m.user_id
          WHERE s.id=? AND m.user_id=? AND d.id=? AND s.status='active'
          AND m.status='active' AND d.status='active' FOR SHARE`, [storeId, identity.userId, deviceId])
        if (!['owner', 'cashier'].includes(access[0]?.role)) throw fail('ACCESS_DENIED')
        // The unique tenant/operation key serializes duplicate attempts.
        await connection.execute(`INSERT INTO local_operations
          (store_id,operation_id,user_id,device_id,payload_hash) VALUES (?,?,?,?,?)
          ON DUPLICATE KEY UPDATE operation_id=local_operations.operation_id`, [storeId, operationId, identity.userId, deviceId, hash])
        const [[operation]] = await connection.execute('SELECT payload_hash,result FROM local_operations WHERE store_id=? AND operation_id=? FOR UPDATE', [storeId, operationId])
        if (operation.payload_hash !== hash) throw fail('IDEMPOTENCY_CONFLICT')
        if (operation.result) {
          const result = json(operation.result)
          await connection.rollback()
          return result
        }
        for (const line of lines) {
          const [[product]] = await connection.execute('SELECT stock_units,version,price_centavos,active FROM products WHERE store_id=? AND id=? FOR UPDATE', [storeId, line.productId])
          if (!product || !product.active) throw fail('PRODUCT_UNAVAILABLE')
          if (Number(product.version) !== line.expectedVersion) throw fail('STOCK_VERSION_CONFLICT')
          if (Number(product.price_centavos) !== line.priceCentavos) throw fail('PRICE_CONFLICT')
          if (Number(product.stock_units) < line.quantity) throw fail('STOCK_CONFLICT')
          const [update] = await connection.execute(`UPDATE products SET stock_units=stock_units-?,version=version+1
            WHERE store_id=? AND id=? AND version=? AND stock_units>=?`, [line.quantity, storeId, line.productId, line.expectedVersion, line.quantity])
          if (update.affectedRows !== 1) throw fail('STOCK_VERSION_CONFLICT')
        }
        await connection.execute('INSERT INTO sales (store_id,id,user_id,device_id,total_centavos,tendered_centavos) VALUES (?,?,?,?,?,?)', [storeId, operationId, identity.userId, deviceId, total, tenderedCentavos])
        for (const line of lines) await connection.execute('INSERT INTO sale_items (store_id,sale_id,product_id,quantity,price_centavos) VALUES (?,?,?,?,?)', [storeId, operationId, line.productId, line.quantity, line.priceCentavos])
        // A local commit never pretends to be a cloud acknowledgement.
        const result = { status: 'local_pending', operationId, localSaleId: operationId, totalCentavos: total, changeCentavos: tenderedCentavos - total }
        await connection.execute('INSERT INTO local_outbox (store_id,operation_id,payload) VALUES (?,?,?)', [storeId, operationId, JSON.stringify(payload)])
        await connection.execute('UPDATE local_operations SET result=? WHERE store_id=? AND operation_id=?', [JSON.stringify(result), storeId, operationId])
        committing = true
        await connection.commit()
        committed = true
        return result
      } catch (error) {
        if (connection && !committed) {
          try { await connection.rollback() } catch { connection.destroy(); destroyed = true }
        }
        if (committing) {
          if (!destroyed) { connection.destroy(); destroyed = true }
          throw fail('UNKNOWN_OUTCOME') // retry SAME key, never create another sale
        }
        const safe = new Set(['AUTH_REQUIRED', 'ACCESS_DENIED', 'IDEMPOTENCY_CONFLICT', 'PRODUCT_UNAVAILABLE', 'STOCK_VERSION_CONFLICT', 'PRICE_CONFLICT', 'STOCK_CONFLICT'])
        throw fail(safe.has(error.code) ? error.code : ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code) ? 'RETRY_SAME_OPERATION' : 'LOCAL_DATABASE_UNAVAILABLE')
      } finally { if (connection && !destroyed) connection.release() }
    },
  })
}
