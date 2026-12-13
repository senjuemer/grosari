export function normalizeNamePart(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export function buildFullName(firstName, lastName) {
  return [normalizeNamePart(firstName), normalizeNamePart(lastName)].filter(Boolean).join(' ')
}

export function formatFullName(value) {
  const firstName = normalizeNamePart(value?.firstName ?? value?.first_name)
  const lastName = normalizeNamePart(value?.lastName ?? value?.last_name)
  if (firstName && lastName) return `${firstName} ${lastName}`

  const legacyName = normalizeNamePart(
    typeof value === 'string'
      ? value
      : value?.displayName || value?.display_name || value?.fullName || value?.full_name,
  )
  return legacyName || buildFullName(firstName, lastName)
}
