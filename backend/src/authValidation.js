export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    return 'Password must be between 12 and 72 characters.'
  }
  return null
}

export function validateCredentials(body) {
  const email = normalizeEmail(body?.email)
  const password = body?.password

  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Enter a valid email address.' }
  }

  const passwordError = validatePassword(password)
  if (passwordError) return { error: passwordError }

  return { email, password }
}
