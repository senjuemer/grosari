const PH_MOBILE_E164_REGEX = /^\+639\d{9}$/
const PH_MOBILE_09_REGEX = /^09\d{9,10}$/
const PH_MOBILE_63_REGEX = /^63\d{10,11}$/
const PIN_REGEX = /^\d{6}$/

/**
 * Returns the dynamic maxLength for a Philippine mobile/contact input:
 * - 12 when starting with `09`
 * - 13 when starting with `63`
 * - 13 otherwise
 */
export function getPhMobileMaxLength(input) {
  const digits = String(input ?? '').replace(/\D/g, '')
  if (digits.startsWith('09')) return 12
  if (digits.startsWith('63')) return 13
  return 13
}

/**
 * Sanitizes live user input for Philippine mobile/contact fields:
 * - Strips non-digit characters
 * - Caps length at 12 for `09...`, 13 for `63...`, 13 otherwise
 * - Returns an immediate user-facing error when limits or prefix rules are violated
 */
export function sanitizePhMobileInput(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '')
  if (!digits) {
    return { value: '', maxLength: 13, error: null }
  }

  if (digits.startsWith('09')) {
    if (digits.length > 12) {
      return {
        value: digits.slice(0, 12),
        maxLength: 12,
        error: 'Numbers starting with 09 can only have up to 12 digits.',
      }
    }
    return { value: digits, maxLength: 12, error: null }
  }

  if (digits.startsWith('63')) {
    if (digits.length > 13) {
      return {
        value: digits.slice(0, 13),
        maxLength: 13,
        error: 'Numbers starting with 63 can only have up to 13 digits.',
      }
    }
    return { value: digits, maxLength: 13, error: null }
  }

  if (digits.length > 13) {
    return {
      value: digits.slice(0, 13),
      maxLength: 13,
      error: 'Maximum 13 digits allowed. Mobile number must start with 09 or 63.',
    }
  }

  if ((digits.length === 1 && digits !== '0' && digits !== '6') || digits.length >= 2) {
    return {
      value: digits,
      maxLength: 13,
      error: 'Mobile number must start with 09 or 63.',
    }
  }

  return { value: digits, maxLength: 13, error: null }
}

/**
 * Validates a Philippine mobile/contact number for storage in `VARCHAR(13)`.
 * Enforces digits-only `09` (11–12 digits) or `63` (12–13 digits).
 */
export function validatePhMobileInput(input, { required = false } = {}) {
  const raw = String(input ?? '').trim()
  if (!raw) {
    if (required) {
      return { valid: false, value: null, error: 'Mobile number is required.' }
    }
    return { valid: true, value: null, error: null }
  }

  const stripped = raw.replace(/[\s\-().]/g, '')
  const withoutPlus = stripped.startsWith('+') ? stripped.slice(1) : stripped
  if (!/^\d+$/.test(withoutPlus)) {
    return { valid: false, value: null, error: 'Mobile number must contain digits only.' }
  }

  const digits = /^9\d{9}$/.test(withoutPlus) ? `0${withoutPlus}` : withoutPlus

  if (digits.length > 13) {
    return { valid: false, value: null, error: 'Maximum 13 digits allowed.' }
  }

  if (digits.startsWith('09')) {
    if (digits.length > 12) {
      return { valid: false, value: null, error: 'Numbers starting with 09 can only have up to 12 digits.' }
    }
    if (digits.length < 11) {
      return { valid: false, value: null, error: 'Numbers starting with 09 must have 11 to 12 digits.' }
    }
    return { valid: true, value: digits, error: null }
  }

  if (digits.startsWith('63')) {
    if (digits.length > 13) {
      return { valid: false, value: null, error: 'Numbers starting with 63 can only have up to 13 digits.' }
    }
    if (digits.length < 12) {
      return { valid: false, value: null, error: 'Numbers starting with 63 must have 12 to 13 digits.' }
    }
    return { valid: true, value: digits, error: null }
  }

  return { valid: false, value: null, error: 'Mobile number must start with 09 or 63.' }
}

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
 * Converts a user-supplied Philippine mobile/contact number into the validated
 * digits-only `VARCHAR(13)` string (`09...` up to 12 digits, `63...` up to 13 digits).
 * Returns `null` when empty or invalid.
 */
export function toDbPhMobile(input) {
  const result = validatePhMobileInput(input, { required: false })
  if (!result.valid || !result.value) return null
  if (!PH_MOBILE_09_REGEX.test(result.value) && !PH_MOBILE_63_REGEX.test(result.value)) {
    return null
  }
  return result.value
}

/**
 * Reads a stored `VARCHAR(13)` (or legacy BIGINT) phone value back cleanly as
 * a digits-only string (`09...` or `63...`).
 */
export function fromDbPhMobile(input) {
  if (input === null || input === undefined || input === '') return null
  const raw = String(input).trim()
  if (!raw) return null
  const dbVal = toDbPhMobile(raw)
  return dbVal || raw
}

export function isValidPhMobile(input) {
  return validatePhMobileInput(input, { required: true }).valid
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

