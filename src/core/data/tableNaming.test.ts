import { describe, expect, it } from 'vitest'
import {
  assertValidDynamicTableName,
  inferTypeHint,
  isDirectColumnName,
  planDynamicColumns,
  toDbText,
} from './tableNaming'

describe('dynamic table naming', () => {
  it('accepts Chinese column headers and rejects English, system, overlength, control chars', () => {
    expect(isDirectColumnName('内部订单号', '聚水潭订单明细')).toBe(true)
    expect(isDirectColumnName('SKU', '聚水潭订单明细')).toBe(false)
    expect(isDirectColumnName('账期', '聚水潭订单明细')).toBe(false)
    expect(isDirectColumnName('一'.repeat(22), '聚水潭订单明细')).toBe(false)
    expect(isDirectColumnName('a\u0000b', '聚水潭订单明细')).toBe(false)
    expect(isDirectColumnName('', '聚水潭订单明细')).toBe(false)
  })

  it('plans new columns, keeping existing order and generating 列N fallbacks', () => {
    const existing = [{ 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '文本' as const }]
    const headers = ['内部订单号', 'SKU', '账期', '超长列'.repeat(8)]
    const samples = [
      { 内部订单号: 12, SKU: 'abc', 账期: '2026-11', ['超长列'.repeat(8)]: 1 },
    ]
    const plan = planDynamicColumns(headers, existing, samples)
    expect(plan.columns.map((c) => [c.原始表头, c.物理列名, c.类型提示])).toEqual([
      ['内部订单号', '内部订单号', '文本'],
      ['SKU', '列1', '文本'],
      ['账期', '列2', '文本'],
      ['超长列'.repeat(8), '列3', '数字'],
    ])
    expect(plan.added.map((c) => c.物理列名)).toEqual(['列1', '列2', '列3'])
  })

  it('validates dynamic table names', () => {
    expect(() => assertValidDynamicTableName('聚水潭订单明细')).not.toThrow()
    expect(() => assertValidDynamicTableName('jst_orders_data')).toThrow('数据表名不合法')
    expect(() => assertValidDynamicTableName('聚'.repeat(22))).toThrow('数据表名不合法')
  })

  it('converts values to text and infers type hints', () => {
    expect(toDbText(12.5)).toBe('12.5')
    expect(toDbText(null)).toBeNull()
    expect(toDbText(undefined)).toBeNull()
    expect(toDbText(true)).toBe('1')
    expect(toDbText(false)).toBe('0')
    expect(toDbText('abc')).toBe('abc')
    expect(toDbText({ a: 1 })).toBe('{"a":1}')
    expect(toDbText(Number.NaN)).toBeNull()
    expect(inferTypeHint(12)).toBe('数字')
    expect(inferTypeHint(' 12.5 ')).toBe('数字')
    expect(inferTypeHint('-3')).toBe('数字')
    expect(inferTypeHint('abc')).toBe('文本')
    expect(inferTypeHint(null)).toBe('文本')
  })
})
