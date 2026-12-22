import { describe, expect, it } from 'vitest'
import {
  checkAlipayManualMatch,
  checkRegistrationManualMatch,
  reconcileProcurement,
  registrationRowKey,
  type ProcurementReconciliationInput,
  type ReconciliationRawRow,
  type ReconciliationSourceInput,
} from './procurementReconciliation'

const O1 = '5127000000000000001'
const O2 = '5127000000000000002'
const O3 = '5127000000000000003'
const GA = '5127000000000000011'
const GB = '5127000000000000012'
const GC = '5127000000000000021'
const GD = '5127000000000000022'

function src(rows: ReconciliationRawRow[]): ReconciliationSourceInput {
  return { tableFound: true, missingColumns: [], rows }
}

function alipay(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    账号编号: 'acc-1',
    账号名称: '采购一',
    账务流水号: null,
    业务流水号: null,
    商户订单号: null,
    商品名称: null,
    发生时间: '2026-11-01 10:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '0.00',
    业务类型: '其它',
    备注: null,
    ...overrides,
  }
}

function alibaba(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    订单编号: O1,
    '实付款(元)': '30',
    订单状态: '交易成功',
    订单付款时间: '2026-11-01 10:00:02',
    货品标题: '商品甲',
    ...overrides,
  }
}

function reg(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    店铺: '店铺A',
    日期: '2026-11-01',
    子订单编号: 'sub-1',
    采购单号: O1,
    登记采购金额: '30',
    登记退款金额: '',
    ...overrides,
  }
}

function build(parts: {
  alipay?: ReconciliationRawRow[]
  alibaba?: ReconciliationRawRow[]
  registration?: ReconciliationRawRow[]
}): ProcurementReconciliationInput {
  return {
    period: '2026-11',
    procurementAlipay: src(parts.alipay ?? []),
    alibabaOrders: src(parts.alibaba ?? []),
    purchaseRegistration: src(parts.registration ?? []),
  }
}

describe('reconcileProcurement — 支付宝直连与退款', () => {
  it('matches T50060NP expense and refund to the same order and derives stores from registration', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [alibaba({ '实付款(元)': '66.80', 订单付款时间: '2026-11-01 12:00:02' })],
        registration: [reg({ 采购单号: O1, 登记采购金额: '66.80' })],
        alipay: [
          alipay({
            账务流水号: 'f1',
            商户订单号: `T50060NP${O1}`,
            '支出金额（-元）': '-66.80',
            发生时间: '2026-11-01 12:00:04',
          }),
          alipay({
            账务流水号: 'f2',
            商户订单号: `T50060NP${O1}`,
            '收入金额（+元）': '10.00',
            发生时间: '2026-11-01 13:00:00',
          }),
        ],
      }),
    )

    expect(result.alipayRows).toHaveLength(2)
    for (const row of result.alipayRows) {
      expect(row.status).toBe('matched')
      expect(row.matchedOrderNos).toEqual([O1])
      expect(row.stores).toEqual(['店铺A'])
      expect(row.differenceReason).toBeNull()
    }
    const expense = result.alipayRows.find((r) => r.direction === 'expense')!
    expect(expense.amountCents).toBe(6680)
    const income = result.alipayRows.find((r) => r.direction === 'income')!
    expect(income.amountCents).toBe(1000)

    expect(result.orderAlipayRows).toHaveLength(1)
    const order = result.orderAlipayRows[0]
    expect(order.orderNo).toBe(O1)
    expect(order.status).toBe('matched')
    expect(order.matchSource).toBe('auto')
    expect(order.amountCents).toBe(6680)
    expect(order.stores).toEqual(['店铺A'])
    expect(order.inAlibaba).toBe(true)
    expect(order.flows).toHaveLength(2)
    expect(order.flows.map((f) => f.direction).sort()).toEqual(['expense', 'income'])

    expect(result.orderRegistrationRows).toHaveLength(1)
    expect(result.orderRegistrationRows[0]).toMatchObject({
      orderNo: O1,
      status: 'matched',
      stores: ['店铺A'],
      registeredPurchaseCents: 6680,
      registeredRefundCents: 0,
    })
  })
})

