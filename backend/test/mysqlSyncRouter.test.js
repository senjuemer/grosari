import assert from 'node:assert/strict';
import { once } from 'node:events';
import { describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.BACKEND_MODE = 'supabase';
process.env.SUPABASE_URL = 'https://dgltkrksphbjwuudpjej.supabase.co';
process.env.CLIENT_ORIGINS = 'http://localhost:5173';

const [{ readBackendConfig }, { createApp }] = await Promise.all([
  import('../src/config.js'),
  import('../src/app.js'),
]);

async function withServer(runtimeOverrides, fn) {
  const config = readBackendConfig({
    BACKEND_MODE: 'supabase',
    SUPABASE_URL: 'https://dgltkrksphbjwuudpjej.supabase.co',
    NODE_ENV: 'test',
    CLIENT_ORIGINS: 'http://localhost:5173',
  });
  const app = createApp({ ...config, ...runtimeOverrides });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
    await fn(baseUrl);
  } finally {
    server.close();
    server.closeAllConnections?.();
    await once(server, 'close');
  }
}

describe('mysqlSyncRouter security & contract', () => {
  test('rejects missing/short bearer tokens with 401 and cross-store/revoked errors with 403', async () => {
    const storeId = '11111111-1111-4111-8111-111111111111';
    const otherStore = '22222222-2222-4222-8222-222222222222';
    const validToken = `gsync_${'a'.repeat(64)}`;

    const mockExecutor = {
      async beginSnapshot({ storeId: s }) {
        if (s === otherStore) {
          const e = new Error('Store scope denied for this sync client');
          e.code = '42501';
          throw e;
        }
        return { store_id: s, snapshot_seq: 10, data: {} };
      },
      async pullEvents({ storeId: s }) {
        return { store_id: s, after_seq: 10, pending_count: 0, events: [] };
      },
      async ackEvents({ checkpointSeq }) {
        return { acked_count: 1, checkpoint_seq: checkpointSeq };
      },
      async reconcileSummary({ storeId: s }) {
        return { store_id: s, counts: {}, totals: {} };
      },
    };

    await withServer({ mysqlSyncExecutor: mockExecutor }, async (baseUrl) => {
      const noAuth = await fetch(`${baseUrl}/mysql-sync/snapshot?storeId=${storeId}`);
      assert.equal(noAuth.status, 401);

      const badStore = await fetch(`${baseUrl}/mysql-sync/snapshot?storeId=not-a-uuid`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      assert.equal(badStore.status, 400);

      const denied = await fetch(`${baseUrl}/mysql-sync/snapshot?storeId=${otherStore}`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      assert.equal(denied.status, 403);

      const ok = await fetch(`${baseUrl}/mysql-sync/snapshot?storeId=${storeId}`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.equal(body.snapshot_seq, 10);
    });
  });
});
