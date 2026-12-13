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

export function toDbPhMobile(input) {
  const normalized = normalizePhMobile(input)
  if (!normalized) return null
  const digits = normalized.slice(1)
  return PH_MOBILE_DB_REGEX.test(digits) ? Number(digits) : null
}

export function fromDbPhMobile(input) {
  if (input === null || input === undefined || input === '') return null
  return normalizePhMobile(String(input))
}

export function isValidPhMobile(input) {
  return normalizePhMobile(input) !== null
}

export function formatPhMobileDisplay(input) {
  const normalized = normalizePhMobile(input)
  if (!normalized) return String(input ?? '').trim()
  // +63 9XX XXX XXXX
  return `+63 ${normalized.slice(3, 6)} ${normalized.slice(6, 9)} ${normalized.slice(9, 13)}`
}

export function isValidPin(pin) {
  return PIN_REGEX.test(String(pin ?? ''))
}

export function generateRandomPin() {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const arr = new Uint32Array(1)
    globalThis.crypto.getRandomValues(arr)
    return String(arr[0] % 1_000_000).padStart(6, '0')
  }
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0')
}

