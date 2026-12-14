export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/**
 * Strips non-alphanumeric characters and truncates to 12 chars for controlled inputs.
 */
export function sanitizeUsernameInput(input) {
  return String(input ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
}

/**
 * Trims and lowercases a username so mobile auto-capitalization never locks users out.
 * Returns `null` if not 3-12 ASCII alphanumeric characters.
 */
export function normalizeUsername(input) {
  const clean = String(input ?? '').trim().toLowerCase()
  return USERNAME_REGEX.test(clean) ? clean : null
}

export function isValidUsername(input) {
  return USERNAME_REGEX.test(String(input ?? '').trim())
}

export function isValidPassword(password) {
  return PASSWORD_REGEX.test(String(password ?? ''))
}

export function formatUsernameHandle(username) {
  const clean = normalizeUsername(username)
  return clean ? `@${clean}` : ''
}

export function normalizeRecoveryCode(input) {
  const compact = String(input ?? '').replace(/[\s-]+/g, '').toUpperCase()
  return /^[A-Z0-9]{8}$/.test(compact) ? compact : null
}

export function formatRecoveryCodeDisplay(input) {
  const clean = normalizeRecoveryCode(input)
  return clean ? `${clean.slice(0, 4)}-${clean.slice(4)}` : String(input ?? '').trim()
}

export function generateLocalRecoveryCode() {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj?.getRandomValues) {
    throw new Error('Secure random generator is unavailable in this browser.')
  }
  const randomBytes = new Uint8Array(8)
  cryptoObj.getRandomValues(randomBytes)
  let raw = ''
  for (let i = 0; i < 8; i += 1) {
    raw += RECOVERY_ALPHABET[randomBytes[i] % RECOVERY_ALPHABET.length]
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`
}
