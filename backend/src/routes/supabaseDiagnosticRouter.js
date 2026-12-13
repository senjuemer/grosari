import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'

/**
 * Detached authentication-only diagnostic route. It deliberately returns no
 * user profile, token claims, business data, or authorization records.
 */
export function createSupabaseDiagnosticRouter({ requireSupabaseAuth } = {}) {
  if (typeof requireSupabaseAuth !== 'function') throw new TypeError('A Supabase authentication middleware is required.')
  const router = Router()
  router.get('/auth/diagnostic', rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }), requireSupabaseAuth, (request, response, next) => {
    try {
      return response.set('Cache-Control', 'private, no-store').json({
        authenticated: true,
        role: request.supabaseAuth.role,
        capability: 'authentication_only',
        businessDataAccess: false,
      })
    } catch (error) {
      return next(error)
    }
  })
  return router
}
