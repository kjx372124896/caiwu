// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AlipayReconciliationResult } from '../../../core/statistics/alipayReconciliation'
import type { JstReconciliationResult } from '../../../core/statistics/jstReconciliation'
import type {
  AlipayMatchRow,
  OrderAlipayMatchRow,
  OrderRegistrationMatchRow,
  ProcurementReconciliationResult,
  RegistrationMatchRow,
} from '../../../core/statistics/procurementReconciliation'
import type { WorkbenchApi } from '../../../shared/api'
import { pickPeriod } from '../test-utils'
import StatisticsPage from './StatisticsPage'

const O1 = '5127000000000000001'
const O2 = '5127000000000000002'
const O3 = '5127000000000000003'
const O4 = '5127000000000000004'
const O5 = '5127000000000000005'
const O6 = '5127000000000000006'

function makeAlipayRows(): AlipayMatchRow[] {
  return [
    {
      flowKey: 'acc-1:f1',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: 'f1',
      merchantOrderNo: `T50060NP${O1}`,
      occurredAt: '2026-11-01 10:00:03',
      direction: 'expense',
      amountCents: 3000,
      productName: '商品A',
      remark: null,
      businessType: '其它',
      status: 'matched',
      matchedOrderNos: [O1],
      stores: ['店铺A'],
      differenceReason: null,
    },
    {
      flowKey: 'acc-1:f2',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: 'f2',
      merchantOrderNo: null,
      occurredAt: '2026-11-02 10:00:00',
      direction: 'expense',
      amountCents: 5000,
      productName: '商品B',
      remark: null,
      businessType: '其它',
      status: 'unmatched',
      matchedOrderNos: [],
      stores: [],
      differenceReason: null,
    },
    {
      flowKey: 'acc-1:f3',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: 'f3',
      merchantOrderNo: null,
      occurredAt: '2026-11-03 10:00:00',
      direction: 'expense',
      amountCents: 2000,
      productName: '商品C',
      remark: null,
      businessType: '其它',
      status: 'manual',
      matchedOrderNos: [O2],
      stores: ['店铺B'],
      differenceReason: '运费',
    },
    {
      flowKey: 'acc-1:f4',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: 'f4',
      merchantOrderNo: null,
      occurredAt: '2026-11-04 10:00:00',
      direction: 'income',
      amountCents: 1080,
      productName: '售后退款',
      remark: null,
      businessType: '其它',
      status: 'cross_month_refund',
      matchedOrderNos: [],
      stores: [],
      differenceReason: null,
    },
    {
      flowKey: 'acc-1:f5',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: 'f5',
      merchantOrderNo: null,
      occurredAt: '2026-11-05 10:00:00',
      direction: 'expense',
      amountCents: 50000,
      productName: null,
      remark: '转账',
      businessType: '其它',
      status: 'excluded',
      matchedOrderNos: [],
      stores: [],
      differenceReason: null,
    },
    {
      flowKey: 'acc-1:row-6',
      accountId: 'acc-1',
      accountName: '采购一',
      transactionNo: null,
      merchantOrderNo: null,
      occurredAt: '2026-11-06 10:00:00',
      direction: 'expense',
      amountCents: 100,
      productName: '无流水号',
      remark: null,
      businessType: '其它',
      status: 'unmatched',
      matchedOrderNos: [],
      stores: [],
      differenceReason: null,
    },
  ]
}