describe('reconcileProcurement — 在线支付批量付款', () => {
  it('matches a unique exact-sum subset of orders within the time window', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30', 订单付款时间: '2026-11-01 10:00:02' }),
          alibaba({ 订单编号: O2, '实付款(元)': '15', 订单付款时间: '2026-11-01 10:00:03' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'b1',
            业务类型: '在线支付',
            '支出金额（-元）': '-45.00',
            发生时间: '2026-11-01 10:00:00',
          }),
        ],
      }),
    )

    expect(result.alipayRows[0].status).toBe('matched')
    expect(result.alipayRows[0].matchedOrderNos).toEqual([O1, O2].sort())
    const byNo = new Map(result.orderAlipayRows.map((r) => [r.orderNo, r]))
    expect(byNo.get(O1)?.status).toBe('matched')
    expect(byNo.get(O2)?.status).toBe('matched')
    expect(byNo.get(O1)?.flows[0].amountCents).toBe(4500)
  })

  it('leaves the payment unmatched when the sum differs by one cent', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30', 订单付款时间: '2026-11-01 10:00:02' }),
          alibaba({ 订单编号: O2, '实付款(元)': '15', 订单付款时间: '2026-11-01 10:00:03' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'b1',
            业务类型: '在线支付',
            '支出金额（-元）': '-45.01',
            发生时间: '2026-11-01 10:00:00',
          }),
        ],
      }),
    )

    expect(result.alipayRows[0].status).toBe('unmatched')
    expect(result.alipayRows[0].matchedOrderNos).toEqual([])
    expect(result.orderAlipayRows.map((r) => r.status)).toEqual(['unmatched', 'unmatched'])
  })

  it('does not use orders outside the ±10s window', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30', 订单付款时间: '2026-11-01 10:01:30' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'b1',
            业务类型: '在线支付',
            '支出金额（-元）': '-30.00',
            发生时间: '2026-11-01 10:00:00',
          }),
        ],
      }),
    )

    expect(result.alipayRows[0].status).toBe('unmatched')
    expect(result.orderAlipayRows[0].status).toBe('unmatched')
  })

  it('rejects both payments when two accounts have overlapping unique solutions', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [alibaba({ 订单编号: O1, '实付款(元)': '30', 订单付款时间: '2026-11-01 10:00:02' })],
        alipay: [
          alipay({
            账号编号: 'acc-1',
            账号名称: '采购一',
            账务流水号: 'b1',
            业务类型: '在线支付',
            '支出金额（-元）': '-30.00',
            发生时间: '2026-11-01 10:00:00',
          }),
          alipay({
            账号编号: 'acc-2',
            账号名称: '采购二',
            账务流水号: 'b2',
            业务类型: '在线支付',
            '支出金额（-元）': '-30.00',
            发生时间: '2026-11-01 10:00:01',
          }),
        ],
      }),
    )

    expect(result.alipayRows.map((r) => r.status)).toEqual(['unmatched', 'unmatched'])
  })
})

