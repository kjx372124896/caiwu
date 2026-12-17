import { describe, expect, it } from 'vitest'
import { parseJstRows, toBizDate } from './jstParser'

const mapping = { storeColumn: '店铺', orderNoColumn: '订单编号', dateColumn: '付款时间', amountColumn: '实付金额' }
const validRow = { 店铺: '联调店', 订单编号: 'TB001', 付款时间: '2026-11-03 10:05:00', 实付金额: '10.00' }

describe('parseJstRows', () => {
  it('parses rows and normalizes date/amount', () => {
    const r = parseJstRows([
      { 店铺: ' 联调店 ', 订单编号: 'TB001', 付款时间: '2026/11/3 10:05:00', 实付金额: '1,234.50' },
      { 店铺: '联调店', 订单编号: 'TB002', 付款时间: new Date(2026, 10, 4, 9, 0, 0), 实付金额: 20 },
      { 店铺: '联调店', 订单编号: '', 付款时间: '2026-11-05', 实付金额: '10' },
      { 店铺: '联调店', 订单编号: 'TB003', 付款时间: 'not-a-date', 实付金额: '10' },
      { 店铺: '联调店', 订单编号: 'TB004', 付款时间: '2026-11-06', 实付金额: '1.234' },
    ], mapping)
    expect(r.records.map((x) => [x.storeName, x.orderNo, x.bizDate, x.amountCents])).toEqual([
      ['联调店', 'TB001', '2026-11-03', 123450], ['联调店', 'TB002', '2026-11-04', 2000],
    ])
    // rows[0] is Excel row 2, so the 3rd/4th/5th input rows are rows 4/5/6.
    expect(r.errors.map((e) => e.rowNumber)).toEqual([4, 5, 6])
  })

  it('reads optional expenseColumn (defaults 0)', () => {
    const r = parseJstRows([{ ...validRow, 运费: '8.00' }], { ...mapping, expenseColumn: '运费' })
    expect(r.records[0].expenseCents).toBe(800)
  })

  it('defaults expenseCents to 0 without expenseColumn or with an empty cell', () => {
    expect(parseJstRows([validRow], mapping).records[0].expenseCents).toBe(0)
    const r = parseJstRows([{ ...validRow, 运费: '' }], { ...mapping, expenseColumn: '运费' })
    expect(r.records[0].expenseCents).toBe(0)
  })

  it('numbers rows from 2 and keeps the original row as raw', () => {
    const second = { ...validRow, 订单编号: 'TB002' }
    const r = parseJstRows([validRow, second], mapping)
    expect(r.records.map((x) => x.rowNumber)).toEqual([2, 3])
    expect(r.records[0].raw).toBe(validRow)
    expect(r.records[1].raw).toBe(second)
  })

  it('reports a clear cause for missing store, order, date and amount', () => {
    const r = parseJstRows([
      { ...validRow, 店铺: '   ' },
      { ...validRow, 订单编号: '  ', 付款时间: '2026-11-03', 实付金额: 'abc' },
      { ...validRow, 付款时间: '2026-02-31' },
      { ...validRow, 实付金额: '' },
    ], mapping)
    expect(r.records).toEqual([])
    expect(r.errors.map((e) => e.rowNumber)).toEqual([2, 3, 4, 5])
    expect(r.errors[0].message).toMatch(/store/i)
    expect(r.errors[1].message).toMatch(/order/i)
    expect(r.errors[2].message).toMatch(/date/i)
    expect(r.errors[3].message).toMatch(/amount/i)
  })

  it('reports invalid expense amount as a row error', () => {
    const r = parseJstRows([{ ...validRow, 运费: 'abc' }], { ...mapping, expenseColumn: '运费' })
    expect(r.records).toEqual([])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].rowNumber).toBe(2)
    expect(r.errors[0].message).toMatch(/expense/i)
  })
})

describe('toBizDate', () => {
  it.each([
    ['2026-11-3', '2026-11-03'],
    ['2026-11-03', '2026-11-03'],
    ['2026/11/3', '2026-11-03'],
    ['2026-11-03 10:05:00', '2026-11-03'],
    ['2026/11/3 10:05:00', '2026-11-03'],
    [' 2026-11-03 ', '2026-11-03'],
    ['2026-1-5 00:00:00', '2026-01-05'],
  ])('normalizes string %j to %s', (input, expected) => {
    expect(toBizDate(input)).toBe(expected)
  })

  it.each(['', '  ', 'not-a-date', '2026-02-31', '2026-13-01', '2026-00-10', '2026-04-31', '2026/11/3/1'])(
    'returns null for invalid string %j',
    (input) => {
      expect(toBizDate(input)).toBeNull()
    },
  )

  it('uses the local year/month/day of Date instances', () => {
    expect(toBizDate(new Date(2026, 10, 4, 9, 0, 0))).toBe('2026-11-04')
    expect(toBizDate(new Date(2026, 0, 1, 23, 59, 59))).toBe('2026-01-01')
    expect(toBizDate(new Date(NaN))).toBeNull()
  })

  it('converts Excel serial numbers using the 1899-12-30 epoch', () => {
    expect(toBizDate(46329)).toBe('2026-11-03')
    expect(toBizDate(46329.75)).toBe('2026-11-03')
  })

  it('returns null for null, booleans and non-finite numbers', () => {
    expect(toBizDate(null)).toBeNull()
    expect(toBizDate(Number.NaN)).toBeNull()
    expect(toBizDate(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
