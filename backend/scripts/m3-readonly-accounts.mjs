// Explicit local M3 diagnostic; no DDL/DML, no business-route activation.
import mysql from 'mysql2/promise'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const results = []
try {
  for (const [user, file] of [['grosari_app', 'mysql_app_password'], ['grosari_workbench', 'mysql_workbench_password']]) {
    const password = (await readFile(fileURLToPath(new URL(`../../.local-secrets/${file}.txt`, import.meta.url)), 'utf8')).trimEnd()
    if (!/^[a-f0-9]{96}$/.test(password)) throw new Error('SECRET_INVALID')
    for (let attempt = 0; attempt < 2; attempt++) {
      const connection = await mysql.createConnection({ host: '127.0.0.1', port: 53306,
        user, password, database: 'grosari_offline', connectTimeout: 3000, multipleStatements: false })
      try {
        await connection.query('START TRANSACTION READ ONLY')
        const [[identity]] = await connection.query('SELECT DATABASE() AS db, CURRENT_USER() AS actor, VERSION() AS version')
        if (identity.db !== 'grosari_offline' || identity.actor !== `${user}@%` || !identity.version.startsWith('8.4.')) throw new Error('IDENTITY_MISMATCH')
        const [[counts]] = await connection.query('SELECT (SELECT COUNT(*) FROM sales) AS sales, (SELECT COUNT(*) FROM local_outbox) AS outbox')
        if (Number(counts.sales) !== 0 || Number(counts.outbox) !== 0) throw new Error('UNEXPECTED_BUSINESS_DATA')
        const [rows] = await connection.query('SHOW GRANTS')
        const grants = rows.map(row => Object.values(row)[0])
        if (grants.some(grant => /WITH GRANT OPTION|GRANT ALL/i.test(grant))) throw new Error('UNEXPECTED_PRIVILEGES')
        if (user === 'grosari_workbench' && (grants.length !== 2 || !grants.some(grant => grant.startsWith('GRANT SELECT ON `grosari_offline`.* TO '))
          || !grants.some(grant => grant.startsWith('GRANT USAGE ON *.* TO ')))) throw new Error('UNEXPECTED_WORKBENCH_PRIVILEGES')
        await connection.rollback()
        if (attempt === 0) results.push({ user, authenticated: true, identity, counts, grants })
        else results.at(-1).freshConnectionRecheck = 'passed'
      } finally { await connection.end() }
    }
  }
  console.log(JSON.stringify({ target: 'local-loopback-53306', results, writesExecuted: false }, null, 2))
} catch {
  console.error('STOP: local account diagnostic failed; no credential details emitted.')
  process.exitCode = 1
}
