export const BUSINESS_TIME_ZONE = 'Asia/Manila'

const longDateFormatter = new Intl.DateTimeFormat('en-PH', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: BUSINESS_TIME_ZONE,
})
const shortDateFormatter = new Intl.DateTimeFormat('en-PH', {
  month: 'short',
  day: 'numeric',
  timeZone: BUSINESS_TIME_ZONE,
})
const timeFormatter = new Intl.DateTimeFormat('en-PH', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
  timeZone: BUSINESS_TIME_ZONE,
})

export function formatManilaDateTime(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw new TypeError('A valid date is required.')
  return {
    date: longDateFormatter.format(date),
    shortDate: shortDateFormatter.format(date),
    time: timeFormatter.format(date),
    iso: date.toISOString(),
  }
}
