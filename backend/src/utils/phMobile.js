const PH_MOBILE_E164_REGEX = /^\+639\d{9}$/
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

export function isValidPhMobile(input) {
  return normalizePhMobile(input) !== null
}

export function isValidPin(pin) {
  return PIN_REGEX.test(String(pin ?? ''))
}