function makeOrderAlipayRows(): OrderAlipayMatchRow[] {
  return [
    {
      orderNo: O1,
      title: '商品A',
      paidTime: '2026-11-01 10:00:02',
      amountCents: 3000,
      inAlibaba: true,
      status: 'matched',
      matchSource: 'auto',
      manualMatchKey: null,
      flows: [
        {
          flowKey: 'acc-1:f1',
          accountId: 'acc-1',
          accountName: '采购一',
          transactionNo: 'f1',
          occurredAt: '2026-11-01 10:00:03',
          direction: 'expense',
          amountCents: 3000,
        },
      ],
      stores: ['店铺A'],
    },
    {
      orderNo: O2,
      title: '商品C',
      paidTime: '2026-11-03 10:00:02',
      amountCents: 2000,
      inAlibaba: true,
      status: 'manual',
      matchSource: 'manual',
      manualMatchKey: { accountId: 'acc-1', transactionNo: 'f3' },
      flows: [
        {
          flowKey: 'acc-1:f3',
          accountId: 'acc-1',
          accountName: '采购一',
          transactionNo: 'f3',
          occurredAt: '2026-11-03 10:00:00',
          direction: 'expense',
          amountCents: 2000,
        },
      ],
      stores: ['店铺B'],
    },
    {
      orderNo: O3,
      title: '候选甲',
      paidTime: '2026-11-02 09:00:02',
      amountCents: 4000,
      inAlibaba: true,
      status: 'unmatched',
      matchSource: null,
      manualMatchKey: null,
      flows: [],
      stores: [],
    },
    {
      orderNo: O4,
      title: '候选乙',
      paidTime: '2026-11-01 09:00:02',
      amountCents: 1500,
      inAlibaba: true,
      status: 'unmatched',
      matchSource: null,
      manualMatchKey: null,
      flows: [],
      stores: [],
    },
    {
      orderNo: O5,
      title: '零元订单',
      paidTime: '2026-11-04 09:00:02',
      amountCents: 0,
      inAlibaba: true,
      status: 'no_payment',
      matchSource: null,
      manualMatchKey: null,
      flows: [],
      stores: [],
    },
    {
      orderNo: O6,
      title: '',
      paidTime: null,
      amountCents: null,
      inAlibaba: false,
      status: 'matched',
      matchSource: 'auto',
      manualMatchKey: null,
      flows: [],
      stores: [],
    },
  ]
}

function makeRegistrationRows(): RegistrationMatchRow[] {
  return [
    {
      key: 'reg-auto',
      storeName: '店铺A',
      date: '2026-11-01',
      subOrderNo: 'sub-1',
      rawPurchaseNo: O1,
      purchaseOrderNos: [O1],
      purchaseAmountCents: 3000,
      refundAmountCents: 0,
      rawPurchaseAmount: '30',
      rawRefundAmount: null,
      status: 'matched',
      matchSource: 'auto',
      matchedOrderNos: [O1],
      unmatchedReason: null,
    },
    {
      key: 'reg-bad',
      storeName: '店铺C',
      date: '2026-11-02',
      subOrderNo: 'sub-bad',
      rawPurchaseNo: 'abc',
      purchaseOrderNos: [],
      purchaseAmountCents: 8800,
      refundAmountCents: 0,
      rawPurchaseAmount: '88',
      rawRefundAmount: null,
      status: 'unmatched',
      matchSource: null,
      matchedOrderNos: [],
      unmatchedReason: '无有效采购单号',
    },
    {
      key: 'reg-manual',
      storeName: '店铺D',
      date: '2026-11-03',
      subOrderNo: 'sub-manual',
      rawPurchaseNo: 'xyz',
      purchaseOrderNos: [],
      purchaseAmountCents: 1500,
      refundAmountCents: 0,
      rawPurchaseAmount: '15',
      rawRefundAmount: null,
      status: 'manual',
      matchSource: 'manual',
      matchedOrderNos: [O4],
      unmatchedReason: null,
    },
  ]
}

function makeOrderRegistrationRows(): OrderRegistrationMatchRow[] {
  return [
    {
      orderNo: O1,
      title: '商品A',
      paidTime: '2026-11-01 10:00:02',
      amountCents: 3000,
      inAlibaba: true,
      status: 'matched',
      matchSource: 'auto',
      manualMatchKey: null,
      stores: ['店铺A'],
      registeredPurchaseCents: 3000,
      registeredRefundCents: 0,
    },
    {
      orderNo: O2,
      title: '商品C',
      paidTime: '2026-11-03 10:00:02',
      amountCents: 2000,
      inAlibaba: true,
      status: 'unregistered',
      matchSource: null,
      manualMatchKey: null,
      stores: [],
      registeredPurchaseCents: 0,
      registeredRefundCents: 0,
    },
    {
      orderNo: O3,
      title: '候选甲',
      paidTime: '2026-11-02 09:00:02',
      amountCents: 4000,
      inAlibaba: true,
      status: 'unregistered',
      matchSource: null,
      manualMatchKey: null,
      stores: [],
      registeredPurchaseCents: 0,
      registeredRefundCents: 0,
    },
    {
      orderNo: O4,
      title: '候选乙',
      paidTime: '2026-11-01 09:00:02',
      amountCents: 1500,
      inAlibaba: true,
      status: 'manual',
      matchSource: 'manual',
      manualMatchKey: 'reg-manual',
      stores: ['店铺D'],
      registeredPurchaseCents: 1500,
      registeredRefundCents: 0,
    },
    {
      orderNo: O5,
      title: '零元订单',
      paidTime: '2026-11-04 09:00:02',
      amountCents: 0,
      inAlibaba: true,
      status: 'no_payment',
      matchSource: null,
      manualMatchKey: null,
      stores: [],
      registeredPurchaseCents: 0,
      registeredRefundCents: 0,
    },
    {
      orderNo: O6,
      title: '',
      paidTime: null,
      amountCents: null,
      inAlibaba: false,
      status: 'unregistered',
      matchSource: null,
      manualMatchKey: null,
      stores: [],
      registeredPurchaseCents: 0,
      registeredRefundCents: 0,
    },
  ]
}

