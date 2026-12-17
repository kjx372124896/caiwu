import { describe, expect, it } from 'vitest'
import { lastMonth } from './utils'

describe('lastMonth', () => {
  it('returns December of the previous year for January', () => {
    expect(lastMonth(new Date(2026, 0, 15))).toBe('2025-12')
  })

  it('returns the previous month zero-padded for other months', () => {
    expect(lastMonth(new Date(2026, 2, 31))).toBe('2026-02')
  })
})
