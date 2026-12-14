import express from 'express'
import cookieParser from 'cookie-parser'
import compression from 'compression'
import helmet from 'helmet'
import { config } from './config.js'
import { createSyncRouter } from './routes/syncRouter.js'
import { createMysqlSyncRouter, resolveMysqlSyncExecutor } from './routes/mysqlSyncRouter.js'
import { bootstrapSupabaseProduction } from './supabaseProduction.js'
import { createStoreReads } from './routes/storeReads.js'
import { createScannerRouter } from './routes/scannerRouter.js'
import { createCatalogWrites } from './routes/catalogWrites.js'
import { createSupabaseReadiness } from './supabaseReadiness.js'
import { createOtpAuthRouter } from './routes/otpAuthRouter.js'
import { createMysql10TableClient, createMysqlDatabasePool } from './mysql10TableService.js'
import { createDualDbSyncService } from './services/dualDbSyncService.js'
import { createMysqlAuthStack } from './supabaseAuthStack.js'
import { isValidPublishableKey, isValidServiceRoleKey } from './supabaseClient.js'
import { createTtlCache } from './utils/ttlCache.js'
import { createResourceWriteQueue } from './utils/storeWriteQueue.js'
import { createHmac, randomUUID } from 'node:crypto'
import { isIPv4 } from 'node:net'

function isLocalPhoneOrigin(origin) {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.port !== '5174' || url.origin !== origin) return false

    const parts = url.hostname.split('.').map(Number)
    if (!isIPv4(url.hostname) || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false

    return parts[0] === 10
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168)
  } catch {
    return false
  }
}

