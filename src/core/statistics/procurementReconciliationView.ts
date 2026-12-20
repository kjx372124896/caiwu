import { parseYuanToCents } from '../money'
import type {
  AlipayFlowRow,
  OrderIssueCode,
  OrderReconciliationRow,
  PendingRegistrationRow,
  ProcurementReconciliationResult,
  ProcurementReconciliationSummary,
  StoreReconciliationSummary,
  UnmatchedIncomeFlow,
  UnmatchedPaymentFlow,
  UnregisteredSummary,
} from './procurementReconciliation'

export type ProcurementStatusFilter =
  | 'all'
  | 'abnormal'
  | 'missing_registration'
  | 'amount_diff'
  | 'refund_diff'
  | 'alibaba_missing'
  | 'alipay_payment_unmatched'
  | 'registration_pending'
  | 'consistent'
  | 'unpaid'

export interface ProcurementViewFilter {
  accountId: string
  storeName: string
  status: ProcurementStatusFilter
  keyword: string
}

export interface ProcurementViewResult {
  scopedOrderCount: number
  orders: OrderReconciliationRow[]
  summary: ProcurementReconciliationSummary
  storeSummaries: StoreReconciliationSummary[]
  unregisteredSummary: UnregisteredSummary
  pendingRegistrations: PendingRegistrationRow[]
  unmatchedPayments: UnmatchedPaymentFlow[]
  unmatchedIncomes: UnmatchedIncomeFlow[]
  transfers: AlipayFlowRow[]
}

const ALL_ISSUE_CODES: OrderIssueCode[] = [
  'missing_registration',
  'purchase_diff',
  'refund_diff',
  'alibaba_missing',
  'alibaba_diff',
  'alipay_payment_unmatched',
  'registration_pending',
  'multi_account_payment',
  'multi_store_registration',
]

function orderHasIssue(row: OrderReconciliationRow, code: OrderIssueCode): boolean {
  return row.issues.some((issue) => issue.code === code)
}

function matchesStatus(row: OrderReconciliationRow, status: ProcurementStatusFilter): boolean {
  switch (status) {
    case 'all':
      return true
    case 'abnormal':
      return row.issues.length > 0
    case 'amount_diff':
      return (
        orderHasIssue(row, 'purchase_diff') || orderHasIssue(row, 'alibaba_diff')
      )
    case 'unpaid':
      return row.status === 'unpaid' || row.status === 'zero_paid'
    case 'consistent':
      return row.status === 'consistent'
    default:
      return orderHasIssue(row, status)
  }
}

function matchesKeyword(row: OrderReconciliationRow, keyword: string): boolean {
  const normalized = keyword.trim().toLowerCase()
  if (!normalized) return true
  if (row.orderNo.toLowerCase().includes(normalized)) return true
  if (row.title.toLowerCase().includes(normalized)) return true
  return row.stores.some((store) => store.toLowerCase().includes(normalized))
}

function distinctStoreNames(row: OrderReconciliationRow): string[] {
  const names = new Set<string>()
  for (const registration of row.registrationRows) {
    if (registration.storeName) names.add(registration.storeName)
  }
  return [...names]
}

function sumPendingCents(rows: PendingRegistrationRow[], field: 'purchase' | 'refund'): number {
  let total = 0
  for (const row of rows) {
    const raw = field === 'purchase' ? row.rawPurchaseAmount : row.rawRefundAmount
    if (!raw || !raw.trim()) continue
    try {
      total += parseYuanToCents(raw)
    } catch {
      // Invalid pending amounts contribute zero; the raw value stays visible in the pending table.
    }
  }
  return total
}

function issueCountsFor(rows: OrderReconciliationRow[]): Record<OrderIssueCode, number> {
  const counts = Object.fromEntries(
    ALL_ISSUE_CODES.map((code) => [code, 0]),
  ) as Record<OrderIssueCode, number>
  for (const row of rows) {
    const seen = new Set<OrderIssueCode>()
    for (const issue of row.issues) {
      if (seen.has(issue.code)) continue
      seen.add(issue.code)
      counts[issue.code] += 1
    }
  }
  return counts
}

