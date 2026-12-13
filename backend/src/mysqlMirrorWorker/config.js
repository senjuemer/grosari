import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

function buildWorkerConfig(env, mysqlPassword, syncToken, syncBaseDir) {
  return {
    apiBaseUrl: String(env.SYNC_API_BASE_URL || 'http://127.0.0.1:5000/api').replace(/\/$/, ''),
    storeId: String(env.SYNC_STORE_ID || '').trim(),
    syncToken,
    sourceEnv: String(env.SYNC_SOURCE_ENV || 'supabase'),
    batchLimit: Math.min(500, Math.max(1, Number(env.SYNC_BATCH_LIMIT || 100))),
    pollIntervalMs: Math.max(500, Number(env.SYNC_POLL_MS || 5000)),
    retryBaseMs: Math.max(250, Number(env.SYNC_RETRY_BASE_MS || 1000)),
    retryMaxMs: Math.max(1000, Number(env.SYNC_RETRY_MAX_MS || 30000)),
    imagesDir: env.SYNC_IMAGES_DIR || path.join(syncBaseDir, 'mirror-images'),
    mysql: {
      host: env.MYSQL_MIRROR_HOST || '127.0.0.1',
      port: Number(env.MYSQL_MIRROR_PORT || 3307),
      user: env.MYSQL_MIRROR_USER || 'grosari_sync_worker',
      password: mysqlPassword,
      database: env.MYSQL_MIRROR_DB || 'grosari_pos_local',
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: Number(env.MYSQL_CONNECT_TIMEOUT_MS || 10000),
      charset: 'utf8mb4',
    },
  };
}

function resolveSecretPaths(env = process.env) {
  const localAppData = env.LOCALAPPDATA || path.join(env.HOME || '.', '.local', 'share');
  const syncBaseDir = path.join(localAppData, 'grosari-pos-sync');
  const mysqlSecretPath = env.MYSQL_MIRROR_SECRET_PATH
    || path.join(syncBaseDir, 'secrets', 'mysql_sync_worker_password.txt');
  const tokenFilePath = env.SYNC_CLIENT_TOKEN_FILE
    || path.join(syncBaseDir, 'secrets', 'sync_client_token.txt');
  return { syncBaseDir, mysqlSecretPath, tokenFilePath };
}

async function readSecretAsync(filePath) {
  try {
    return (await fsPromises.readFile(filePath, 'utf8')).trim();
  } catch {
    return '';
  }
}

export async function loadWorkerConfig(env = process.env) {
  const { syncBaseDir, mysqlSecretPath, tokenFilePath } = resolveSecretPaths(env);
  const [mysqlPassword, syncToken] = await Promise.all([
    env.MYSQL_MIRROR_PASSWORD ? Promise.resolve(env.MYSQL_MIRROR_PASSWORD) : readSecretAsync(mysqlSecretPath),
    env.SYNC_CLIENT_TOKEN ? Promise.resolve(env.SYNC_CLIENT_TOKEN) : readSecretAsync(tokenFilePath),
  ]);
  return buildWorkerConfig(env, mysqlPassword, syncToken, syncBaseDir);
}

export function readWorkerConfig(env = process.env) {
  const { syncBaseDir, mysqlSecretPath, tokenFilePath } = resolveSecretPaths(env);

  let mysqlPassword = env.MYSQL_MIRROR_PASSWORD || '';
  if (!mysqlPassword && fs.existsSync(mysqlSecretPath)) {
    mysqlPassword = fs.readFileSync(mysqlSecretPath, 'utf8').trim();
  }

  let syncToken = env.SYNC_CLIENT_TOKEN || '';
  if (!syncToken && fs.existsSync(tokenFilePath)) {
    syncToken = fs.readFileSync(tokenFilePath, 'utf8').trim();
  }

  return buildWorkerConfig(env, mysqlPassword, syncToken, syncBaseDir);
}
