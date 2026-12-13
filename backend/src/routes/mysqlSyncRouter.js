import express from 'express';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractSyncToken(request) {
  const auth = request.get('authorization') || '';
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  const headerToken = request.get('x-sync-token') || '';
  return headerToken.trim();
}

function mapRpcErrorStatus(err) {
  const msg = String(err?.message || '');
  if (err?.code === '42501' || /denied|revoked|expired|inactive|credentials/i.test(msg)) {
    return { status: 403, message: 'Sync access denied, expired, or revoked.' };
  }
  if (err?.code === '22023' || /invalid/i.test(msg)) {
    return { status: 400, message: 'Invalid sync request parameters.' };
  }
  console.error(JSON.stringify({ event: 'mysql_sync_rpc_error', code: err?.code || null, message: msg.slice(0, 200) }));
  return { status: 503, message: 'Sync service temporarily unavailable.' };
}

export function createPgMysqlSyncExecutor(pool) {
  return {
    async beginSnapshot({ rawToken, storeId }) {
      const { rows } = await pool.query('SELECT public.mysql_sync_begin_snapshot($1, $2) AS result', [rawToken, storeId]);
      return rows[0]?.result;
    },
    async pullEvents({ rawToken, storeId, afterSeq, limit }) {
      const { rows } = await pool.query(
        'SELECT public.mysql_sync_pull_events($1, $2, $3, $4) AS result',
        [rawToken, storeId, afterSeq, limit]
      );
      return rows[0]?.result;
    },
    async ackEvents({ rawToken, storeId, eventIds, checkpointSeq }) {
      const { rows } = await pool.query(
        'SELECT public.mysql_sync_ack_events($1, $2, $3::uuid[], $4) AS result',
        [rawToken, storeId, eventIds, checkpointSeq]
      );
      return rows[0]?.result;
    },
    async reconcileSummary({ rawToken, storeId }) {
      const { rows } = await pool.query('SELECT public.mysql_sync_reconcile_summary($1, $2) AS result', [rawToken, storeId]);
      return rows[0]?.result;
    },
  };
}

export function createSupabaseMysqlSyncExecutor({ projectUrl, serviceRoleKey }) {
  const adminClient = createClient(projectUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  async function callRpc(fnName, params) {
    const { data, error } = await adminClient.rpc(fnName, params);
    if (error) {
      const err = new Error(error.message || 'Supabase sync RPC failed');
      err.code = error.code;
      throw err;
    }
    return data;
  }
  return {
    beginSnapshot: ({ rawToken, storeId }) =>
      callRpc('mysql_sync_begin_snapshot', { raw_token: rawToken, target_store: storeId }),
    pullEvents: ({ rawToken, storeId, afterSeq, limit }) =>
      callRpc('mysql_sync_pull_events', {
        raw_token: rawToken,
        target_store: storeId,
        after_seq: afterSeq,
        batch_limit: limit,
      }),
    ackEvents: ({ rawToken, storeId, eventIds, checkpointSeq }) =>
      callRpc('mysql_sync_ack_events', {
        raw_token: rawToken,
        target_store: storeId,
        event_ids: eventIds,
        checkpoint_seq: checkpointSeq,
      }),
    reconcileSummary: ({ rawToken, storeId }) =>
      callRpc('mysql_sync_reconcile_summary', { raw_token: rawToken, target_store: storeId }),
  };
}

function withTimeout(promise, ms = 15000, label = 'Sync RPC') {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out after ${ms}ms`), { code: 'ETIMEDOUT' })), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function resolveMysqlSyncExecutor(runtimeConfig) {
  if (runtimeConfig.mysqlSyncExecutor) return runtimeConfig.mysqlSyncExecutor;
  const cfg = runtimeConfig.mysqlSync || {};
  if (!cfg.enabled) return null;
  if (cfg.pgConnectionString) {
    const pool = new pg.Pool({
      connectionString: cfg.pgConnectionString,
      max: 5,
      connectionTimeoutMillis: 10000,
    });
    const exec = createPgMysqlSyncExecutor(pool);
    exec.close = () => pool.end();
    return exec;
  }
  if (runtimeConfig.supabase?.url && cfg.supabaseServiceRoleKey) {
    return createSupabaseMysqlSyncExecutor({
      projectUrl: runtimeConfig.supabase.url,
      serviceRoleKey: cfg.supabaseServiceRoleKey,
    });
  }
  return null;
}

export function createMysqlSyncRouter({ executor, nodeEnv = 'development' }) {
  const router = express.Router();
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    max: nodeEnv === 'test' ? 5000 : 240,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Sync rate limit exceeded. Retry shortly.' },
  });

  router.use('/mysql-sync', limiter, (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const token = extractSyncToken(request);
    if (!token || token.length < 32) {
      return response.status(401).json({ message: 'Missing or invalid sync client token.' });
    }
    request.syncToken = token;
    return next();
  });

  router.get('/mysql-sync/snapshot', async (request, response) => {
    const storeId = String(request.query.storeId || '').trim();
    if (!UUID_RX.test(storeId)) return response.status(400).json({ message: 'Valid storeId is required.' });
    try {
      const data = await withTimeout(executor.beginSnapshot({ rawToken: request.syncToken, storeId }), 15000, 'beginSnapshot');
      return response.json(data);
    } catch (err) {
      const mapped = mapRpcErrorStatus(err);
      return response.status(mapped.status).json({ message: mapped.message });
    }
  });

  router.get('/mysql-sync/events', async (request, response) => {
    const storeId = String(request.query.storeId || '').trim();
    const afterSeq = Math.max(0, Number.parseInt(String(request.query.afterSeq ?? '0'), 10) || 0);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(request.query.limit ?? '100'), 10) || 100));
    if (!UUID_RX.test(storeId)) return response.status(400).json({ message: 'Valid storeId is required.' });
    try {
      const data = await withTimeout(executor.pullEvents({ rawToken: request.syncToken, storeId, afterSeq, limit }), 15000, 'pullEvents');
      return response.json(data);
    } catch (err) {
      const mapped = mapRpcErrorStatus(err);
      return response.status(mapped.status).json({ message: mapped.message });
    }
  });

  router.post('/mysql-sync/ack', async (request, response) => {
    const storeId = String(request.body?.storeId || '').trim();
    const rawIds = Array.isArray(request.body?.eventIds) ? request.body.eventIds : [];
    const checkpointSeq = Math.max(0, Number(request.body?.checkpointSeq || 0));
    if (!UUID_RX.test(storeId) || rawIds.some((id) => !UUID_RX.test(String(id)))) {
      return response.status(400).json({ message: 'Valid storeId and eventIds are required.' });
    }
    try {
      const data = await withTimeout(
        executor.ackEvents({
          rawToken: request.syncToken,
          storeId,
          eventIds: rawIds,
          checkpointSeq,
        }),
        15000,
        'ackEvents'
      );
      return response.json(data);
    } catch (err) {
      const mapped = mapRpcErrorStatus(err);
      return response.status(mapped.status).json({ message: mapped.message });
    }
  });

  router.get('/mysql-sync/reconcile', async (request, response) => {
    const storeId = String(request.query.storeId || '').trim();
    if (!UUID_RX.test(storeId)) return response.status(400).json({ message: 'Valid storeId is required.' });
    try {
      const data = await withTimeout(executor.reconcileSummary({ rawToken: request.syncToken, storeId }), 15000, 'reconcileSummary');
      return response.json(data);
    } catch (err) {
      const mapped = mapRpcErrorStatus(err);
      return response.status(mapped.status).json({ message: mapped.message });
    }
  });

  return router;
}
