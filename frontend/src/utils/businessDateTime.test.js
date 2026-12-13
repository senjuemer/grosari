import { describe, expect, it } from 'vitest'
import { formatManilaDateTime } from './businessDateTime'

describe('Philippine business date and time', () => {
  it('uses Asia/Manila across midnight and year boundaries', () => {
    expect(formatManilaDateTime(new Date('2026-12-31T15:59:59.000Z'))).toMatchObject({
      date: 'Thursday, December 31, 2026',
      shortDate: 'Dec 31',
      time: '11:59:59 PM',
    })
    expect(formatManilaDateTime(new Date('2026-12-31T16:00:00.000Z')).date).toBe('Friday, January 1, 2027')
  })

  it('rejects invalid date values rather than displaying a misleading clock', () => {
    expect(() => formatManilaDateTime('not-a-date')).toThrow(/valid date/i)
  })
})