function makeResult(overrides: Partial<ProcurementReconciliationResult> = {}): ProcurementReconciliationResult {
  return {
    period: '2026-11',
    sources: {
      procurementAlipay: { tableFound: true, rowCount: 6, missingColumns: [] },
      alibabaOrders: { tableFound: true, rowCount: 6, missingColumns: [] },
      purchaseRegistration: { tableFound: true, rowCount: 3, missingColumns: [] },
    },
    warnings: [],
    alipayRows: makeAlipayRows(),
    orderAlipayRows: makeOrderAlipayRows(),
    registrationRows: makeRegistrationRows(),
    orderRegistrationRows: makeOrderRegistrationRows(),
    staleManualMatches: 0,
    ...overrides,
  }
}

function makeAlipayResult(
  overrides: Partial<AlipayReconciliationResult> = {},
): AlipayReconciliationResult {
  return {
    period: '2026-11',
    store: {
      tableFound: true,
      rowCount: 526,
      missingColumns: [],
      warnings: [],
      accounts: [
        {
          accountId: '20886427316302000156',
          accountName: '店铺支付宝A',
          openingBalanceCents: 655766,
          totalIncomeCents: 1210119,
          totalExpenseCents: 817556,
          closingBalanceCents: 1048329,
          lastRecordedBalanceCents: 1048329,
          balanceDifferenceCents: 0,
          rowCount: 526,
        },
      ],
    },
    procurement: {
      tableFound: true,
      rowCount: 244,
      missingColumns: [],
      warnings: [],
      accounts: [
        {
          accountId: '20889805834192210156',
          accountName: '采购支付宝B',
          openingBalanceCents: 70651,
          totalIncomeCents: 1055606,
          totalExpenseCents: 934629,
          closingBalanceCents: 191628,
          lastRecordedBalanceCents: 191628,
          balanceDifferenceCents: 0,
          rowCount: 244,
        },
      ],
    },
    ...overrides,
  }
}

function makeJstResult(
  overrides: Partial<JstReconciliationResult> = {},
): JstReconciliationResult {
  return {
    source: { tableFound: true, rowCount: 2, missingColumns: [] },
    warnings: [],
    storeStatuses: ['交易成功', '等待卖家发货'],
    refundStatuses: ['未申请退款', '成功退款'],
    rows: [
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
    ],
    ...overrides,
  }
}

