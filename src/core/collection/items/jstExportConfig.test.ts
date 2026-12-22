import { describe, expect, it } from 'vitest'
import {
  DEFAULT_JST_EXPORT_FIELDS,
  DEFAULT_JST_EXPORT_FIELDS_TEXT,
  parseExportFields,
  paymentPeriodRange,
} from './jstExportConfig'

describe('DEFAULT_JST_EXPORT_FIELDS', () => {
  it('lists the 32 standard export fields in header order', () => {
    expect(DEFAULT_JST_EXPORT_FIELDS).toHaveLength(32)
    expect(DEFAULT_JST_EXPORT_FIELDS[0]).toBe('内部订单号')
    expect(DEFAULT_JST_EXPORT_FIELDS).toContain('卖家实收')
    expect(DEFAULT_JST_EXPORT_FIELDS).toContain('订单退款金额')
    expect(DEFAULT_JST_EXPORT_FIELDS).toContain('退款状态')
    expect(DEFAULT_JST_EXPORT_FIELDS).toContain('店铺状态')
  })

  it('builds the default text as a comma-joined field list', () => {
    expect(DEFAULT_JST_EXPORT_FIELDS_TEXT).toBe(DEFAULT_JST_EXPORT_FIELDS.join(','))
  })
})

describe('parseExportFields', () => {
  it('splits on ASCII/CJK commas, semicolons and newlines, trimming, dropping blanks and deduplicating in order', () => {
    expect(parseExportFields('内部订单号，店铺名称; 数量\n店铺名称, ,')).toEqual([
      '内部订单号',
      '店铺名称',
      '数量',
    ])
  })

  it('falls back to a copy of the default list for blank or missing input', () => {
    const fromBlank = parseExportFields('  ')
    expect(fromBlank).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
    expect(fromBlank).not.toBe(DEFAULT_JST_EXPORT_FIELDS)

    const fromUndefined = parseExportFields(undefined)
    expect(fromUndefined).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
    expect(fromUndefined).not.toBe(DEFAULT_JST_EXPORT_FIELDS)

    expect(parseExportFields(null)).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
    expect(parseExportFields(',，;；\n')).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
  })
})

describe('paymentPeriodRange', () => {
  it('returns the closed natural-month payment date range', () => {
    expect(paymentPeriodRange('2026-11')).toEqual({
      start: '2026-11-01 00:00:00',
      end: '2026-11-30 23:59:59',
    })
  })

  it('handles February in common and leap years plus December', () => {
    expect(paymentPeriodRange('2026-02')).toEqual({
      start: '2026-02-01 00:00:00',
      end: '2026-02-28 23:59:59',
    })
    expect(paymentPeriodRange('2028-02')).toEqual({
      start: '2028-02-01 00:00:00',
      end: '2028-02-29 23:59:59',
    })
    expect(paymentPeriodRange('2026-12')).toEqual({
      start: '2026-12-01 00:00:00',
      end: '2026-12-31 23:59:59',
    })
  })

  it('rejects malformed periods', () => {
    expect(() => paymentPeriodRange('2026-13')).toThrow(/无效的账期/)
    expect(() => paymentPeriodRange('abc')).toThrow(/无效的账期/)
  })
})
