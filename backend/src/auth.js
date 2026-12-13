import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { config } from './config.js'
import { pool } from './db.js'

export const sessionCookieName = 'sari_pos_session'
const sessionDurationSeconds = 60 * 60 * 8
const cookieOptions = {
  httpOnly: true,
  secure: config.nodeEnv === 'production',
  sameSite: 'strict',
  path: '/api/auth',
  maxAge: sessionDurationSeconds * 1000,
}

export function setSessionCookie(response, user) {
  const token = jwt.sign(
    { role: user.role, tokenVersion: user.token_version },
    config.jwtSecret,
    {
      algorithm: 'HS256',
      subject: String(user.id),
      issuer: 'sari-pos-api',
      audience: 'sari-pos-client',
      expiresIn: sessionDurationSeconds,
    },
  )
  response.cookie(sessionCookieName, token, cookieOptions)
}

export function clearSessionCookie(response) {
  response.clearCookie(sessionCookieName, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    path: '/api/auth',
  })
}

export async function requireUser(request, response, next) {
  try {
    const token = request.cookies?.[sessionCookieName]
    if (!token) return response.status(401).json({ message: 'Please log in to continue.' })

    const claims = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer: 'sari-pos-api',
      audience: 'sari-pos-client',
    })
    const [rows] = await pool.execute(
      'SELECT id, email, role, token_version FROM users WHERE id = ? LIMIT 1',
      [claims.sub],
    )
    if (!rows.length || claims.tokenVersion !== rows[0].token_version) {
      return response.status(401).json({ message: 'Please log in to continue.' })
    }

    request.user = { id: rows[0].id, email: rows[0].email, role: rows[0].role }
    return next()
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return response.status(401).json({ message: 'Your session has expired. Please log in again.' })
    }
    return next(error)
  }
}

export function requireAdmin(request, response, next) {
  if (request.user?.role !== 'admin') {
    return response.status(403).json({ message: 'Admin access is required.' })
  }
  return next()
}

export async function createAdminAccount(email, password) {
  const passwordHash = await bcrypt.hash(password, 12)
  await pool.execute(
    'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)',
    [email, passwordHash, 'admin'],
  )
}