function buildStoreSummaries(
  scopedOrders: OrderReconciliationRow[],
  filterStoreName: string,
): StoreReconciliationSummary[] {
  const storeNames = new Set<string>()
  for (const order of scopedOrders) {
    for (const storeName of distinctStoreNames(order)) storeNames.add(storeName)
  }
  const selected = [...storeNames]
    .filter((storeName) => !filterStoreName || storeName === filterStoreName)
    .sort((a, b) => a.localeCompare(b))

  return selected.map((storeName) => {
    let registeredOrderCount = 0
    let alipayPaidCents = 0
    let alipayRefundCents = 0
    let alipayNetCents = 0
    let registeredPurchaseCents = 0
    let registeredRefundCents = 0
    let registeredNetCents = 0
    let abnormalOrderCount = 0
    let multiStoreOrderCount = 0

    for (const order of scopedOrders) {
      const ownRows = order.registrationRows.filter((row) => row.storeName === storeName)
      if (ownRows.length === 0) continue
      registeredOrderCount += 1
      for (const row of ownRows) {
        registeredPurchaseCents += row.purchaseAmountCents
        registeredRefundCents += row.refundAmountCents
        registeredNetCents += row.purchaseAmountCents - row.refundAmountCents
      }
      if (distinctStoreNames(order).length === 1) {
        alipayPaidCents += order.alipayPaidCents
        alipayRefundCents += order.alipayRefundCents
        alipayNetCents += order.alipayNetCents
        if (order.issues.length > 0) abnormalOrderCount += 1
      } else {
        multiStoreOrderCount += 1
      }
    }

    return {
      storeName,
      registeredOrderCount,
      alipayPaidCents,
      alipayRefundCents,
      alipayNetCents,
      registeredPurchaseCents,
      registeredRefundCents,
      registeredNetCents,
      netDiffCents: registeredNetCents - alipayNetCents,
      abnormalOrderCount,
      multiStoreOrderCount,
    }
  })
}

