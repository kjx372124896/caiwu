import { describe, expect, it } from 'vitest'
import {
  reconcileAlipay,
  type AlipayReconciliationRawRow,
  type AlipaySourceInput,
} from './alipayReconciliation'

function row(overrides: Partial<AlipayReconciliationRawRow> = {}): AlipayReconciliationRawRow {
  return {
    账号编号: '2088001',
    账号名称: '账号一',
    发生时间: '2026-11-01 08:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '-100.00',
    '账户余额（元）': '900.00',
    ...overrides,
  }
}

function source(
  rows: AlipayReconciliationRawRow[] = [],
  overrides: Partial<AlipaySourceInput> = {},
): AlipaySourceInput {
  return { tableFound: true, missingColumns: [], rows, ...overrides }
}

describe('reconcileAlipay', () => {
  it('computes opening/closing balances per account using chronological earliest and latest rows', () => {
    const result = reconcileAlipay({
      period: '2026-11',
      store: source([
        row({ 账号编号: 'B', 账号名称: '店铺B', 发生时间: '2026-11-05 10:00:00', '支出金额（-元）': '-100', '账户余额（元）': '400' }),
        row({ 账号编号: 'A', 账号名称: '店铺A', 发生时间: '2026-11-10 09:00:00', '收入金额（+元）': '50', '支出金额（-元）': '0', '账户余额（元）': '950' }),
        row({ 账号编号: 'A', 账号名称: '店铺A', 发生时间: '2026-11-01 08:00:00', '支出金额（-元）': '-100', '账户余额（元）': '900' }),
      ]),
      procurement: source([]),
    })

    expect(result.period).toBe('2026-11')
    expect(result.store.accounts).toEqual([
      {
        accountId: 'A',
        accountName: '店铺A',
        openingBalanceCents: 100000,
        totalIncomeCents: 5000,
        totalExpenseCents: 10000,
        closingBalanceCents: 95000,
        lastRecordedBalanceCents: 95000,
        balanceDifferenceCents: 0,
        rowCount: 2,
      },
      {
        accountId: 'B',
        accountName: '店铺B',
        openingBalanceCents: 50000,
        totalIncomeCents: 0,
        totalExpenseCents: 10000,
        closingBalanceCents: 40000,
        lastRecordedBalanceCents: 40000,
        balanceDifferenceCents: 0,
        rowCount: 1,
      },
    ])
    expect(result.store.warnings).toEqual([])
  })

  it('falls back to account id when the optional account name is absent and treats blank amounts as zero', () => {
    const result = reconcileAlipay({
      period: '2026-11',
      store: source([
        row({
          账号编号: '20886427316302000156',
          账号名称: null,
          '收入金额（+元）': null,
          '支出金额（-元）': '',
          '账户余额（元）': '100',
        }),
      ]),
      procurement: source([]),
    })

    expect(result.store.accounts[0]).toMatchObject({
      accountId: '20886427316302000156',
      accountName: '账号 20886427316302000156',
      openingBalanceCents: 10000,
      totalIncomeCents: 0,
      totalExpenseCents: 0,
      closingBalanceCents: 10000,
      lastRecordedBalanceCents: 10000,
    })
  })

  it('skips invalid amount/balance rows and warns about invalid dates', () => {
    const result = reconcileAlipay({
      period: '2026-11',
      store: source([
        row({ 发生时间: '坏时间', '支出金额（-元）': '-100', '账户余额（元）': '900' }),
        row({ '支出金额（-元）': 'abc' }),
        row({ '账户余额（元）': '' }),
      ]),
      procurement: source([]),
    })

    expect(result.store.rowCount).toBe(3)
    expect(result.store.accounts).toHaveLength(1)
    expect(result.store.accounts[0]).toMatchObject({
      openingBalanceCents: 100000,
      closingBalanceCents: 90000,
    })
    expect(result.store.warnings).toEqual([
      '店铺支付宝账单 第 1 行发生时间无法解析',
      '店铺支付宝账单 有 2 行金额格式错误已跳过',
    ])
  })

  it('warns when calculated closing balance differs from the last recorded balance', () => {
    const result = reconcileAlipay({
      period: '2026-11',
      store: source([
        row({ 发生时间: '2026-11-01 08:00:00', '收入金额（+元）': '100', '支出金额（-元）': '0', '账户余额（元）': '1100' }),
        row({ 发生时间: '2026-11-02 08:00:00', '收入金额（+元）': '0', '支出金额（-元）': '-100', '账户余额（元）': '900' }),
      ]),
      procurement: source([]),
    })

    expect(result.store.accounts[0]).toMatchObject({
      openingBalanceCents: 100000,
      closingBalanceCents: 100000,
      lastRecordedBalanceCents: 90000,
      balanceDifferenceCents: 10000,
    })
    expect(result.store.warnings).toEqual([
      '店铺支付宝账单 账号 账号一（2088001）期末余额与最后流水余额不一致：计算 1000.00，流水 900.00',
    ])
  })

  it('reports missing table and missing columns for each source', () => {
    const result = reconcileAlipay({
      period: '2026-11',
      store: source([], { tableFound: false }),
      procurement: source([], { missingColumns: ['账号编号', '账户余额（元）'] }),
    })

    expect(result.store.accounts).toEqual([])
    expect(result.store.warnings).toEqual(['缺少数据表：店铺支付宝账单'])
    expect(result.procurement.accounts).toEqual([])
    expect(result.procurement.warnings).toEqual([
      '数据表「采购支付宝账单」缺少列：账号编号、账户余额（元）',
    ])
  })
})
