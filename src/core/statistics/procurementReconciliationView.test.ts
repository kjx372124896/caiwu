import { describe, expect, it } from 'vitest'
import type {
  AlipayFlowRow,
  OrderAlipayTransaction,
  OrderIssue,
  OrderReconciliationRow,
  PendingRegistrationRow,
  ProcurementReconciliationResult,
  RegistrationDetailRow,
  UnmatchedPaymentFlow,
} from './procurementReconciliation'
import { buildProcurementView } from './procurementReconciliationView'

function tx(
  flowKey: string,
  accountId: string,
  kind: OrderAlipayTransaction['kind'],
  amountCents: number,
): OrderAlipayTransaction {
  return {
    flowKey,
    accountId,
    accountName: accountId === 'acc-1' ? '采购一' : '采购二',
    flowNo: flowKey,
    occurredAt: '2026-11-01 10:00:00',
    kind,
    amountCents,
    wholeAmountCents: amountCents,
    productName: null,
    remark: null,
    businessType: '其它',
    merchantOrderNo: null,
  }
}

function regRow(
  storeName: string,
  purchaseAmountCents: number,
  refundAmountCents = 0,
): RegistrationDetailRow {
  return {
    storeName,
    date: '2026-11-01',
    subOrderNo: `sub-${storeName}`,
    rawPurchaseNo: 'RAW',
    purchaseOrderNos: ['RAW'],
    purchaseAmountCents,
    refundAmountCents,
    assignment: 'direct',
    rawPurchaseAmount: String(purchaseAmountCents / 100),
    rawRefundAmount: refundAmountCents === 0 ? null : String(refundAmountCents / 100),
  }
}

function orderRow(overrides: Partial<OrderReconciliationRow>): OrderReconciliationRow {
  return {
    orderNo: 'O',
    title: '',
    stores: [],
    paidTime: null,
    alibabaStatus: '交易成功',
    inAlibaba: true,
    alibabaAmountCents: 0,
    alipayPaidCents: 0,
    alipayRefundCents: 0,
    alipayNetCents: 0,
    registeredPurchaseCents: 0,
    registeredRefundCents: 0,
    registeredNetCents: 0,
    netDiffCents: 0,
    paymentAccountIds: [],
    registrationRowCount: 0,
    status: 'consistent',
    issues: [],
    transactions: [],
    registrationRows: [],
    ...overrides,
  }
}

function issue(code: OrderIssue['code']): OrderIssue {
  return { code, message: code }
}

function flow(flowKey: string, accountId: string, incomeCents: number): AlipayFlowRow {
  return {
    flowKey,
    accountId,
    accountName: accountId === 'acc-1' ? '采购一' : '采购二',
    flowNo: flowKey,
    businessNo: null,
    merchantOrderNo: null,
    occurredAt: '2026-11-04 13:06:09',
    incomeCents,
    expenseCents: 0,
    businessType: '其它',
    productName: null,
    remark: '转账',
  }
}

function pending(storeName: string, amount: string): PendingRegistrationRow {
  return {
    storeName,
    date: '2026-11-01',
    subOrderNo: `pending-${storeName}`,
    rawPurchaseNo: `${storeName}-raw`,
    purchaseOrderNos: [`${storeName}-raw`],
    rawPurchaseAmount: amount,
    rawRefundAmount: null,
    reason: 'multi_order_unresolved',
    relatedOrderNos: [`${storeName}-raw`],
  }
}

