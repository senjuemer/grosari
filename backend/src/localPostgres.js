import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Pool } from 'pg'

// Local diagnostics only. No general query/RPC interface or business writes.
export function readLocalPostgresConfig(env) {
  if (env.LOCAL_POSTGRES_ENABLED === undefined || env.LOCAL_POSTGRES_ENABLED === 'false') return null
  if (env.LOCAL_POSTGRES_ENABLED !== 'true') throw new Error('Invalid LOCAL_POSTGRES_ENABLED.')
  if (env.BACKEND_MODE !== 'supabase' || (env.PROCESS_ROLE || 'api') !== 'api'
    || env.SUPABASE_URL !== 'https://local-supabase.invalid') throw new Error('Local PostgreSQL diagnostics require the local API configuration.')
  const host = env.LOCAL_POSTGRES_HOST
  const port = Number(env.LOCAL_POSTGRES_PORT)
  if (!((host === 'postgres' && port === 5432) || (host === '127.0.0.1' && port === 55432))
    || env.LOCAL_POSTGRES_DATABASE !== 'grosari_dev' || env.LOCAL_POSTGRES_USER !== 'grosari_local') {
    throw new Error('Local PostgreSQL target is not allowed.')
  }
  if (!env.LOCAL_POSTGRES_PASSWORD_FILE || !path.isAbsolute(env.LOCAL_POSTGRES_PASSWORD_FILE)) {
    throw new Error('An absolute local PostgreSQL password file path is required.')
  }
  return Object.freeze({ host, port, database: 'grosari_dev', user: 'grosari_local', passwordFile: env.LOCAL_POSTGRES_PASSWORD_FILE })
}

const tables = ['public.stores', 'public.store_memberships', 'public.products', 'public.product_variants',
  'public.product_units', 'public.inventory_balances', 'public.devices', 'public.sales', 'public.sale_items', 'public.sync_operations']
const functions = ['public.complete_sale(uuid,uuid,uuid,jsonb)', 'public.assert_store_device(uuid,uuid)',
  'public.get_store_operation_result(uuid,uuid,uuid,jsonb)', 'public.begin_store_sync_snapshot(uuid,uuid,uuid)',
  'public.read_store_sync_snapshot(uuid,uuid,uuid,text,integer,integer)']
const probe = `SELECT current_database() AS database, current_user AS actor,
  current_setting('server_version_num')::integer AS version,
  current_setting('transaction_read_only') AS read_only,
  (SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname=current_user) AS privileged,
  EXISTS (SELECT 1 FROM unnest($1::text[]) AS t(name) WHERE pg_catalog.to_regclass(name) IS NULL)
    OR EXISTS (SELECT 1 FROM unnest($2::text[]) AS f(name) WHERE pg_catalog.to_regprocedure(name) IS NULL) AS missing_dependencies`

export function createLocalPostgres(config, { PoolClass = Pool, readSecret = readFile } = {}) {
  readLocalPostgresConfig({ LOCAL_POSTGRES_ENABLED: 'true', BACKEND_MODE: 'supabase',
    SUPABASE_URL: 'https://local-supabase.invalid', LOCAL_POSTGRES_HOST: config.host,
    LOCAL_POSTGRES_PORT: String(config.port), LOCAL_POSTGRES_DATABASE: config.database,
    LOCAL_POSTGRES_USER: config.user, LOCAL_POSTGRES_PASSWORD_FILE: config.passwordFile })
  const pool = new PoolClass({
    host: config.host, port: config.port, database: config.database, user: config.user,
    password: async () => {
      try {
        const value = (await readSecret(config.passwordFile, 'utf8')).replace(/[\r\n]+$/, '')
        if (value.length < 32 || value.length > 1024 || value.includes('\0')) throw new Error()
        return value
      } catch { throw Object.assign(new Error('Local database secret unavailable.'), { code: 'LOCAL_SECRET_UNAVAILABLE' }) }
    },
    ssl: false, max: 2, connectionTimeoutMillis: 2000, idleTimeoutMillis: 10000,
    statement_timeout: 2000, query_timeout: 2500, lock_timeout: 1000,
    idle_in_transaction_session_timeout: 3000,
    application_name: 'grosaripos-local-readiness',
    options: '-c default_transaction_read_only=on -c search_path=pg_catalog',
  })
  // pg pools emit idle connection errors; consume them without disclosing diagnostics.
  pool.on('error', () => {})
  let pending, closing = false
  async function inspect() {
    let client, failed = false, result
    try {
      client = await pool.connect()
      await client.query('BEGIN READ ONLY')
      const { rows } = await client.query(probe, [tables, functions])
      const row = rows[0]
      if (row?.database !== config.database || row.actor !== config.user || row.version < 170000 || row.version >= 180000 || row.read_only !== 'on') {
        result = { status: 'identity_mismatch', businessReady: false }
      } else {
        result = { status: 'connected', schema: row.missing_dependencies ? 'missing_dependencies' : 'presence_only_not_verified',
          role: row.privileged ? 'privileged_not_for_business' : 'not_verified_for_business', businessReady: false }
      }
    } catch (error) {
      failed = true
      const status = ['28P01', '28000'].includes(error.code) ? 'authentication_failed'
        : error.code === 'LOCAL_SECRET_UNAVAILABLE' ? 'secret_unavailable' : 'unavailable'
      result = { status, businessReady: false }
    } finally {
      if (client) {
        try { await client.query('ROLLBACK') } catch { failed = true; result = { status: 'unavailable', businessReady: false } }
        client.release(failed)
      }
    }
    return result
  }
  return Object.freeze({
    check() {
      if (closing) return Promise.resolve({ status: 'unavailable', businessReady: false })
      pending ||= inspect().finally(() => { pending = null })
      return pending
    },
    async close() { closing = true; await pending; await pool.end() },
  })
}
