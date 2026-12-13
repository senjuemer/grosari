import { createHash } from 'node:crypto'

const fail = code => Object.assign(new Error(code), { code })
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max

/**
 * Candidate MySQL catalog management operations for offline Grosari POS.
 * Enforces Owner-only authorization (Cashiers cannot create or edit products).
 * All queries maintain strict store_id tenant isolation and device binding.
 * Supports both base schema and M6 extended grocery catalog schema.
 */
export function createMysqlCatalogOperations({ pool, verifyIdentity }) {
  if (!pool?.getConnection || typeof verifyIdentity !== 'function') {
    throw new TypeError('Pool and verified session identity required.')
  }

  async function checkOwnerAccess(connection, storeId, userId, deviceId) {
    const [access] = await connection.execute(
      `SELECT m.role FROM stores s
       JOIN store_memberships m ON m.store_id = s.id
       JOIN devices d ON d.store_id = m.store_id AND d.user_id = m.user_id
       WHERE s.id = ? AND m.user_id = ? AND d.id = ?
         AND s.status = 'active' AND m.status = 'active' AND d.status = 'active'
       FOR SHARE`,
      [storeId, userId, deviceId]
    )
    const role = access[0]?.role
    if (!role) throw fail('ACCESS_DENIED')
    if (role !== 'owner') throw fail('ACCESS_DENIED') // Owner only for catalog write
    return role
  }

  return Object.freeze({
    async createProduct({ session, storeId, deviceId, product }) {
      let identity
      try { identity = await verifyIdentity(session) } catch { throw fail('AUTH_REQUIRED') }
      if (!uuid(identity?.userId)) throw fail('AUTH_REQUIRED')
      if (!uuid(storeId) || !uuid(deviceId) || !uuid(product?.id)) throw fail('INVALID_PAYLOAD')

      const name = typeof product.name === 'string' ? product.name.trim() : ''
      if (!name || name.length > 255) throw fail('INVALID_PAYLOAD')
      if (!integer(product.priceCentavos, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
      if (!integer(product.stockUnits, 0, 1000000000)) throw fail('INVALID_PAYLOAD')

      const barcode = typeof product.barcode === 'string' ? product.barcode.trim() || null : null
      const sku = typeof product.sku === 'string' ? product.sku.trim() || null : null
      const category = typeof product.category === 'string' ? product.category.trim() || 'Others' : 'Others'
      const costCentavos = product.costCentavos !== undefined ? (integer(product.costCentavos, 0, 1000000000) ? product.costCentavos : null) : 0
      if (product.costCentavos !== undefined && costCentavos === null) throw fail('INVALID_PAYLOAD')
      const imagePath = typeof product.imagePath === 'string' ? product.imagePath.trim() || null : null
      const reorderLevel = product.reorderLevel !== undefined ? (integer(product.reorderLevel, 0, 1000000000) ? product.reorderLevel : null) : 10
      if (product.reorderLevel !== undefined && reorderLevel === null) throw fail('INVALID_PAYLOAD')
      const supplierName = typeof product.supplierName === 'string' ? product.supplierName.trim() || null : null
      const expiryDate = product.expiryDate ? (typeof product.expiryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(product.expiryDate) ? product.expiryDate : null) : null
      if (product.expiryDate && !expiryDate) throw fail('INVALID_PAYLOAD')
      const description = typeof product.description === 'string' ? product.description.trim() : ''
      const unitCode = typeof product.unitCode === 'string' ? product.unitCode.trim() || 'pcs' : 'pcs'
      const allowFraction = typeof product.allowFraction === 'boolean' ? product.allowFraction : false

      const hasExtended = product.barcode !== undefined || product.sku !== undefined || product.category !== undefined
        || product.costCentavos !== undefined || product.imagePath !== undefined || product.reorderLevel !== undefined
        || product.supplierName !== undefined || product.expiryDate !== undefined || product.description !== undefined
        || product.unitCode !== undefined || product.allowFraction !== undefined

      let connection, destroyed = false, committed = false
      try {
        connection = await pool.getConnection()
        await connection.query('SET SESSION innodb_lock_wait_timeout = 3')
        await connection.beginTransaction()

        await checkOwnerAccess(connection, storeId, identity.userId, deviceId)

        // Verify product doesn't already exist for this store
        const [existing] = await connection.execute(
          'SELECT id FROM products WHERE store_id = ? AND id = ?',
          [storeId, product.id]
        )
        if (existing.length > 0) throw fail('PRODUCT_ALREADY_EXISTS')

        if (hasExtended) {
          await connection.execute(
            `INSERT INTO products (store_id, id, name, price_centavos, stock_units, version, active, barcode, sku, category, cost_centavos, image_path, reorder_level, supplier_name, expiry_date, description, unit_code, allow_fraction)
             VALUES (?, ?, ?, ?, ?, 0, TRUE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [storeId, product.id, name, product.priceCentavos, product.stockUnits, barcode, sku, category, costCentavos, imagePath, reorderLevel, supplierName, expiryDate, description, unitCode, allowFraction]
          )
        } else {
          await connection.execute(
            `INSERT INTO products (store_id, id, name, price_centavos, stock_units, version, active)
             VALUES (?, ?, ?, ?, ?, 0, TRUE)`,
            [storeId, product.id, name, product.priceCentavos, product.stockUnits]
          )
        }

        await connection.commit()
        committed = true
        const record = {
          id: product.id,
          storeId,
          name,
          priceCentavos: product.priceCentavos,
          stockUnits: product.stockUnits,
          version: 0,
          active: true,
        }
        if (hasExtended) {
          if (barcode) record.barcode = barcode
          if (sku) record.sku = sku
          record.category = category
          record.costCentavos = costCentavos
          if (imagePath) record.imagePath = imagePath
          record.reorderLevel = reorderLevel
          if (supplierName) record.supplierName = supplierName
          if (expiryDate) record.expiryDate = expiryDate
          if (description) record.description = description
          record.unitCode = unitCode
          record.allowFraction = allowFraction
        }
        return Object.freeze(record)
      } catch (error) {
        if (connection && !committed) {
          try { await connection.rollback() } catch { connection.destroy(); destroyed = true }
        }
        const safeCodes = new Set(['AUTH_REQUIRED', 'ACCESS_DENIED', 'INVALID_PAYLOAD', 'PRODUCT_ALREADY_EXISTS'])
        throw fail(safeCodes.has(error.code) ? error.code : 'LOCAL_DATABASE_UNAVAILABLE')
      } finally {
        if (connection && !destroyed) connection.release()
      }
    },

    async updateProduct({ session, storeId, deviceId, productId, expectedVersion, updates }) {
      let identity
      try { identity = await verifyIdentity(session) } catch { throw fail('AUTH_REQUIRED') }
      if (!uuid(identity?.userId)) throw fail('AUTH_REQUIRED')
      if (!uuid(storeId) || !uuid(deviceId) || !uuid(productId)) throw fail('INVALID_PAYLOAD')
      if (!integer(expectedVersion, 0, Number.MAX_SAFE_INTEGER - 1)) throw fail('INVALID_PAYLOAD')
      if (!updates || typeof updates !== 'object') throw fail('INVALID_PAYLOAD')

      const hasName = 'name' in updates
      const hasPrice = 'priceCentavos' in updates
      const hasStock = 'stockUnits' in updates
      const hasActive = 'active' in updates
      const hasBarcode = 'barcode' in updates
      const hasSku = 'sku' in updates
      const hasCategory = 'category' in updates
      const hasCost = 'costCentavos' in updates
      const hasImage = 'imagePath' in updates
      const hasReorder = 'reorderLevel' in updates
      const hasSupplier = 'supplierName' in updates
      const hasExpiry = 'expiryDate' in updates
      const hasDesc = 'description' in updates
      const hasUnit = 'unitCode' in updates
      const hasFraction = 'allowFraction' in updates

      const anyUpdate = hasName || hasPrice || hasStock || hasActive || hasBarcode || hasSku || hasCategory || hasCost || hasImage || hasReorder || hasSupplier || hasExpiry || hasDesc || hasUnit || hasFraction
      if (!anyUpdate) throw fail('INVALID_PAYLOAD')

      const name = hasName ? (typeof updates.name === 'string' ? updates.name.trim() : '') : undefined
      if (hasName && (!name || name.length > 255)) throw fail('INVALID_PAYLOAD')
      if (hasPrice && !integer(updates.priceCentavos, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
      if (hasStock && !integer(updates.stockUnits, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
      if (hasActive && typeof updates.active !== 'boolean') throw fail('INVALID_PAYLOAD')
      if (hasCost && !integer(updates.costCentavos, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
      if (hasReorder && !integer(updates.reorderLevel, 0, 1000000000)) throw fail('INVALID_PAYLOAD')
      if (hasExpiry && updates.expiryDate !== null && (typeof updates.expiryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(updates.expiryDate))) throw fail('INVALID_PAYLOAD')

      let connection, destroyed = false, committed = false
      try {
        connection = await pool.getConnection()
        await connection.query('SET SESSION innodb_lock_wait_timeout = 3')
        await connection.beginTransaction()

        await checkOwnerAccess(connection, storeId, identity.userId, deviceId)

        const [[current]] = await connection.execute(
          'SELECT id, name, price_centavos, stock_units, version, active FROM products WHERE store_id = ? AND id = ? FOR UPDATE',
          [storeId, productId]
        )
        if (!current) throw fail('PRODUCT_NOT_FOUND')
        if (Number(current.version) !== expectedVersion) throw fail('STOCK_VERSION_CONFLICT')

        const newName = hasName ? name : current.name
        const newPrice = hasPrice ? updates.priceCentavos : Number(current.price_centavos)
        const newStock = hasStock ? updates.stockUnits : Number(current.stock_units)
        const newActive = hasActive ? updates.active : Boolean(current.active)

        const hasExtendedUpdates = hasBarcode || hasSku || hasCategory || hasCost || hasImage || hasReorder || hasSupplier || hasExpiry || hasDesc || hasUnit || hasFraction

        if (hasExtendedUpdates) {
          const sets = ['name = ?', 'price_centavos = ?', 'stock_units = ?', 'version = version + 1', 'active = ?']
          const params = [newName, newPrice, newStock, newActive]
          if (hasBarcode) { sets.push('barcode = ?'); params.push(updates.barcode) }
          if (hasSku) { sets.push('sku = ?'); params.push(updates.sku) }
          if (hasCategory) { sets.push('category = ?'); params.push(updates.category) }
          if (hasCost) { sets.push('cost_centavos = ?'); params.push(updates.costCentavos) }
          if (hasImage) { sets.push('image_path = ?'); params.push(updates.imagePath) }
          if (hasReorder) { sets.push('reorder_level = ?'); params.push(updates.reorderLevel) }
          if (hasSupplier) { sets.push('supplier_name = ?'); params.push(updates.supplierName) }
          if (hasExpiry) { sets.push('expiry_date = ?'); params.push(updates.expiryDate) }
          if (hasDesc) { sets.push('description = ?'); params.push(updates.description) }
          if (hasUnit) { sets.push('unit_code = ?'); params.push(updates.unitCode) }
          if (hasFraction) { sets.push('allow_fraction = ?'); params.push(updates.allowFraction) }

          params.push(storeId, productId, expectedVersion)
          const [result] = await connection.execute(
            `UPDATE products SET ${sets.join(', ')} WHERE store_id = ? AND id = ? AND version = ?`,
            params
          )
          if (result.affectedRows !== 1) throw fail('STOCK_VERSION_CONFLICT')
        } else {
          const [result] = await connection.execute(
            `UPDATE products
             SET name = ?, price_centavos = ?, stock_units = ?, version = version + 1, active = ?
             WHERE store_id = ? AND id = ? AND version = ?`,
            [newName, newPrice, newStock, newActive, storeId, productId, expectedVersion]
          )
          if (result.affectedRows !== 1) throw fail('STOCK_VERSION_CONFLICT')
        }

        await connection.commit()
        committed = true
        return Object.freeze({
          id: productId,
          storeId,
          name: newName,
          priceCentavos: newPrice,
          stockUnits: newStock,
          version: expectedVersion + 1,
          active: newActive,
        })
      } catch (error) {
        if (connection && !committed) {
          try { await connection.rollback() } catch { connection.destroy(); destroyed = true }
        }
        const safeCodes = new Set(['AUTH_REQUIRED', 'ACCESS_DENIED', 'INVALID_PAYLOAD', 'PRODUCT_NOT_FOUND', 'STOCK_VERSION_CONFLICT'])
        throw fail(safeCodes.has(error.code) ? error.code : 'LOCAL_DATABASE_UNAVAILABLE')
      } finally {
        if (connection && !destroyed) connection.release()
      }
    },
  })
}
