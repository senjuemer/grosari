export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/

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

/**
 * Trims and lowercases an email address. Returns `null` when invalid.
 */
export function normalizeEmail(input) {
  const clean = String(input ?? '').trim().toLowerCase()
  if (!clean || clean.length > 254 || !EMAIL_REGEX.test(clean)) return null
  return clean
}

export function isValidEmail(input) {
  return normalizeEmail(input) !== null
}

export function isValidPassword(password) {
  return PASSWORD_REGEX.test(String(password ?? ''))
}

export function formatUsernameHandle(username) {
  const clean = normalizeUsername(username)
  return clean ? `@${clean}` : ''
}
