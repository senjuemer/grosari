export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,12}$/
export const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d!@#$%^&*()_+\-=.]{6,64}$/
export const CUSTOM_SECURITY_QUESTION_OPTION = '__custom__'

export const SECURITY_QUESTIONS = Object.freeze([
  'What was the name of your first sari-sari store or childhood pet?',
  'What is the name of the barangay or street where you grew up?',
  "What is your mother's maiden middle or last name?",
  'What was the name of your elementary school?',
  'What is your favorite Filipino dish?',
  'What city or municipality were you born in?',
])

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

/**
 * Trims and validates a password recovery security question (5-200 chars).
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
 * and converting to lowercase so capitalization differences never block recovery.
 */
export function normalizeSecurityAnswer(input) {
  const clean = String(input ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  if (clean.length < 2 || clean.length > 200) return null
  return clean
}

export function isValidSecurityAnswer(input) {
  return normalizeSecurityAnswer(input) !== null
}

export function formatUsernameHandle(username) {
  const clean = normalizeUsername(username)
  return clean ? `@${clean}` : ''
}
