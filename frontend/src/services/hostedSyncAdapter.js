import { db } from '../database/localDb'
import { getLocalScope, belongsToScope, createSecureUuid } from '../database/localScope'
import { cachedDevice, isEntityId, isUuid } from '../database/deviceIdentity'
import { assertDevice } from './deviceAuthorization'
import { visibleProduct, visibleSale } from '../database/cachePermissions'
import { decimalPesos as amount, pesoCentavos, validateSaleMoney } from './syncMoney'
import { normalizeProductUnit } from '../utils/units'

const failure = code => Object.assign(new Error(code), { code })
function rpcFailure(error) {
  const codeStr = String(error?.code || '')
  const message = String(error?.message || '')
  for (const code of ['STOCK_VERSION_CONFLICT', 'STOCK_CONFLICT', 'PRICE_CONFLICT', 'EXPIRY_OR_LOT_CONFLICT', 'UNIT_MAPPING_CONFLICT', 'DUPLICATE_GCASH_REFERENCE']) if (message.includes(code) || codeStr === code) return failure(code)
  if (/payload.*changed|different content|reused/i.test(message)) return failure('OPERATION_PAYLOAD_CONFLICT')
  if (/device/i.test(message)) return failure('DEVICE_REVOKED')
  if (codeStr === '42501' || codeStr === 'STORE_ACCESS_DENIED') return failure('STORE_ACCESS_DENIED')
  if (['AUTH_REQUIRED', 'SESSION_EXPIRED'].includes(codeStr) || [401, 403].includes(error?.status) || /^PGRST30/.test(codeStr)) return failure('AUTH_REQUIRED')
  if (['PRODUCT_NOT_MATCHED', 'PRODUCT_UNAVAILABLE'].includes(codeStr)) return failure('PRODUCT_NOT_MATCHED')
  if (['SERVER_WAKING', 'NETWORK_ERROR'].includes(codeStr) || [502, 503, 504].includes(error?.status)) return failure('SERVER_WAKING')
  if (codeStr === '23505' && /gcash|reference/i.test(message)) return failure('DUPLICATE_GCASH_REFERENCE')
  if (codeStr === '22023' || codeStr === '23505') return failure('INVALID_PAYLOAD')
  return failure('UNKNOWN_OUTCOME')
}

function findMatchingStoreProduct(products, line) {
  if (!Array.isArray(products) || !products.length || !line) return null
  const byId = products.find(candidate =>
    String(candidate.id) === String(line.productId)
    || (candidate.catalogProductId != null && String(candidate.catalogProductId) === String(line.productId))
    || (candidate.serverVariantId != null && String(candidate.serverVariantId) === String(line.productId)),
  )
  if (byId) return byId

  const cleanBarcode = typeof line.barcode === 'string' ? line.barcode.trim() : ''
  if (cleanBarcode) {
    const barcodeMatches = products.filter(c => String(c.barcode || '').trim() === cleanBarcode)
    if (barcodeMatches.length === 1) return barcodeMatches[0]
  }
  const cleanSku = typeof line.sku === 'string' ? line.sku.trim().toLowerCase() : ''
  if (cleanSku) {
    const skuMatches = products.filter(c => String(c.sku || '').trim().toLowerCase() === cleanSku)
    if (skuMatches.length === 1) return skuMatches[0]
  }
  const cleanName = typeof line.name === 'string' ? line.name.trim().toLowerCase() : ''
  if (cleanName) {
    const nameMatches = products.filter(c => String(c.name || '').trim().toLowerCase() === cleanName)
    if (nameMatches.length === 1) return nameMatches[0]
  }
  return null
}

