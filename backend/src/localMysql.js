import mysql from 'mysql2/promise'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createMysqlSaleRepository } from './mysqlSaleRepository.js'
import { createMysqlProductRepository } from './mysqlProductRepository.js'

export function readLocalMysqlConfig(env) {
  if (env.LOCAL_MYSQL_ENABLED === undefined || env.LOCAL_MYSQL_ENABLED === 'false') return null
  if (env.LOCAL_MYSQL_ENABLED !== 'true' || env.BACKEND_MODE !== 'supabase'
    || env.SUPABASE_URL !== 'https://local-supabase.invalid' || (env.PROCESS_ROLE || 'api') !== 'api') {
    throw new Error('Local MySQL requires the isolated local API configuration.')
  }
  const host = env.LOCAL_MYSQL_HOST, port = Number(env.LOCAL_MYSQL_PORT)
  if (!((host === 'mysql' && port === 3306) || (host === '127.0.0.1' && port === 53306))
    || !env.LOCAL_MYSQL_PASSWORD_FILE || !path.isAbsolute(env.LOCAL_MYSQL_PASSWORD_FILE)) {
    throw new Error('Invalid local MySQL target or secret file.')
  }
  return Object.freeze({ host, port, database: 'grosari_offline', user: 'grosari_app', passwordFile: env.LOCAL_MYSQL_PASSWORD_FILE })
}

// Separate from legacy MySQL auth: never runs its startup DDL or uses root.
// No business routes receive this diagnostic pool until identity integration is approved.
export function createLocalMysql(config, { createPool = mysql.createPool, readSecret = readFile } = {}) {
  const checked = readLocalMysqlConfig({ LOCAL_MYSQL_ENABLED: 'true', BACKEND_MODE: 'supabase',
    SUPABASE_URL: 'https://local-supabase.invalid', LOCAL_MYSQL_HOST: config.host,
    LOCAL_MYSQL_PORT: String(config.port), LOCAL_MYSQL_PASSWORD_FILE: config.passwordFile })
  if (config.user !== checked.user || config.database !== checked.database) throw new Error('Invalid local MySQL identity.')
  let pool, opening, pending, closing = false
  async function getPool() {
    if (closing) throw new Error('Local database is closing.')
    if (pool) return pool
    opening ||= (async () => {
      let password
      try {
        password = (await readSecret(config.passwordFile, 'utf8')).trimEnd()
        if (!/^[a-f0-9]{96}$/.test(password)) throw new Error()
      } catch { throw Object.assign(new Error('Local secret unavailable.'), { code: 'LOCAL_SECRET_UNAVAILABLE' }) }
      pool = createPool({ host: config.host, port: config.port, user: config.user, database: config.database, password,
        connectionLimit: 2, waitForConnections: false, connectTimeout: 2000, multipleStatements: false,
        enableKeepAlive: true, supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z' })
      return pool
    })().finally(() => { opening = null })
    return opening
  }
  async function inspect() {
    let connection, failed = false
    try {
      connection = await (await getPool()).getConnection()
      const [rows] = await connection.query({ sql: 'SELECT DATABASE() AS db, CURRENT_USER() AS actor, VERSION() AS version', timeout: 2000 })
      const row = rows[0]
      if (row?.db !== config.database || row.actor !== 'grosari_app@%' || !/^8\.4\./.test(row.version)) {
        return { status: 'identity_mismatch', businessReady: false }
      }
      return { status: 'connected', businessReady: false, integration: 'authentication_and_business_routes_pending' }
    } catch (error) {
      failed = true
      return { status: error.code === 'ER_ACCESS_DENIED_ERROR' ? 'authentication_failed'
        : error.code === 'LOCAL_SECRET_UNAVAILABLE' ? 'secret_unavailable' : 'unavailable', businessReady: false }
    } finally {
      if (connection) { if (failed) connection.destroy(); else connection.release() }
    }
  }
  return Object.freeze({
    // Explicit composition only. Express startup does not call this method.
    repositories({ verifyIdentity }) {
      const scopedPool = { getConnection: async () => (await getPool()).getConnection() }
      return Object.freeze({
        products: createMysqlProductRepository({ pool: scopedPool, verifyIdentity }),
        sales: createMysqlSaleRepository({ pool: scopedPool, verifyIdentity }),
      })
    },
    check() {
      if (closing) return Promise.resolve({ status: 'unavailable', businessReady: false })
      pending ||= inspect().finally(() => { pending = null })
      return pending
    },
    async close() { closing = true; await pending; try { await opening } catch { /* no pool was created */ } if (pool) await pool.end() },
  })
}
