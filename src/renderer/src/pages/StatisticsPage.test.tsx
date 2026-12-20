// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  OrderIssue,
  OrderReconciliationRow,
  ProcurementReconciliationResult,
  RegistrationDetailRow,
} from '../../../core/statistics/procurementReconciliation'
import { lastMonth } from '../utils'
import { pickPeriod } from '../test-utils'
import StatisticsPage from './StatisticsPage'

const O1 = '5127000000000000001'
const O2 = '5127000000000000002'
const O3 = '5127000000000000003'

function issue(code: OrderIssue['code'], amountCents?: number): OrderIssue {
  return { code, message: code, ...(amountCents === undefined ? {} : { amountCents }) }
}

function registration(
  storeName: string,
  purchase: number,
  refund = 0,
  rawPurchaseNo = 'RAW',
): RegistrationDetailRow {
  return {
    storeName,
    date: '2026-11-01',
    subOrderNo: `sub-${storeName}`,
    rawPurchaseNo,
    purchaseOrderNos: [rawPurchaseNo],
    purchaseAmountCents: purchase,
    refundAmountCents: refund,
    assignment: 'direct',
    rawPurchaseAmount: String(purchase / 100),
    rawRefundAmount: refund === 0 ? null : String(refund / 100),
  }
}

function order(overrides: Partial<OrderReconciliationRow>): OrderReconciliationRow {
  return {
    orderNo: O1,
    title: '',
    stores: [],
    paidTime: '2026-11-01 10:00:00',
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

function makeResult(): ProcurementReconciliationResult {
  return {
    period: '2026-11',
    sources: {
      procurementAlipay: { tableFound: true, rowCount: 6, missingColumns: [] },
      alibabaOrders: { tableFound: true, rowCount: 4, missingColumns: [] },
      purchaseRegistration: { tableFound: true, rowCount: 3, missingColumns: [] },
    },
    warnings: ['阿里巴巴订单明细 存在 2 行重复 SKU 已去重'],
    accounts: [
      {
        accountId: 'acc-1',
        accountName: '采购一',
        paymentCount: 2,
        paymentCents: 5000,
        refundCount: 1,
        refundCents: 500,
        netCents: 4500,
      },
      {
        accountId: 'acc-2',
        accountName: '采购二',
        paymentCount: 1,
        paymentCents: 5000,
        refundCount: 0,
        refundCents: 0,
        netCents: 5000,
      },
    ],
    summary: {
      alipayPaymentCount: 3,
      alipayPaymentCents: 10000,
      alipayRefundCount: 1,
      alipayRefundCents: 500,
      alipayNetCents: 9500,
      allocatedPaymentCents: 10000,
      unallocatedPaymentCents: 0,
      allocatedRefundCents: 500,
      unallocatedRefundCents: 0,
      alibabaOrderCount: 3,
      alibabaPaidOrderCount: 3,
      alibabaPaidCents: 10000,
      alibabaDiffCents: 0,
      registeredNetCents: 7500,
      registeredOrderCount: 2,
      registeredNetDiffCents: 1000,
      abnormalOrderCount: 2,
      issueCounts: {
        missing_registration: 1,
        purchase_diff: 1,
        refund_diff: 0,
        alibaba_missing: 0,
        alibaba_diff: 0,
        alipay_payment_unmatched: 0,
        registration_pending: 0,
        multi_account_payment: 0,
        multi_store_registration: 0,
      },
      pendingRegistrationCount: 1,
      pendingRegistrationPurchaseCents: 17200,
      pendingRegistrationRefundCents: 0,
    },
    orders: [
      order({
        orderNo: O1,
        title: '少登记商品',
        stores: [],
        paidTime: '2026-11-01 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 3000,
        alipayPaidCents: 3000,
        alipayNetCents: 3000,
        netDiffCents: -3000,
        paymentAccountIds: ['acc-1'],
        status: 'abnormal',
        issues: [issue('missing_registration')],
        transactions: [
          {
            flowKey: 'f-pay-1',
            accountId: 'acc-1',
            accountName: '采购一',
            flowNo: 'f-pay-1',
            occurredAt: '2026-11-01 10:00:01',
            kind: 'payment',
            amountCents: 3000,
            wholeAmountCents: 3000,
            productName: null,
            remark: null,
            businessType: '其它',
            merchantOrderNo: `T50060NP${O1}`,
          },
        ],
      }),
      order({
        orderNo: O2,
        title: '金额差异商品',
        stores: ['红江池'],
        paidTime: '2026-11-02 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 5000,
        alipayPaidCents: 5000,
        alipayNetCents: 5000,
        registeredPurchaseCents: 6000,
        registeredNetCents: 6000,
        netDiffCents: 1000,
        paymentAccountIds: ['acc-2'],
        registrationRowCount: 1,
        status: 'abnormal',
        issues: [issue('purchase_diff', 1000)],
        transactions: [
          {
            flowKey: 'f-batch-2',
            accountId: 'acc-2',
            accountName: '采购二',
            flowNo: 'f-batch-2',
            occurredAt: '2026-11-02 10:00:00',
            kind: 'batch_payment',
            amountCents: 5000,
            wholeAmountCents: 12000,
            productName: null,
            remark: null,
            businessType: '在线支付',
            merchantOrderNo: null,
          },
        ],
        registrationRows: [registration('红江池', 6000, 0, 'RAW-2')],
      }),
      order({
        orderNo: O3,
        title: '一致商品',
        stores: ['红江池'],
        paidTime: '2026-11-03 10:00:00',
        inAlibaba: true,
        alibabaAmountCents: 2000,
        alipayPaidCents: 2000,
        alipayRefundCents: 500,
        alipayNetCents: 1500,
        registeredPurchaseCents: 2000,
        registeredRefundCents: 500,
        registeredNetCents: 1500,
        netDiffCents: 0,
        paymentAccountIds: ['acc-1'],
        registrationRowCount: 1,
        status: 'consistent',
        issues: [],
        transactions: [
          {
            flowKey: 'f-pay-3',
            accountId: 'acc-1',
            accountName: '采购一',
            flowNo: 'f-pay-3',
            occurredAt: '2026-11-03 10:00:01',
            kind: 'payment',
            amountCents: 2000,
            wholeAmountCents: 2000,
            productName: null,
            remark: null,
            businessType: '其它',
            merchantOrderNo: `T50060NP${O3}`,
          },
        ],
        registrationRows: [registration('红江池', 2000, 500, 'RAW-3')],
      }),
    ],
    storeSummaries: [
      {
        storeName: '红江池',
        registeredOrderCount: 2,
        alipayPaidCents: 7000,
        alipayRefundCents: 500,
        alipayNetCents: 6500,
        registeredPurchaseCents: 8000,
        registeredRefundCents: 500,
        registeredNetCents: 7500,
        netDiffCents: 1000,
        abnormalOrderCount: 1,
        multiStoreOrderCount: 0,
      },
    ],
    unregisteredSummary: { missingOrderCount: 1, alipayNetCents: 3000 },
    pendingRegistrations: [
      {
        storeName: '红江池',
        date: '2026-11-15',
        subOrderNo: 'sub-pending',
        rawPurchaseNo: '',
        purchaseOrderNos: [],
        rawPurchaseAmount: '172',
        rawRefundAmount: '',
        reason: 'missing_order_no',
        relatedOrderNos: [],
      },
    ],
    unmatchedPayments: [
      {
        flow: {
          flowKey: 'f-unmatched',
          accountId: 'acc-2',
          accountName: '采购二',
          flowNo: 'f-unmatched',
          businessNo: null,
          merchantOrderNo: null,
          occurredAt: '2026-11-12 09:21:07',
          incomeCents: 0,
          expenseCents: 28424,
          businessType: '在线支付',
          productName: null,
          remark: null,
        },
        reason: 'no_exact_subset',
        reasonText: '附近订单金额无法整单精确求和到本笔付款金额',
        candidateOrders: [
          { orderNo: '5127000000000000009', amountCents: 26800, paidTime: '2026-11-12 09:21:09' },
        ],
        exactSubsetCount: 0,
      },
    ],
    unmatchedIncomes: [
      {
        flow: {
          flowKey: 'f-income',
          accountId: 'acc-1',
          accountName: '采购一',
          flowNo: 'f-income',
          businessNo: null,
          merchantOrderNo: 'T50060NPOLD',
          occurredAt: '2026-11-01 13:16:09',
          incomeCents: 1080,
          expenseCents: 0,
          businessType: '其它',
          productName: '售后退款',
          remark: '售后退款',
        },
        reasonText: '订单不在本期订单范围（可能为跨月订单退款）',
      },
    ],
    transfers: [
      {
        flowKey: 'f-transfer',
        accountId: 'acc-1',
        accountName: '采购一',
        flowNo: 'f-transfer',
        businessNo: null,
        merchantOrderNo: null,
        occurredAt: '2026-11-04 13:06:09',
        incomeCents: 200000,
        expenseCents: 0,
        businessType: '其它',
        productName: null,
        remark: '转账',
      },
    ],
  }
}

function emptyResult(): ProcurementReconciliationResult {
  const result = makeResult()
  return {
    ...result,
    sources: {
      procurementAlipay: { tableFound: false, rowCount: 0, missingColumns: [] },
      alibabaOrders: { tableFound: false, rowCount: 0, missingColumns: [] },
      purchaseRegistration: { tableFound: false, rowCount: 0, missingColumns: [] },
    },
    warnings: ['缺少数据表：采购支付宝账单', '缺少数据表：阿里巴巴订单明细', '缺少数据表：采购登记明细'],
    accounts: [],
    summary: {
      ...result.summary,
      alipayPaymentCount: 0,
      alipayPaymentCents: 0,
      alipayRefundCount: 0,
      alipayRefundCents: 0,
      alipayNetCents: 0,
      allocatedPaymentCents: 0,
      unallocatedPaymentCents: 0,
      allocatedRefundCents: 0,
      unallocatedRefundCents: 0,
      alibabaOrderCount: 0,
      alibabaPaidOrderCount: 0,
      alibabaPaidCents: 0,
      alibabaDiffCents: 0,
      registeredNetCents: 0,
      registeredOrderCount: 0,
      registeredNetDiffCents: 0,
      abnormalOrderCount: 0,
      issueCounts: {
        missing_registration: 0,
        purchase_diff: 0,
        refund_diff: 0,
        alibaba_missing: 0,
        alibaba_diff: 0,
        alipay_payment_unmatched: 0,
        registration_pending: 0,
        multi_account_payment: 0,
        multi_store_registration: 0,
      },
      pendingRegistrationCount: 0,
      pendingRegistrationPurchaseCents: 0,
      pendingRegistrationRefundCents: 0,
    },
    orders: [],
    storeSummaries: [],
    unregisteredSummary: { missingOrderCount: 0, alipayNetCents: 0 },
    pendingRegistrations: [],
    unmatchedPayments: [],
    unmatchedIncomes: [],
    transfers: [],
  }
}

function stubWorkbench(
  impl: (period: string) => Promise<ProcurementReconciliationResult>,
): ReturnType<typeof vi.fn> {
  const procurementReconciliation = vi.fn(impl)
  window.workbench = {
    statistics: { procurementReconciliation },
    events: { onUnauthorized: vi.fn(() => () => {}) },
  } as unknown as typeof window.workbench
  return procurementReconciliation
}

async function renderPage(result: ProcurementReconciliationResult = makeResult()) {
  const mock = stubWorkbench(async () => result)
  render(<StatisticsPage />)
  await screen.findByRole('group', { name: '支付宝付款合计' })
  return mock
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('StatisticsPage procurement reconciliation', () => {
  it('renders top tabs, loads the default period and switches to the ledger placeholder', async () => {
    const mock = await renderPage()
    expect(screen.getByRole('heading', { name: '财务统计' })).toBeInTheDocument()
    const procurementTab = screen.getByRole('button', { name: '采购对账' })
    const ledgerTab = screen.getByRole('button', { name: '总账' })
    expect(procurementTab).toHaveAttribute('aria-pressed', 'true')
    expect(ledgerTab).toHaveAttribute('aria-pressed', 'false')
    expect(mock).toHaveBeenCalledWith(lastMonth())

    for (const label of [
      '支付宝付款合计',
      '支付宝退款合计',
      '支付宝净支出',
      '1688订单实付',
      '采购登记净额',
      '异常订单',
    ]) {
      expect(screen.getByRole('group', { name: label })).toBeInTheDocument()
    }
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥100.00'),
    ).toBeInTheDocument()
    expect(screen.getByText('阿里巴巴订单明细 存在 2 行重复 SKU 已去重')).toBeInTheDocument()

    fireEvent.click(ledgerTab)
    expect(screen.getByText('总账功能暂未开放')).toBeInTheDocument()
    expect(ledgerTab).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(procurementTab)
    expect(screen.getByRole('heading', { name: '订单对账明细' })).toBeInTheDocument()
  })

  it('shows empty state for missing sources and retryable error state', async () => {
    const emptyMock = vi.fn().mockResolvedValue(emptyResult())
    window.workbench = {
      statistics: { procurementReconciliation: emptyMock },
      events: { onUnauthorized: vi.fn(() => () => {}) },
    } as unknown as typeof window.workbench
    render(<StatisticsPage />)
    expect(await screen.findByText('暂无采购对账数据')).toBeInTheDocument()
    expect(screen.getByText('缺少数据表：采购支付宝账单')).toBeInTheDocument()
    cleanup()

    const retryMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('服务端失败'))
      .mockResolvedValueOnce(makeResult())
    window.workbench = {
      statistics: { procurementReconciliation: retryMock },
      events: { onUnauthorized: vi.fn(() => () => {}) },
    } as unknown as typeof window.workbench
    render(<StatisticsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端失败')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('group', { name: '支付宝付款合计' })).toBeInTheDocument()
    expect(retryMock).toHaveBeenCalledTimes(2)
  })

  it('clears the old result and reloads when the period changes', async () => {
    const second = makeResult()
    second.summary.alipayPaymentCents = 2222
    second.summary.alipayNetCents = 2222
    let resolveSecond: ((value: ProcurementReconciliationResult) => void) | null = null
    const mock = vi
      .fn()
      .mockResolvedValueOnce(makeResult())
      .mockImplementationOnce(
        () =>
          new Promise<ProcurementReconciliationResult>((resolve) => {
            resolveSecond = resolve
          }),
      )
    window.workbench = {
      statistics: { procurementReconciliation: mock },
      events: { onUnauthorized: vi.fn(() => () => {}) },
    } as unknown as typeof window.workbench
    render(<StatisticsPage />)
    await screen.findByRole('group', { name: '支付宝付款合计' })
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥100.00'),
    ).toBeInTheDocument()

    pickPeriod('账期', '2026-10')
    await waitFor(() => expect(mock).toHaveBeenCalledWith('2026-10'))
    expect(screen.queryByRole('group', { name: '支付宝付款合计' })).not.toBeInTheDocument()
    expect(screen.getByText('加载中…')).toBeInTheDocument()

    await act(async () => {
      resolveSecond?.(second)
    })
    expect(
      await within(screen.getByRole('group', { name: '支付宝付款合计' })).findByText('¥22.22'),
    ).toBeInTheDocument()
  })

  it('filters by account, store, status and keyword and keeps metrics independent of status/keyword', async () => {
    const user = userEvent.setup()
    await renderPage()
    const table = screen.getByRole('table', { name: '订单对账明细' })
    for (const header of [
      '1688 订单号',
      '店铺',
      '支付宝实付',
      '支付宝退款',
      '支付宝净额',
      '1688 实付',
      '登记采购',
      '登记退款',
      '登记净额',
      '净额差异',
    ]) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeInTheDocument()
    }
    expect(within(table).getByText(O1)).toBeInTheDocument()
    expect(within(table).getByText(O2)).toBeInTheDocument()
    expect(within(table).getByText(O3)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('采购支付宝'), 'acc-1')
    expect(within(table).getByText(O1)).toBeInTheDocument()
    expect(within(table).getByText(O3)).toBeInTheDocument()
    expect(within(table).queryByText(O2)).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥50.00'),
    ).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('采购支付宝'), '')
    await user.selectOptions(screen.getByLabelText('店铺'), '红江池')
    expect(within(table).queryByText(O1)).not.toBeInTheDocument()
    expect(within(table).getByText(O2)).toBeInTheDocument()
    expect(within(table).getByText(O3)).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥70.00'),
    ).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('店铺'), '')
    await user.selectOptions(screen.getByLabelText('状态'), 'missing_registration')
    expect(within(table).getByText(O1)).toBeInTheDocument()
    expect(within(table).queryByText(O2)).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥100.00'),
    ).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('状态'), 'all')
    await user.type(screen.getByLabelText('搜索'), '金额差异')
    expect(within(table).queryByText(O1)).not.toBeInTheDocument()
    expect(within(table).getByText(O2)).toBeInTheDocument()
    expect(within(table).queryByText(O3)).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: '支付宝付款合计' })).getByText('¥100.00'),
    ).toBeInTheDocument()

    await user.clear(screen.getByLabelText('搜索'))
    await user.type(screen.getByLabelText('搜索'), '不存在的商品')
    expect(screen.getByText('当前筛选条件下没有订单')).toBeInTheDocument()
  })

  it('expands an order to show Alipay flows and registration rows', async () => {
    await renderPage()
    const expand = screen.getByRole('button', { name: `展开订单 ${O2}` })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(expand)
    expect(expand).toHaveAttribute('aria-expanded', 'true')
    const flowTable = screen.getByRole('table', { name: `订单 ${O2} 支付宝流水` })
    expect(within(flowTable).getByText('整笔 ¥120.00，归属本单 ¥50.00')).toBeInTheDocument()
    expect(within(flowTable).getByText('采购二')).toBeInTheDocument()
    const regTable = screen.getByRole('table', { name: `订单 ${O2} 采购登记明细` })
    expect(within(regTable).getByText('RAW-2')).toBeInTheDocument()
    expect(within(regTable).getByText('红江池')).toBeInTheDocument()
    fireEvent.click(expand)
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('整笔 ¥120.00，归属本单 ¥50.00')).not.toBeInTheDocument()
  })

  it('paginates orders by 50 per page', async () => {
    const base = makeResult()
    const many = Array.from({ length: 51 }, (_, index) => {
      const n = String(index + 1).padStart(15, '0')
      return order({
        orderNo: `5127${n}`,
        title: `批量商品${index + 1}`,
        inAlibaba: true,
        alibabaAmountCents: 100,
        alipayPaidCents: 100,
        alipayNetCents: 100,
        paidTime: `2026-11-01 10:00:${String(index % 60).padStart(2, '0')}`,
        paymentAccountIds: ['acc-1'],
        status: 'abnormal',
        issues: [issue('missing_registration')],
      })
    })
    const result: ProcurementReconciliationResult = {
      ...base,
      orders: many,
      summary: { ...base.summary, alipayPaymentCents: 5100, allocatedPaymentCents: 5100 },
    }
    await renderPage(result)
    const table = screen.getByRole('table', { name: '订单对账明细' })
    expect(within(table).getByText('5127000000000000001')).toBeInTheDocument()
    expect(within(table).queryByText('5127000000000000051')).not.toBeInTheDocument()
    expect(screen.getByText('第 1 / 2 页')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(within(table).getByText('5127000000000000051')).toBeInTheDocument()
    expect(within(table).queryByText('5127000000000000001')).not.toBeInTheDocument()
    expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    expect(within(table).getByText('5127000000000000001')).toBeInTheDocument()
  })

  it('renders pending registrations, unmatched flows and collapsible transfers', async () => {
    await renderPage()

    const pendingSection = screen.getByRole('heading', { name: '待确认采购登记' }).closest('section')!
    expect(within(pendingSection).getByText('缺少采购单号')).toBeInTheDocument()
    expect(within(pendingSection).getByText('172')).toBeInTheDocument()

    const unmatchedSection = screen.getByRole('heading', { name: '未匹配支付宝付款' }).closest('section')!
    expect(
      within(unmatchedSection).getByText('附近订单金额无法整单精确求和到本笔付款金额'),
    ).toBeInTheDocument()
    expect(within(unmatchedSection).getAllByText(/5127000000000000009/).length).toBeGreaterThan(0)
    expect(within(unmatchedSection).getAllByText(/¥268\.00/).length).toBeGreaterThan(0)

    const incomeSection = screen.getByRole('heading', { name: '未匹配退款/收入' }).closest('section')!
    expect(within(incomeSection).getByText('¥10.80')).toBeInTheDocument()
    expect(within(incomeSection).getByText('采购一')).toBeInTheDocument()

    const transfersSummary = screen.getByText('不计入采购的流水（1 笔）')
    expect(transfersSummary.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(transfersSummary)
    expect(screen.getByText('¥2000.00')).toBeInTheDocument()
    expect(screen.getByText('转账')).toBeInTheDocument()
  })
})
