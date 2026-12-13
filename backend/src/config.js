import 'dotenv/config'
import { readLocalPostgresConfig } from './localPostgres.js'
import { readLocalMysqlConfig } from './localMysql.js'
import { normalizeSupabaseSecretKey } from './supabaseClient.js'

const BACKEND_MODES = new Set(['local', 'mysql', 'supabase'])

export function readBackendConfig(environment = process.env) {
  const backendMode = environment.BACKEND_MODE || 'mysql'
  if (!BACKEND_MODES.has(backendMode)) throw new Error('BACKEND_MODE must be "local", "mysql", or "supabase".')

  const nodeEnv = environment.NODE_ENV || 'development'
  const required = backendMode === 'mysql'
    ? [...(nodeEnv === 'production' ? ['JWT_SECRET'] : []), 'DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']
    : backendMode === 'supabase'
      ? ['SUPABASE_URL']
      : nodeEnv === 'production'
        ? ['JWT_SECRET']
        : []
  const missing = required.filter((name) => (
    name === 'DB_PASSWORD'
      ? environment[name] === undefined
      : !environment[name]
  ))
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  if (environment.JWT_SECRET && Buffer.byteLength(environment.JWT_SECRET, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be at least 32 bytes long.')
  }
  const clientOrigins = (environment.CLIENT_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)
  if (nodeEnv === 'production' && clientOrigins.length === 0) {
    throw new Error('Set CLIENT_ORIGINS to the trusted frontend origin(s) in production.')
  }

  const resetEmailMode = environment.RESET_EMAIL_MODE || (nodeEnv === 'production' ? 'smtp' : 'console')
  if (!['console', 'smtp'].includes(resetEmailMode)) throw new Error('RESET_EMAIL_MODE must be "console" or "smtp".')
  if (backendMode === 'mysql' && nodeEnv === 'production' && resetEmailMode !== 'smtp') throw new Error('Use RESET_EMAIL_MODE=smtp in production.')

  const smtp = {
    host: environment.SMTP_HOST,
    port: Number(environment.SMTP_PORT || 587),
    user: environment.SMTP_USER,
    password: environment.SMTP_PASSWORD,
    from: environment.SMTP_FROM,
  }
  if (backendMode === 'mysql' && resetEmailMode === 'smtp' && (!smtp.host || !smtp.from)) throw new Error('SMTP_HOST and SMTP_FROM are required when RESET_EMAIL_MODE=smtp.')
  if (backendMode === 'mysql' && resetEmailMode === 'smtp' && ((smtp.user && !smtp.password) || (!smtp.user && smtp.password))) throw new Error('Set both SMTP_USER and SMTP_PASSWORD, or leave both empty.')
  if (backendMode === 'mysql' && nodeEnv === 'production' && !environment.PUBLIC_APP_URL) throw new Error('Set PUBLIC_APP_URL to the public frontend URL in production.')

  let supabaseUrl = environment.SUPABASE_URL || ''
  let supabaseJwksUrl = environment.SUPABASE_JWKS_URL || ''
  if (backendMode === 'supabase') {
    try {
      const parsed = new URL(supabaseUrl)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') throw new Error('HTTPS project origin required')
      supabaseUrl = parsed.toString().replace(/\/$/, '')
      const expectedJwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`
      if (!supabaseJwksUrl) supabaseJwksUrl = expectedJwksUrl
      const jwks = new URL(supabaseJwksUrl)
      if (jwks.protocol !== 'https:' || jwks.origin !== new URL(supabaseUrl).origin || jwks.pathname !== '/auth/v1/.well-known/jwks.json' || jwks.search || jwks.hash) {
        throw new Error('SUPABASE_JWKS_URL must be the project HTTPS JWKS endpoint.')
      }
    } catch {
      throw new Error('SUPABASE_URL must be a valid HTTPS URL.')
    }
  }

  const enableHostedBusinessOperations = environment.ENABLE_HOSTED_BUSINESS_OPERATIONS === 'true'

  // In production supabase mode with business operations enabled, the
  // publishable key is required so the backend can create user-scoped clients.
  const supabasePublishableKey = environment.SUPABASE_PUBLISHABLE_KEY || ''
  const supabaseServiceRoleKey = normalizeSupabaseSecretKey(environment.SUPABASE_SERVICE_ROLE_KEY || '')
  if (backendMode === 'supabase' && enableHostedBusinessOperations && !supabasePublishableKey) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY is required when hosted business operations are enabled.')
  }

  return {
    backendMode,
    localPostgres: readLocalPostgresConfig(environment),
    localMysql: readLocalMysqlConfig(environment),
    port: Number(environment.PORT || 5000),
    nodeEnv,
    jwtSecret: environment.JWT_SECRET,
    publicAppUrl: environment.PUBLIC_APP_URL || '',
    resetEmailMode,
    smtp,
    clientOrigins,
    enableHostedBusinessOperations,
    mysqlSync: {
      enabled: environment.ENABLE_MYSQL_SYNC_API === 'true',
      supabaseServiceRoleKey,
      pgConnectionString: environment.SYNC_PG_CONNECTION_STRING || '',
    },
    supabase: {
      url: supabaseUrl,
      issuer: environment.SUPABASE_ISSUER || (supabaseUrl ? `${supabaseUrl}/auth/v1` : ''),
      audience: environment.SUPABASE_AUDIENCE || 'authenticated',
      jwksUrl: supabaseJwksUrl,
      serviceRoleKey: supabaseServiceRoleKey,
    },
    supabasePublishableKey,
    supabaseServiceRoleKey,
    otp: {
      devEcho: environment.OTP_DEV_ECHO === 'true',
      tokenSecret: environment.OTP_TOKEN_SECRET || '',
      semaphoreApiKey: environment.SEMAPHORE_API_KEY || '',
      semaphoreSenderName: environment.SEMAPHORE_SENDER_NAME || '',
      twilioAccountSid: environment.TWILIO_ACCOUNT_SID || '',
      twilioAuthToken: environment.TWILIO_AUTH_TOKEN || '',
      twilioFromNumber: environment.TWILIO_FROM_NUMBER || '',
    },
    database: {
      host: environment.DB_HOST || '',
      port: Number(environment.DB_PORT || 3306),
      user: environment.DB_USER || '',
      password: environment.DB_PASSWORD ?? '',
      database: environment.DB_NAME || '',
      waitForConnections: true,
      connectionLimit: Number(environment.DB_CONNECTION_LIMIT || 10),
      queueLimit: 0,
      charset: 'utf8mb4',
    },
  }
}

export const config = readBackendConfig()
