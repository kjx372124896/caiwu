import { describe, expect, it } from 'vitest'
import { formatDateTime, lastMonth } from './utils'

describe('lastMonth', () => {
  it('returns December of the previous year for January', () => {
    expect(lastMonth(new Date(2026, 0, 15))).toBe('2025-12')
  })

  it('returns the previous month zero-padded for other months', () => {
    expect(lastMonth(new Date(2026, 2, 31))).toBe('2026-02')
  })
})

describe('formatDateTime', () => {
  it('formats local date-time components of the ISO instant as YYYY-MM-DD HH:mm:ss', () => {
    const local = new Date(2026, 11, 18, 9, 5, 7)
    const iso = local.toISOString()
    expect(formatDateTime(iso)).toBe('2026-12-18 09:05:07')
  })

  it('uses local time, not the UTC wall-clock of the ISO string', () => {
    const local = new Date(2026, 0, 2, 23, 59, 1)
    const expected = '2026-01-02 23:59:01'
    expect(formatDateTime(local.toISOString())).toBe(expected)
    expect(formatDateTime(`${local.toISOString().slice(0, 10)}T23:59:01`)).toBe(expected)
  })

  it('returns the original string for invalid dates and empty input', () => {
    expect(formatDateTime('not-a-date')).toBe('not-a-date')
    expect(formatDateTime('')).toBe('')
  })
})