async function prepare(event, user) {
  const scope = getLocalScope(user)
  return db.transaction('rw', db.pendingSync, db.storeProducts, async () => {
    const stored = await db.pendingSync.get(event.id)
    if (!belongsToScope(stored, scope) || stored.operationId !== event.operationId || stored.deviceId !== event.deviceId || JSON.stringify(stored.payload) !== JSON.stringify(event.payload)) throw failure('STORE_SCOPE_MISMATCH')
    const source = JSON.stringify(event.payload)
    if (stored.hostedRequest) {
      const prior = stored.hostedRequest
      if (prior.source !== source || prior.storeId !== scope.storeId || prior.actorId !== scope.userId || prior.deviceId !== event.deviceId || prior.operationId !== event.operationId) throw failure('OPERATION_PAYLOAD_CONFLICT')
      if (prior.version === 2) {
        validateSaleMoney(event.payload)
        const items = event.payload.items.map((line, index) => {
          const mappings = prior.lineMap?.filter(mapping => mapping.productId === line.productId && mapping.unitId === line.unitId) || []
          const mapping = mappings[0]
          if (mappings.length !== 1 || !isEntityId(mapping.serverUnitId) || !isEntityId(mapping.serverVariantId) || mapping.factor !== (line.conversionFactor ?? mapping.factor)) throw failure('OPERATION_PAYLOAD_CONFLICT')
          const priorItem = prior.payload?.items?.[index]
          return {
            unit_id: mapping.serverUnitId,
            expected_variant_id: mapping.serverVariantId,
            expected_factor: String(mapping.factor),
            ...(priorItem && 'unit' in priorItem ? { unit: priorItem.unit } : {}),
            ...(priorItem && 'unit_label' in priorItem ? { unit_label: priorItem.unit_label } : {}),
            ...(priorItem && 'name' in priorItem ? { name: priorItem.name } : {}),
            ...(priorItem && 'barcode' in priorItem ? { barcode: priorItem.barcode } : {}),
            ...(priorItem && 'sku' in priorItem ? { sku: priorItem.sku } : {}),
            quantity: line.quantity,
            expected_price: amount(line.unitPriceCentavos),
          }
        })
        const gcashFields = event.payload.paymentMethod === 'gcash'
          ? {
              reference: event.payload.gcashReference,
              confirmed: true,
              ...(event.payload.gcashSenderName ? { sender_name: event.payload.gcashSenderName } : {}),
              ...(event.payload.gcashReceiptAt ? { receipt_at: event.payload.gcashReceiptAt } : {}),
            }
          : {}
        const expected = {
          items,
          payment_method: event.payload.paymentMethod || 'cash',
          ...(prior.payload && 'receipt_number' in prior.payload ? { receipt_number: event.payload.receiptNumber } : {}),
          ...gcashFields,
          discount: amount(event.payload.discountCentavos),
          tendered: amount(event.payload.amountReceivedCentavos),
          occurred_at: event.payload.createdAt,
        }
        if (JSON.stringify(expected) !== JSON.stringify(prior.payload)) throw failure('OPERATION_PAYLOAD_CONFLICT')
      }
      return prior
    }
    const sale = event.payload
    if (sale.storeId !== scope.storeId || sale.userId !== scope.userId || !isUuid(event.operationId) || !isUuid(event.deviceId) || !Number.isFinite(Date.parse(sale.createdAt)) || !['cash', 'gcash'].includes(sale.paymentMethod)) throw failure('INVALID_PAYLOAD')
    if (sale.paymentMethod === 'gcash' && !String(sale.gcashReference || '').trim()) throw failure('INVALID_PAYLOAD')
    if (!Array.isArray(sale.items) || !sale.items.length || sale.items.length > 200) throw failure('INVALID_PAYLOAD')
    const lineMap = []
    const items = []
    const products = await db.storeProducts.where('storeId').equals(scope.storeId).toArray()
    for (const line of sale.items) {
      const product = findMatchingStoreProduct(products, line)
      const matchingUnits = product?.units?.filter(candidate => String(candidate.id) === String(line.unitId)) || []
      const units = matchingUnits.length > 0
        ? matchingUnits
        : (Array.isArray(product?.units) && product.units.length === 1 && line.unitId !== undefined
            ? [product.units[0]]
            : (!line.unitId && Array.isArray(product?.units) && product.units.length === 1 ? [product.units[0]] : []))
      const unit = units[0]
      const serverVariantId = product?.serverVariantId
        ?? (isEntityId(product?.catalogProductId) ? String(product.catalogProductId) : isEntityId(product?.id) ? String(product.id) : null)
      const serverUnitId = unit?.serverUnitId
        ?? (isEntityId(unit?.unitId) ? String(unit.unitId) : isEntityId(unit?.id) ? String(unit.id) : serverVariantId)
      const unitVariantMismatch = Boolean(unit?.serverVariantId && serverVariantId && String(unit.serverVariantId) !== String(serverVariantId))
      const lineFactor = Number(line.conversionFactor ?? unit?.factor ?? 1)
      const activeProducts = products.filter(candidate => !candidate.archivedAt && !candidate.deleted)
      if (units.length !== 1 || !isEntityId(serverVariantId) || !isEntityId(serverUnitId) || unitVariantMismatch || !Number.isFinite(unit.factor) || unit.factor <= 0 || unit.factor !== lineFactor
        || activeProducts.filter(candidate => (candidate.serverVariantId ?? String(candidate.id)) === String(serverVariantId)).length !== 1
        || activeProducts.flatMap(candidate => candidate.units || []).filter(candidate => (candidate.serverUnitId ?? String(candidate.id)) === String(serverUnitId)).length !== 1
        || !Number.isFinite(line.quantity) || line.quantity <= 0 || Math.abs(line.quantity * 1000 - Math.round(line.quantity * 1000)) > 1e-7) throw failure('UNMAPPED_PRODUCT_UNIT')
      const resolvedUnit = normalizeProductUnit(line.unit ?? line.unitLabel, unit.label || product.baseUnit || 'piece')
      const cleanName = typeof (line.name ?? product.name) === 'string' ? String(line.name ?? product.name).trim() : ''
      const cleanBarcode = typeof (line.barcode ?? product.barcode) === 'string' ? String(line.barcode ?? product.barcode).trim() : ''
      const cleanSku = typeof (line.sku ?? product.sku) === 'string' ? String(line.sku ?? product.sku).trim() : ''
      items.push({
        unit_id: serverUnitId,
        expected_variant_id: serverVariantId,
        expected_factor: String(unit.factor),
        unit: resolvedUnit,
        unit_label: String(line.unitLabel || unit.label || resolvedUnit),
        ...(cleanName ? { name: cleanName } : {}),
        ...(cleanBarcode ? { barcode: cleanBarcode } : {}),
        ...(cleanSku ? { sku: cleanSku } : {}),
        quantity: line.quantity,
        expected_price: amount(line.unitPriceCentavos),
      })
      if (!lineMap.some(mapping => mapping.productId === line.productId && mapping.unitId === line.unitId)) lineMap.push({ productId: line.productId, serverVariantId, unitId: line.unitId, serverUnitId, factor: unit.factor })
    }
    validateSaleMoney(sale)
    const gcashPayloadFields = sale.paymentMethod === 'gcash'
      ? {
          reference: sale.gcashReference,
          confirmed: true,
          ...(sale.gcashSenderName ? { sender_name: sale.gcashSenderName } : {}),
          ...(sale.gcashReceiptAt ? { receipt_at: sale.gcashReceiptAt } : {}),
        }
      : {}
    const prepared = { version: 2, source, storeId: scope.storeId, actorId: scope.userId, deviceId: event.deviceId, operationId: event.operationId, lineMap,
      payload: {
        items,
        payment_method: sale.paymentMethod,
        ...(sale.receiptNumber ? { receipt_number: sale.receiptNumber } : {}),
        ...gcashPayloadFields,
        discount: amount(sale.discountCentavos),
        tendered: amount(sale.amountReceivedCentavos),
        occurred_at: typeof sale.createdAt === 'string' && sale.createdAt.trim() ? sale.createdAt : new Date(sale.createdAt).toISOString(),
      } }
    await db.pendingSync.put({ ...stored, hostedRequest: prepared })
    return prepared
  })
}

