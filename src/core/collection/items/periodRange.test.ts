import { describe, expect, it } from 'vitest'
import { monthPeriodRange } from './periodRange'

describe('monthPeriodRange', () => {
  it('returns the closed natural-month ranges', () => {
    expect(monthPeriodRange('2026-11')).toEqual({
      period: '2026-11',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      startDateTime: '2026-11-01 00:00:00',
      endDateTime: '2026-11-30 23:59:59',
    })
  })

  it('handles February in common and leap years plus December', () => {
    expect(monthPeriodRange('2026-02')).toMatchObject({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    })
    expect(monthPeriodRange('2028-02')).toMatchObject({
      startDate: '2028-02-01',
      endDate: '2028-02-29',
    })
    expect(monthPeriodRange('2026-12')).toMatchObject({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
    })
  })

  it('rejects malformed periods', () => {
    expect(() => monthPeriodRange('2026-13')).toThrow(/无效的账期/)
    expect(() => monthPeriodRange('abc')).toThrow(/无效的账期/)
  })
})
