function toFixed2(v) {
  return Number(v || 0).toFixed(2);
}

function toFixed3(v) {
  return Number(v || 0).toFixed(3);
}

export async function readLocalMirrorSummary(conn, storeId) {
  const tables = [
    'products', 'product_units', 'stock', 'customers', 'sales', 'sale_items',
    'payments', 'receipts', 'utang', 'credit_payments', 'credit_allocations',
    'gcash', 'eload', 'expenses',
  ];
  const counts = {};
  for (const table of tables) {
    const [[row]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM ${table} WHERE store_id = ?`, [storeId]);
    counts[table] = Number(row.cnt || 0);
  }

  const [[totalsRow]] = await conn.execute(
    `SELECT
      COALESCE((SELECT SUM(total) FROM sales WHERE store_id = ? AND status = 'completed'), 0) AS sales_total,
      COALESCE((SELECT SUM(amount) FROM payments WHERE store_id = ? AND status = 'completed'), 0) AS payments_total,
      COALESCE((SELECT SUM(quantity_delta) FROM stock WHERE store_id = ?), 0) AS stock_net_quantity,
      COALESCE((SELECT SUM(principal_amount) FROM utang WHERE store_id = ?), 0) AS utang_principal,
      COALESCE((SELECT SUM(paid_amount) FROM utang WHERE store_id = ?), 0) AS utang_paid,
      COALESCE((SELECT SUM(principal_amount - paid_amount) FROM utang WHERE store_id = ?), 0) AS utang_outstanding,
      COALESCE((SELECT SUM(amount) FROM credit_payments WHERE store_id = ?), 0) AS credit_payments_total,
      COALESCE((SELECT SUM(amount) FROM credit_allocations WHERE store_id = ?), 0) AS credit_allocations_total,
      COALESCE((SELECT SUM(principal_amount) FROM gcash WHERE store_id = ?), 0) AS gcash_principal,
      COALESCE((SELECT SUM(service_fee) FROM gcash WHERE store_id = ?), 0) AS gcash_fees,
      COALESCE((SELECT SUM(total_charged) FROM eload WHERE store_id = ?), 0) AS eload_total,
      COALESCE((SELECT SUM(service_fee) FROM eload WHERE store_id = ?), 0) AS eload_fees,
      COALESCE((SELECT SUM(amount) FROM expenses WHERE store_id = ? AND voided_at IS NULL), 0) AS expenses_total`,
    Array(13).fill(storeId)
  );

  return {
    counts,
    totals: {
      sales_total: Number(totalsRow.sales_total || 0),
      payments_total: Number(totalsRow.payments_total || 0),
      stock_net_quantity: Number(totalsRow.stock_net_quantity || 0),
      utang_principal: Number(totalsRow.utang_principal || 0),
      utang_paid: Number(totalsRow.utang_paid || 0),
      utang_outstanding: Number(totalsRow.utang_outstanding || 0),
      credit_payments_total: Number(totalsRow.credit_payments_total || 0),
      credit_allocations_total: Number(totalsRow.credit_allocations_total || 0),
      gcash_principal: Number(totalsRow.gcash_principal || 0),
      gcash_fees: Number(totalsRow.gcash_fees || 0),
      eload_total: Number(totalsRow.eload_total || 0),
      eload_fees: Number(totalsRow.eload_fees || 0),
      expenses_total: Number(totalsRow.expenses_total || 0),
    },
  };
}

export async function reconcileMirrorStore({ pool, syncClient, storeId }) {
  const conn = await pool.getConnection();
  try {
    const remote = await syncClient.reconcileSummary(storeId);
    const local = await readLocalMirrorSummary(conn, storeId);
    const [[cp]] = await conn.execute(
      `SELECT last_applied_seq FROM mirror_sync_checkpoints WHERE store_id = ?`,
      [storeId]
    );
    const [[failedRow]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM mirror_failed_events WHERE store_id = ? AND resolved_at IS NULL`,
      [storeId]
    );

    const discrepancies = [];
    for (const [k, remoteCount] of Object.entries(remote.counts || {})) {
      const localCount = local.counts[k] ?? 0;
      if (Number(remoteCount) !== Number(localCount)) {
        discrepancies.push({ kind: 'count', key: k, supabase: Number(remoteCount), mysql: Number(localCount) });
      }
    }
    for (const [k, remoteVal] of Object.entries(remote.totals || {})) {
      const localVal = local.totals[k] ?? 0;
      const fmt = k === 'stock_net_quantity' ? toFixed3 : toFixed2;
      if (fmt(remoteVal) !== fmt(localVal)) {
        discrepancies.push({ kind: 'total', key: k, supabase: fmt(remoteVal), mysql: fmt(localVal) });
      }
    }

    const unresolvedFailed = Number(failedRow?.cnt || 0);
    const matched = discrepancies.length === 0 && unresolvedFailed === 0;
    const status = matched ? 'matched' : 'mismatch';

    await conn.execute(
      `INSERT INTO mirror_sync_checkpoints (store_id, last_reconciled_at, last_reconcile_status)
       VALUES (?, UTC_TIMESTAMP(3), ?)
       ON DUPLICATE KEY UPDATE
         last_reconciled_at = UTC_TIMESTAMP(3),
         last_reconcile_status = VALUES(last_reconcile_status)`,
      [storeId, status]
    );

    return {
      storeId,
      matched,
      status,
      boundarySeq: Number(remote.boundary_seq || 0),
      localAppliedSeq: Number(cp?.last_applied_seq || 0),
      unresolvedFailedEvents: unresolvedFailed,
      discrepancies,
      supabase: remote,
      mysql: local,
    };
  } finally {
    conn.release();
  }
}
