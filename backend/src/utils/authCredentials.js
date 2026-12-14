import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/

/**
 * Normalizes a username by trimming whitespace and lowercasing so login lookups
 * and uniqueness checks remain case-insensitive across devices.
 * Returns `null` if invalid.
 */
export function normalizeUsername(input) {
  const raw = String(input ?? '').trim().toLowerCase()
  return USERNAME_REGEX.test(raw) ? raw : null
}

export function isValidUsername(input) {
  return USERNAME_REGEX.test(String(input ?? '').trim())
}

/**
 * Normalizes an email address by trimming whitespace and lowercasing.
 * Returns `null` if invalid.
 */
export function normalizeEmail(input) {
  const raw = String(input ?? '').trim().toLowerCase()
  if (!raw || raw.length > 254 || !EMAIL_REGEX.test(raw)) return null
  return raw
}

export function isValidEmail(input) {
  return normalizeEmail(input) !== null
}

export function isValidPassword(password) {
  return PASSWORD_REGEX.test(String(password ?? ''))
}

/**
 * Hashes a secret with a random 16-byte salt using `crypto.scryptSync`.
 * Output format: `scrypt$<32-hex-salt>$<128-hex-derived-key>`.
 */
export function hashPasswordScrypt(secret) {
  const saltHex = randomBytes(16).toString('hex')
  const derivedHex = scryptSync(String(secret), saltHex, 64).toString('hex')
  return `scrypt$${saltHex}$${derivedHex}`
}

/**
 * Verifies a plaintext password or OTP code against a stored `scrypt$salt$key`
 * hash using constant-time buffer comparison (`crypto.timingSafeEqual`).
 */
export function verifyPasswordScrypt(secret, storedHash) {
  const raw = String(storedHash || '').trim()
  const parts = raw.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, saltHex, expectedHex] = parts
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(expectedHex)) {
    return false
  }
  try {
    const derived = scryptSync(String(secret), saltHex, 64)
    const expected = Buffer.from(expectedHex, 'hex')
    return derived.length === expected.length && timingSafeEqual(derived, expected)
  } catch {
    return false
  }
}
