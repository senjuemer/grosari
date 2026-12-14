import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/

export const SECURITY_QUESTIONS = Object.freeze([
  'What was the name of your first sari-sari store or childhood pet?',
  'What is the name of the barangay or street where you grew up?',
  "What is your mother's maiden middle or last name?",
  'What was the name of your elementary school?',
  'What is your favorite Filipino dish?',
  'What city or municipality were you born in?',
])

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
 * Normalizes a security question (5 to 200 non-empty characters).
 * Returns `null` if invalid.
 */
export function normalizeSecurityQuestion(input) {
  const clean = String(input ?? '').trim().replace(/\s+/g, ' ')
  if (clean.length < 5 || clean.length > 200) return null
  return clean
}

export function isValidSecurityQuestion(input) {
  return normalizeSecurityQuestion(input) !== null
}

/**
 * Normalizes a security answer by trimming, collapsing internal whitespace,
 * and lowercasing so minor spacing or capitalization differences do not lock
 * users out of password recovery. Requires at least 2 characters.
 */
export function normalizeSecurityAnswer(input) {
  const clean = String(input ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  if (clean.length < 2 || clean.length > 200) return null
  return clean
}

export function isValidSecurityAnswer(input) {
  return normalizeSecurityAnswer(input) !== null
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
 * Verifies a plaintext secret against a stored `scrypt$salt$key` hash using
 * constant-time buffer comparison (`crypto.timingSafeEqual`).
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

export function hashSecurityAnswer(answer) {
  const normalized = normalizeSecurityAnswer(answer)
  if (!normalized) {
    throw new Error('Security answer must be at least 2 characters.')
  }
  return hashPasswordScrypt(normalized)
}

export function verifySecurityAnswer(answer, storedHash) {
  const normalized = normalizeSecurityAnswer(answer)
  if (!normalized) return false
  return verifyPasswordScrypt(normalized, storedHash)
}