function buildResult(): ProcurementReconciliationResult {
  const unmatchedPayments: UnmatchedPaymentFlow[] = [
    {
      flow: {
        flowKey: 'unmatched-2',
        accountId: 'acc-2',
        accountName: '采购二',
        flowNo: 'unmatched-2',
        businessNo: null,
        merchantOrderNo: null,
        occurredAt: '2026-11-06 10:00:00',
        incomeCents: 0,
        expenseCents: 1500,
        businessType: '其它',
        productName: null,
        remark: null,
      },
      reason: 'other_expense',
      reasonText: '未关联订单的支出流水',
      candidateOrders: [],
      exactSubsetCount: 0,
    },
  ]
  const transfers = [flow('transfer-1', 'acc-1', 200000)]

  return {
    period: '2026-11',
    sources: {
      procurementAlipay: { tableFound: true, rowCount: 7, missingColumns: [] },
      alibabaOrders: { tableFound: true, rowCount: 5, missingColumns: [] },
      purchaseRegistration: { tableFound: true, rowCount: 6, missingColumns: [] },
    },
    warnings: [],
    accounts: [
      {
        accountId: 'acc-1',
        accountName: '采购一',
        paymentCount: 3,
        paymentCents: 10000,
        refundCount: 1,
        refundCents: 1000,
        netCents: 9000,
      },
      {
        accountId: 'acc-2',
        accountName: '采购二',
        paymentCount: 3,
        paymentCents: 6500,
        refundCount: 0,
        refundCents: 0,
        netCents: 6500,
      },
    ],
    summary: {
      alipayPaymentCount: 6,
      alipayPaymentCents: 16500,
      alipayRefundCount: 1,
      alipayRefundCents: 1000,
      alipayNetCents: 15500,
      allocatedPaymentCents: 15000,
      unallocatedPaymentCents: 1500,
      allocatedRefundCents: 1000,
      unallocatedRefundCents: 0,
      alibabaOrderCount: 4,
      alibabaPaidOrderCount: 4,
      alibabaPaidCents: 15000,
      alibabaDiffCents: 0,
      registeredNetCents: 28700,
      registeredOrderCount: 4,
      registeredNetDiffCents: 17700,
      abnormalOrderCount: 4,
      issueCounts: {
        missing_registration: 1,
        purchase_diff: 1,
        refund_diff: 0,
        alibaba_missing: 1,
        alibaba_diff: 0,
        alipay_payment_unmatched: 0,
        registration_pending: 0,
        multi_account_payment: 1,
        multi_store_registration: 1,
      },
      pendingRegistrationCount: 2,
      pendingRegistrationPurchaseCents: 300,
      pendingRegistrationRefundCents: 0,
    },
    orders: [
      orderRow({
        orderNo: 'O1',
        title: '苹果手机壳',
        stores: ['店A'],
        paidTime: '2026-11-01 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 4000,
        alipayPaidCents: 4000,
        alipayRefundCents: 1000,
        alipayNetCents: 3000,
        registeredPurchaseCents: 4000,
        registeredRefundCents: 1000,
        registeredNetCents: 3000,
        netDiffCents: 0,
        paymentAccountIds: ['acc-1'],
        registrationRowCount: 1,
        status: 'consistent',
        issues: [],
        transactions: [tx('tx-o1-pay', 'acc-1', 'payment', 4000), tx('tx-o1-ref', 'acc-1', 'refund', 1000)],
        registrationRows: [regRow('店A', 4000, 1000)],
      }),
      orderRow({
        orderNo: 'O2',
        title: '香蕉收纳盒',
        stores: [],
        paidTime: '2026-11-02 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 3000,
        alipayPaidCents: 3000,
        alipayNetCents: 3000,
        netDiffCents: -3000,
        paymentAccountIds: ['acc-1'],
        status: 'abnormal',
        issues: [issue('missing_registration')],
        transactions: [tx('tx-o2-pay', 'acc-1', 'payment', 3000)],
      }),
      orderRow({
        orderNo: 'O3',
        title: '橙子靠垫',
        stores: ['店B'],
        paidTime: '2026-11-03 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 6000,
        alipayPaidCents: 6000,
        alipayNetCents: 6000,
        registeredPurchaseCents: 6000,
        registeredNetCents: 6000,
        netDiffCents: 0,
        paymentAccountIds: ['acc-1', 'acc-2'],
        registrationRowCount: 1,
        status: 'abnormal',
        issues: [issue('multi_account_payment')],
        transactions: [
          tx('tx-o3-pay-1', 'acc-1', 'payment', 3000),
          tx('tx-o3-pay-2', 'acc-2', 'payment', 3000),
        ],
        registrationRows: [regRow('店B', 6000)],
      }),
      orderRow({
        orderNo: 'O4',
        title: '葡萄挂件',
        stores: ['店B'],
        paidTime: null,
        alibabaStatus: null,
        inAlibaba: false,
        alibabaAmountCents: null,
        alipayPaidCents: 0,
        alipayNetCents: 0,
        registeredPurchaseCents: 17200,
        registeredNetCents: 17200,
        netDiffCents: 17200,
        paymentAccountIds: [],
        registrationRowCount: 1,
        status: 'abnormal',
        issues: [issue('alibaba_missing')],
        registrationRows: [regRow('店B', 17200)],
      }),
      orderRow({
        orderNo: 'O5',
        title: '西瓜抱枕',
        stores: ['店A', '店B'],
        paidTime: '2026-11-05 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 2000,
        alipayPaidCents: 2000,
        alipayNetCents: 2000,
        registeredPurchaseCents: 2500,
        registeredNetCents: 2500,
        netDiffCents: 500,
        paymentAccountIds: ['acc-2'],
        registrationRowCount: 2,
        status: 'abnormal',
        issues: [issue('purchase_diff'), issue('multi_store_registration')],
        transactions: [tx('tx-o5-pay', 'acc-2', 'payment', 2000)],
        registrationRows: [regRow('店A', 1000), regRow('店B', 1500)],
      }),
    ],
    storeSummaries: [
      {
        storeName: '店A',
        registeredOrderCount: 2,
        alipayPaidCents: 4000,
        alipayRefundCents: 1000,
        alipayNetCents: 3000,
        registeredPurchaseCents: 5000,
        registeredRefundCents: 1000,
        registeredNetCents: 4000,
        netDiffCents: 1000,
        abnormalOrderCount: 0,
        multiStoreOrderCount: 1,
      },
      {
        storeName: '店B',
        registeredOrderCount: 3,
        alipayPaidCents: 6000,
        alipayRefundCents: 0,
        alipayNetCents: 6000,
        registeredPurchaseCents: 24700,
        registeredRefundCents: 0,
        registeredNetCents: 24700,
        netDiffCents: 18700,
        abnormalOrderCount: 2,
        multiStoreOrderCount: 1,
      },
    ],
    unregisteredSummary: { missingOrderCount: 1, alipayNetCents: 3000 },
    pendingRegistrations: [pending('店A', '1'), pending('店B', '2')],
    unmatchedPayments,
    unmatchedIncomes: [],
    transfers,
  }
}

