import { loadWorkerConfig } from './config.js';
import { createSyncHttpClient } from './syncHttpClient.js';
import {
  createMirrorPool,
  runMirrorSyncOnce,
  getMirrorWorkerStatus,
  retryFailedMirrorEvents,
  reconcileMirrorStore,
  startMirrorSyncDaemon,
} from './worker.js';

const cmd = process.argv[2] || 'once';

async function main() {
  const config = await loadWorkerConfig();

async function main() {
  const pool = createMirrorPool(config.mysql);
  const syncClient = createSyncHttpClient({
    apiBaseUrl: config.apiBaseUrl,
    syncToken: config.syncToken,
  });

  if (cmd === 'worker') {
    console.log(JSON.stringify({ event: 'mirror_worker_starting', storeId: config.storeId, apiBaseUrl: config.apiBaseUrl }));
    const daemon = startMirrorSyncDaemon({
      config,
      pool,
      syncClient,
      onCycle: (res) => {
        if (res.snapshotApplied || res.eventsApplied > 0 || res.deadLettered > 0) {
          console.log(JSON.stringify({ event: 'mirror_sync_cycle', ...res }));
        }
      },
      onError: (info) => console.error(JSON.stringify({ event: 'mirror_sync_retry', ...info })),
    });
    const shutdown = async () => {
      await daemon.stop();
      await pool.end();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  try {
    if (cmd === 'once') {
      const res = await runMirrorSyncOnce({ config, pool, syncClient });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'status') {
      if (!config.storeId) throw new Error('SYNC_STORE_ID is required for status.');
      const res = await getMirrorWorkerStatus({ pool, storeId: config.storeId });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'reconcile') {
      if (!config.storeId) throw new Error('SYNC_STORE_ID is required for reconcile.');
      const res = await reconcileMirrorStore({ pool, syncClient, storeId: config.storeId });
      console.log(JSON.stringify(res, null, 2));
      if (!res.matched) process.exitCode = 2;
    } else if (cmd === 'retry-failed') {
      if (!config.storeId) throw new Error('SYNC_STORE_ID is required for retry-failed.');
      const res = await retryFailedMirrorEvents({ pool, storeId: config.storeId, sourceEnv: config.sourceEnv });
      console.log(JSON.stringify(res, null, 2));
    } else {
      throw new Error(`Unknown command: ${cmd}. Use worker | once | status | reconcile | retry-failed.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ event: 'mirror_cli_error', message: err.message }));
  process.exit(1);
});