function normalizedSale(sale, event) {
  if (!event) return sale
  const original = event.payload
  for (const field of ['subtotalCentavos', 'discountCentavos', 'totalCentavos', 'paymentMethod', 'amountReceivedCentavos', 'changeCentavos']) if (sale[field] !== original[field]) throw failure('SALE_EVIDENCE_CONFLICT')
  const expected = new Map()
  for (const item of original.items) {
    const mapping = event.hostedRequest?.lineMap?.find(line => line.unitId === item.unitId && line.productId === item.productId)
    const unitId = mapping?.serverUnitId || item.unitId
    const variantId = mapping?.serverVariantId || item.productId
    const factor = mapping?.factor ?? item.conversionFactor ?? 1
    if (!isEntityId(unitId)) throw failure('UNMAPPED_PRODUCT_UNIT')
    const prior = expected.get(unitId)
    if (prior && prior.price !== item.unitPriceCentavos) throw failure('SALE_EVIDENCE_CONFLICT')
    if (!factor) throw failure('SALE_EVIDENCE_CONFLICT')
    expected.set(unitId, { quantity: (prior?.quantity || 0) + Math.round(item.quantity * 1000), price: item.unitPriceCentavos, variant: variantId, factor })
  }
  if (sale.items.length !== expected.size) throw failure('SALE_EVIDENCE_CONFLICT')
  for (const item of sale.items) {
    const expectedItem = expected.get(item.unitId)
    if (!expectedItem || expectedItem.quantity !== Math.round(item.quantity * 1000) || expectedItem.price !== item.unitPriceCentavos || expectedItem.variant !== item.productId || expectedItem.factor !== item.conversionFactor) throw failure('SALE_EVIDENCE_CONFLICT')
  }
  return { ...sale, items: original.items }
}

