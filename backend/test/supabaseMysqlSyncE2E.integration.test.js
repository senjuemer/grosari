import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import mysql from 'mysql2/promise';

process.env.NODE_ENV = 'test';
process.env.BACKEND_MODE = 'supabase';
process.env.SUPABASE_URL = 'https://dgltkrksphbjwuudpjej.supabase.co';
process.env.CLIENT_ORIGINS = 'http://127.0.0.1:5175';

const [
  { readBackendConfig },
  { createApp },
  { createPgMysqlSyncExecutor },
  { createSyncHttpClient, SyncHttpError },
  { createMirrorPool, runMirrorSyncOnce, reconcileMirrorStore, startMirrorSyncDaemon },
  { applyEventBatch },
] = await Promise.all([
  import('../src/config.js'),
  import('../src/app.js'),
  import('../src/routes/mysqlSyncRouter.js'),
  import('../src/mysqlMirrorWorker/syncHttpClient.js'),
  import('../src/mysqlMirrorWorker/worker.js'),
  import('../src/mysqlMirrorWorker/mysqlMirrorApplier.js'),
]);

const LOCALAPPDATA = process.env.LOCALAPPDATA || '';
const PG_PASS_FILE = path.join(LOCALAPPDATA, 'grosari-pos-sync', 'secrets', 'pg_rehearsal_password.txt');
const MYSQL_WORKER_PASS_FILE = path.join(LOCALAPPDATA, 'grosari-pos-sync', 'secrets', 'mysql_sync_worker_password.txt');
const MYSQL_ROOT_PASS_FILE = path.join(LOCALAPPDATA, 'grosari-pos-local', 'secrets', 'mysql_root_password.txt');
const hasSecretFiles = fs.existsSync(PG_PASS_FILE) && fs.existsSync(MYSQL_WORKER_PASS_FILE) && fs.existsSync(MYSQL_ROOT_PASS_FILE);

