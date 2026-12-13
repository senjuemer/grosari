import { app } from './app.js'
import { config } from './config.js'
import { initializeDatabase, pool, localPostgres, localMysql } from './db.js'
import { createShutdown } from './shutdown.js'
import { createWorkerLifecycle } from './workerLifecycle.js'
import { readProcessMode, createDisabledWorkerServer } from './processMode.js'

try {
  const role = readProcessMode()
  app.locals.localPostgres = localPostgres
  app.locals.localMysql = localMysql
  const listener = role === 'worker' ? createDisabledWorkerServer() : app
  const listenHost = config.backendMode === 'local' && config.nodeEnv === 'development' ? '127.0.0.1' : '0.0.0.0'
  const server = listener.listen(config.port, listenHost, () => {
    console.log(`Grosari POS ${role} listening on port ${config.port}`)
  })

  if (config.backendMode === 'mysql') {
    try {
      await initializeDatabase()
      app.locals.databaseStatus = 'ready'
      console.log('API database initialized.')
    } catch (error) {
      app.locals.databaseStatus = 'unavailable'
      console.error('Could not initialize the API database; API is live but not ready.', {
        code: error.code || 'UNKNOWN',
      })
    }
  } else if (config.backendMode === 'local') {
    app.locals.databaseStatus = 'local_only'
    console.log('Local development mode configured. External database and cloud sync connections are disabled.')
  } else {
    console.log('Supabase mode configured. Hosted writes and synchronization are disabled.')
    if (localPostgres) {
      const result = await localPostgres.check()
      console.log(JSON.stringify({ event: 'local_database_probe', ...result }))
    }
    if (localMysql) console.log(JSON.stringify({ event: 'local_mysql_probe', ...await localMysql.check() }))
  }

  // No provider/queue is provisioned at startup: the empty lifecycle performs
  // no hosted work. Explicit approved composition is required for activation.
  const workers = createWorkerLifecycle()
  const shutdown = createShutdown({ server, workers: [workers], closeResources: async () => {
    if (app.locals.mysqlSyncExecutor?.close) await app.locals.mysqlSyncExecutor.close()
    if (localPostgres) await localPostgres.close()
    if (localMysql) await localMysql.close()
    if (pool) await pool.end()
  } })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      shutdown().then(() => process.exit(0), () => { console.error('Shutdown deadline or resource failure'); process.exit(1) })
    })
  }
} catch (error) {
  console.error('Could not start the API.')
  if (localPostgres) await localPostgres.close()
  if (localMysql) await localMysql.close()
  if (pool) await pool.end()
  process.exitCode = 1
}