describe('reconcileProcurement — 跨月退款与转账', () => {
  it('classifies unmatched income as cross-month refund and transfers as excluded', () => {
    const result = reconcileProcurement(
      build({
        alipay: [
          alipay({
            账务流水号: 'r1',
            商品名称: '商品X',
            '收入金额（+元）': '10.80',
            业务类型: '其它',
            发生时间: '2026-11-03 10:00:00',
          }),
          alipay({
            账务流水号: 'r2',
            商户订单号: `T50060NP${O3}`,
            '收入金额（+元）': '11.00',
            发生时间: '2026-11-02 10:00:00',
          }),
          alipay({ 账务流水号: 't1', '支出金额（-元）': '-500.00', 备注: '转账给张三' }),
          alipay({ 账务流水号: 't2', '支出金额（-元）': '-100.00', 业务类型: '其它' }),
        ],
      }),
    )

    const byNo = new Map(result.alipayRows.map((r) => [r.transactionNo, r]))
    expect(byNo.get('r1')?.status).toBe('cross_month_refund')
    expect(byNo.get('r2')?.status).toBe('cross_month_refund')
    expect(byNo.get('t1')?.status).toBe('excluded')
    expect(byNo.get('t2')?.status).toBe('excluded')
    expect(result.orderAlipayRows).toEqual([])
  })

  it('creates a virtual order for a missing T50060NP expense but not for a refund-only reference', () => {
    const result = reconcileProcurement(
      build({
        alipay: [
          alipay({
            账务流水号: 'p1',
            商户订单号: `T50060NP${O2}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-01 10:00:00',
          }),
          alipay({
            账务流水号: 'r1',
            商户订单号: `T50060NP${O3}`,
            '收入金额（+元）': '5.00',
            发生时间: '2026-11-01 11:00:00',
          }),
        ],
      }),
    )

    expect(result.orderAlipayRows).toHaveLength(1)
    const virtualOrder = result.orderAlipayRows[0]
    expect(virtualOrder).toMatchObject({
      orderNo: O2,
      inAlibaba: false,
      amountCents: null,
      title: '',
      status: 'matched',
    })
    expect(result.orderRegistrationRows[0]).toMatchObject({ orderNo: O2, status: 'unregistered' })
    expect(result.alipayRows.find((r) => r.transactionNo === 'r1')?.status).toBe('cross_month_refund')
  })
})

describe('reconcileProcurement — 1688 订单视图', () => {
  it('dedupes SKU rows, merges titles and classifies payment statuses', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30', 货品标题: '商品甲' }),
          alibaba({ 订单编号: O1, '实付款(元)': '30', 货品标题: '商品乙' }),
          alibaba({ 订单编号: O2, '实付款(元)': '50', 订单付款时间: null, 货品标题: '未付款' }),
          alibaba({ 订单编号: O3, '实付款(元)': '0', 货品标题: '零元' }),
        ],
      }),
    )

    expect(result.orderAlipayRows).toHaveLength(3)
    const byNo = new Map(result.orderAlipayRows.map((r) => [r.orderNo, r]))
    expect(byNo.get(O1)).toMatchObject({
      amountCents: 3000,
      title: '商品甲 / 商品乙',
      status: 'unmatched',
    })
    expect(byNo.get(O2)?.status).toBe('no_payment')
    expect(byNo.get(O3)?.status).toBe('no_payment')

    const regByNo = new Map(result.orderRegistrationRows.map((r) => [r.orderNo, r]))
    expect(regByNo.get(O1)?.status).toBe('unregistered')
    expect(regByNo.get(O2)?.status).toBe('no_payment')
    expect(regByNo.get(O3)?.status).toBe('no_payment')
  })
})

describe('reconcileProcurement — 采购登记视图', () => {
  it('matches single order number directly and marks invalid rows with reasons', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [alibaba({ 订单编号: O1, '实付款(元)': '30' })],
        registration: [
          reg({ 采购单号: O1, 登记采购金额: '30' }),
          reg({
            子订单编号: 'sub-bad-no',
            采购单号: 'abc',
            登记采购金额: '5',
          }),
          reg({
            子订单编号: 'sub-bad-amount',
            采购单号: O1,
            登记采购金额: 'abc',
          }),
          reg({
            店铺: '',
            日期: '',
            子订单编号: '',
            采购单号: '',
            登记采购金额: '',
            登记退款金额: '',
          }),
        ],
      }),
    )

    expect(result.registrationRows).toHaveLength(3)
    const direct = result.registrationRows.find((r) => r.subOrderNo === 'sub-1')!
    expect(direct.status).toBe('matched')
    expect(direct.matchSource).toBe('auto')
    expect(direct.matchedOrderNos).toEqual([O1])
    const badNo = result.registrationRows.find((r) => r.subOrderNo === 'sub-bad-no')!
    expect(badNo.status).toBe('unmatched')
    expect(badNo.unmatchedReason).toBe('无有效采购单号')
    const badAmount = result.registrationRows.find((r) => r.subOrderNo === 'sub-bad-amount')!
    expect(badAmount.status).toBe('unmatched')
    expect(badAmount.unmatchedReason).toBe('登记金额无法解析')
  })

  it('resolves a multi-order registration group only when the bijection is unique', () => {
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: GA, '实付款(元)': '66.80' }),
          alibaba({ 订单编号: GB, '实付款(元)': '26.00' }),
          alibaba({ 订单编号: GC, '实付款(元)': '10.00' }),
          alibaba({ 订单编号: GD, '实付款(元)': '20.00' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'p-ga',
            商户订单号: `T50060NP${GA}`,
            '支出金额（-元）': '-66.80',
          }),
          alipay({
            账务流水号: 'p-gb',
            商户订单号: `T50060NP${GB}`,
            '支出金额（-元）': '-26.00',
          }),
          alipay({
            账务流水号: 'p-gc',
            商户订单号: `T50060NP${GC}`,
            '支出金额（-元）': '-10.00',
          }),
          alipay({
            账务流水号: 'p-gd',
            商户订单号: `T50060NP${GD}`,
            '支出金额（-元）': '-20.00',
          }),
        ],
        registration: [
          reg({ 子订单编号: 'ga', 采购单号: `${GA} // ${GB}`, 登记采购金额: '66.80' }),
          reg({ 子订单编号: 'gb', 采购单号: `${GB} // ${GA}`, 登记采购金额: '26.00' }),
          reg({ 子订单编号: 'gc', 采购单号: `${GC} // ${GD}`, 登记采购金额: '999' }),
          reg({ 子订单编号: 'gd', 采购单号: `${GC} // ${GD}`, 登记采购金额: '888' }),
        ],
      }),
    )

    const bySub = new Map(result.registrationRows.map((r) => [r.subOrderNo, r]))
    expect(bySub.get('ga')).toMatchObject({ status: 'matched', matchedOrderNos: [GA] })
    expect(bySub.get('gb')).toMatchObject({ status: 'matched', matchedOrderNos: [GB] })
    expect(bySub.get('gc')).toMatchObject({
      status: 'unmatched',
      unmatchedReason: '多单号登记未能唯一匹配',
    })
    expect(bySub.get('gd')?.status).toBe('unmatched')

    const regOrders = new Map(result.orderRegistrationRows.map((r) => [r.orderNo, r]))
    expect(regOrders.get(GA)).toMatchObject({
      status: 'matched',
      stores: ['店铺A'],
      registeredPurchaseCents: 6680,
    })
    expect(regOrders.get(GB)).toMatchObject({ status: 'matched', registeredPurchaseCents: 2600 })
    expect(regOrders.get(GC)?.status).toBe('unregistered')
  })
})

it('collapses identical duplicate registration rows with the same fingerprint', () => {
  const result = reconcileProcurement(
    build({
      alibaba: [alibaba({ 订单编号: O1, '实付款(元)': '30' })],
      alipay: [
        alipay({
          账务流水号: 'p1',
          商户订单号: `T50060NP${O1}`,
          '支出金额（-元）': '-30.00',
          发生时间: '2026-11-01 10:00:03',
        }),
      ],
      registration: [reg({ 采购单号: O1, 登记采购金额: '30' }), reg({ 采购单号: O1, 登记采购金额: '30' })],
    }),
  )
  expect(result.registrationRows).toHaveLength(1)
  expect(result.registrationRows[0].status).toBe('matched')
  const orderReg = result.orderRegistrationRows.find((row) => row.orderNo === O1)!
  expect(orderReg.status).toBe('matched')
  expect(orderReg.registeredPurchaseCents).toBe(3000)
})

describe('registrationRowKey', () => {
  it('is stable for whitespace/order differences and changes with content', () => {
    const base = {
      storeName: '店铺A',
      date: '2026-11-01',
      subOrderNo: 'sub-1',
      rawPurchaseNo: O1,
      rawPurchaseAmount: '30',
      rawRefundAmount: null,
    }
    const padded = {
      rawRefundAmount: null,
      rawPurchaseAmount: ' 30 ',
      rawPurchaseNo: ` ${O1} `,
      subOrderNo: ' sub-1 ',
      date: '2026-11-01 ',
      storeName: ' 店铺A',
    }
    expect(registrationRowKey(padded)).toBe(registrationRowKey(base))
    expect(registrationRowKey({ ...base, rawPurchaseAmount: '31' })).not.toBe(registrationRowKey(base))
  })
})

describe('reconcileProcurement — 数据源缺失', () => {
  it('returns warnings and empty views when all three tables are missing', () => {
    const missing: ReconciliationSourceInput = { tableFound: false, missingColumns: [], rows: [] }
    const result = reconcileProcurement({
      period: '2026-11',
      procurementAlipay: missing,
      alibabaOrders: missing,
      purchaseRegistration: missing,
    })
    expect(result.warnings).toHaveLength(3)
    expect(result.alipayRows).toEqual([])
    expect(result.orderAlipayRows).toEqual([])
    expect(result.registrationRows).toEqual([])
    expect(result.orderRegistrationRows).toEqual([])
    expect(result.staleManualMatches).toBe(0)
  })
})

describe('reconcileProcurement — 手工匹配应用', () => {
  it('applies a manual Alipay match before auto matching and exposes the flow on orders', () => {
    const result = reconcileProcurement({
      ...build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30' }),
          alibaba({ 订单编号: O2, '实付款(元)': '20' }),
        ],
        registration: [
          reg({ 子订单编号: 'r1', 采购单号: O1, 登记采购金额: '30' }),
          reg({ 子订单编号: 'r2', 店铺: '店铺B', 采购单号: O2, 登记采购金额: '20' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'f-m',
            商品名称: '人工匹配商品',
            '支出金额（-元）': '-40.00',
            发生时间: '2026-11-05 10:00:00',
          }),
        ],
      }),
      manualAlipayMatches: [
        {
          accountId: 'acc-1',
          transactionNo: 'f-m',
          orderNos: [O2, O1],
          differenceReason: '含运费差异',
        },
      ],
    })

    const flow = result.alipayRows[0]
    expect(flow).toMatchObject({
      status: 'manual',
      matchedOrderNos: [O1, O2],
      stores: ['店铺A', '店铺B'],
      differenceReason: '含运费差异',
    })
    const ordersByNo = new Map(result.orderAlipayRows.map((r) => [r.orderNo, r]))
    for (const orderNo of [O1, O2]) {
      const order = ordersByNo.get(orderNo)!
      expect(order.status).toBe('manual')
      expect(order.matchSource).toBe('manual')
      expect(order.manualMatchKey).toEqual({ accountId: 'acc-1', transactionNo: 'f-m' })
      expect(order.flows).toHaveLength(1)
      expect(order.flows[0]).toMatchObject({ direction: 'expense', amountCents: 4000 })
    }
    expect(result.staleManualMatches).toBe(0)
  })

  it('excludes manually claimed orders from online-payment batch candidates', () => {
    const result = reconcileProcurement({
      ...build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30', 订单付款时间: '2026-11-01 10:00:02' }),
          alibaba({ 订单编号: O2, '实付款(元)': '15', 订单付款时间: '2026-11-01 10:00:02' }),
        ],
        alipay: [
          alipay({
            账务流水号: 'b1',
            业务类型: '在线支付',
            '支出金额（-元）': '-15.00',
            发生时间: '2026-11-01 10:00:00',
          }),
          alipay({
            账务流水号: 'f-m',
            商品名称: '人工匹配商品',
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-02 10:00:00',
          }),
        ],
      }),
      manualAlipayMatches: [
        { accountId: 'acc-1', transactionNo: 'f-m', orderNos: [O2], differenceReason: '差异' },
      ],
    })

    const batch = result.alipayRows.find((r) => r.transactionNo === 'b1')!
    expect(batch.status).toBe('unmatched')
    expect(result.alipayRows.find((r) => r.transactionNo === 'f-m')?.status).toBe('manual')
  })

  it('ignores invalid manual matches and counts them as stale', () => {
    const result = reconcileProcurement({
      ...build({
        alibaba: [alibaba({ 订单编号: O1, '实付款(元)': '30' })],
        alipay: [
          alipay({
            账务流水号: 'f-ok',
            商品名称: '人工匹配商品',
            '支出金额（-元）': '-30.00',
            发生时间: '2026-11-02 10:00:00',
          }),
          alipay({
            账务流水号: 'f-in',
            商品名称: '退款',
            '收入金额（+元）': '5.00',
            发生时间: '2026-11-02 11:00:00',
          }),
        ],
      }),
      manualAlipayMatches: [
        { accountId: 'acc-1', transactionNo: 'f-ok', orderNos: [O1], differenceReason: '' },
        { accountId: 'acc-1', transactionNo: 'nope', orderNos: [O1], differenceReason: '' },
        { accountId: 'acc-1', transactionNo: 'f-in', orderNos: [O1], differenceReason: '' },
        { accountId: 'acc-1', transactionNo: 'f-ok', orderNos: ['999999999999999999'], differenceReason: '' },
      ],
      manualRegistrationMatches: [
        { registrationKey: 'missing-key', orderNos: [O1] },
      ],
    })

    expect(result.alipayRows.find((r) => r.transactionNo === 'f-ok')?.status).toBe('manual')
    expect(result.staleManualMatches).toBe(4)
  })

  it('applies a manual registration match and keeps claimed orders away from auto registration', () => {
    const badReg = reg({
      店铺: '店铺C',
      子订单编号: 'manual-row',
      采购单号: 'abc',
      登记采购金额: '88',
    })
    const manualKey = registrationRowKey({
      storeName: '店铺C',
      date: '2026-11-01',
      subOrderNo: 'manual-row',
      rawPurchaseNo: 'abc',
      rawPurchaseAmount: '88',
      rawRefundAmount: '',
    })
    const result = reconcileProcurement({
      ...build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30' }),
          alibaba({ 订单编号: O2, '实付款(元)': '20' }),
        ],
        registration: [badReg, reg({ 子订单编号: 'auto-o1', 采购单号: O1, 登记采购金额: '30' })],
      }),
      manualRegistrationMatches: [{ registrationKey: manualKey, orderNos: [O1, O2] }],
    })

    const manualRow = result.registrationRows.find((r) => r.key === manualKey)!
    expect(manualRow).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      matchedOrderNos: [O1, O2],
      unmatchedReason: null,
    })
    const autoRow = result.registrationRows.find((r) => r.subOrderNo === 'auto-o1')!
    expect(autoRow.status).toBe('unmatched')
    expect(autoRow.unmatchedReason).toBe('订单已被其他登记匹配')
    const regOrders = new Map(result.orderRegistrationRows.map((r) => [r.orderNo, r]))
    expect(regOrders.get(O1)).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      manualMatchKey: manualKey,
      stores: ['店铺C'],
      registeredPurchaseCents: 8800,
    })
    expect(regOrders.get(O2)).toMatchObject({
      status: 'manual',
      stores: ['店铺C'],
      registeredPurchaseCents: 8800,
    })
  })
})

