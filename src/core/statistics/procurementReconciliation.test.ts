import { describe, expect, it } from 'vitest'
import {
  reconcileProcurement,
  type ProcurementReconciliationInput,
  type ReconciliationRawRow,
  type ReconciliationSourceInput,
} from './procurementReconciliation'

function ord(n: number): string {
  return '5127' + String(n).padStart(15, '0')
}

let flowSeq = 0

function alipayRow(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  flowSeq += 1
  return {
    账号编号: 'acc-1',
    账号名称: '采购一',
    账务流水号: `flow-${flowSeq}`,
    业务流水号: null,
    商户订单号: null,
    商品名称: null,
    发生时间: '2026-11-01 10:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '0.00',
    交易渠道: '支付宝',
    业务类型: '其它',
    备注: null,
    ...overrides,
  }
}

function alibabaRow(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    订单编号: ord(1),
    '实付款(元)': '0',
    订单状态: '交易成功',
    订单付款时间: null,
    货品标题: '商品',
    ...overrides,
  }
}

function wpsRow(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    店铺: '店1',
    日期: '2026-11-01',
    子订单编号: 'sub-1',
    采购单号: ord(1),
    登记采购金额: '0',
    登记退款金额: '',
    ...overrides,
  }
}

function source(
  rows: ReconciliationRawRow[] = [],
  extra: Partial<ReconciliationSourceInput> = {},
): ReconciliationSourceInput {
  return { tableFound: true, missingColumns: [], rows, ...extra }
}

function input(parts: {
  alipay?: ReconciliationRawRow[]
  alibaba?: ReconciliationRawRow[]
  wps?: ReconciliationRawRow[]
  alipaySource?: Partial<ReconciliationSourceInput>
  alibabaSource?: Partial<ReconciliationSourceInput>
  wpsSource?: Partial<ReconciliationSourceInput>
}): ProcurementReconciliationInput {
  return {
    period: '2026-11',
    procurementAlipay: source(parts.alipay ?? [], parts.alipaySource),
    alibabaOrders: source(parts.alibaba ?? [], parts.alibabaSource),
    purchaseRegistration: source(parts.wps ?? [], parts.wpsSource),
  }
}

function order(result: ReturnType<typeof reconcileProcurement>, orderNo: string) {
  const row = result.orders.find((candidate) => candidate.orderNo === orderNo)
  if (!row) throw new Error(`missing order ${orderNo}`)
  return row
}

function issueCodes(row: { issues: Array<{ code: string }> }): string[] {
  return row.issues.map((issue) => issue.code)
}

