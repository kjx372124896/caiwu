import { describe, expect, it } from 'vitest'
import { formatCents, MoneyParseError, parseYuanToCents } from './money'

describe('parseYuanToCents', () => {
  it.each([
    ['1,234.50', 123450],
    ['¥12.3', 1230],
    ['￥12.30', 1230],
    [' -0.05 ', -5],
    ['100', 10000],
    [19.99, 1999],
    [0, 0],
  ])('parses %p to %p', (input, expected) => {
    expect(parseYuanToCents(input)).toBe(expected)
  })

  it.each(['', 'abc', '1.234', '1,23.4', '--1'])('rejects %p', (input) => {
    expect(() => parseYuanToCents(input)).toThrow(MoneyParseError)
  })
})

describe('formatCents', () => {
  it.each([[123450, '1234.50'], [0, '0.00'], [-5, '-0.05'], [1999, '19.99']])('formats %p as %p', (cents, text) => {
    expect(formatCents(cents)).toBe(text)
  })
})
