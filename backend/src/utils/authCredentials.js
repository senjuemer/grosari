import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'

export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/

// Unambiguous alphanumeric alphabet (excludes 0/O, 1/I/L for legible backup entry)
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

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
 * Verifies a plaintext password against a stored `scrypt$salt$key` hash
 * using constant-time buffer comparison (`crypto.timingSafeEqual`).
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

/**
 * Generates an 8-character alphanumeric recovery code formatted as `XXXX-XXXX`.
 */
export function generateRecoveryCode() {
  let chars = ''
  for (let i = 0; i < 8; i += 1) {
    chars += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)]
  }
  return `${chars.slice(0, 4)}-${chars.slice(4)}`
}

/**
 * Strips whitespace and hyphens and uppercases a user-entered recovery code.
 * Returns `null` if it is not 8 alphanumeric characters.
 */
export function normalizeRecoveryCode(input) {
  const compact = String(input ?? '').replace(/[\s-]+/g, '').toUpperCase()
  return /^[A-Z0-9]{8}$/.test(compact) ? compact : null
}

export function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code)
  if (!normalized) throw new TypeError('A valid 8-character recovery code is required.')
  return hashPasswordScrypt(normalized)
}

export function verifyRecoveryCode(code, storedHash) {
  const normalized = normalizeRecoveryCode(code)
  if (!normalized) return false
  return verifyPasswordScrypt(normalized, storedHash)
}