function stubWorkbench(overrides: {
  result?: ProcurementReconciliationResult
  procurementReconciliation?: ReturnType<typeof vi.fn>
  alipayResult?: AlipayReconciliationResult
  alipayReconciliation?: ReturnType<typeof vi.fn>
  jstResult?: JstReconciliationResult
  jstReconciliation?: ReturnType<typeof vi.fn>
} = {}) {
  const result = overrides.result ?? makeResult()
  const stats = {
    procurementReconciliation:
      overrides.procurementReconciliation ?? vi.fn().mockResolvedValue(result),
    alipayReconciliation:
      overrides.alipayReconciliation ??
      vi.fn().mockResolvedValue(overrides.alipayResult ?? makeAlipayResult()),
    jstReconciliation:
      overrides.jstReconciliation ??
      vi.fn().mockResolvedValue(overrides.jstResult ?? makeJstResult()),
    saveAlipayManualMatch: vi.fn().mockResolvedValue(result),
    removeAlipayManualMatch: vi.fn().mockResolvedValue(result),
    saveRegistrationManualMatch: vi.fn().mockResolvedValue(result),
    removeRegistrationManualMatch: vi.fn().mockResolvedValue(result),
  }
  window.workbench = { statistics: stats } as unknown as WorkbenchApi
  return stats
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('StatisticsPage procurement four views', () => {
  it('uses account-management style navigation with four finance tabs', async () => {
    stubWorkbench()
    render(<StatisticsPage />)
    await screen.findByText('f1')

    const nav = screen.getByRole('navigation', { name: '财务统计导航' })
    expect(nav).toHaveClass('category-nav')
    const procurementTab = within(nav).getByRole('button', { name: '采购对账' })
    expect(procurementTab).toHaveClass('category-tab', 'active')
    expect(procurementTab).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '采购对账',
      '支付宝对账',
      '聚水潭对账',
      '总账',
    ])
  })

  it('loads store and procurement alipay balances and reloads on period change', async () => {
    const stats = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')

    await user.click(screen.getByRole('button', { name: '支付宝对账' }))
    expect(stats.alipayReconciliation).toHaveBeenCalledWith('2026-11')

    const storeSection = await screen.findByRole('region', { name: '店铺支付宝对账' })
    const procurementSection = screen.getByRole('region', { name: '采购支付宝对账' })
    expect(within(storeSection).getByText('店铺支付宝A')).toBeInTheDocument()
    expect(within(storeSection).getByText('¥6557.66')).toBeInTheDocument()
    expect(within(storeSection).getByText('¥12101.19')).toBeInTheDocument()
    expect(within(storeSection).getByText('¥8175.56')).toBeInTheDocument()
    expect(within(storeSection).getByText('¥10483.29')).toBeInTheDocument()
    expect(within(procurementSection).getByText('采购支付宝B')).toBeInTheDocument()
    expect(within(procurementSection).getByText('¥706.51')).toBeInTheDocument()
    expect(within(procurementSection).getByText('¥1916.28')).toBeInTheDocument()
    for (const section of [storeSection, procurementSection]) {
      expect(within(section).getByRole('columnheader', { name: '支付宝账号' })).toBeInTheDocument()
      expect(within(section).getByRole('columnheader', { name: '期初余额' })).toBeInTheDocument()
      expect(within(section).getByRole('columnheader', { name: '收入合计' })).toBeInTheDocument()
      expect(within(section).getByRole('columnheader', { name: '支出合计' })).toBeInTheDocument()
      expect(within(section).getByRole('columnheader', { name: '期末余额' })).toBeInTheDocument()
    }

    pickPeriod('账期', '2026-10')
    await waitFor(() => {
      expect(stats.alipayReconciliation).toHaveBeenLastCalledWith('2026-10')
    })
  })

  it('loads jst reconciliation with dynamic status columns and filters rows', async () => {
    const stats = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')

    await user.click(screen.getByRole('button', { name: '聚水潭对账' }))
    expect(stats.jstReconciliation).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('店铺A')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '聚水潭对账' })).toHaveAttribute('aria-current', 'page')

    expect(screen.getByRole('columnheader', { name: '店铺名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '月份' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '卖家实收 · 交易成功' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '卖家实收 · 等待卖家发货' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '订单退款金额 · 未申请退款' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '订单退款金额 · 成功退款' })).toBeInTheDocument()

    const rowA = screen.getByText('店铺A').closest('tr')!
    expect(within(rowA).getByText('2026-11')).toBeInTheDocument()
    expect(within(rowA).getByText('¥100.00')).toBeInTheDocument()
    expect(within(rowA).getByText('¥50.50')).toBeInTheDocument()
    expect(within(rowA).getByText('¥20.25')).toBeInTheDocument()

    await user.type(screen.getByLabelText('搜索'), '店铺B')
    expect(screen.getByText('店铺B')).toBeInTheDocument()
    expect(screen.queryByText('店铺A')).toBeNull()
  })

  it('shows jst reconciliation warnings', async () => {
    stubWorkbench({
      jstResult: makeJstResult({
        source: { tableFound: false, rowCount: 0, missingColumns: [] },
        warnings: ['缺少数据表：聚水潭订单明细'],
        storeStatuses: [],
        refundStatuses: [],
        rows: [],
      }),
    })
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')
    await user.click(screen.getByRole('button', { name: '聚水潭对账' }))

    expect(await screen.findByText('缺少数据表：聚水潭订单明细')).toBeInTheDocument()
    expect(screen.getByText('暂无数据')).toBeInTheDocument()
  })

  it('switches between the four views and the ledger placeholder', async () => {
    const stats = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)

    expect(await screen.findByText('f1')).toBeInTheDocument()
    expect(stats.procurementReconciliation).toHaveBeenCalledWith('2026-11')
    const alipayTab = screen.getByRole('button', { name: '支付宝匹配 1688 订单' })
    expect(alipayTab).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '1688 匹配支付宝' }))
    expect(screen.getByRole('columnheader', { name: '匹配到的支付宝流水' })).toBeInTheDocument()
    expect(screen.getByText(O3)).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getAllByText('1688导出缺失').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '采购登记匹配 1688' }))
    expect(screen.getByText('无有效采购单号')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '登记采购金额' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '1688 匹配采购登记' }))
    expect(screen.getAllByText('待补登记').length).toBeGreaterThan(0)
    expect(
      screen.getAllByText('需人工核验后通知补登记，重新采集采购登记再刷新计算').length,
    ).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '总账' }))
    expect(screen.getByText('总账功能暂未开放')).toBeInTheDocument()
  })

  it('filters Alipay rows and only offers match actions where allowed', async () => {
    stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')

    const f2Row = screen.getByText('f2').closest('tr')!
    expect(within(f2Row).getByRole('button', { name: '匹配' })).toBeInTheDocument()
    const f4Row = screen.getByText('f4').closest('tr')!
    expect(within(f4Row).queryByRole('button', { name: '匹配' })).toBeNull()
    expect(within(f4Row).getByText('跨月退款')).toBeInTheDocument()
    const f5Row = screen.getByText('f5').closest('tr')!
    expect(within(f5Row).queryByRole('button', { name: '匹配' })).toBeNull()
    expect(within(f5Row).getByText('不计入采购')).toBeInTheDocument()
    const noNoRow = screen.getByText('无流水号').closest('tr')!
    expect(within(noNoRow).queryByRole('button', { name: '匹配' })).toBeNull()
    const f3Row = screen.getByText('f3').closest('tr')!
    expect(within(f3Row).getByRole('button', { name: '修改匹配' })).toBeInTheDocument()
    expect(within(f3Row).getByRole('button', { name: '取消匹配' })).toBeInTheDocument()
    expect(within(f3Row).getByText(/差额原因：运费/)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('状态'), '未匹配')
    const table = screen.getByRole('table')
    expect(within(table).getByText('f2')).toBeInTheDocument()
    expect(within(table).queryByText('f1')).toBeNull()
    expect(within(table).queryByText('f4')).toBeNull()

    await user.type(screen.getByLabelText('搜索'), '商品B')
    expect(within(table).getByText('f2')).toBeInTheDocument()
    expect(within(table).queryByText('无流水号')).toBeNull()
  })

  it('saves, edits and removes a manual Alipay match through the drawer', async () => {
    const stats = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')

    const f2Row = screen.getByText('f2').closest('tr')!
    await user.click(within(f2Row).getByRole('button', { name: '匹配' }))
    const dialog = screen.getByRole('dialog', { name: '支付宝支出匹配 1688 订单' })
    expect(within(dialog).getByRole('checkbox', { name: new RegExp(O3) })).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: new RegExp(O4) })).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: new RegExp(O1) })).toBeNull()
    expect(within(dialog).queryByRole('checkbox', { name: new RegExp(O2) })).toBeNull()

    await user.click(within(dialog).getByRole('checkbox', { name: new RegExp(O3) }))
    await user.click(within(dialog).getByRole('checkbox', { name: new RegExp(O4) }))
    expect(within(dialog).getByText('¥55.00')).toBeInTheDocument()
    expect(within(dialog).getByText('+¥5.00')).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: '确认匹配' })
    expect(confirm).toBeDisabled()

    await user.type(within(dialog).getByLabelText('差额原因'), '含运费')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => {
      expect(stats.saveAlipayManualMatch).toHaveBeenCalledWith({
        period: '2026-11',
        accountId: 'acc-1',
        transactionNo: 'f2',
        orderNos: [O3, O4],
        differenceReason: '含运费',
      })
    })
    expect(screen.queryByRole('dialog')).toBeNull()

    const f3Row = screen.getByText('f3').closest('tr')!
    await user.click(within(f3Row).getByRole('button', { name: '修改匹配' }))
    const editDialog = screen.getByRole('dialog', { name: '修改支付宝手工匹配' })
    expect(within(editDialog).getByRole('checkbox', { name: new RegExp(O2) })).toBeChecked()
    await user.click(within(editDialog).getByRole('button', { name: '确认匹配' }))
    await waitFor(() => {
      expect(stats.saveAlipayManualMatch).toHaveBeenCalledWith({
        period: '2026-11',
        accountId: 'acc-1',
        transactionNo: 'f3',
        orderNos: [O2],
        differenceReason: '',
      })
    })

    await user.click(within(f3Row).getByRole('button', { name: '取消匹配' }))
    await waitFor(() => {
      expect(stats.removeAlipayManualMatch).toHaveBeenCalledWith({
        period: '2026-11',
        accountId: 'acc-1',
        transactionNo: 'f3',
      })
    })
  })

  it('matches and removes manual registration rows', async () => {
    const stats = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')
    await user.click(screen.getByRole('button', { name: '采购登记匹配 1688' }))

    const badRow = screen.getByText('sub-bad').closest('tr')!
    expect(within(badRow).getByText('无有效采购单号')).toBeInTheDocument()
    await user.click(within(badRow).getByRole('button', { name: '匹配' }))
    const dialog = screen.getByRole('dialog', { name: '采购登记匹配 1688 订单' })
    expect(within(dialog).queryByLabelText('差额原因')).toBeNull()
    expect(within(dialog).queryByRole('checkbox', { name: new RegExp(O1) })).toBeNull()
    expect(within(dialog).queryByRole('checkbox', { name: new RegExp(O6) })).toBeNull()
    await user.click(within(dialog).getByRole('checkbox', { name: new RegExp(O3) }))
    await user.click(within(dialog).getByRole('button', { name: '确认匹配' }))
    await waitFor(() => {
      expect(stats.saveRegistrationManualMatch).toHaveBeenCalledWith({
        period: '2026-11',
        registrationKey: 'reg-bad',
        orderNos: [O3],
      })
    })

    const manualRow = screen.getByText('sub-manual').closest('tr')!
    await user.click(within(manualRow).getByRole('button', { name: '修改匹配' }))
    const editDialog = screen.getByRole('dialog', { name: '修改采购登记手工匹配' })
    expect(within(editDialog).getByRole('checkbox', { name: new RegExp(O4) })).toBeChecked()
    await user.click(within(editDialog).getByRole('button', { name: '取消' }))

    await user.click(within(manualRow).getByRole('button', { name: '取消匹配' }))
    await waitFor(() => {
      expect(stats.removeRegistrationManualMatch).toHaveBeenCalledWith({
        period: '2026-11',
        registrationKey: 'reg-manual',
      })
    })
  })

  it('shows pending registration orders without a match button and filters them', async () => {
    stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)
    await screen.findByText('f1')
    await user.click(screen.getByRole('button', { name: '1688 匹配采购登记' }))

    const pendingRow = screen.getByText(O2).closest('tr')!
    expect(within(pendingRow).getByText('待补登记')).toBeInTheDocument()
    expect(within(pendingRow).queryByRole('button', { name: '匹配' })).toBeNull()
    expect(within(pendingRow).getByText(/需人工核验后通知补登记/)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('状态'), '待补登记')
    const table = screen.getByRole('table')
    expect(within(table).getByText(O2)).toBeInTheDocument()
    expect(within(table).queryByText(O1)).toBeNull()
  })

  it('shows warnings and stale manual match notices and reloads on retry and period change', async () => {
    const procurementReconciliation = vi
      .fn()
      .mockRejectedValueOnce(new Error('加载失败'))
      .mockResolvedValue(makeResult({ warnings: ['缺少数据表：采购支付宝账单'], staleManualMatches: 3 }))
    const stats = stubWorkbench({ procurementReconciliation })
    const user = userEvent.setup()
    render(<StatisticsPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('加载失败')
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('缺少数据表：采购支付宝账单')).toBeInTheDocument()
    expect(screen.getByText('有 3 条手工匹配因原始数据变化已失效')).toBeInTheDocument()

    pickPeriod('账期', '2026-10')
    await waitFor(() => {
      expect(stats.procurementReconciliation).toHaveBeenLastCalledWith('2026-10')
    })
  })
})
