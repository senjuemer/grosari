const PH_MOBILE_E164_REGEX = /^\+639\d{9}$/
const PH_MOBILE_DB_REGEX = /^639\d{9}$/
const PIN_REGEX = /^\d{6}$/

/**
 * Normalizes Philippine mobile numbers (`09XXXXXXXXX`, `9XXXXXXXXX`, `639XXXXXXXXX`,
 * `+639XXXXXXXXX`) into canonical E.164 format (`+639XXXXXXXXX`).
 * Returns `null` when invalid.
 */
export function normalizePhMobile(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  const stripped = raw.replace(/[\s\-().]/g, '')
  let normalized = null
  if (/^\+639\d{9}$/.test(stripped)) {
    normalized = stripped
  } else if (/^639\d{9}$/.test(stripped)) {
    normalized = `+${stripped}`
  } else if (/^09\d{9}$/.test(stripped)) {
    normalized = `+63${stripped.slice(1)}`
  } else if (/^9\d{9}$/.test(stripped)) {
    normalized = `+63${stripped}`
  }
  return normalized && PH_MOBILE_E164_REGEX.test(normalized) ? normalized : null
}

/**
 * Converts a canonical or user-supplied Philippine mobile number into the
 * 12-digit numeric `639XXXXXXXXX` value stored in PostgreSQL BIGINT columns.
 * Returns `null` when invalid.
 */
export function toDbPhMobile(input) {
  const normalized = normalizePhMobile(input)
  if (!normalized) return null
  const digits = normalized.slice(1)
  if (!PH_MOBILE_DB_REGEX.test(digits)) return null
  return Number(digits)
}

/**
 * Formats a 12-digit PostgreSQL BIGINT (`639XXXXXXXXX`) or E.164 value back
 * into canonical `+639XXXXXXXXX` format for API JSON responses.
 */
export function fromDbPhMobile(input) {
  if (input === null || input === undefined || input === '') return null
  return normalizePhMobile(String(input))
}

export function isValidPhMobile(input) {
  return normalizePhMobile(input) !== null
}

export function isValidPin(pin) {
  return PIN_REGEX.test(String(pin ?? ''))
}