async function isPortReachable(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

const mirrorHost = process.env.MYSQL_MIRROR_HOST || '127.0.0.1';
const mirrorPort = Number(process.env.MYSQL_MIRROR_PORT || 3307);
const hasInfra = hasSecretFiles && (await isPortReachable(mirrorHost, mirrorPort));

async function connResetCheck(pool, storeId) {
  return pool.execute(`SELECT last_applied_seq FROM mirror_sync_checkpoints WHERE store_id = ?`, [storeId]);
}

describe('M15 Supabase-PostgreSQL -> Express -> MySQL Mirror E2E', { skip: !hasInfra }, () => {
  let pgPool = null;
  let mirrorPool = null;
  let httpServer = null;
  let activeDaemons = [];
  let ctx = {};
  let localBaseline = { products: 0, sales: 0 };
  const testImagesDir = path.join(LOCALAPPDATA, 'grosari-pos-sync', 'mirror-images-test');

  async function asUser(uid, fn) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [uid]);
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  before(async () => {
    const pgPassword = fs.readFileSync(PG_PASS_FILE, 'utf8').trim();
    const mysqlWorkerPassword = fs.readFileSync(MYSQL_WORKER_PASS_FILE, 'utf8').trim();
    const mysqlRootPassword = fs.readFileSync(MYSQL_ROOT_PASS_FILE, 'utf8').trim();

    pgPool = new pg.Pool({
      host: '127.0.0.1',
      port: 55433,
      user: 'postgres',
      password: pgPassword,
      database: 'm10_rehearsal',
      max: 8,
      connectionTimeoutMillis: 10000,
    });

    mirrorPool = createMirrorPool({
      host: '127.0.0.1',
      port: 3307,
      user: 'grosari_sync_worker',
      password: mysqlWorkerPassword,
      database: 'grosari_pos_mirror',
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: 10000,
      charset: 'utf8mb4',
    });

    // Snapshot grosari_pos_local before the run: it may hold real local data, so the
    // isolation check compares against this baseline instead of assuming an empty database.
    const baselineConn = await mysql.createConnection({
      host: '127.0.0.1',
      port: 3307,
      user: 'root',
      password: mysqlRootPassword,
      database: 'grosari_pos_local',
      connectTimeout: 10000,
    });
    try {
      const [[baseProducts]] = await baselineConn.execute(`SELECT COUNT(*) AS cnt FROM products`);
      const [[baseSales]] = await baselineConn.execute(`SELECT COUNT(*) AS cnt FROM sales`);
      localBaseline = { products: Number(baseProducts.cnt), sales: Number(baseSales.cnt) };
    } finally {
      await baselineConn.end();
    }

    const rootMysql = await mysql.createConnection({
      host: '127.0.0.1',
      port: 3307,
      user: 'root',
      password: mysqlRootPassword,
      database: 'grosari_pos_mirror',
      connectTimeout: 10000,
    });
    try {
      const resetOrder = [
        'mirror_failed_events', 'mirror_processed_events', 'mirror_entity_versions', 'mirror_sync_checkpoints',
        'sync', 'expenses', 'eload', 'gcash',
        'receipts', 'credit_allocations', 'credit_payments', 'utang',
        'stock', 'payments', 'sale_items', 'sales',
        'customers', 'product_units', 'products',
        'store_memberships', 'stores', 'users', 'roles',
      ];
      for (const table of resetOrder) {
        await rootMysql.execute(`DELETE FROM ${table}`);
      }
    } finally {
      await rootMysql.end();
    }

    const ownerRes = await pgPool.query(
      `SELECT m.store_id, m.user_id, d.id AS device_id
       FROM public.store_memberships m
       JOIN public.stores s ON s.id = m.store_id
       JOIN public.devices d ON d.store_id = m.store_id AND d.user_id = m.user_id
       WHERE m.role = 'owner' AND s.name LIKE 'Tindahan Uno%'
       LIMIT 1`
    );
    assert.ok(ownerRes.rows.length > 0, 'Missing rehearsal Owner / Store 1 fixture in m10_rehearsal');
    const { store_id: store1, user_id: owner1, device_id: ownerDevice } = ownerRes.rows[0];

    const cashierRes = await pgPool.query(
      `SELECT m.user_id, d.id AS device_id
       FROM public.store_memberships m
       JOIN public.devices d ON d.store_id = m.store_id AND d.user_id = m.user_id
       WHERE m.store_id = $1 AND m.role = 'cashier' LIMIT 1`,
      [store1]
    );
    assert.ok(cashierRes.rows.length > 0, 'Missing rehearsal Cashier fixture in m10_rehearsal');
    const { user_id: cashier1, device_id: cashierDevice } = cashierRes.rows[0];

    const store2 = (await pgPool.query(`SELECT id FROM public.stores WHERE id <> $1 LIMIT 1`, [store1])).rows[0].id;

    const issued = await asUser(owner1, async (c) => {
      const r = await c.query(`SELECT public.create_mysql_sync_client($1, 'M15 E2E Worker', 30) AS info`, [store1]);
      return r.rows[0].info;
    });

    const cfg = readBackendConfig({
      BACKEND_MODE: 'supabase',
      SUPABASE_URL: 'https://dgltkrksphbjwuudpjej.supabase.co',
      NODE_ENV: 'test',
      CLIENT_ORIGINS: 'http://127.0.0.1:5175',
    });
    const app = createApp({
      ...cfg,
      mysqlSyncExecutor: createPgMysqlSyncExecutor(pgPool),
    });
    httpServer = app.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');
    const apiBaseUrl = `http://127.0.0.1:${httpServer.address().port}/api`;
    const syncClient = createSyncHttpClient({ apiBaseUrl, syncToken: issued.token, timeoutMs: 15000 });

    fs.rmSync(testImagesDir, { recursive: true, force: true });
    ctx = {
      mysqlRootPassword,
      store1,
      store2,
      owner1,
      ownerDevice,
      cashier1,
      cashierDevice,
      issued,
      apiBaseUrl,
      syncClient,
      workerConfig: {
        storeId: store1,
        syncToken: issued.token,
        sourceEnv: 'supabase',
        batchLimit: 50,
        pollIntervalMs: 300,
        retryBaseMs: 100,
        retryMaxMs: 500,
        imagesDir: testImagesDir,
        apiBaseUrl,
      },
    };
  });

  after(async () => {
    for (const daemon of activeDaemons) {
      await daemon.stop().catch(() => {});
    }
    activeDaemons = [];
    fs.rmSync(testImagesDir, { recursive: true, force: true });
    if (httpServer) {
      httpServer.close();
      httpServer.closeAllConnections?.();
      await once(httpServer, 'close').catch(() => {});
    }
    if (mirrorPool) await mirrorPool.end().catch(() => {});
    if (pgPool) await pgPool.end().catch(() => {});
  });

  test('Group 1: Database connectivity and readiness', { timeout: 60000 }, async () => {
    const pgPing = await pgPool.query('SELECT current_database() AS db, 1 AS ok');
    assert.equal(pgPing.rows[0].ok, 1);

    const [[mysqlPing]] = await mirrorPool.execute('SELECT DATABASE() AS db, 1 AS ok');
    assert.equal(mysqlPing.db, 'grosari_pos_mirror');
    assert.equal(mysqlPing.ok, 1);

    const health = await fetch(`${ctx.apiBaseUrl}/health`);
    assert.equal(health.status, 200);

    const [userCols] = await mirrorPool.query('SHOW COLUMNS FROM users');
    assert.ok(!userCols.some((c) => /password|token|secret/i.test(c.Field)), 'Mirror users must omit secrets/hashes');
  });

  test('Group 3: Initial snapshot and existing-data import', { timeout: 60000 }, async () => {
    const downloadedPaths = [];
    const snapSync = await runMirrorSyncOnce({
      config: ctx.workerConfig,
      pool: mirrorPool,
      syncClient: ctx.syncClient,
      imageDownloader: async (imgPath) => {
        downloadedPaths.push(imgPath);
        return Buffer.from('fake-jpeg-bytes');
      },
    });
    assert.equal(snapSync.snapshotApplied, true);
    assert.ok(downloadedPaths.length >= 2, 'Snapshot image_path files should download cleanly');
    for (const p of downloadedPaths) {
      assert.ok(fs.existsSync(path.join(testImagesDir, p)), `Expected image file at ${p}`);
    }

    const recInitial = await reconcileMirrorStore({ pool: mirrorPool, syncClient: ctx.syncClient, storeId: ctx.store1 });
    assert.equal(recInitial.matched, true, `Initial reconcile failed: ${JSON.stringify(recInitial.discrepancies)}`);
  });

  test('Group 2: Supabase-to-MySQL synchronization and concurrency across modules', { timeout: 60000 }, async () => {
    const pcUnitId = (await pgPool.query(`SELECT id FROM public.units_of_measure WHERE store_id = $1 AND code = 'pc' LIMIT 1`, [ctx.store1])).rows[0].id;
    const cust1Id = (await pgPool.query(`SELECT id FROM public.customers WHERE store_id = $1 ORDER BY created_at LIMIT 1`, [ctx.store1])).rows[0].id;
    const uniqueSuffix = Date.now();

    const createdProd = await asUser(ctx.owner1, async (c) => {
      const res = (await c.query(
        `SELECT public.create_product($1, $2::jsonb) AS p`,
        [ctx.store1, JSON.stringify({
          name: 'M15 Milo Sachet',
          category_name: 'Beverages',
          sku: `M15-MILO-${uniqueSuffix}`,
          purchase_cost: 9.50,
          selling_price: 14.00,
          base_unit_id: pcUnitId,
          reorder_level: 4,
          initial_quantity: 5,
          barcode: `4800${String(uniqueSuffix).slice(-9)}`,
          image_path: `${ctx.store1}/m15-milo-${uniqueSuffix}/photo.jpg`,
        })]
      )).rows[0].p;
      await c.query(
        `SELECT public.update_product($1, $2, $3::jsonb)`,
        [ctx.store1, res.product_id, JSON.stringify({
          variant_id: res.variant_id,
          name: 'M15 Milo Champion Sachet',
          category_name: 'Beverages',
          sku: `M15-MILO-${uniqueSuffix}`,
          base_unit_id: pcUnitId,
          reorder_level: 4,
          purchase_cost: 9.75,
          selling_price: 15.00,
          barcode: `4800${String(uniqueSuffix).slice(-9)}`,
        })]
      );
      await c.query(`SELECT public.set_product_extra_fields($1, $2, 'Nestle PH', '2028-01-15')`, [ctx.store1, res.product_id]);
      return res;
    });
    ctx.createdProd = createdProd;

    // Concurrent POS checkouts against 5 stock -> strictly 1 succeeds, 1 hits STOCK_CONFLICT
    const [saleWin, saleLose] = await Promise.allSettled([
      asUser(ctx.cashier1, async (c) => (await c.query(
        `SELECT public.complete_sale($1, $2, $3, $4::jsonb) AS r`,
        [ctx.store1, ctx.cashierDevice, crypto.randomUUID(), JSON.stringify({
          items: [{ unit_id: createdProd.product_unit_id, quantity: 3, expected_price: 15.00 }],
          payment_method: 'cash', tendered: 50,
        })]
      )).rows[0].r),
      asUser(ctx.owner1, async (c) => (await c.query(
        `SELECT public.complete_sale($1, $2, $3, $4::jsonb) AS r`,
        [ctx.store1, ctx.ownerDevice, crypto.randomUUID(), JSON.stringify({
          items: [{ unit_id: createdProd.product_unit_id, quantity: 3, expected_price: 15.00 }],
          payment_method: 'cash', tendered: 50,
        })]
      )).rows[0].r),
    ]);
    assert.equal([saleWin, saleLose].filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = [saleWin, saleLose].filter((r) => r.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /STOCK_CONFLICT/i);

    const archivedCandidate = await asUser(ctx.owner1, async (c) => {
      const ap = (await c.query(
        `SELECT public.create_product($1, $2::jsonb) AS p`,
        [ctx.store1, JSON.stringify({
          name: 'M15 Temp Item', category_name: 'Others', sku: `M15-TMP-${uniqueSuffix}`,
          purchase_cost: 5, selling_price: 8, base_unit_id: pcUnitId, reorder_level: 1, initial_quantity: 2,
        })]
      )).rows[0].p;
      await c.query(`SELECT public.archive_product($1, $2)`, [ctx.store1, ap.product_id]);
      await c.query(
        `SELECT public.complete_sale($1, $2, $3, $4::jsonb)`,
        [ctx.store1, ctx.ownerDevice, crypto.randomUUID(), JSON.stringify({
          items: [{ unit_id: createdProd.product_unit_id, quantity: 1, expected_price: 15.00 }],
          payment_method: 'credit', customer_id: cust1Id, due_on: '2026-12-31', initial_payment: 5, tendered: 5,
        })]
      );
      await c.query(
        `SELECT public.collect_credit($1, $2, $3, $4::jsonb)`,
        [ctx.store1, ctx.ownerDevice, crypto.randomUUID(), JSON.stringify({ customer_id: cust1Id, amount: 5.00, method: 'cash' })]
      );
      await c.query(
        `SELECT public.record_gcash_transaction($1, $2, $3::jsonb)`,
        [ctx.store1, crypto.randomUUID(), JSON.stringify({ kind: 'cash_in', customer_name: 'M15 Test', phone: '09171230000', principal: 250, service_fee: 10, reference: `REF-${uniqueSuffix}` })]
      );
      await c.query(
        `SELECT public.record_eload_transaction($1, $2, $3::jsonb)`,
        [ctx.store1, crypto.randomUUID(), JSON.stringify({ network: 'TNT', mobile_number: '09191234567', amount: 30, cost: 28.50, reference: `LD-${uniqueSuffix}` })]
      );
      await c.query(
        `SELECT public.record_store_expense($1, $2, $3::jsonb)`,
        [ctx.store1, crypto.randomUUID(), JSON.stringify({ category: 'Ice', description: 'Store cooler ice', amount: 75 })]
      );
      return ap;
    });

    await assert.rejects(
      () => asUser(ctx.owner1, (c) => c.query(
        `SELECT public.record_gcash_transaction($1, $2, $3::jsonb)`,
        [ctx.store1, crypto.randomUUID(), JSON.stringify({ kind: 'cash_in', customer_name: 'Dup', phone: '09171230000', principal: 100, service_fee: 5, reference: ` ref-${uniqueSuffix} ` })]
      )),
      /DUPLICATE|reference/i
    );

    const catchUp = await runMirrorSyncOnce({
      config: ctx.workerConfig,
      pool: mirrorPool,
      syncClient: ctx.syncClient,
      imageDownloader: async () => Buffer.from('img'),
    });
    assert.ok(catchUp.eventsApplied > 0);
    assert.equal(catchUp.deadLettered, 0);

    const [[miloMysql]] = await mirrorPool.execute(`SELECT name, selling_price, supplier FROM products WHERE id = ?`, [createdProd.product_id]);
    assert.equal(miloMysql.name, 'M15 Milo Champion Sachet');
    assert.equal(Number(miloMysql.selling_price), 15);
    assert.equal(miloMysql.supplier, 'Nestle PH');

    const [[archMysql]] = await mirrorPool.execute(`SELECT status, archived_at FROM products WHERE id = ?`, [archivedCandidate.product_id]);
    assert.equal(archMysql.status, 'archived');
    assert.ok(archMysql.archived_at !== null);
  });

  test('Group 4: Duplicate event prevention, crash replay, stale version rejection, and dead-letter isolation', { timeout: 60000 }, async () => {
    const unitId = ctx.createdProd?.product_unit_id
      || (await pgPool.query(`SELECT id FROM public.product_units WHERE store_id = $1 AND archived_at IS NULL LIMIT 1`, [ctx.store1])).rows[0].id;
    const prodId = ctx.createdProd?.product_id
      || (await pgPool.query(`SELECT id FROM public.products WHERE store_id = $1 LIMIT 1`, [ctx.store1])).rows[0].id;

    await asUser(ctx.cashier1, (c) => c.query(
      `SELECT public.complete_sale($1, $2, $3, $4::jsonb)`,
      [ctx.store1, ctx.cashierDevice, crypto.randomUUID(), JSON.stringify({
        items: [{ unit_id: unitId, quantity: 1, expected_price: 15.00 }],
        payment_method: 'cash', tendered: 20,
      })]
    ));

    const ackFailClient = {
      ...ctx.syncClient,
      ackEvents: async () => { throw new Error('Simulated crash before /ack'); },
    };
    const commitRun = await runMirrorSyncOnce({ config: ctx.workerConfig, pool: mirrorPool, syncClient: ackFailClient });
    assert.ok(commitRun.eventsApplied > 0);

    const pullAfterCommit = await ctx.syncClient.pullEvents({ storeId: ctx.store1, afterSeq: 0, limit: 500 });
    const conn = await mirrorPool.getConnection();
    try {
      const [[beforeCp]] = await conn.execute(`SELECT last_applied_seq FROM mirror_sync_checkpoints WHERE store_id = ?`, [ctx.store1]);
      const preSeq = Number(beforeCp?.last_applied_seq || 0);

      const replayRes = await applyEventBatch(conn, ctx.store1, pullAfterCommit.events.slice(-10), 'supabase');
      assert.ok(replayRes.results.every((r) => r.status === 'duplicate_skipped'));

      const staleId = crypto.randomUUID();
      const staleBatch = await applyEventBatch(conn, ctx.store1, [{
        event_id: staleId,
        seq_id: preSeq + 1000,
        entity_type: 'products',
        record_id: prodId,
        op: 'UPDATE',
        record_version: 1,
        payload: { id: prodId, store_id: ctx.store1, name: 'STALE REGRESSION', selling_price: 1.00 },
      }], 'supabase');
      assert.equal(staleBatch.results[0].status, 'stale_version_skipped');

      const badEventId = crypto.randomUUID();
      const dlRes = await applyEventBatch(conn, ctx.store1, [{
        event_id: badEventId,
        seq_id: preSeq + 1001,
        entity_type: 'products',
        record_id: prodId,
        op: 'UPDATE',
        record_version: Date.now(),
        payload: null,
      }], 'supabase');
      assert.equal(dlRes.deadLettered.length, 1);

      // Clean synthetic test artifacts and restore exact checkpoint seq_id
      await conn.execute(`DELETE FROM mirror_processed_events WHERE event_id = ?`, [staleId]);
      await conn.execute(`DELETE FROM mirror_failed_events WHERE event_id = ?`, [badEventId]);
      await conn.execute(`UPDATE mirror_sync_checkpoints SET last_applied_seq = ? WHERE store_id = ?`, [preSeq, ctx.store1]);
    } finally {
      conn.release();
    }
  });

  test('Group 5: Offline recovery and retry without blocking cloud writes', { timeout: 60000 }, async () => {
    const deadPool = createMirrorPool({
      host: '127.0.0.1',
      port: 39999,
      user: 'grosari_sync_worker',
      password: 'bad',
      database: 'grosari_pos_mirror',
      connectTimeout: 300,
    });
    let daemon = null;
    try {
      const outageExp = await asUser(ctx.owner1, async (c) => (await c.query(
        `SELECT public.record_store_expense($1, $2, $3::jsonb) AS r`,
        [ctx.store1, crypto.randomUUID(), JSON.stringify({ category: 'Water', description: 'Outage test', amount: 60 })]
      )).rows[0].r);
      assert.equal(outageExp.status, 'applied');

      const errorsSeen = [];
      daemon = startMirrorSyncDaemon({
        config: ctx.workerConfig,
        pool: deadPool,
        syncClient: ctx.syncClient,
        onError: (e) => errorsSeen.push(e),
      });
      activeDaemons.push(daemon);
      await new Promise((r) => setTimeout(r, 450));
      await daemon.stop();
      assert.ok(errorsSeen.length >= 1, 'Worker should report exponential backoff retry while MySQL is down');

      const catchUp = await runMirrorSyncOnce({ config: ctx.workerConfig, pool: mirrorPool, syncClient: ctx.syncClient });
      assert.ok(catchUp.eventsApplied >= 1);

      // Verify unrecoverable pruned checkpoint triggers automatic fresh snapshot cleanly without infinite loops
      const [[curCp]] = await connResetCheck(mirrorPool, ctx.store1);
      const savedPruneSeq = Number(curCp.last_applied_seq || 0);
      assert.ok(savedPruneSeq > 1);
      await mirrorPool.execute(`UPDATE mirror_sync_checkpoints SET last_applied_seq = ? WHERE store_id = ?`, [savedPruneSeq - 1, ctx.store1]);
      await pgPool.query(`UPDATE private.mysql_sync_outbox_state SET pruned_through_seq = $1 WHERE id = true`, [savedPruneSeq]);
      const refreshRun = await runMirrorSyncOnce({ config: ctx.workerConfig, pool: mirrorPool, syncClient: ctx.syncClient });
      assert.equal(refreshRun.snapshotApplied, true, 'Stale checkpoint < pruned_through_seq must trigger automatic fresh snapshot');
      await pgPool.query(`UPDATE private.mysql_sync_outbox_state SET pruned_through_seq = 0 WHERE id = true`);
    } finally {
      if (daemon) await daemon.stop().catch(() => {});
      await deadPool.end().catch(() => {});
    }
  });

  test('Group 6: Transaction consistency, reconciliation, and local DB isolation', { timeout: 60000 }, async () => {
    const recFinal = await reconcileMirrorStore({ pool: mirrorPool, syncClient: ctx.syncClient, storeId: ctx.store1 });
    assert.equal(recFinal.matched, true, `Reconciliation mismatch: ${JSON.stringify(recFinal.discrepancies)}`);
    assert.equal(recFinal.discrepancies.length, 0);

    const [balRows] = await mirrorPool.query(`SELECT * FROM v_customer_balances WHERE store_id = ?`, [ctx.store1]);
    const [finRows] = await mirrorPool.query(`SELECT * FROM v_financial_summaries WHERE store_id = ?`, [ctx.store1]);
    const [lowRows] = await mirrorPool.query(`SELECT * FROM v_low_stock_alerts WHERE store_id = ?`, [ctx.store1]);
    const [dailyRows] = await mirrorPool.query(`SELECT * FROM v_daily_sales_summaries WHERE store_id = ?`, [ctx.store1]);
    assert.ok(balRows.length >= 3);
    assert.equal(finRows.length, 1);
    assert.ok(lowRows.length >= 1);
    assert.ok(dailyRows.length >= 1);

    const localCheck = await mysql.createConnection({
      host: '127.0.0.1',
      port: 3307,
      user: 'root',
      password: ctx.mysqlRootPassword,
      database: 'grosari_pos_local',
      connectTimeout: 10000,
    });
    try {
      const [[localProducts]] = await localCheck.execute(`SELECT COUNT(*) AS cnt FROM products`);
      const [[localSales]] = await localCheck.execute(`SELECT COUNT(*) AS cnt FROM sales`);
      assert.equal(Number(localProducts.cnt), localBaseline.products, 'grosari_pos_local must remain untouched');
      assert.equal(Number(localSales.cnt), localBaseline.sales, 'grosari_pos_local must remain untouched');
    } finally {
      await localCheck.end();
    }
  });

  test('Group 7: Security, scoped access control, and revocation', { timeout: 60000 }, async () => {
    const unauth = await fetch(`${ctx.apiBaseUrl}/mysql-sync/snapshot?storeId=${ctx.store1}`);
    assert.equal(unauth.status, 401);

    await assert.rejects(
      () => ctx.syncClient.beginSnapshot(ctx.store2),
      (e) => e instanceof SyncHttpError && e.status === 403
    );

    await asUser(ctx.owner1, (c) => c.query(`SELECT public.revoke_mysql_sync_client($1, $2)`, [ctx.store1, ctx.issued.client_id]));
    await assert.rejects(
      () => ctx.syncClient.pullEvents({ storeId: ctx.store1, afterSeq: 0 }),
      (e) => e instanceof SyncHttpError && e.status === 403
    );
  });
});
