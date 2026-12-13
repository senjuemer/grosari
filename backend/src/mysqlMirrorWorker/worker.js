import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { createSyncHttpClient, SyncHttpError } from './syncHttpClient.js';
import { applySnapshot, applyEventBatch, applyEventSingle } from './mysqlMirrorApplier.js';
import { reconcileMirrorStore } from './reconcile.js';

export function createMirrorPool(mysqlConfig) {
  return mysql.createPool(mysqlConfig);
}

async function mirrorProductImageIfConfigured({ imagePath, imagesDir, imageDownloader }) {
  if (!imagePath || !imagesDir || !imageDownloader) return;
  const normalized = String(imagePath).replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) return;
  const targetFile = path.join(imagesDir, normalized);
  try {
    await fs.access(targetFile);
    return;
  } catch {
    /* file does not exist yet; proceed to download */
  }
  const bytes = await imageDownloader(normalized);
  if (!bytes || bytes.length === 0) return;
  await fs.mkdir(path.dirname(targetFile), { recursive: true });
  await fs.writeFile(targetFile, bytes);
}

export async function runMirrorSyncOnce({ config, pool, syncClient, imageDownloader = null }) {
  if (!config.storeId) throw new Error('SYNC_STORE_ID is required.');
  if (!config.syncToken) throw new Error('SYNC_CLIENT_TOKEN is required.');

  const conn = await pool.getConnection();
  let snapshotApplied = false;
  let totalEventsApplied = 0;
  let totalSkipped = 0;
  let totalDeadLettered = 0;
  let latestCheckpoint = 0;

  try {
    const [cpRows] = await conn.execute(
      `SELECT last_applied_seq, snapshot_completed FROM mirror_sync_checkpoints WHERE store_id = ?`,
      [config.storeId]
    );
    let checkpoint = cpRows[0];
    let afterSeq = Number(checkpoint?.last_applied_seq || 0);

    if (!checkpoint || !checkpoint.snapshot_completed) {
      const snapshot = await syncClient.beginSnapshot(config.storeId);
      const snapResult = await applySnapshot(conn, config.storeId, snapshot, config.sourceEnv);
      snapshotApplied = true;
      afterSeq = snapResult.snapshotSeq;
      latestCheckpoint = afterSeq;

      const products = Array.isArray(snapshot?.data?.products) ? snapshot.data.products : [];
      for (const p of products) {
        if (p?.image_path) {
          try {
            await mirrorProductImageIfConfigured({
              imagePath: p.image_path,
              imagesDir: config.imagesDir,
              imageDownloader,
            });
          } catch {
            // Storage image caching failure never aborts committed DB synchronization
          }
        }
      }
    }

    let pendingMore = true;
    let snapshotRefreshedForPrune = false;
    while (pendingMore) {
      const pull = await syncClient.pullEvents({
        storeId: config.storeId,
        afterSeq,
        limit: config.batchLimit,
      });
      if (pull?.snapshot_required) {
        if (snapshotRefreshedForPrune) {
          throw new Error('Snapshot refresh loop detected after pruned checkpoint.');
        }
        snapshotRefreshedForPrune = true;
        const refreshedSnap = await syncClient.beginSnapshot(config.storeId);
        const snapRes = await applySnapshot(conn, config.storeId, refreshedSnap, config.sourceEnv);
        snapshotApplied = true;
        afterSeq = Math.max(snapRes.snapshotSeq, Number(pull.pruned_through_seq || 0));
        latestCheckpoint = Math.max(latestCheckpoint, afterSeq);
        continue;
      }
      const events = Array.isArray(pull?.events) ? pull.events : [];
      if (events.length === 0) {
        pendingMore = false;
        break;
      }

      const batchResult = await applyEventBatch(conn, config.storeId, events, config.sourceEnv);
      for (const r of batchResult.results) {
        if (r.status === 'applied') totalEventsApplied += 1;
        else totalSkipped += 1;
      }
      totalDeadLettered += batchResult.deadLettered.length;

      for (const evt of events) {
        if (evt.entity_type === 'products' && evt.payload?.image_path) {
          try {
            await mirrorProductImageIfConfigured({
              imagePath: evt.payload.image_path,
              imagesDir: config.imagesDir,
              imageDownloader,
            });
          } catch {
            // Non-blocking storage download
          }
        }
      }

      if (batchResult.maxSeq > 0) {
        afterSeq = batchResult.maxSeq;
        latestCheckpoint = Math.max(latestCheckpoint, batchResult.maxSeq);
      }

      if (batchResult.ackIds.length > 0) {
        try {
          await syncClient.ackEvents({
            storeId: config.storeId,
            eventIds: batchResult.ackIds,
            checkpointSeq: batchResult.maxSeq,
          });
        } catch {
          // Local MySQL commit & checkpoint succeeded; /ack retries cleanly on next cycle
        }
      }

      pendingMore = events.length >= config.batchLimit && Number(pull?.pending_count || 0) > events.length;
    }

    const [[finalCp]] = await conn.execute(
      `SELECT last_applied_seq, last_synced_at, snapshot_completed FROM mirror_sync_checkpoints WHERE store_id = ?`,
      [config.storeId]
    );
    return {
      status: 'ok',
      storeId: config.storeId,
      snapshotApplied,
      eventsApplied: totalEventsApplied,
      eventsSkipped: totalSkipped,
      deadLettered: totalDeadLettered,
      checkpointSeq: Number(finalCp?.last_applied_seq || latestCheckpoint),
      lastSyncedAt: finalCp?.last_synced_at || null,
    };
  } finally {
    conn.release();
  }
}

