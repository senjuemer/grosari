import {
  extractBearerToken,
  SupabaseTokenError,
} from './supabaseTokenVerifier.js'
import { setSupabaseRequestContext } from './supabaseRequestContext.js'

const unauthorizedMessage = 'A valid Supabase access token is required.'

function readAuthorizationHeader(request) {
  if (typeof request?.get === 'function') return request.get('authorization')
  return request?.headers?.authorization
}

export function requireSupabaseAuth({ verifyAccessToken } = {}) {
  if (typeof verifyAccessToken !== 'function') {
    throw new TypeError('A Supabase access-token verifier is required.')
  }

  return async function supabaseAuthMiddleware(request, response, next) {
    const token = extractBearerToken(readAuthorizationHeader(request))
    if (!token) {
      return response.status(401).json({ message: unauthorizedMessage })
    }

    try {
      const identity = await verifyAccessToken(token)
      if (!identity || typeof identity.userId !== 'string' || identity.role !== 'authenticated') {
        return response.status(401).json({ message: unauthorizedMessage })
      }

      request.supabaseAuth = Object.freeze({
        userId: identity.userId,
        role: identity.role,
        ...(typeof identity.email === 'string' ? { email: identity.email } : {}),
      })
      setSupabaseRequestContext(request, token)
      return next()
    } catch (error) {
      if (error instanceof SupabaseTokenError) {
        return response.status(401).json({ message: unauthorizedMessage })
      }
      return next(error)
    }
  }
}

