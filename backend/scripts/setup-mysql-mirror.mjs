import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const schemaFile = path.join(repoRoot, 'database', 'mysql_mirror', '001_mirror_schema.sql');

const localAppData = process.env.LOCALAPPDATA || path.join(process.env.HOME || '.', '.local', 'share');
const rootSecretPath = process.env.MYSQL_ROOT_SECRET_PATH
  || path.join(localAppData, 'grosari-pos-local', 'secrets', 'mysql_root_password.txt');
const mirrorSecretDir = path.join(localAppData, 'grosari-pos-sync', 'secrets');
const workerSecretPath = process.env.MYSQL_MIRROR_SECRET_PATH
  || path.join(mirrorSecretDir, 'mysql_sync_worker_password.txt');

const MYSQL_HOST = process.env.MYSQL_MIRROR_HOST || '127.0.0.1';
const MYSQL_PORT = Number(process.env.MYSQL_MIRROR_PORT || 3307);
const MIRROR_DB = process.env.MYSQL_MIRROR_DB || 'grosari_pos_local';
const WORKER_USER = process.env.MYSQL_MIRROR_USER || 'grosari_sync_worker';
const WORKBENCH_USER = process.env.MYSQL_WORKBENCH_USER || 'grosari_workbench';

if (!/^[a-zA-Z0-9_]+$/.test(MIRROR_DB) || !/^[a-zA-Z0-9_]+$/.test(WORKER_USER) || !/^[a-zA-Z0-9_]+$/.test(WORKBENCH_USER)) {
  throw new Error('Invalid identifier in MySQL mirror configuration.');
}

function getOrCreateWorkerPassword() {
  fs.mkdirSync(mirrorSecretDir, { recursive: true });
  if (fs.existsSync(workerSecretPath)) {
    const existing = fs.readFileSync(workerSecretPath, 'utf8').trim();
    if (existing.length >= 24) return existing;
  }
  const generated = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(workerSecretPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

export async function setupMysqlMirror() {
  const rootPass = process.env.MYSQL_ROOT_PASSWORD || fs.readFileSync(rootSecretPath, 'utf8').trim();
  const workerPass = getOrCreateWorkerPassword();
  const schemaSql = fs.readFileSync(schemaFile, 'utf8');
  const checksum = crypto.createHash('sha256').update(schemaSql).digest('hex');

  const conn = await mysql.createConnection({
    host: MYSQL_HOST,
    port: MYSQL_PORT,
    user: 'root',
    password: rootPass,
    multipleStatements: true,
  });

  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${MIRROR_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    await conn.query(`USE \`${MIRROR_DB}\`;`);
    await conn.query(schemaSql);
    await conn.execute(
      `INSERT INTO schema_migrations (version, checksum_sha256) VALUES ('001_mirror_schema', ?)
       ON DUPLICATE KEY UPDATE checksum_sha256 = VALUES(checksum_sha256)`,
      [checksum]
    );

    // Least-privilege dedicated sync worker account scoped strictly to ${MIRROR_DB}.*
    for (const host of ['%', 'localhost', '127.0.0.1']) {
      await conn.query(`CREATE USER IF NOT EXISTS '${WORKER_USER}'@'${host}' IDENTIFIED BY ?`, [workerPass]);
      await conn.query(`ALTER USER '${WORKER_USER}'@'${host}' IDENTIFIED BY ?`, [workerPass]);
      await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${WORKER_USER}'@'${host}'`);
      await conn.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${MIRROR_DB}\`.* TO '${WORKER_USER}'@'${host}'`);
    }

    // Grant read-only SELECT + SHOW VIEW on mirror to Workbench inspector if present
    const [wbHosts] = await conn.query(`SELECT Host FROM mysql.user WHERE User = ?`, [WORKBENCH_USER]);
    for (const { Host } of wbHosts) {
      await conn.query(`GRANT SELECT, SHOW VIEW ON \`${MIRROR_DB}\`.* TO ?@?`, [WORKBENCH_USER, Host]);
    }
    await conn.query('FLUSH PRIVILEGES');

    const [tables] = await conn.query(
      `SELECT TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_TYPE, TABLE_NAME`,
      [MIRROR_DB]
    );

    return {
      database: MIRROR_DB,
      host: MYSQL_HOST,
      port: MYSQL_PORT,
      workerUser: WORKER_USER,
      workbenchUserGranted: wbHosts.map((h) => h.Host),
      objectCount: tables.length,
    };
  } finally {
    await conn.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupMysqlMirror()
    .then((info) => console.log(JSON.stringify({ status: 'MIRROR_SETUP_OK', ...info }, null, 2)))
    .catch((err) => {
      console.error('MIRROR_SETUP_FAIL:', err);
      process.exit(1);
    });
}