export function buildProcurementView(
  result: ProcurementReconciliationResult,
  filter: ProcurementViewFilter,
): ProcurementViewResult {
  const accountId = filter.accountId
  const storeName = filter.storeName

  const scopedOrders = result.orders.filter((row) => {
    if (accountId && !row.paymentAccountIds.includes(accountId)) return false
    if (
      storeName &&
      !row.registrationRows.some((registration) => registration.storeName === storeName)
    ) {
      return false
    }
    return true
  })

  let unmatchedPayments: UnmatchedPaymentFlow[]
  let unmatchedIncomes: UnmatchedIncomeFlow[]
  let transfers: AlipayFlowRow[]
  if (storeName) {
    unmatchedPayments = []
    unmatchedIncomes = []
    transfers = []
  } else if (accountId) {
    unmatchedPayments = result.unmatchedPayments.filter(
      (row) => row.flow.accountId === accountId,
    )
    unmatchedIncomes = result.unmatchedIncomes.filter((row) => row.flow.accountId === accountId)
    transfers = result.transfers.filter((row) => row.accountId === accountId)
  } else {
    unmatchedPayments = result.unmatchedPayments
    unmatchedIncomes = result.unmatchedIncomes
    transfers = result.transfers
  }

  const pendingRegistrations = accountId
    ? []
    : storeName
      ? result.pendingRegistrations.filter((row) => row.storeName === storeName)
      : result.pendingRegistrations

  // Alipay bill totals for the selected scope.
  let alipayPaymentCount: number
  let alipayPaymentCents: number
  let alipayRefundCount: number
  let alipayRefundCents: number
  if (!accountId && !storeName) {
    alipayPaymentCount = result.summary.alipayPaymentCount
    alipayPaymentCents = result.summary.alipayPaymentCents
    alipayRefundCount = result.summary.alipayRefundCount
    alipayRefundCents = result.summary.alipayRefundCents
  } else if (accountId && !storeName) {
    const account = result.accounts.find((candidate) => candidate.accountId === accountId)
    alipayPaymentCount = account?.paymentCount ?? 0
    alipayPaymentCents = account?.paymentCents ?? 0
    alipayRefundCount = account?.refundCount ?? 0
    alipayRefundCents = account?.refundCents ?? 0
  } else {
    const paymentFlows = new Set<string>()
    const refundFlows = new Set<string>()
    alipayPaymentCount = 0
    alipayPaymentCents = 0
    alipayRefundCount = 0
    alipayRefundCents = 0
    for (const order of scopedOrders) {
      for (const transaction of order.transactions) {
        if (transaction.kind === 'refund') {
          refundFlows.add(transaction.flowKey)
          alipayRefundCents += transaction.amountCents
        } else {
          paymentFlows.add(transaction.flowKey)
          alipayPaymentCents += transaction.amountCents
        }
      }
    }
    alipayPaymentCount = paymentFlows.size
    alipayRefundCount = refundFlows.size
  }

  let allocatedPaymentCents: number
  let allocatedRefundCents: number
  if (accountId && !storeName) {
    allocatedPaymentCents = 0
    allocatedRefundCents = 0
    for (const order of scopedOrders) {
      for (const transaction of order.transactions) {
        if (transaction.accountId !== accountId) continue
        if (transaction.kind === 'refund') allocatedRefundCents += transaction.amountCents
        else allocatedPaymentCents += transaction.amountCents
      }
    }
  } else {
    allocatedPaymentCents = scopedOrders.reduce(
      (sum, order) => sum + order.alipayPaidCents,
      0,
    )
    allocatedRefundCents = scopedOrders.reduce(
      (sum, order) => sum + order.alipayRefundCents,
      0,
    )
  }

  let alibabaOrderCount = 0
  let alibabaPaidOrderCount = 0
  let alibabaPaidCents = 0
  for (const order of scopedOrders) {
    if (!order.inAlibaba) continue
    alibabaOrderCount += 1
    if (order.paidTime !== null && (order.alibabaAmountCents ?? 0) > 0) {
      alibabaPaidOrderCount += 1
      alibabaPaidCents += order.alibabaAmountCents ?? 0
    }
  }

  const registeredOrders = scopedOrders.filter((order) => order.registrationRowCount > 0)
  const abnormalOrders = scopedOrders.filter((order) => order.issues.length > 0)

  const summary: ProcurementReconciliationSummary = {
    alipayPaymentCount,
    alipayPaymentCents,
    alipayRefundCount,
    alipayRefundCents,
    alipayNetCents: alipayPaymentCents - alipayRefundCents,
    allocatedPaymentCents,
    unallocatedPaymentCents: alipayPaymentCents - allocatedPaymentCents,
    allocatedRefundCents,
    unallocatedRefundCents: alipayRefundCents - allocatedRefundCents,
    alibabaOrderCount,
    alibabaPaidOrderCount,
    alibabaPaidCents,
    alibabaDiffCents: allocatedPaymentCents - alibabaPaidCents,
    registeredNetCents: registeredOrders.reduce((sum, order) => sum + order.registeredNetCents, 0),
    registeredOrderCount: registeredOrders.length,
    registeredNetDiffCents: registeredOrders.reduce((sum, order) => sum + order.netDiffCents, 0),
    abnormalOrderCount: abnormalOrders.length,
    issueCounts: issueCountsFor(scopedOrders),
    pendingRegistrationCount: pendingRegistrations.length,
    pendingRegistrationPurchaseCents: sumPendingCents(pendingRegistrations, 'purchase'),
    pendingRegistrationRefundCents: sumPendingCents(pendingRegistrations, 'refund'),
  }

  const storeSummaries = buildStoreSummaries(scopedOrders, storeName)

  const unregisteredSummary: UnregisteredSummary = storeName
    ? { missingOrderCount: 0, alipayNetCents: 0 }
    : (() => {
        const missing = scopedOrders.filter((order) =>
          orderHasIssue(order, 'missing_registration'),
        )
        return {
          missingOrderCount: missing.length,
          alipayNetCents: missing.reduce((sum, order) => sum + order.alipayNetCents, 0),
        }
      })()

  const orders = scopedOrders.filter(
    (order) => matchesStatus(order, filter.status) && matchesKeyword(order, filter.keyword),
  )

  return {
    scopedOrderCount: scopedOrders.length,
    orders,
    summary,
    storeSummaries,
    unregisteredSummary,
    pendingRegistrations,
    unmatchedPayments,
    unmatchedIncomes,
    transfers,
  }
}