// Detached factory: no default Supabase client, no environment credentials, no
// application registration. Each request pins an isolated authenticated client.
export function createHostedSyncAdapter({ enabled = false, clientFactory, getSession, getActiveUser, clock = () => new Date(), pageSize = 100 } = {}) {
  function current(user) {
    if (!enabled) throw failure('TRANSPORT_DISABLED')
    const active = getActiveUser?.()
    if (!active || active.id !== user.id || active.storeId !== user.storeId || active.storeRole !== user.storeRole) throw failure('STORE_SCOPE_MISMATCH')
  }
  async function context(user, deviceId) {
    current(user)
    const session = await getSession()
    if (!session?.accessToken || session.userId !== user.id) throw failure('AUTH_REQUIRED')
    const client = await clientFactory({ accessToken: session.accessToken })
    const { data, error } = await client.auth.getUser()
    if (error || data?.user?.id !== user.id) throw failure('AUTH_REQUIRED')
    current(user)
    await assertDevice({ user, deviceId, client, allowHosted: true })
    current(user)
    return client
  }
  async function call(client, name, args, user) {
    current(user)
    let result
    try { result = await client.rpc(name, args) } catch { throw failure('UNKNOWN_OUTCOME') }
    // A response may have committed even though its browser scope disappeared.
    try { current(user) } catch (error) { throw ['complete_sale', 'get_store_operation_result'].includes(name) ? failure('UNKNOWN_OUTCOME') : error }
    if (result?.error) throw rpcFailure(result.error)
    return result.data
  }
  function acknowledgement(data, event, acknowledgedAt = clock().toISOString()) {
    try {
      const validReceipt = typeof data?.receipt_number === 'string' && /^(?:R|POS|OR|GS)-[A-Za-z0-9-]+$/.test(data.receipt_number)
      if (!data || Array.isArray(data) || Object.keys(data).some(key => !['status', 'sale_id', 'receipt_number', 'total', 'deduplicated', 'utang'].includes(key)) || data.status !== 'applied' || !isEntityId(data.sale_id) || !validReceipt || !Number.isFinite(Date.parse(acknowledgedAt))) throw failure('INVALID_ACKNOWLEDGEMENT')
      const totalCentavos = pesoCentavos(data.total)
      if (totalCentavos !== event.payload.totalCentavos) throw failure('INVALID_ACKNOWLEDGEMENT')
      return { status: 'accepted', operationId: event.operationId, serverSaleId: String(data.sale_id), receiptNumber: data.receipt_number, acknowledgedAt, totalCentavos }
    } catch { throw failure('INVALID_ACKNOWLEDGEMENT') }
  }
  async function operation({ user, event }, reconcile) {
    const actor = { ...user }
    const client = await context(actor, event.deviceId)
    const prepared = await prepare(event, actor)
    if (!reconcile && prepared.version !== 2) throw failure('UNMAPPED_PRODUCT_UNIT')
    current(actor)
    const args = { target_store: actor.storeId, device: event.deviceId, operation: event.operationId, payload: prepared.payload }
    const result = await call(client, reconcile ? 'get_store_operation_result' : 'complete_sale', args, actor)
    if (!reconcile) return acknowledgement(result, event)
    if (result?.status === 'not_found') {
      if (Object.keys(result).length !== 1) throw failure('INVALID_ACKNOWLEDGEMENT')
      return { status: 'not_found' }
    }
    if (result?.status !== 'applied') return { status: 'unknown' }
    if (typeof result.applied_at !== 'string' || !Number.isFinite(Date.parse(result.applied_at)) || Object.keys(result).some(key => !['status', 'result', 'applied_at'].includes(key))) throw failure('INVALID_ACKNOWLEDGEMENT')
    return acknowledgement(result.result, event, result.applied_at)
  }
  async function downloadStoreUpdates({ user }) {
    const actor = { ...user }
    const deviceId = cachedDevice(actor)?.deviceId
    const client = await context(actor, deviceId)
    const snapshotId = await call(client, 'begin_store_sync_snapshot', { target_store: actor.storeId, device: deviceId, request_id: createSecureUuid() }, actor)
    if (!isEntityId(snapshotId) || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) throw failure('INVALID_SNAPSHOT')
    const result = { products: [], transactions: [], appliedOperationIds: [] }
    for (const section of Object.keys(result)) {
      let offset = 0
      for (let pages = 0; ; pages++) {
        if (pages >= 10000) throw failure('INVALID_SNAPSHOT')
        const page = await call(client, 'read_store_sync_snapshot', { target_store: actor.storeId, device: deviceId, snapshot_id: snapshotId, section, page_offset: offset, page_size: pageSize }, actor)
        if (page?.snapshotId !== snapshotId || page.storeId !== actor.storeId || page.section !== section || page.offset !== offset || !Array.isArray(page.rows) || page.rows.length > pageSize) throw failure('INVALID_SNAPSHOT')
        result[section].push(...page.rows)
        if (page.nextOffset === null) break
        if (!Number.isInteger(page.nextOffset) || page.nextOffset !== offset + pageSize || page.rows.length !== pageSize) throw failure('INVALID_SNAPSHOT')
        offset = page.nextOffset
      }
    }
    const events = await db.pendingSync.where('storeId').equals(actor.storeId).toArray()
    const localProducts = await db.storeProducts.where('storeId').equals(actor.storeId).toArray()
    result.products = result.products.map(product => {
      const matches = localProducts.filter(local => local.id === product.id || local.serverVariantId === product.id)
      if (matches.length > 1) throw failure('PRODUCT_IDENTITY_CONFLICT')
      const local = matches[0]
      if (product.units?.some(unit => (local?.units || []).filter(candidate => candidate.id === unit.id || candidate.serverUnitId === unit.id).length > 1)) throw failure('PRODUCT_IDENTITY_CONFLICT')
      return visibleProduct({ ...product, id: local?.id || product.id, serverVariantId: product.id,
        defaultUnitId: local?.units?.find(unit => unit.serverUnitId === product.defaultUnitId)?.id || product.defaultUnitId,
        barcodes: product.barcodes?.map(binding => ({ ...binding, unitId: local?.units?.find(unit => unit.serverUnitId === binding.unitId)?.id || binding.unitId })),
        units: product.units?.map(unit => ({ ...unit, serverUnitId: unit.id, serverVariantId: product.id, id: local?.units?.find(candidate => candidate.id === unit.id || candidate.serverUnitId === unit.id)?.id || unit.id })) }, actor.storeRole)
    })
    result.transactions = result.transactions.map(sale => {
      const permitted = visibleSale(normalizedSale(sale, events.find(event => event.operationId === sale.operationId)), getLocalScope(actor))
      if (!permitted) throw failure('SALE_ACCESS_DENIED')
      return permitted
    })
    current(actor)
    return result
  }
  return Object.freeze({ uploadSale: args => operation(args, false), reconcileOperation: args => operation(args, true), downloadStoreUpdates })
}