export async function getMirrorWorkerStatus({ pool, storeId }) {
  const conn = await pool.getConnection();
  try {
    const [cpRows] = await conn.execute(
      `SELECT * FROM mirror_sync_checkpoints WHERE store_id = ?`,
      [storeId]
    );
    const [[processed]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM mirror_processed_events WHERE store_id = ?`,
      [storeId]
    );
    const [[failed]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM mirror_failed_events WHERE store_id = ? AND resolved_at IS NULL`,
      [storeId]
    );
    return {
      storeId,
      checkpoint: cpRows[0] || null,
      processedEventsCount: Number(processed?.cnt || 0),
      unresolvedFailedCount: Number(failed?.cnt || 0),
    };
  } finally {
    conn.release();
  }
}

export async function retryFailedMirrorEvents({ pool, storeId, sourceEnv = 'supabase' }) {
  const conn = await pool.getConnection();
  let resolved = 0;
  let remaining = 0;
  try {
    const [rows] = await conn.execute(
      `SELECT * FROM mirror_failed_events WHERE store_id = ? AND resolved_at IS NULL ORDER BY seq_id ASC`,
      [storeId]
    );
    for (const row of rows) {
      const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
      await conn.beginTransaction();
      try {
        await applyEventSingle(conn, storeId, {
          event_id: row.event_id,
          seq_id: row.seq_id,
          entity_type: row.entity_type,
          record_id: row.record_id,
          op: row.op,
          record_version: Math.max(1, Date.now()),
          payload,
        }, sourceEnv);
        await conn.execute(
          `UPDATE mirror_failed_events SET resolved_at = UTC_TIMESTAMP(3) WHERE event_id = ?`,
          [row.event_id]
        );
        await conn.commit();
        resolved += 1;
      } catch (err) {
        await conn.rollback();
        await conn.execute(
          `UPDATE mirror_failed_events SET retry_count = retry_count + 1, error_message = ? WHERE event_id = ?`,
          [String(err.message || 'Retry failed').slice(0, 1000), row.event_id]
        );
        remaining += 1;
      }
    }
    return { storeId, resolved, remaining };
  } finally {
    conn.release();
  }
}

export function startMirrorSyncDaemon({ config, pool: externalPool = null, syncClient: externalClient = null, onCycle = null, onError = null }) {
  const pool = externalPool || createMirrorPool(config.mysql);
  const syncClient = externalClient || createSyncHttpClient({
    apiBaseUrl: config.apiBaseUrl,
    syncToken: config.syncToken,
  });

  let stopped = false;
  let timer = null;
  let consecutiveFailures = 0;
  let activeTick = null;

  async function runTick() {
    if (stopped) return;
    let delay = config.pollIntervalMs;
    try {
      const result = await runMirrorSyncOnce({ config, pool, syncClient });
      consecutiveFailures = 0;
      if (onCycle) onCycle(result);
    } catch (err) {
      consecutiveFailures += 1;
      if (err instanceof SyncHttpError && (err.status === 401 || err.status === 403)) {
        delay = config.retryMaxMs;
      } else {
        delay = Math.min(config.retryMaxMs, config.retryBaseMs * Math.pow(2, Math.min(consecutiveFailures - 1, 6)));
      }
      if (onError) onError({ error: err.message, status: err.status || null, consecutiveFailures, nextRetryMs: delay });
    }
    if (!stopped) {
      timer = setTimeout(scheduleTick, delay);
    }
  }

  function scheduleTick() {
    if (stopped) return;
    activeTick = runTick().finally(() => {
      activeTick = null;
    });
  }

  timer = setTimeout(scheduleTick, 0);

  return {
    async stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeTick) {
        await Promise.race([
          activeTick.catch(() => {}),
          new Promise((r) => setTimeout(r, 5000)),
        ]);
      }
      if (!externalPool) await pool.end();
    },
  };
}

export { reconcileMirrorStore };