export function createApp(runtimeConfig = config) {
  const app = express()
  const readCache = createTtlCache({ maxEntries: 500, defaultTtlMs: 10_000 })
  const writeQueue = createResourceWriteQueue({ dedupeTtlMs: 60_000, maxDedupeEntries: 2000 })
  app.locals.backendMode = runtimeConfig.backendMode
  app.locals.readCache = readCache
  app.locals.writeQueue = writeQueue
  let mysqlPool = runtimeConfig.mysqlPool || null
  let ownsMysqlPool = false
  if (
    !mysqlPool
    && ['supabase', 'mysql'].includes(runtimeConfig.backendMode)
    && runtimeConfig.nodeEnv !== 'test'
    && runtimeConfig.database?.host
    && runtimeConfig.database?.database
  ) {
    mysqlPool = createMysqlDatabasePool(runtimeConfig.database)
    ownsMysqlPool = true
  }
  app.locals.mysql10TablePool = mysqlPool
  app.locals.ownsMysql10TablePool = ownsMysqlPool

  let diagnosticRouter = runtimeConfig.supabaseDiagnosticRouter
  let hosted, checkHosted
  const hasHostedSupabaseCredentials = isValidPublishableKey(runtimeConfig.supabasePublishableKey)
    || isValidServiceRoleKey(runtimeConfig.supabaseServiceRoleKey)
  const configuredSessionSecret = runtimeConfig.otp?.tokenSecret || runtimeConfig.jwtSecret || ''
  const deterministicServiceSecret = runtimeConfig.supabaseServiceRoleKey || runtimeConfig.supabase?.serviceRoleKey
    ? createHmac('sha256', runtimeConfig.supabaseServiceRoleKey || runtimeConfig.supabase?.serviceRoleKey)
      .update('grosari-express-session-secret-v1')
      .digest('hex')
    : ''
  const effectiveSessionSecret = configuredSessionSecret
    || deterministicServiceSecret
    || (randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''))
  const effectiveConfig = configuredSessionSecret
    ? runtimeConfig
    : {
      ...runtimeConfig,
      otp: { ...(runtimeConfig.otp || {}), tokenSecret: effectiveSessionSecret },
    }
  if (runtimeConfig.backendMode === 'supabase' && ['production', 'development'].includes(runtimeConfig.nodeEnv) && hasHostedSupabaseCredentials) {
    hosted = bootstrapSupabaseProduction(effectiveConfig, { mysqlPool })
    diagnosticRouter = hosted.diagnosticRouter
    checkHosted = runtimeConfig.readinessCheck || createSupabaseReadiness(runtimeConfig)
  } else if (runtimeConfig.backendMode === 'supabase' && runtimeConfig.readinessCheck) {
    checkHosted = runtimeConfig.readinessCheck
  } else if (runtimeConfig.backendMode === 'mysql' && mysqlPool) {
    const mysqlClientFactory = () => createMysql10TableClient({ pool: mysqlPool, defaultSyncStatus: 'pending' })
    hosted = {
      authStack: createMysqlAuthStack({ runtimeConfig, queryClientFactory: mysqlClientFactory }),
      clientFactory: mysqlClientFactory,
      primaryClientFactory: null,
    }
  }
  app.locals.supabaseSyncClientFactory = hosted?.primaryClientFactory || null
  const dualDbSync = runtimeConfig.backendMode !== 'local'
    ? createDualDbSyncService({
      supabaseClientFactory: hosted?.primaryClientFactory || null,
      mysqlPool,
      writeQueue,
      readCache,
      autoSyncEnabled: process.env.MYSQL_AUTO_SYNC !== 'false',
    })
    : null
  app.locals.dualDbSync = dualDbSync
  app.locals.databaseStatus = runtimeConfig.backendMode === 'mysql'
    ? 'starting'
    : runtimeConfig.backendMode === 'local'
      ? 'local_only'
      : hosted
        ? 'ready'
        : 'supabase_not_integrated'

  if (runtimeConfig.nodeEnv === 'production') {
    app.set('trust proxy', 1)
  }

  app.disable('x-powered-by')
  app.use((request, response, next) => { request.requestId = randomUUID(); response.set('X-Request-Id', request.requestId); next() })
  app.use(helmet())
  app.use(compression({
    filter: (request, response) => {
      if (request.path.endsWith('/scanner/events') || request.get('accept')?.includes('text/event-stream')) {
        return false
      }
      return compression.filter(request, response)
    },
  }))
  app.use([
    '/api/auth/profile/avatar',
    '/api/stores/:storeId/gcash-qr',
    '/api/stores/:storeId/users/:userId/avatar',
    '/api/stores/:storeId/products',
    '/api/stores/:storeId/products/:productId',
    '/api/stores/:storeId/products/:productId/image',
  ], express.json({ limit: '6mb', strict: true }))
  app.use(express.json({ limit: '10kb', strict: true }))
  app.use(cookieParser())

  app.use('/api', (request, response, next) => {
    const origin = request.get('origin')
    const localPhoneOrigin = runtimeConfig.backendMode === 'local'
      && runtimeConfig.nodeEnv === 'development'
      && isLocalPhoneOrigin(origin || '')
    if (origin && !runtimeConfig.clientOrigins.includes(origin) && !localPhoneOrigin) {
      return response.status(403).json({ message: 'Request origin is not allowed.' })
    }
    if (origin) {
      response.set('Access-Control-Allow-Origin', origin)
      response.set('Access-Control-Allow-Credentials', 'true')
      response.vary('Origin')
    }
    if (request.method === 'OPTIONS') {
      const requestedHeaders = (request.get('access-control-request-headers') || '')
        .split(',').map((header) => header.trim().toLowerCase()).filter(Boolean)
      const allowedHeaders = new Set(['authorization', 'content-type'])
      if (requestedHeaders.some((header) => !allowedHeaders.has(header))) {
        return response.status(403).json({ message: 'Requested CORS headers are not allowed.' })
      }
      response.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
      response.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      response.set('Access-Control-Max-Age', '600')
      return response.status(204).end()
    }
    return next()
  })

  app.get('/api/health', (_request, response) => {
    const memory = process.memoryUsage()
    response.set('Cache-Control', 'no-store').json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      cache: readCache.stats(),
    })
  })
  app.get('/api/ready', async (request, response) => {
    if (runtimeConfig.backendMode === 'local') {
      response.set('Cache-Control', 'no-store')
      return response.status(200).json({
        status: 'ready',
        backend: 'local',
        database: 'local_only',
        capabilities: { authentication: true, otp: true, cloudSync: false },
      })
    }
    if (runtimeConfig.backendMode === 'supabase') {
      const localDatabase = runtimeConfig.localPostgres
        ? await (app.locals.localPostgres?.check() || Promise.resolve({ status: 'starting', businessReady: false }))
        : undefined
      response.set('Cache-Control', 'no-store')
      const localMysql = runtimeConfig.localMysql
        ? await (app.locals.localMysql?.check() || Promise.resolve({ status: 'starting', businessReady: false }))
        : undefined
      if (checkHosted) {
        const { jwks, database } = await checkHosted()
        const ready = Boolean(jwks && database)
        return response.status(ready ? 200 : 503).json({
          status: ready ? 'ready' : 'not_ready', backend: 'supabase', database: database ? 'reachable' : 'unverified',
          capabilities: { authentication: Boolean(jwks), business: false },
          components: { process: 'live', jwks: jwks ? 'available' : 'unavailable',
            reads: jwks && database ? 'dependencies_available' : 'dependencies_unavailable',
            businessWrites: 'disabled', workers: 'disabled', synchronization: 'disabled' },
        })
      }
      return response.status(503).json({
        status: 'not_ready',
        backend: 'supabase',
        database: app.locals.databaseStatus,
        capabilities: { authentication: Boolean(diagnosticRouter), business: false },
        ...(localDatabase ? { localDatabase } : {}),
        ...(localMysql ? { localMysql } : {}),
      })
    }
    const ready = runtimeConfig.backendMode === 'mysql' && app.locals.databaseStatus === 'ready'
    return response
      .status(ready ? 200 : 503)
      .json({ status: ready ? 'ready' : 'not_ready', database: app.locals.databaseStatus })
  })
  app.get('/api/sync/status', async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const rawHostHeader = String(request.get('x-forwarded-host') || request.get('host') || '').split(',')[0].trim().toLowerCase()
    const hostname = rawHostHeader.startsWith('[') ? rawHostHeader.slice(0, rawHostHeader.indexOf(']') + 1) : rawHostHeader.split(':')[0]
    const isLocalRequestHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)
    const isHostedPlatform = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.VERCEL)
    const dbHost = String(runtimeConfig.database?.host || '').trim().toLowerCase()
    const hasLocalMysqlConfig = Boolean(mysqlPool || ['127.0.0.1', 'localhost'].includes(dbHost))
    const isLocalDesktopMysqlEnv = Boolean(isLocalRequestHost && !isHostedPlatform && hasLocalMysqlConfig)

    if (!dualDbSync) {
      return response.json({
        backendMode: runtimeConfig.backendMode,
        autoSyncEnabled: false,
        mysqlAvailable: false,
        supabaseAvailable: false,
        isLocalDesktopMysqlEnv,
        mysqlMirrorEnabled: isLocalDesktopMysqlEnv,
      })
    }
    const status = await dualDbSync.getStatus()
    return response.json({
      backendMode: runtimeConfig.backendMode,
      isLocalDesktopMysqlEnv,
      mysqlMirrorEnabled: isLocalDesktopMysqlEnv && Boolean(status?.mysqlAvailable || hasLocalMysqlConfig),
      ...status,
    })
  })
  app.post('/api/sync/now', async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!dualDbSync) {
      return response.json({
        ok: false,
        skipped: 'local_only',
        backendMode: runtimeConfig.backendMode,
        mysqlAvailable: false,
        supabaseAvailable: false,
      })
    }
    const summary = await dualDbSync.syncNow({
      storeId: request.body?.storeId ?? request.body?.store_id ?? null,
      retryFailed: Boolean(request.body?.retryFailed ?? request.body?.retry_failed),
      reason: 'manual',
    })
    return response.json({ backendMode: runtimeConfig.backendMode, ...summary })
  })
  if (runtimeConfig.backendMode === 'supabase' && diagnosticRouter) {
    app.use('/api', diagnosticRouter)
  }
  if (hosted) {
    app.use('/api', createStoreReads({ ...hosted, readCache }))
    app.use('/api', createCatalogWrites({ ...hosted, readCache, writeQueue, dualDbSync }))
    app.use('/api', createSyncRouter({
      ...hosted,
      mysqlPool,
      supabaseSyncClientFactory: hosted.primaryClientFactory || null,
      readCache,
      writeQueue,
      dualDbSync,
    }))
    app.use('/api', createScannerRouter({ ...hosted, readCache }))
  }
  app.use('/api', createOtpAuthRouter(effectiveConfig, {
    mysqlPool,
    dualDbSync,
    supabaseClient: runtimeConfig.supabaseAuthClient || null,
    readCache,
  }))
  app.use('/api/auth', (_request, response) => response.status(503).json({
    message: 'Legacy email/password authentication routes are unavailable and disabled. Use a username and password.',
  }))
  if (runtimeConfig.backendMode === 'supabase' && runtimeConfig.localIntegration) {
    if (runtimeConfig.nodeEnv !== 'test') throw new Error('Local integration requires test runtime')
    app.use('/api', createSyncRouter({ ...runtimeConfig.localIntegration, readCache, writeQueue }))
    app.use('/api', createCatalogWrites({ ...runtimeConfig.localIntegration, readCache, writeQueue }))
  }
  const mysqlSyncExecutor = runtimeConfig.backendMode === 'supabase' ? resolveMysqlSyncExecutor(runtimeConfig) : null
  app.locals.mysqlSyncExecutor = mysqlSyncExecutor
  if (mysqlSyncExecutor) {
    app.use('/api', createMysqlSyncRouter({ executor: mysqlSyncExecutor, nodeEnv: runtimeConfig.nodeEnv }))
  }

  app.use((error, request, response, next) => {
    if (response.headersSent) return next(error)
    if (error.type === 'entity.parse.failed') return response.status(400).json({ message: 'Request body must be valid JSON.' })
    if (error.type === 'entity.too.large') return response.status(413).json({ message: 'Request body is too large.' })
    console.error(JSON.stringify({ event: 'request_failed', requestId: request.requestId }))
    return response.status(500).json({ message: 'An unexpected server error occurred.' })
  })
  return app
}

export const app = createApp()
