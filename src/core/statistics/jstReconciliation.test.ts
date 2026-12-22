import { describe, expect, it } from 'vitest'
import {
  reconcileJstOrders,
  type JstReconciliationRawRow,
} from './jstReconciliation'

function row(overrides: Partial<JstReconciliationRawRow> = {}): JstReconciliationRawRow {
  return {
    店铺名称: '店铺A',
    付款日期: '2026-11-01 10:00:00',
    账期: '2026-11',
    店铺状态: '交易成功',
    退款状态: '未申请退款',
    卖家实收: '100',
    订单退款金额: '0',
    ...overrides,
  }
}

describe('reconcileJstOrders', () => {
  it('groups by store and month with dynamic status columns and zero-filled gaps', () => {
    const result = reconcileJstOrders({
      tableFound: true,
      missingColumns: [],
      rows: [
        row({ 店铺名称: '店铺A', 卖家实收: '100', 订单退款金额: '0' }),
        row({
          店铺名称: '店铺A',
          店铺状态: '等待卖家发货',
          退款状态: '成功退款',
          卖家实收: '50.5',
          订单退款金额: '20.25',
        }),
        row({
          店铺名称: '店铺B',
          付款日期: '2026-10-03 08:00:00',
          账期: '2026-10',
          卖家实收: '30',
          订单退款金额: '0',
        }),
      ],
    })

    expect(result.storeStatuses).toEqual(['交易成功', '等待卖家发货'])
    expect(result.refundStatuses).toEqual(['未申请退款', '成功退款'])
    expect(result.rows).toEqual([
      {
        storeName: '店铺A',
        month: '2026-11',
        sellerReceiptByStoreStatusCents: { 交易成功: 10000, 等待卖家发货: 5050 },
        orderRefundByRefundStatusCents: { 未申请退款: 0, 成功退款: 2025 },
      },
      {
        storeName: '店铺B',
        month: '2026-10',
        sellerReceiptByStoreStatusCents: { 交易成功: 3000, 等待卖家发货: 0 },
        orderRefundByRefundStatusCents: { 未申请退款: 0, 成功退款: 0 },
      },
    ])
    expect(result.source).toEqual({ tableFound: true, rowCount: 3, missingColumns: [] })
    expect(result.warnings).toEqual([])
  })

  it('falls back to period and then unknown month when payment date is missing or invalid', () => {
    const result = reconcileJstOrders({
      tableFound: true,
      missingColumns: [],
      rows: [
        row({ 店铺名称: '店铺A', 付款日期: '', 账期: '2026-10' }),
        row({ 店铺名称: '店铺B', 付款日期: '不是日期', 账期: '2026-09' }),
        row({ 店铺名称: '店铺C', 付款日期: '', 账期: '' }),
      ],
    })

    expect(result.rows.map((entry) => [entry.storeName, entry.month])).toEqual([
      ['店铺A', '2026-10'],
      ['店铺B', '2026-09'],
      ['店铺C', '未知月份'],
    ])
  })

  it('maps blank statuses to 未填写, treats blank amounts as zero, and skips invalid amounts with a warning', () => {
    const result = reconcileJstOrders({
      tableFound: true,
      missingColumns: [],
      rows: [
        row({ 店铺状态: '', 退款状态: '', 卖家实收: '', 订单退款金额: '' }),
        row({ 店铺名称: '店铺B', 卖家实收: 'abc', 订单退款金额: '10' }),
      ],
    })

    expect(result.storeStatuses).toEqual(['未填写'])
    expect(result.refundStatuses).toEqual(['未填写'])
    expect(result.rows).toEqual([
      {
        storeName: '店铺A',
        month: '2026-11',
        sellerReceiptByStoreStatusCents: { 未填写: 0 },
        orderRefundByRefundStatusCents: { 未填写: 0 },
      },
    ])
    expect(result.warnings).toEqual(['有 1 行金额格式错误已跳过'])
  })

  it('reports missing table and missing columns without throwing', () => {
    const missingTable = reconcileJstOrders({ tableFound: false, missingColumns: [], rows: [] })
    expect(missingTable.rows).toEqual([])
    expect(missingTable.warnings).toEqual(['缺少数据表：聚水潭订单明细'])
    expect(missingTable.source).toEqual({ tableFound: false, rowCount: 0, missingColumns: [] })

    const missingColumns = reconcileJstOrders({
      tableFound: true,
      missingColumns: ['店铺名称', '卖家实收'],
      rows: [],
    })
    expect(missingColumns.rows).toEqual([])
    expect(missingColumns.warnings).toEqual([
      '数据表「聚水潭订单明细」缺少列：店铺名称、卖家实收',
    ])
  })
})