describe('buildProcurementView', () => {
  it('returns all orders and original summary for no filters', () => {
    const result = buildResult()
    const view = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'all',
      keyword: '',
    })
    expect(view.scopedOrderCount).toBe(5)
    expect(view.orders.map((row) => row.orderNo)).toEqual(['O1', 'O2', 'O3', 'O4', 'O5'])
    expect(view.summary).toEqual(result.summary)
    expect(view.storeSummaries).toEqual(result.storeSummaries)
    expect(view.unregisteredSummary).toEqual(result.unregisteredSummary)
    expect(view.pendingRegistrations).toHaveLength(2)
    expect(view.unmatchedPayments).toEqual(result.unmatchedPayments)
    expect(view.transfers).toEqual(result.transfers)
  })

  it('filters by purchase Alipay account, uses account totals and account shares of multi-account orders', () => {
    const result = buildResult()
    const view = buildProcurementView(result, {
      accountId: 'acc-1',
      storeName: '',
      status: 'all',
      keyword: '',
    })
    expect(view.orders.map((row) => row.orderNo)).toEqual(['O1', 'O2', 'O3'])
    expect(view.summary.alipayPaymentCount).toBe(3)
    expect(view.summary.alipayPaymentCents).toBe(10000)
    expect(view.summary.alipayRefundCount).toBe(1)
    expect(view.summary.alipayRefundCents).toBe(1000)
    expect(view.summary.alipayNetCents).toBe(9000)
    expect(view.summary.allocatedPaymentCents).toBe(10000)
    expect(view.summary.unallocatedPaymentCents).toBe(0)
    expect(view.summary.allocatedRefundCents).toBe(1000)
    expect(view.summary.unallocatedRefundCents).toBe(0)
    expect(view.summary.registeredNetCents).toBe(9000)
    expect(view.summary.registeredOrderCount).toBe(2)
    expect(view.summary.abnormalOrderCount).toBe(2)
    expect(view.summary.issueCounts.missing_registration).toBe(1)
    expect(view.summary.issueCounts.multi_account_payment).toBe(1)
    expect(view.pendingRegistrations).toEqual([])
    expect(view.unmatchedPayments).toEqual([])
    expect(view.unmatchedIncomes).toEqual([])
    expect(view.transfers.map((row) => row.flowKey)).toEqual(['transfer-1'])
    expect(view.storeSummaries.map((row) => row.storeName)).toEqual(['店A', '店B'])

    const acc2 = buildProcurementView(result, {
      accountId: 'acc-2',
      storeName: '',
      status: 'all',
      keyword: '',
    })
    expect(acc2.orders.map((row) => row.orderNo)).toEqual(['O3', 'O5'])
    expect(acc2.summary.allocatedPaymentCents).toBe(5000)
    expect(acc2.summary.unallocatedPaymentCents).toBe(1500)
    expect(acc2.unmatchedPayments).toHaveLength(1)
    expect(acc2.unmatchedPayments[0].flow.accountId).toBe('acc-2')
    expect(acc2.transfers).toEqual([])
  })

  it('filters by store, recalculates totals and excludes multi-store alipay amounts from store rows', () => {
    const result = buildResult()
    const view = buildProcurementView(result, {
      accountId: '',
      storeName: '店A',
      status: 'all',
      keyword: '',
    })
    expect(view.orders.map((row) => row.orderNo)).toEqual(['O1', 'O5'])
    expect(view.unmatchedPayments).toEqual([])
    expect(view.unmatchedIncomes).toEqual([])
    expect(view.transfers).toEqual([])
    expect(view.unregisteredSummary).toEqual({ missingOrderCount: 0, alipayNetCents: 0 })
    expect(view.pendingRegistrations.map((row) => row.storeName)).toEqual(['店A'])
    expect(view.storeSummaries).toHaveLength(1)
    expect(view.storeSummaries[0]).toMatchObject({
      storeName: '店A',
      registeredOrderCount: 2,
      alipayPaidCents: 4000,
      alipayRefundCents: 1000,
      alipayNetCents: 3000,
      registeredPurchaseCents: 5000,
      registeredRefundCents: 1000,
      registeredNetCents: 4000,
      netDiffCents: 1000,
      abnormalOrderCount: 0,
      multiStoreOrderCount: 1,
    })
    expect(view.summary.alipayPaymentCount).toBe(2)
    expect(view.summary.alipayPaymentCents).toBe(6000)
    expect(view.summary.alipayRefundCount).toBe(1)
    expect(view.summary.alipayRefundCents).toBe(1000)
    expect(view.summary.alipayNetCents).toBe(5000)
    expect(view.summary.allocatedPaymentCents).toBe(6000)
    expect(view.summary.unallocatedPaymentCents).toBe(0)
    expect(view.summary.alibabaOrderCount).toBe(2)
    expect(view.summary.alibabaPaidOrderCount).toBe(2)
    expect(view.summary.alibabaPaidCents).toBe(6000)
    expect(view.summary.registeredNetCents).toBe(5500)
    expect(view.summary.registeredOrderCount).toBe(2)
    expect(view.summary.registeredNetDiffCents).toBe(500)
    expect(view.summary.abnormalOrderCount).toBe(1)
    expect(view.summary.issueCounts.multi_store_registration).toBe(1)
    expect(view.summary.pendingRegistrationCount).toBe(1)
    expect(view.summary.pendingRegistrationPurchaseCents).toBe(100)
  })

  it('intersects account and store filters', () => {
    const result = buildResult()
    const view = buildProcurementView(result, {
      accountId: 'acc-1',
      storeName: '店B',
      status: 'all',
      keyword: '',
    })
    expect(view.orders.map((row) => row.orderNo)).toEqual(['O3'])
    expect(view.pendingRegistrations).toEqual([])
    expect(view.unmatchedPayments).toEqual([])
    expect(view.transfers).toEqual([])
  })

  it('applies status and keyword only to orders and leaves metrics unchanged', () => {
    const result = buildResult()
    const base = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'all',
      keyword: '',
    })
    const missing = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'missing_registration',
      keyword: '',
    })
    expect(missing.orders.map((row) => row.orderNo)).toEqual(['O2'])
    expect(missing.summary).toEqual(base.summary)
    expect(missing.storeSummaries).toEqual(base.storeSummaries)

    const amountDiff = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'amount_diff',
      keyword: '',
    })
    expect(amountDiff.orders.map((row) => row.orderNo)).toEqual(['O5'])
    expect(amountDiff.summary).toEqual(base.summary)

    const refundDiff = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'refund_diff',
      keyword: '',
    })
    expect(refundDiff.orders).toEqual([])
    expect(refundDiff.summary).toEqual(base.summary)

    const consistent = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'consistent',
      keyword: '',
    })
    expect(consistent.orders.map((row) => row.orderNo)).toEqual(['O1'])

    const keywordByTitle = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'all',
      keyword: '橙子',
    })
    expect(keywordByTitle.orders.map((row) => row.orderNo)).toEqual(['O3'])
    expect(keywordByTitle.summary).toEqual(base.summary)

    const keywordByStore = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'all',
      keyword: '店A',
    })
    expect(keywordByStore.orders.map((row) => row.orderNo)).toEqual(['O1', 'O5'])

    const keywordByOrder = buildProcurementView(result, {
      accountId: '',
      storeName: '',
      status: 'all',
      keyword: 'o2',
    })
    expect(keywordByOrder.orders.map((row) => row.orderNo)).toEqual(['O2'])

    const withUnpaid: ProcurementReconciliationResult = {
      ...result,
      orders: [
        ...result.orders,
        orderRow({ orderNo: 'O6', title: '未付款商品', status: 'unpaid', inAlibaba: true, alibabaAmountCents: 3750 }),
        orderRow({ orderNo: 'O7', title: '零元商品', status: 'zero_paid', inAlibaba: true, alibabaAmountCents: 0 }),
      ],
    }
    const unpaidView = buildProcurementView(withUnpaid, {
      accountId: '',
      storeName: '',
      status: 'unpaid',
      keyword: '',
    })
    expect(unpaidView.orders.map((row) => row.orderNo)).toEqual(['O6', 'O7'])
  })
})
