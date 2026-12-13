const SNAPSHOT_ORDER = [
  'roles',
  'users',
  'stores',
  'store_memberships',
  'products',
  'product_units',
  'customers',
  'sales',
  'sale_items',
  'payments',
  'utang',
  'credit_payments',
  'credit_allocations',
  'receipts',
  'stock',
  'gcash',
  'eload',
  'expenses',
  'sync',
];

const PERMANENT_MYSQL_ERRORS = new Set([
  'ER_DATA_TOO_LONG',
  'ER_TRUNCATED_WRONG_VALUE',
  'ER_BAD_NULL_ERROR',
  'ER_CHECK_CONSTRAINT_VIOLATED',
  'ER_PARSE_ERROR',
]);

function ts(val) {
  if (val === null || val === undefined || val === '') return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 23).replace('T', ' ');
}

function dt(val) {
  if (val === null || val === undefined || val === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(val))) return String(val);
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function num(val, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function boolInt(val, fallback = 0) {
  if (val === null || val === undefined) return fallback;
  return val === true || val === 1 || val === '1' || val === 'true' ? 1 : 0;
}

function jsonCol(val) {
  if (val === null || val === undefined) return null;
  return typeof val === 'string' ? val : JSON.stringify(val);
}

const TABLE_MAPPERS = {
  roles: {
    cols: ['id', 'code', 'description', 'created_at', 'updated_at'],
    map: (r) => [r.id, r.code, r.description || '', ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date())],
    updateSkip: ['id'],
  },
  users: {
    // Strictly sanitized columns — never accept or store password hashes or tokens
    cols: ['id', 'username', 'email', 'full_name', 'is_active', 'created_at', 'updated_at'],
    map: (r) => [
      r.id,
      String(r.username || '').slice(0, 60),
      String(r.email || '').slice(0, 254),
      String(r.full_name || '').slice(0, 160),
      boolInt(r.is_active, 1),
      ts(r.created_at) || ts(new Date()),
      ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id'],
  },
  stores: {
    cols: [
      'id', 'name', 'owner_name', 'business_type', 'address', 'contact', 'currency', 'timezone',
      'receipt_footer', 'receipt_message', 'cashier_discount_percent', 'settings_version',
      'status', 'created_by', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.name, r.owner_name || '', r.business_type || 'Sari-Sari Store', r.address || '',
      r.contact || '', r.currency || 'PHP', r.timezone || 'Asia/Manila',
      r.receipt_footer || r.receipt_message || 'Maraming salamat po!',
      r.receipt_message || 'Maraming salamat po!', num(r.cashier_discount_percent, 0),
      Number(r.settings_version || 1), r.status || 'active', r.created_by,
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'created_by'],
  },
  store_memberships: {
    cols: ['id', 'store_id', 'user_id', 'role', 'status', 'created_at', 'updated_at'],
    map: (r) => [
      r.id, r.store_id, r.user_id, r.role, r.status || 'active',
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id'],
  },
  products: {
    cols: [
      'id', 'store_id', 'category', 'name', 'description', 'sku', 'barcode',
      'cost_price', 'selling_price', 'unit', 'allow_fraction', 'reorder_level',
      'supplier', 'expiration_date', 'status', 'image_path', 'archived_at', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.category || 'Others', r.name, r.description || '',
      r.sku || null, r.barcode || null, num(r.cost_price, 0), num(r.selling_price, 0),
      r.unit || 'pc', boolInt(r.allow_fraction, 0), num(r.reorder_level, 0),
      r.supplier || null, dt(r.expiration_date), r.archived_at ? 'archived' : (r.status || 'active'),
      r.image_path || null, ts(r.archived_at), ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  product_units: {
    cols: [
      'id', 'store_id', 'product_id', 'variant_id', 'unit_label', 'factor',
      'selling_price', 'barcode', 'allow_fraction', 'status', 'archived_at', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.product_id, r.variant_id || null, r.unit_label || 'pack',
      num(r.factor, 1), num(r.selling_price, 0), r.barcode || null, boolInt(r.allow_fraction, 0),
      r.archived_at ? 'archived' : (r.status || 'active'), ts(r.archived_at),
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  customers: {
    cols: ['id', 'store_id', 'name', 'contact', 'address', 'credit_limit', 'archived_at', 'created_at', 'updated_at'],
    map: (r) => [
      r.id, r.store_id, r.name, r.contact || '', r.address || '', nullableNum(r.credit_limit),
      ts(r.archived_at), ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  sales: {
    cols: [
      'id', 'store_id', 'operation_id', 'device_id', 'cashier_id', 'customer_id',
      'receipt_number', 'sold_at', 'subtotal', 'discount', 'discount_type', 'discount_value',
      'total', 'payment_method', 'status', 'store_snapshot', 'cashier_snapshot', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.operation_id, r.device_id || null, r.cashier_id, r.customer_id || null,
      r.receipt_number, ts(r.sold_at) || ts(r.created_at) || ts(new Date()), num(r.subtotal, 0),
      num(r.discount, 0), r.discount_type || (num(r.discount, 0) > 0 ? 'fixed' : 'none'),
      num(r.discount_value, num(r.discount, 0)), num(r.total, 0), r.payment_method || 'cash',
      r.status || 'completed', jsonCol(r.store_snapshot), jsonCol(r.cashier_snapshot),
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  sale_items: {
    cols: [
      'id', 'store_id', 'sale_id', 'product_id', 'variant_id', 'product_unit_id',
      'product_name', 'unit_name', 'quantity', 'conversion_factor', 'unit_price',
      'unit_cost_snapshot', 'line_total', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.sale_id, r.product_id, r.variant_id || null, r.product_unit_id || null,
      r.product_name, r.unit_name, num(r.quantity, 0), num(r.conversion_factor, 1),
      num(r.unit_price, 0), num(r.unit_cost_snapshot, 0), num(r.line_total, 0),
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  payments: {
    cols: [
      'id', 'store_id', 'sale_id', 'operation_id', 'method', 'amount', 'tendered', '`change`',
      'reference', 'verified_by', 'status', 'paid_at', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.sale_id, r.operation_id || null, r.method, num(r.amount, 0),
      num(r.tendered, 0), num(r.change, 0), r.reference || null, r.verified_by || null,
      r.status || 'completed', ts(r.paid_at) || ts(r.created_at) || ts(new Date()),
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  utang: {
    cols: [
      'id', 'store_id', 'customer_id', 'sale_id', 'principal_amount', 'paid_amount',
      'status', 'due_date', 'notes', 'created_by', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.customer_id, r.sale_id || null, num(r.principal_amount, 0),
      num(r.paid_amount, 0), r.status || 'unpaid', dt(r.due_date), r.notes || null,
      r.created_by || null, ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  credit_payments: {
    cols: [
      'id', 'store_id', 'customer_id', 'operation_id', 'amount', 'method', 'reference',
      'received_by', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.customer_id, r.operation_id, num(r.amount, 0), r.method,
      r.reference || null, r.received_by, ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  credit_allocations: {
    cols: ['id', 'store_id', 'customer_id', 'credit_payment_id', 'credit_transaction_id', 'amount', 'created_at', 'updated_at'],
    map: (r) => [
      r.id, r.store_id, r.customer_id, r.credit_payment_id, r.credit_transaction_id,
      num(r.amount, 0), ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  receipts: {
    cols: ['id', 'store_id', 'sale_id', 'credit_payment_id', 'receipt_number', 'format_version', 'snapshot', 'created_at', 'updated_at'],
    map: (r) => [
      r.id, r.store_id, r.sale_id || null, r.credit_payment_id || null, r.receipt_number || null,
      Number(r.format_version || 1), jsonCol(r.snapshot), ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  stock: {
    cols: [
      'id', 'store_id', 'product_id', 'variant_id', 'operation_id', 'sale_id', 'adjustment_id',
      'movement_type', 'quantity_delta', 'balance_after', 'reason', 'recorded_by', 'created_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.product_id, r.variant_id || null, r.operation_id || null,
      r.sale_id || null, r.adjustment_id || null, r.movement_type, num(r.quantity_delta, 0),
      num(r.balance_after, 0), r.reason || '', r.recorded_by || null, ts(r.created_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  gcash: {
    cols: [
      'id', 'store_id', 'operation_id', 'tx_type', 'customer_id', 'customer_name',
      'mobile_number', 'principal_amount', 'service_fee', 'reference_number', 'occurred_at',
      'actor_id', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.operation_id, r.tx_type, r.customer_id || null, r.customer_name,
      r.mobile_number || '', num(r.principal_amount, 0), num(r.service_fee, 0),
      r.reference_number, ts(r.occurred_at) || ts(r.created_at) || ts(new Date()), r.actor_id,
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  eload: {
    cols: [
      'id', 'store_id', 'operation_id', 'network', 'mobile_number', 'promo_name',
      'load_amount', 'service_fee', 'total_charged', 'reference_number', 'actor_id', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.operation_id, r.network, r.mobile_number, r.promo_name || 'Regular Load',
      num(r.load_amount, 0), num(r.service_fee, 0), num(r.total_charged, 0),
      r.reference_number || null, r.actor_id, ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  expenses: {
    cols: [
      'id', 'store_id', 'operation_id', 'category', 'description', 'amount', 'incurred_on',
      'expense_date', 'recorded_by', 'actor_id', 'voided_at', 'void_reason', 'created_at', 'updated_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.operation_id, r.category, r.description, num(r.amount, 0),
      dt(r.incurred_on), dt(r.expense_date || r.incurred_on), r.recorded_by,
      r.actor_id || r.recorded_by, ts(r.voided_at), r.void_reason || null,
      ts(r.created_at) || ts(new Date()), ts(r.updated_at) || ts(new Date()),
    ],
    updateSkip: ['id', 'store_id'],
  },
  sync: {
    cols: [
      'id', 'store_id', 'operation_id', 'operation_type', 'entity_type', 'entity_id',
      'actor_id', 'payload_hash', 'status', 'result_summary', 'created_at', 'applied_at',
    ],
    map: (r) => [
      r.id, r.store_id, r.operation_id, r.operation_type, r.entity_type || 'sync',
      r.entity_id || null, r.actor_id, r.payload_hash || '', r.status || 'pending',
      jsonCol(r.result_summary), ts(r.created_at) || ts(new Date()), ts(r.applied_at),
    ],
    updateSkip: ['id', 'store_id'],
  },
};

export async function upsertEntityRow(conn, entityType, row) {
  const mapper = TABLE_MAPPERS[entityType];
  if (!mapper) throw new Error(`Unsupported mirror entity type: ${entityType}`);
  const placeholders = mapper.cols.map(() => '?').join(', ');
  const updates = mapper.cols
    .filter((c) => !mapper.updateSkip.includes(c.replace(/`/g, '')))
    .map((c) => `${c} = VALUES(${c})`)
    .join(', ');
  const sql = `INSERT INTO ${entityType} (${mapper.cols.join(', ')}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updates}`;
  await conn.execute(sql, mapper.map(row));
}

async function deleteOrArchiveEntityRow(conn, entityType, recordId) {
  try {
    await conn.execute(`DELETE FROM ${entityType} WHERE id = ?`, [recordId]);
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2' && ['products', 'customers', 'product_units'].includes(entityType)) {
      await conn.execute(`UPDATE ${entityType} SET archived_at = UTC_TIMESTAMP(3) WHERE id = ?`, [recordId]);
      return;
    }
    throw err;
  }
}

export async function applySnapshot(conn, storeId, snapshotPayload, sourceEnv = 'supabase') {
  const data = snapshotPayload?.data || {};
  const counts = {};
  await conn.beginTransaction();
  try {
    for (const table of SNAPSHOT_ORDER) {
      const rows = Array.isArray(data[table]) ? data[table] : [];
      counts[table] = rows.length;
      for (const row of rows) {
        await upsertEntityRow(conn, table, row);
        const version = Math.max(
          1,
          Math.floor(new Date(row.updated_at || row.created_at || Date.now()).getTime())
        );
        await conn.execute(
          `INSERT INTO mirror_entity_versions (entity_type, record_id, store_id, record_version)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE record_version = GREATEST(record_version, VALUES(record_version))`,
          [table, row.id, row.store_id || storeId, version]
        );
      }
    }
    const snapSeq = Number(snapshotPayload?.snapshot_seq || 0);
    await conn.execute(
      `INSERT INTO mirror_sync_checkpoints (store_id, source_env, last_applied_seq, snapshot_completed, snapshot_seq, last_synced_at, last_error)
       VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), NULL)
       ON DUPLICATE KEY UPDATE
         source_env = VALUES(source_env),
         last_applied_seq = GREATEST(last_applied_seq, VALUES(last_applied_seq)),
         snapshot_completed = 1,
         snapshot_seq = GREATEST(snapshot_seq, VALUES(snapshot_seq)),
         last_synced_at = UTC_TIMESTAMP(3),
         last_error = NULL`,
      [storeId, sourceEnv, snapSeq, snapSeq]
    );
    await conn.commit();
    return { snapshotSeq: snapSeq, counts };
  } catch (err) {
    await conn.rollback();
    throw err;
  }
}

export async function applyEventSingle(conn, storeId, evt, sourceEnv = 'supabase') {
  const [already] = await conn.execute(`SELECT 1 FROM mirror_processed_events WHERE event_id = ?`, [evt.event_id]);
  if (already.length > 0) {
    return { status: 'duplicate_skipped', seqId: Number(evt.seq_id) };
  }

  const [verRows] = await conn.execute(
    `SELECT record_version FROM mirror_entity_versions WHERE entity_type = ? AND record_id = ? FOR UPDATE`,
    [evt.entity_type, evt.record_id]
  );
  const currentVersion = verRows.length > 0 ? Number(verRows[0].record_version) : 0;
  const incomingVersion = Number(evt.record_version || 1);

  if (evt.op !== 'DELETE' && currentVersion > 0 && incomingVersion < currentVersion) {
    await conn.execute(
      `INSERT INTO mirror_processed_events (event_id, seq_id, store_id, entity_type, record_id, op, record_version)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [evt.event_id, Number(evt.seq_id), storeId, evt.entity_type, evt.record_id, evt.op, incomingVersion]
    );
    return { status: 'stale_version_skipped', seqId: Number(evt.seq_id) };
  }

  if (evt.op === 'DELETE') {
    await deleteOrArchiveEntityRow(conn, evt.entity_type, evt.record_id);
  } else {
    if (!evt.payload || typeof evt.payload !== 'object') {
      throw Object.assign(new Error('Invalid event payload object'), { code: 'ER_BAD_NULL_ERROR' });
    }
    await upsertEntityRow(conn, evt.entity_type, evt.payload);
  }

  await conn.execute(
    `INSERT INTO mirror_entity_versions (entity_type, record_id, store_id, record_version)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE record_version = GREATEST(record_version, VALUES(record_version))`,
    [evt.entity_type, evt.record_id, storeId, Math.max(currentVersion, incomingVersion)]
  );
  await conn.execute(
    `INSERT INTO mirror_processed_events (event_id, seq_id, store_id, entity_type, record_id, op, record_version)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [evt.event_id, Number(evt.seq_id), storeId, evt.entity_type, evt.record_id, evt.op, incomingVersion]
  );
  await conn.execute(
    `INSERT INTO mirror_sync_checkpoints (store_id, source_env, last_applied_seq, snapshot_completed, last_synced_at, last_error)
     VALUES (?, ?, ?, 1, UTC_TIMESTAMP(3), NULL)
     ON DUPLICATE KEY UPDATE
       last_applied_seq = GREATEST(last_applied_seq, VALUES(last_applied_seq)),
       last_synced_at = UTC_TIMESTAMP(3),
       last_error = NULL`,
    [storeId, sourceEnv, Number(evt.seq_id)]
  );

  return { status: 'applied', seqId: Number(evt.seq_id) };
}

export async function applyEventBatch(conn, storeId, events, sourceEnv = 'supabase') {
  const results = [];
  const ackIds = [];
  let maxSeq = 0;

  await conn.beginTransaction();
  try {
    for (const evt of events) {
      const outcome = await applyEventSingle(conn, storeId, evt, sourceEnv);
      results.push(outcome);
      ackIds.push(evt.event_id);
      if (Number(evt.seq_id) > maxSeq) maxSeq = Number(evt.seq_id);
    }
    await conn.commit();
    return { results, ackIds, maxSeq, deadLettered: [] };
  } catch (batchErr) {
    await conn.rollback();
    if (!PERMANENT_MYSQL_ERRORS.has(batchErr?.code)) {
      throw batchErr;
    }
    // Isolate offending malformed payload row into mirror_failed_events so healthy events commit
    const deadLettered = [];
    for (const evt of events) {
      await conn.beginTransaction();
      try {
        const outcome = await applyEventSingle(conn, storeId, evt, sourceEnv);
        await conn.commit();
        results.push(outcome);
        ackIds.push(evt.event_id);
        if (Number(evt.seq_id) > maxSeq) maxSeq = Number(evt.seq_id);
      } catch (singleErr) {
        await conn.rollback();
        if (!PERMANENT_MYSQL_ERRORS.has(singleErr?.code)) {
          throw singleErr;
        }
        await conn.execute(
          `INSERT INTO mirror_failed_events (event_id, seq_id, store_id, entity_type, record_id, op, payload, error_message, retry_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE
             error_message = VALUES(error_message),
             retry_count = retry_count + 1,
             resolved_at = NULL,
             failed_at = UTC_TIMESTAMP(3)`,
          [
            evt.event_id,
            Number(evt.seq_id),
            storeId,
            evt.entity_type,
            evt.record_id,
            evt.op,
            jsonCol(evt.payload),
            String(singleErr.message || 'Permanent mirror apply error').slice(0, 1000),
          ]
        );
        deadLettered.push(evt.event_id);
        if (Number(evt.seq_id) > maxSeq) maxSeq = Number(evt.seq_id);
      }
    }
    if (maxSeq > 0) {
      await conn.execute(
        `UPDATE mirror_sync_checkpoints SET last_applied_seq = GREATEST(last_applied_seq, ?) WHERE store_id = ?`,
        [maxSeq, storeId]
      );
    }
    return { results, ackIds, maxSeq, deadLettered };
  }
}

export function isPermanentMirrorError(err) {
  return PERMANENT_MYSQL_ERRORS.has(err?.code);
}
