import { describe, expect, it } from 'vitest'
import {
  WPS_PURCHASE_FIELDS,
  WPS_PURCHASE_FIXED_COLUMNS,
  buildWpsPurchaseRows,
  parseWpsDate,
  resolveHeaderColumns,
} from './wpsPurchasePure'

const MAPPING = {
  date: '日期',
  subOrderNo: '子订单号',
  purchaseNo: '采购单号',
  purchaseAmount: '采购金额',
  refundAmount: '退款金额',
}

describe('parseWpsDate', () => {
  it('normalizes common date strings and Excel serials', () => {
    expect(parseWpsDate('2026-11-02')).toBe('2026-11-02')
    expect(parseWpsDate('2026/11/3 10:30')).toBe('2026-11-03')
    expect(parseWpsDate('2026-11-04T08:00:00')).toBe('2026-11-04')
    expect(parseWpsDate(46023)).toBe('2026-01-01')
    expect(parseWpsDate(46327)).toBe('2026-11-01')
    expect(parseWpsDate(' 2026-11-05 ')).toBe('2026-11-05')
  })

  it('returns null for blank and invalid dates', () => {
    for (const value of ['', '   ', 'abc', '2026-13-01', '2026-02-30', null, undefined]) {
      expect(parseWpsDate(value)).toBeNull()
    }
  })
})

describe('resolveHeaderColumns', () => {
  it('matches trimmed header cells and returns first duplicate', () => {
    const result = resolveHeaderColumns(
      [' 日期 ', '子订单号', '采购单号', '采购单号', '采购金额', '退款金额'],
      MAPPING,
    )
    expect(result).toEqual({
      ok: true,
      indices: { date: 0, subOrderNo: 1, purchaseNo: 2, purchaseAmount: 4, refundAmount: 5 },
    })
  })

  it('reports missing headers', () => {
    expect(resolveHeaderColumns(['日期', '子订单号', '采购金额', '退款金额'], MAPPING)).toEqual({
      ok: false,
      missing: ['采购单号'],
    })
  })
})

describe('buildWpsPurchaseRows', () => {
  const headerRow = ['日期', '子订单号', '采购单号', '采购金额', '退款金额', '备注']
  const dataRows = [
    ['2026-11-02', 'SO-1', 'PO-1', ' 100.50 ', '0', 'a'],
    ['2026/11/3 10:30', 'SO-2', 'PO-2', '200', '', 'b'],
    [46327, 'SO-3', 'PO-3', 300, 10, 'c'],
    ['2026-10-31', 'SO-OLD', 'PO-OLD', '1', '0', 'out'],
    ['', '', '', '', '', ''],
    ['not-a-date', 'SO-BAD', 'PO-BAD', '1', '0', 'bad'],
    ['2026-11-02', 'SO-1', 'PO-1-B', '50', '5', 'dup-allowed'],
  ]

  it('keeps all in-period rows including duplicate sub-order numbers and counts skips', () => {
    const result = buildWpsPurchaseRows({
      headerRow,
      dataRows,
      mapping: MAPPING,
      period: '2026-11',
      storeName: '店铺一号',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.skippedOtherMonth).toBe(1)
    expect(result.skippedInvalidDate).toBe(1)
    expect(result.rows).toEqual([
      { 店铺: '店铺一号', 日期: '2026-11-02', 子订单编号: 'SO-1', 采购单号: 'PO-1', 登记采购金额: '100.50', 登记退款金额: '0' },
      { 店铺: '店铺一号', 日期: '2026-11-03', 子订单编号: 'SO-2', 采购单号: 'PO-2', 登记采购金额: '200', 登记退款金额: '' },
      { 店铺: '店铺一号', 日期: '2026-11-01', 子订单编号: 'SO-3', 采购单号: 'PO-3', 登记采购金额: '300', 登记退款金额: '10' },
      { 店铺: '店铺一号', 日期: '2026-11-02', 子订单编号: 'SO-1', 采购单号: 'PO-1-B', 登记采购金额: '50', 登记退款金额: '5' },
    ])
  })

  it('reports missing headers without producing rows', () => {
    const result = buildWpsPurchaseRows({
      headerRow: ['日期', '子订单号'],
      dataRows,
      mapping: MAPPING,
      period: '2026-11',
      storeName: '店铺一号',
    })
    expect(result).toEqual({ ok: false, missing: ['采购单号', '采购金额', '退款金额'] })
  })

  it('exports the fixed field metadata', () => {
    expect(WPS_PURCHASE_FIELDS.map((f) => [f.key, f.label, f.column])).toEqual([
      ['date', '日期', '日期'],
      ['subOrderNo', '子订单编号', '子订单编号'],
      ['purchaseNo', '采购单号', '采购单号'],
      ['purchaseAmount', '登记采购金额', '登记采购金额'],
      ['refundAmount', '登记退款金额', '登记退款金额'],
    ])
    expect(WPS_PURCHASE_FIXED_COLUMNS).toEqual([
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])
  })
})