describe('checkAlipayManualMatch', () => {
  function base() {
    return build({
      alibaba: [
        alibaba({ 订单编号: O1, '实付款(元)': '30' }),
        alibaba({ 订单编号: O2, '实付款(元)': '20' }),
        alibaba({ 订单编号: O3, '实付款(元)': '50' }),
      ],
      alipay: [
        alipay({
          账务流水号: 'f-target',
          商品名称: '目标流水',
          '支出金额（-元）': '-50.00',
          发生时间: '2026-11-05 10:00:00',
        }),
        alipay({
          账务流水号: 'f-direct',
          商户订单号: `T50060NP${O3}`,
          '支出金额（-元）': '-50.00',
          发生时间: '2026-11-05 11:00:00',
        }),
      ],
    })
  }

  it('accepts equal sums and clears any provided reason', () => {
    const result = reconcileProcurement(base())
    expect(
      checkAlipayManualMatch(result, {
        accountId: 'acc-1',
        transactionNo: 'f-target',
        orderNos: [O1, O2],
        differenceReason: '多余原因',
      }),
    ).toEqual({ ok: true, differenceCents: 0, normalizedReason: '' })
  })

  it('requires a non-empty reason when amounts differ', () => {
    const result = reconcileProcurement(base())
    const missing = checkAlipayManualMatch(result, {
      accountId: 'acc-1',
      transactionNo: 'f-target',
      orderNos: [O1],
      differenceReason: '   ',
    })
    expect(missing.ok).toBe(false)
    expect(missing.message).toBe('勾选订单合计与流水金额不一致，请填写差额原因')
    expect(missing.differenceCents).toBe(-2000)

    expect(
      checkAlipayManualMatch(result, {
        accountId: 'acc-1',
        transactionNo: 'f-target',
        orderNos: [O1],
        differenceReason: ' 运费 ',
      }),
    ).toEqual({ ok: true, differenceCents: -2000, normalizedReason: '运费' })
  })

  it('rejects empty selection, already matched flows and unavailable orders', () => {
    const result = reconcileProcurement(base())
    expect(
      checkAlipayManualMatch(result, {
        accountId: 'acc-1',
        transactionNo: 'f-target',
        orderNos: [],
      }).message,
    ).toBe('请至少选择一张 1688 订单')

    expect(
      checkAlipayManualMatch(result, {
        accountId: 'acc-1',
        transactionNo: 'f-direct',
        orderNos: [O1],
      }),
    ).toMatchObject({ ok: false, message: '该流水已匹配，不能重复匹配' })

    expect(
      checkAlipayManualMatch(result, {
        accountId: 'acc-1',
        transactionNo: 'missing',
        orderNos: [O1],
      }),
    ).toMatchObject({ ok: false, message: '该支付宝流水当前不可匹配' })

    const orderMatched = checkAlipayManualMatch(result, {
      accountId: 'acc-1',
      transactionNo: 'f-target',
      orderNos: [O3],
      differenceReason: 'x',
    })
    expect(orderMatched.ok).toBe(false)
    expect(orderMatched.message).toBe(`订单 ${O3} 不可选（已匹配或无需匹配）`)
  })
})