describe('reconcileProcurement', () => {
  it('deduplicates Alibaba SKU rows and matches direct Alipay payment/refund', () => {
    const A = ord(1)
    const result = reconcileProcurement(
      input({
        alibaba: [
          alibabaRow({
            订单编号: A,
            '实付款(元)': '16.5',
            订单付款时间: '2026-11-01 10:00:05',
            货品标题: '商品甲',
          }),
          alibabaRow({
            订单编号: A,
            '实付款(元)': '16.5',
            订单付款时间: '2026-11-01 10:00:05',
            货品标题: '商品乙',
          }),
        ],
        alipay: [
          alipayRow({
            商户订单号: `T50060NP${A}`,
            '支出金额（-元）': '-16.50',
            发生时间: '2026-11-01 10:00:06',
          }),
          alipayRow({
            商户订单号: `T50060NP${A}`,
            '收入金额（+元）': '5.00',
            发生时间: '2026-11-02 10:00:00',
          }),
        ],
        wps: [wpsRow({ 采购单号: A, 登记采购金额: '16.5', 登记退款金额: '4' })],
      }),
    )

    expect(result.orders).toHaveLength(1)
    const row = order(result, A)
    expect(row.alibabaAmountCents).toBe(1650)
    expect(row.alipayPaidCents).toBe(1650)
    expect(row.alipayRefundCents).toBe(500)
    expect(row.registeredNetCents).toBe(1250)
    expect(row.netDiffCents).toBe(100)
    expect(issueCodes(row)).toEqual(['refund_diff'])
    expect(row.status).toBe('abnormal')
    expect(row.title).toContain('商品甲')
    expect(row.title).toContain('商品乙')
  })

  it('matches one online payment to multiple orders across adjacent seconds only when exact subset is unique', () => {
    const B1 = ord(21)
    const B2 = ord(22)
    const B3 = ord(23)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            业务类型: '在线支付',
            '支出金额（-元）': '-100.06',
            发生时间: '2026-11-02 10:27:59',
          }),
        ],
        alibaba: [
          alibabaRow({
            订单编号: B1,
            '实付款(元)': '72.62',
            订单付款时间: '2026-11-02 10:28:01',
          }),
          alibabaRow({
            订单编号: B2,
            '实付款(元)': '27.44',
            订单付款时间: '2026-11-02 10:28:02',
          }),
          alibabaRow({
            订单编号: B3,
            '实付款(元)': '99',
            订单付款时间: '2026-11-02 10:27:40',
          }),
        ],
      }),
    )

    const b1 = order(result, B1)
    const b2 = order(result, B2)
    const b3 = order(result, B3)
    expect(b1.paymentAccountIds).toEqual(['acc-1'])
    expect(b1.alipayPaidCents).toBe(7262)
    expect(b2.paymentAccountIds).toEqual(['acc-1'])
    expect(b2.alipayPaidCents).toBe(2744)
    expect(b3.alipayPaidCents).toBe(0)
    expect(issueCodes(b3)).toContain('alipay_payment_unmatched')
    expect(result.unmatchedPayments).toEqual([])
    expect(result.summary.allocatedPaymentCents).toBe(10006)
  })

  it('leaves an online payment unmatched when amount differs (284.24 vs 268.00)', () => {
    const C1 = ord(31)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            业务类型: '在线支付',
            '支出金额（-元）': '-284.24',
            发生时间: '2026-11-12 09:21:07',
          }),
        ],
        alibaba: [
          alibabaRow({
            订单编号: C1,
            '实付款(元)': '268',
            订单付款时间: '2026-11-12 09:21:09',
          }),
        ],
      }),
    )

    const c1 = order(result, C1)
    expect(c1.alipayPaidCents).toBe(0)
    expect(issueCodes(c1)).toEqual(['alipay_payment_unmatched'])
    expect(result.unmatchedPayments).toHaveLength(1)
    const unmatched = result.unmatchedPayments[0]
    expect(unmatched.reason).toBe('no_exact_subset')
    expect(unmatched.exactSubsetCount).toBe(0)
    expect(unmatched.candidateOrders).toEqual([
      { orderNo: C1, amountCents: 26800, paidTime: '2026-11-12 09:21:09' },
    ])
    expect(result.summary.allocatedPaymentCents).toBe(0)
    expect(result.summary.unallocatedPaymentCents).toBe(28424)
  })

  it('does not guess when two accounts can match the same payment', () => {
    const D1 = ord(41)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            账号编号: 'acc-1',
            账号名称: '采购一',
            业务类型: '在线支付',
            '支出金额（-元）': '-50.00',
            发生时间: '2026-11-03 10:00:00',
          }),
          alipayRow({
            账号编号: 'acc-2',
            账号名称: '采购二',
            业务类型: '在线支付',
            '支出金额（-元）': '-50.00',
            发生时间: '2026-11-03 10:00:00',
          }),
        ],
        alibaba: [
          alibabaRow({
            订单编号: D1,
            '实付款(元)': '50',
            订单付款时间: '2026-11-03 10:00:02',
          }),
        ],
      }),
    )

    expect(result.unmatchedPayments).toHaveLength(2)
    expect(result.unmatchedPayments.map((flow) => flow.reason)).toEqual(['conflict', 'conflict'])
    expect(result.unmatchedPayments.map((flow) => flow.flow.accountId).sort()).toEqual([
      'acc-1',
      'acc-2',
    ])
    const d1 = order(result, D1)
    expect(d1.alipayPaidCents).toBe(0)
    expect(d1.paymentAccountIds).toEqual([])
  })

  it('reports ambiguous subsets when multiple order combinations sum to the same amount', () => {
    const E1 = ord(51)
    const E2 = ord(52)
    const E3 = ord(53)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            业务类型: '在线支付',
            '支出金额（-元）': '-30.00',
            发生时间: '2026-11-04 10:00:00',
          }),
        ],
        alibaba: [
          alibabaRow({ 订单编号: E1, '实付款(元)': '10', 订单付款时间: '2026-11-04 10:00:02' }),
          alibabaRow({ 订单编号: E2, '实付款(元)': '10', 订单付款时间: '2026-11-04 10:00:02' }),
          alibabaRow({ 订单编号: E3, '实付款(元)': '20', 订单付款时间: '2026-11-04 10:00:02' }),
        ],
      }),
    )

    expect(result.unmatchedPayments).toHaveLength(1)
    expect(result.unmatchedPayments[0].reason).toBe('ambiguous_subset')
    expect(result.unmatchedPayments[0].exactSubsetCount).toBe(2)
  })

  it('classifies cross-month refund, non-T50060NP income and transfers', () => {
    const F1 = ord(61)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            商户订单号: `T50060NP${ord(999)}`,
            '收入金额（+元）': '10.80',
            发生时间: '2026-11-01 09:00:00',
          }),
          alipayRow({
            商户订单号: '110906001',
            '收入金额（+元）': '268.00',
            商品名称: '跨境商品',
            发生时间: '2026-11-12 17:27:12',
          }),
          alipayRow({
            商户订单号: '110906002',
            '收入金额（+元）': '16.24',
            商品名称: '官方货运配送服务',
            发生时间: '2026-11-12 17:27:41',
          }),
          alipayRow({
            '收入金额（+元）': '2000.00',
            备注: '转账',
            发生时间: '2026-11-04 13:06:09',
          }),
          alipayRow({
            商户订单号: `T50060NP${F1}`,
            '支出金额（-元）': '-8.80',
            发生时间: '2026-11-01 13:04:54',
          }),
        ],
      }),
    )

    expect(result.summary.alipayRefundCents).toBe(29504)
    expect(result.summary.alipayPaymentCents).toBe(880)
    expect(result.transfers).toHaveLength(1)
    expect(result.unmatchedIncomes).toHaveLength(3)
    expect(result.orders).toHaveLength(1)
    expect(result.orders[0].orderNo).toBe(F1)
    expect(result.summary.allocatedRefundCents).toBe(0)
    expect(result.summary.unallocatedRefundCents).toBe(29504)
    expect(issueCodes(result.orders[0])).toContain('missing_registration')
  })

  it('assigns multi-order WPS rows only via unique one-to-one net match', () => {
    const G1 = ord(71)
    const G2 = ord(72)
    const base = {
      alipay: [
        alipayRow({
          商户订单号: `T50060NP${G1}`,
          '支出金额（-元）': '-66.80',
          发生时间: '2026-11-20 09:32:44',
        }),
        alipayRow({
          商户订单号: `T50060NP${G2}`,
          '支出金额（-元）': '-26.00',
          发生时间: '2026-11-24 13:43:54',
        }),
      ],
      alibaba: [
        alibabaRow({
          订单编号: G1,
          '实付款(元)': '66.8',
          订单付款时间: '2026-11-20 09:32:42',
        }),
        alibabaRow({
          订单编号: G2,
          '实付款(元)': '26',
          订单付款时间: '2026-11-24 13:43:52',
        }),
      ],
    }
    const matched = reconcileProcurement(
      input({
        ...base,
        wps: [
          wpsRow({ 子订单编号: 'sub-a', 采购单号: `${G1} // ${G2}`, 登记采购金额: '66.8' }),
          wpsRow({ 子订单编号: 'sub-b', 采购单号: `${G1} // ${G2}`, 登记采购金额: '26' }),
        ],
      }),
    )
    expect(matched.pendingRegistrations).toEqual([])
    expect(order(matched, G1).registrationRows[0].assignment).toBe('multi_order_unique')
    expect(order(matched, G2).registrationRows[0].assignment).toBe('multi_order_unique')
    expect(order(matched, G1).status).toBe('consistent')
    expect(order(matched, G2).status).toBe('consistent')

    const unresolved = reconcileProcurement(
      input({
        ...base,
        wps: [
          wpsRow({ 子订单编号: 'sub-a', 采购单号: `${G1} // ${G2}`, 登记采购金额: '30' }),
          wpsRow({ 子订单编号: 'sub-b', 采购单号: `${G1} // ${G2}`, 登记采购金额: '30' }),
        ],
      }),
    )
    expect(unresolved.pendingRegistrations).toHaveLength(2)
    expect(unresolved.pendingRegistrations.map((row) => row.reason)).toEqual([
      'multi_order_unresolved',
      'multi_order_unresolved',
    ])
    for (const orderNo of [G1, G2]) {
      const row = order(unresolved, orderNo)
      expect(issueCodes(row)).toContain('registration_pending')
      expect(issueCodes(row)).not.toContain('missing_registration')
      expect(row.registeredPurchaseCents).toBe(0)
    }
  })

  it('handles blank/invalid WPS rows as pending and WPS-only orders as Alibaba missing without amount diff', () => {
    const H1 = ord(81)
    const H2 = ord(82)
    const result = reconcileProcurement(
      input({
        wps: [
          wpsRow({ 采购单号: '', 登记采购金额: '', 登记退款金额: '' }),
          wpsRow({ 子订单编号: 'sub-h2', 采购单号: H2, 登记采购金额: 'abc' }),
          wpsRow({ 子订单编号: 'sub-h1', 采购单号: H1, 登记采购金额: '172' }),
        ],
      }),
    )

    const reasons = result.pendingRegistrations.map((row) => row.reason).sort()
    expect(reasons).toEqual(['invalid_amount', 'missing_order_no'])
    const h1 = order(result, H1)
    expect(issueCodes(h1)).toEqual(['alibaba_missing'])
    expect(h1.registeredNetCents).toBe(17200)
    expect(result.orders.some((row) => row.orderNo === H2)).toBe(false)
  })

  it('treats Alibaba unpaid and zero-paid orders as non-exceptions', () => {
    const I1 = ord(91)
    const I2 = ord(92)
    const result = reconcileProcurement(
      input({
        alibaba: [
          alibabaRow({
            订单编号: I1,
            '实付款(元)': '37.5',
            订单状态: '交易关闭',
            订单付款时间: null,
          }),
          alibabaRow({
            订单编号: I2,
            '实付款(元)': '0',
            订单状态: '交易成功',
            订单付款时间: '2026-11-05 10:00:00',
          }),
        ],
      }),
    )

    expect(order(result, I1).status).toBe('unpaid')
    expect(order(result, I1).issues).toEqual([])
    expect(order(result, I2).status).toBe('zero_paid')
    expect(order(result, I2).issues).toEqual([])
    expect(result.summary.alibabaPaidOrderCount).toBe(0)
    expect(result.summary.alibabaPaidCents).toBe(0)
    expect(issueCodes(order(result, I1))).not.toContain('missing_registration')
  })

  it('flags multi-account payments and multi-store registration', () => {
    const J1 = ord(101)
    const J2 = ord(102)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            账号编号: 'acc-2',
            账号名称: '采购二',
            商户订单号: `T50060NP${J1}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-06 10:00:01',
          }),
          alipayRow({
            账号编号: 'acc-1',
            账号名称: '采购一',
            商户订单号: `T50060NP${J1}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-06 10:00:02',
          }),
          alipayRow({
            商户订单号: `T50060NP${J2}`,
            '支出金额（-元）': '-10.00',
            发生时间: '2026-11-06 11:00:01',
          }),
        ],
        alibaba: [
          alibabaRow({ 订单编号: J1, '实付款(元)': '40', 订单付款时间: '2026-11-06 10:00:00' }),
          alibabaRow({ 订单编号: J2, '实付款(元)': '10', 订单付款时间: '2026-11-06 11:00:00' }),
        ],
        wps: [
          wpsRow({ 店铺: '店A', 子订单编号: 'sub-j2-a', 采购单号: J2, 登记采购金额: '5' }),
          wpsRow({ 店铺: '店B', 子订单编号: 'sub-j2-b', 采购单号: J2, 登记采购金额: '5' }),
        ],
      }),
    )

    const j1 = order(result, J1)
    expect(issueCodes(j1)).toContain('multi_account_payment')
    expect(j1.paymentAccountIds).toEqual(['acc-1', 'acc-2'])
    const j2 = order(result, J2)
    expect(issueCodes(j2)).toContain('multi_store_registration')
    expect(j2.stores).toEqual(['店A', '店B'])
  })

  it('reports Alibaba amount mismatch and missing/invalid source warnings', () => {
    const K1 = ord(111)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            商户订单号: `T50060NP${K1}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-07 10:00:01',
          }),
        ],
        alibaba: [
          alibabaRow({ 订单编号: K1, '实付款(元)': '18', 订单付款时间: '2026-11-07 10:00:00' }),
        ],
      }),
    )
    expect(issueCodes(order(result, K1))).toContain('alibaba_diff')

    const missing = reconcileProcurement({
      period: '2026-11',
      procurementAlipay: { tableFound: false, missingColumns: [], rows: [] },
      alibabaOrders: { tableFound: false, missingColumns: [], rows: [] },
      purchaseRegistration: { tableFound: false, missingColumns: [], rows: [] },
    })
    const warningText = missing.warnings.join('\n')
    expect(warningText).toContain('采购支付宝账单')
    expect(warningText).toContain('阿里巴巴订单明细')
    expect(warningText).toContain('采购登记明细')
    expect(missing.orders).toEqual([])
    expect(missing.summary.alipayPaymentCents).toBe(0)

    const missingColumn = reconcileProcurement(
      input({ alipaySource: { missingColumns: ['商户订单号'] } }),
    )
    expect(missingColumn.warnings.join('\n')).toContain('商户订单号')
  })

  it('does not resolve multi-order registration when a referenced order has no confirmed Alipay payment', () => {
    const unpaid = ord(121)
    const paid = ord(122)
    const result = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            商户订单号: `T50060NP${paid}`,
            '支出金额（-元）': '-26.00',
            发生时间: '2026-11-24 13:43:54',
          }),
        ],
        alibaba: [
          alibabaRow({
            订单编号: unpaid,
            '实付款(元)': '26',
            订单状态: '交易关闭',
            订单付款时间: null,
          }),
          alibabaRow({
            订单编号: paid,
            '实付款(元)': '26',
            订单状态: '交易成功',
            订单付款时间: '2026-11-24 13:43:52',
          }),
        ],
        wps: [
          wpsRow({ 子订单编号: 'sub-u', 采购单号: `${unpaid} // ${paid}`, 登记采购金额: '' }),
          wpsRow({ 子订单编号: 'sub-p', 采购单号: `${unpaid} // ${paid}`, 登记采购金额: '26' }),
        ],
      }),
    )

    expect(result.pendingRegistrations).toHaveLength(2)
    expect(
      result.pendingRegistrations.every((row) => row.reason === 'multi_order_unresolved'),
    ).toBe(true)
    for (const orderNo of [unpaid, paid]) {
      const row = order(result, orderNo)
      expect(row.registrationRows).toEqual([])
      expect(row.registeredPurchaseCents).toBe(0)
      expect(issueCodes(row)).toContain('registration_pending')
    }
    expect(issueCodes(order(result, paid))).not.toContain('missing_registration')
  })

  it('warns on unparseable Alipay and Alibaba amounts instead of silently dropping them', () => {
    const badAlipay = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            账务流水号: 'bad-flow',
            '支出金额（-元）': 'abc',
            发生时间: '2026-11-08 10:00:00',
          }),
        ],
      }),
    )
    const alipayWarnings = badAlipay.warnings.join('\n')
    expect(alipayWarnings).toContain('采购支付宝账单')
    expect(alipayWarnings).toContain('bad-flow')
    expect(alipayWarnings).toContain('abc')
    expect(badAlipay.summary.alipayPaymentCents).toBe(0)
    expect(badAlipay.accounts).toEqual([])

    const L = ord(123)
    const badAlibaba = reconcileProcurement(
      input({
        alipay: [
          alipayRow({
            商户订单号: `T50060NP${L}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-08 10:00:01',
          }),
        ],
        alibaba: [
          alibabaRow({
            订单编号: L,
            '实付款(元)': 'abc',
            订单付款时间: '2026-11-08 10:00:00',
          }),
        ],
        wps: [wpsRow({ 子订单编号: 'sub-l', 采购单号: L, 登记采购金额: '20' })],
      }),
    )
    const alibabaWarnings = badAlibaba.warnings.join('\n')
    expect(alibabaWarnings).toContain('阿里巴巴订单明细')
    expect(alibabaWarnings).toContain(L)
    expect(alibabaWarnings).toContain('abc')
    expect(issueCodes(order(badAlibaba, L))).toContain('alibaba_diff')
  })

  it('reports Alibaba SKU conflicts even without a confirmed Alipay payment', () => {
    const M = ord(124)
    const result = reconcileProcurement(
      input({
        alibaba: [
          alibabaRow({
            订单编号: M,
            '实付款(元)': '10',
            订单付款时间: '2026-11-09 10:00:00',
            货品标题: '商品甲',
          }),
          alibabaRow({
            订单编号: M,
            '实付款(元)': '12',
            订单付款时间: '2026-11-09 10:00:00',
            货品标题: '商品乙',
          }),
        ],
      }),
    )
    const row = order(result, M)
    expect(row.alibabaAmountCents).toBe(1000)
    expect(issueCodes(row)).toContain('alibaba_diff')
    expect(issueCodes(row)).toContain('alipay_payment_unmatched')
  })
})
