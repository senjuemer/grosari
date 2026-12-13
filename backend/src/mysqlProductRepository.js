const fail = code => Object.assign(new Error(code), { code })
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

// Sanitize a free-text search term for use in a LIKE prefix pattern.
// Escapes MySQL LIKE special chars; returns null when no search is needed.
function searchPattern(q) {
  if (typeof q !== 'string') return null
  const trimmed = q.trim()
  if (!trimmed || trimmed.length > 128) return null
  return trimmed.replace(/[%_\\]/g, '\\$&') + '%'
}

// Read-only catalog surface: approved SQL grants do not allow product creation,
// repricing or metadata edits. No HTTP endpoint is activated by this factory.
export function createMysqlProductRepository({ pool, verifyIdentity }) {
  if (!pool?.getConnection || typeof verifyIdentity !== 'function') throw new TypeError('Pool and verified session identity required.')
  return Object.freeze({
    async listProducts({ session, storeId, deviceId, afterId = null, limit = 50, q = null }) {
      let identity
      try { identity = await verifyIdentity(session) } catch { throw fail('AUTH_REQUIRED') }
      if (!uuid(identity?.userId)) throw fail('AUTH_REQUIRED')
      if (!uuid(storeId) || !uuid(deviceId) || (afterId !== null && !uuid(afterId)) || !Number.isInteger(limit) || limit < 1 || limit > 100) throw fail('INVALID_PAYLOAD')
      const pattern = searchPattern(q)
      // A q value that is present but collapses to nothing (e.g. all spaces > 128 chars) is a payload error.
      if (q !== null && q !== undefined && pattern === null) throw fail('INVALID_PAYLOAD')
      let connection, destroyed = false
      try {
        connection = await pool.getConnection()
        await connection.query('SET SESSION innodb_lock_wait_timeout = 3')
        await connection.beginTransaction()
        const [access] = await connection.execute(`SELECT m.role FROM stores s
          JOIN store_memberships m ON m.store_id=s.id
          JOIN devices d ON d.store_id=m.store_id AND d.user_id=m.user_id
          WHERE s.id=? AND m.user_id=? AND d.id=? AND s.status='active'
          AND m.status='active' AND d.status='active' FOR SHARE`, [storeId, identity.userId, deviceId])
        if (!['owner', 'cashier'].includes(access[0]?.role)) throw fail('ACCESS_DENIED')
        const role = access[0].role
        // When a search pattern is provided, filter by name prefix OR exact barcode prefix.
        // Both branches use parameterised placeholders; no string interpolation of user input.
        const [rows] = pattern
          ? await connection.execute(
              `SELECT * FROM products
               WHERE store_id=? AND active=TRUE AND (? IS NULL OR id>?)
                 AND (name LIKE ? OR barcode LIKE ? OR sku LIKE ?)
               ORDER BY id LIMIT ?`,
              [storeId, afterId, afterId, pattern, pattern, pattern, limit]
            )
          : await connection.execute(
              `SELECT * FROM products
               WHERE store_id=? AND active=TRUE AND (? IS NULL OR id>?)
               ORDER BY id LIMIT ?`,
              [storeId, afterId, afterId, limit]
            )
        const products = rows.map(row => {
          const item = { id: row.id, name: row.name, priceCentavos: Number(row.price_centavos), stockUnits: Number(row.stock_units), version: Number(row.version) }
          // Restricted financial information: Cashiers CANNOT access purchase costs
          if (role === 'owner' && row.cost_centavos !== undefined && row.cost_centavos !== null) {
            item.costCentavos = Number(row.cost_centavos)
          }
          if (row.barcode) item.barcode = row.barcode
          if (row.sku) item.sku = row.sku
          if (row.category) item.category = row.category
          if (row.unit_code) item.unitCode = row.unit_code
          if (row.allow_fraction !== undefined) item.allowFraction = Boolean(row.allow_fraction)
          if (row.reorder_level !== undefined && role === 'owner') item.reorderLevel = Number(row.reorder_level)
          if (row.supplier_name && role === 'owner') item.supplierName = row.supplier_name
          if (row.expiry_date) item.expiryDate = row.expiry_date
          return item
        })
        if (products.some(row => !uuid(row.id) || [row.priceCentavos, row.stockUnits, row.version].some(value => !Number.isSafeInteger(value) || value < 0))) throw fail('INVALID_DATABASE_RESULT')
        await connection.rollback() // read operations only, release authorization locks
        return products
      } catch (error) {
        if (connection) {
          try { await connection.rollback() } catch { connection.destroy(); destroyed = true }
        }
        throw fail(error.code === 'ACCESS_DENIED' ? 'ACCESS_DENIED' : 'LOCAL_DATABASE_UNAVAILABLE')
      } finally { if (connection && !destroyed) connection.release() }
    },
  })
}