describe('checkRegistrationManualMatch', () => {
  it('rejects virtual orders absent from the 1688 export', () => {
    const virtualOrderNo = '5127000000000000099'
    const badKey = registrationRowKey({
      storeName: '店铺C',
      date: '2026-11-01',
      subOrderNo: 'manual-row',
      rawPurchaseNo: 'abc',
      rawPurchaseAmount: '88',
      rawRefundAmount: '',
    })
    const result = reconcileProcurement(
      build({
        alipay: [
          alipay({
            账务流水号: 'p-virtual',
            商户订单号: `T50060NP${virtualOrderNo}`,
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-01 10:00:00',
          }),
        ],
        registration: [
          reg({ 店铺: '店铺C', 子订单编号: 'manual-row', 采购单号: 'abc', 登记采购金额: '88' }),
        ],
      }),
    )
    expect(result.orderRegistrationRows.find((row) => row.orderNo === virtualOrderNo)?.status).toBe(
      'unregistered',
    )
    expect(
      checkRegistrationManualMatch(result, {
        registrationKey: badKey,
        orderNos: [virtualOrderNo],
      }),
    ).toMatchObject({ ok: false, message: `订单 ${virtualOrderNo} 不可选（已登记或无需登记）` })
  })

  function base() {
    const unmatchedKey = registrationRowKey({
      storeName: '店铺C',
      date: '2026-11-01',
      subOrderNo: 'manual-row',
      rawPurchaseNo: 'abc',
      rawPurchaseAmount: '88',
      rawRefundAmount: '',
    })
    const result = reconcileProcurement(
      build({
        alibaba: [
          alibaba({ 订单编号: O1, '实付款(元)': '30' }),
          alibaba({ 订单编号: O2, '实付款(元)': '20', 订单付款时间: null }),
        ],
        registration: [
          reg({ 店铺: '店铺C', 子订单编号: 'manual-row', 采购单号: 'abc', 登记采购金额: '88' }),
          reg({ 子订单编号: 'auto-o2', 采购单号: O2, 登记采购金额: '20' }),
        ],
      }),
    )
    return { result, unmatchedKey }
  }

  it('accepts an unmatched registration row and unregistered paid orders', () => {
    const { result, unmatchedKey } = base()
    expect(
      checkRegistrationManualMatch(result, { registrationKey: unmatchedKey, orderNos: [O1] }),
    ).toEqual({ ok: true })
  })

  it('rejects empty selection, unavailable registration rows and unavailable orders', () => {
    const { result, unmatchedKey } = base()
    expect(
      checkRegistrationManualMatch(result, { registrationKey: unmatchedKey, orderNos: [] }),
    ).toMatchObject({ ok: false, message: '请至少选择一张 1688 订单' })
    expect(
      checkRegistrationManualMatch(result, { registrationKey: 'missing', orderNos: [O1] }),
    ).toMatchObject({ ok: false, message: '该采购登记行当前不可匹配' })

    const autoKey = result.registrationRows.find((r) => r.subOrderNo === 'auto-o2')!.key
    expect(
      checkRegistrationManualMatch(result, { registrationKey: autoKey, orderNos: [O1] }),
    ).toMatchObject({ ok: false, message: '该采购登记行当前不可匹配' })

    const orderTaken = checkRegistrationManualMatch(result, {
      registrationKey: unmatchedKey,
      orderNos: [O2],
    })
    expect(orderTaken.ok).toBe(false)
    expect(orderTaken.message).toBe(`订单 ${O2} 不可选（已登记或无需登记）`)
  })
})
