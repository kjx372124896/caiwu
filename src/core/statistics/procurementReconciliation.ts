import { parseYuanToCents } from '../money'

export type ReconciliationRawRow = Record<string, string | null>

export interface ReconciliationSourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: ReconciliationRawRow[]
}

export interface ProcurementReconciliationInput {
  period: string
  procurementAlipay: ReconciliationSourceInput
  alibabaOrders: ReconciliationSourceInput
  purchaseRegistration: ReconciliationSourceInput
}

export interface ReconciliationSourceStatus {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
}

export type OrderIssueCode =
  | 'missing_registration'
  | 'purchase_diff'
  | 'refund_diff'
  | 'alibaba_missing'
  | 'alibaba_diff'
  | 'alipay_payment_unmatched'
  | 'registration_pending'
  | 'multi_account_payment'
  | 'multi_store_registration'

export type OrderStatus = 'consistent' | 'abnormal' | 'unpaid' | 'zero_paid'

export interface OrderIssue {
  code: OrderIssueCode
  message: string
  amountCents?: number
}

export interface AlipayAccountRef {
  accountId: string
  accountName: string
}

export interface OrderAlipayTransaction {
  flowKey: string
  accountId: string
  accountName: string
  flowNo: string | null
  occurredAt: string
  kind: 'payment' | 'refund' | 'batch_payment'
  amountCents: number
  wholeAmountCents: number
  productName: string | null
  remark: string | null
  businessType: string | null
  merchantOrderNo: string | null
}

export interface RegistrationDetailRow {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  purchaseAmountCents: number
  refundAmountCents: number
  assignment: 'direct' | 'multi_order_unique'
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
}

export interface PendingRegistrationRow {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
  reason: 'missing_order_no' | 'invalid_amount' | 'multi_order_unresolved'
  relatedOrderNos: string[]
}

export interface OrderReconciliationRow {
  orderNo: string
  title: string
  stores: string[]
  paidTime: string | null
  alibabaStatus: string | null
  inAlibaba: boolean
  alibabaAmountCents: number | null
  alipayPaidCents: number
  alipayRefundCents: number
  alipayNetCents: number
  registeredPurchaseCents: number
  registeredRefundCents: number
  registeredNetCents: number
  netDiffCents: number
  paymentAccountIds: string[]
  registrationRowCount: number
  status: OrderStatus
  issues: OrderIssue[]
  transactions: OrderAlipayTransaction[]
  registrationRows: RegistrationDetailRow[]
}

export interface AlipayFlowRow {
  flowKey: string
  accountId: string
  accountName: string
  flowNo: string | null
  businessNo: string | null
  merchantOrderNo: string | null
  occurredAt: string
  incomeCents: number
  expenseCents: number
  businessType: string | null
  productName: string | null
  remark: string | null
}

export type UnmatchedPaymentReason =
  | 'missing_alibaba_source'
  | 'no_candidates'
  | 'no_exact_subset'
  | 'ambiguous_subset'
  | 'conflict'
  | 'other_expense'

export interface UnmatchedPaymentFlow {
  flow: AlipayFlowRow
  reason: UnmatchedPaymentReason
  reasonText: string
  candidateOrders: Array<{ orderNo: string; amountCents: number; paidTime: string | null }>
  exactSubsetCount: number
}

export interface UnmatchedIncomeFlow {
  flow: AlipayFlowRow
  reasonText: string
}

export interface ReconciliationAccountSummary {
  accountId: string
  accountName: string
  paymentCount: number
  paymentCents: number
  refundCount: number
  refundCents: number
  netCents: number
}

export interface StoreReconciliationSummary {
  storeName: string
  registeredOrderCount: number
  alipayPaidCents: number
  alipayRefundCents: number
  alipayNetCents: number
  registeredPurchaseCents: number
  registeredRefundCents: number
  registeredNetCents: number
  netDiffCents: number
  abnormalOrderCount: number
  multiStoreOrderCount: number
}

export interface UnregisteredSummary {
  missingOrderCount: number
  alipayNetCents: number
}

export interface ProcurementReconciliationSummary {
  alipayPaymentCount: number
  alipayPaymentCents: number
  alipayRefundCount: number
  alipayRefundCents: number
  alipayNetCents: number
  allocatedPaymentCents: number
  unallocatedPaymentCents: number
  allocatedRefundCents: number
  unallocatedRefundCents: number
  alibabaOrderCount: number
  alibabaPaidOrderCount: number
  alibabaPaidCents: number
  alibabaDiffCents: number
  registeredNetCents: number
  registeredOrderCount: number
  registeredNetDiffCents: number
  abnormalOrderCount: number
  issueCounts: Record<OrderIssueCode, number>
  pendingRegistrationCount: number
  pendingRegistrationPurchaseCents: number
  pendingRegistrationRefundCents: number
}

export interface ProcurementReconciliationResult {
  period: string
  sources: {
    procurementAlipay: ReconciliationSourceStatus
    alibabaOrders: ReconciliationSourceStatus
    purchaseRegistration: ReconciliationSourceStatus
  }
  warnings: string[]
  accounts: ReconciliationAccountSummary[]
  summary: ProcurementReconciliationSummary
  orders: OrderReconciliationRow[]
  storeSummaries: StoreReconciliationSummary[]
  unregisteredSummary: UnregisteredSummary
  pendingRegistrations: PendingRegistrationRow[]
  unmatchedPayments: UnmatchedPaymentFlow[]
  unmatchedIncomes: UnmatchedIncomeFlow[]
  transfers: AlipayFlowRow[]
}

const BATCH_WINDOW_MS = 10_000
const ORDER_PREFIX_RE = /^T50060NP(\d+)$/
const SUBSET_NODE_LIMIT = 2_000_000

const ISSUE_ORDER: OrderIssueCode[] = [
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

interface LocalStamp {
  text: string
  ms: number
}

interface ParsedAlipayFlow {
  flow: AlipayFlowRow
  kind: 'order_payment' | 'order_refund' | 'online_payment' | 'transfer' | 'other_income' | 'other_expense'
  orderNo: string | null
  occurredMs: number | null
}

interface ParsedAlibabaOrder {
  orderNo: string
  titles: string[]
  amountCents: number
  paidTime: string | null
  paidTimeMs: number | null
  status: string | null
  conflict: boolean
}

interface ParsedRegistrationRow {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  purchaseAmountCents: number
  refundAmountCents: number
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
  invalidAmount: boolean
}

interface OnlinePaymentCandidate {
  parsed: ParsedAlipayFlow
  candidates: ParsedAlibabaOrder[]
  solutions: ParsedAlibabaOrder[][]
  aborted: boolean
}

interface MutableOrder {
  orderNo: string
  alibaba: ParsedAlibabaOrder | null
  transactions: OrderAlipayTransaction[]
  directPaidCents: number
  batchPaidCents: number
  refundCents: number
  paymentAccountIds: Set<string>
  registrationRows: RegistrationDetailRow[]
  pendingReferenced: boolean
}

function cell(value: string | null | undefined): string {
  return String(value ?? '').trim()
}

function parseMoneyCell(raw: string | null | undefined): number | null {
  const text = cell(raw)
  if (text === '') return null
  try {
    return parseYuanToCents(text)
  } catch {
    return null
  }
}

function pad2(value: number): string {
  return value < 10 ? '0' + value : String(value)
}

function parseLocalStamp(raw: string | null | undefined): LocalStamp | null {
  const text = cell(raw)
  if (!text) return null
  const match =
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = match[4] === undefined ? 0 : Number(match[4])
  const minute = match[5] === undefined ? 0 : Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  if (!Number.isFinite(ms)) return null
  return {
    text: `${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
    ms,
  }
}

function issueMessage(code: OrderIssueCode, amountCents?: number): string {
  switch (code) {
    case 'missing_registration':
      return '支付宝已确认付款，但采购登记中没有该订单'
    case 'purchase_diff':
      return `登记采购金额与支付宝实付不一致${amountCents === undefined ? '' : `（差额 ¥${formatCompact(amountCents)}）`}`
    case 'refund_diff':
      return `登记退款金额与支付宝退款不一致${amountCents === undefined ? '' : `（差额 ¥${formatCompact(amountCents)}）`}`
    case 'alibaba_missing':
      return '阿里巴巴订单明细中没有该订单（1688 漏单）'
    case 'alibaba_diff':
      return '阿里巴巴订单金额或付款信息与支付宝不一致'
    case 'alipay_payment_unmatched':
      return '阿里巴巴显示已付款，但没有唯一匹配到支付宝流水'
    case 'registration_pending':
      return '采购登记多单号无法唯一归属，待人工确认'
    case 'multi_account_payment':
      return '该订单的付款流水来自多个采购支付宝账号'
    case 'multi_store_registration':
      return '该订单被多个店铺重复登记'
  }
}

function formatCompact(cents: number): string {
  const negative = cents < 0
  const abs = Math.abs(cents)
  return `${negative ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

function sourceUsable(source: ReconciliationSourceInput): boolean {
  return source.tableFound && source.missingColumns.length === 0
}

function sourceStatusAndWarnings(
  source: ReconciliationSourceInput,
  label: string,
): { status: ReconciliationSourceStatus; warnings: string[] } {
  const warnings: string[] = []
  if (!source.tableFound) {
    warnings.push(`缺少数据表：${label}`)
  } else if (source.missingColumns.length > 0) {
    warnings.push(`${label} 缺少必需列：${source.missingColumns.join('、')}`)
  } else if (source.rows.length === 0) {
    warnings.push(`${label} 当期没有数据`)
  }
  return {
    status: {
      tableFound: source.tableFound,
      rowCount: source.rows.length,
      missingColumns: [...source.missingColumns],
    },
    warnings,
  }
}

function emptyIssueCounts(): Record<OrderIssueCode, number> {
  return {
    missing_registration: 0,
    purchase_diff: 0,
    refund_diff: 0,
    alibaba_missing: 0,
    alibaba_diff: 0,
    alipay_payment_unmatched: 0,
    registration_pending: 0,
    multi_account_payment: 0,
    multi_store_registration: 0,
  }
}

function parseRegistrationAmount(raw: string | null | undefined): {
  cents: number
  invalid: boolean
} {
  const text = cell(raw)
  if (text === '') return { cents: 0, invalid: false }
  const parsed = parseMoneyCell(text)
  if (parsed === null) return { cents: 0, invalid: true }
  return { cents: parsed, invalid: false }
}

function parseRegistrationOrderNos(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of raw.split(/[^\d]+/)) {
    if (token.length < 6) continue
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

function subsetSolutionsForTarget(
  items: Array<{ item: ParsedAlibabaOrder; amount: number }>,
  target: number,
): { solutions: ParsedAlibabaOrder[][]; aborted: boolean } {
  const sorted = [...items].sort((a, b) => b.amount - a.amount)
  const suffix = new Array<number>(sorted.length + 1).fill(0)
  for (let i = sorted.length - 1; i >= 0; i--) {
    suffix[i] = suffix[i + 1] + sorted[i].amount
  }
  const solutions: ParsedAlibabaOrder[][] = []
  const picked: ParsedAlibabaOrder[] = []
  let nodes = 0
  let aborted = false

  function dfs(index: number, remaining: number): void {
    if (solutions.length >= 2 || aborted) return
    if (remaining === 0) {
      solutions.push([...picked])
      return
    }
    if (index >= sorted.length) return
    if (remaining < 0 || suffix[index] < remaining) return
    nodes += 1
    if (nodes > SUBSET_NODE_LIMIT) {
      aborted = true
      return
    }
    const entry = sorted[index]
    if (entry.amount <= remaining) {
      picked.push(entry.item)
      dfs(index + 1, remaining - entry.amount)
      picked.pop()
    }
    dfs(index + 1, remaining)
  }

  if (target > 0) dfs(0, target)
  return { solutions, aborted }
}

function hasSolutionContaining(
  candidates: ParsedAlibabaOrder[],
  target: number,
  orderNo: string,
): boolean {
  const targetOrder = candidates.find((order) => order.orderNo === orderNo)
  if (!targetOrder || targetOrder.amountCents > target) return false
  const remaining = target - targetOrder.amountCents
  if (remaining === 0) return true
  const subset = candidates.filter((order) => order.orderNo !== orderNo && order.amountCents > 0)
  const without = subsetSolutionsForTarget(
    subset.map((item) => ({ item, amount: item.amountCents })),
    remaining,
  )
  return without.solutions.length > 0
}

export function reconcileProcurement(
  input: ProcurementReconciliationInput,
): ProcurementReconciliationResult {
  const alipayStatus = sourceStatusAndWarnings(input.procurementAlipay, '采购支付宝账单')
  const alibabaStatus = sourceStatusAndWarnings(input.alibabaOrders, '阿里巴巴订单明细')
  const wpsStatus = sourceStatusAndWarnings(input.purchaseRegistration, '采购登记明细')
  const warnings = [
    ...alipayStatus.warnings,
    ...alibabaStatus.warnings,
    ...wpsStatus.warnings,
  ]

  const alipayUsable = sourceUsable(input.procurementAlipay)
  const alibabaUsable = sourceUsable(input.alibabaOrders)
  const wpsUsable = sourceUsable(input.purchaseRegistration)

  // ---------- Parse Alipay ----------
  const accountMap = new Map<string, ReconciliationAccountSummary>()
  const flows: ParsedAlipayFlow[] = []
  const transfers: AlipayFlowRow[] = []
  const otherIncomes: AlipayFlowRow[] = []
  const otherExpenses: AlipayFlowRow[] = []
  const directPaymentsByOrder = new Map<string, ParsedAlipayFlow[]>()
  const directRefundsByOrder = new Map<string, ParsedAlipayFlow[]>()
  const onlinePayments: ParsedAlipayFlow[] = []
  let alipayPaymentCount = 0
  let alipayPaymentCents = 0
  let alipayRefundCount = 0
  let alipayRefundCents = 0

  if (alipayUsable) {
    input.procurementAlipay.rows.forEach((row, rowIndex) => {
      const accountId = cell(row['账号编号']) || '未知账号'
      const accountName = cell(row['账号名称']) || `账号 ${accountId}`
      const flowNo = cell(row['账务流水号']) || null
      const occurredRaw = cell(row['发生时间'])
      const stamp = parseLocalStamp(occurredRaw)
      if (occurredRaw && !stamp) {
        warnings.push(
          `采购支付宝账单 流水 ${flowNo ?? `第 ${rowIndex + 1} 行`} 发生时间无法解析：${occurredRaw}`,
        )
      }
      const rawIncome = cell(row['收入金额（+元）'])
      const rawExpense = cell(row['支出金额（-元）'])
      const incomeParsed = rawIncome === '' ? 0 : parseMoneyCell(rawIncome)
      const expenseParsed = rawExpense === '' ? 0 : parseMoneyCell(rawExpense)
      const incomeInvalid = rawIncome !== '' && incomeParsed === null
      const expenseInvalid = rawExpense !== '' && expenseParsed === null
      if (incomeInvalid || expenseInvalid) {
        const invalidParts: string[] = []
        if (expenseInvalid) invalidParts.push(`支出金额（-元）=${rawExpense}`)
        if (incomeInvalid) invalidParts.push(`收入金额（+元）=${rawIncome}`)
        warnings.push(
          `采购支付宝账单 流水 ${flowNo ?? `第 ${rowIndex + 1} 行`} 金额无法解析：${invalidParts.join('；')}`,
        )
        return
      }
      const incomeCents = Math.abs(incomeParsed ?? 0)
      const expenseCents = Math.abs(expenseParsed ?? 0)
      const businessType = cell(row['业务类型']) || null
      const merchantOrderNo = cell(row['商户订单号']) || null
      const productName = cell(row['商品名称']) || null
      const remark = cell(row['备注']) || null
      if (incomeCents === 0 && expenseCents === 0) return

      const flow: AlipayFlowRow = {
        flowKey: `${accountId}:${flowNo ?? `row-${rowIndex}`}`,
        accountId,
        accountName,
        flowNo,
        businessNo: cell(row['业务流水号']) || null,
        merchantOrderNo,
        occurredAt: stamp ? stamp.text : occurredRaw,
        incomeCents,
        expenseCents,
        businessType,
        productName,
        remark,
      }

      let kind: ParsedAlipayFlow['kind']
      let orderNo: string | null = null
      const orderMatch = merchantOrderNo ? ORDER_PREFIX_RE.exec(merchantOrderNo) : null
      if (orderMatch) {
        orderNo = orderMatch[1]
        kind = expenseCents > 0 ? 'order_payment' : 'order_refund'
      } else if (businessType === '在线支付' && expenseCents > 0 && !merchantOrderNo) {
        kind = 'online_payment'
      } else if (
        (remark !== null && remark.includes('转账')) ||
        (businessType === '其它' && !merchantOrderNo && !productName && !remark)
      ) {
        kind = 'transfer'
      } else if (incomeCents > 0) {
        kind = 'other_income'
      } else {
        kind = 'other_expense'
      }

      const parsed: ParsedAlipayFlow = { flow, kind, orderNo, occurredMs: stamp ? stamp.ms : null }
      flows.push(parsed)

      if (kind === 'transfer') {
        transfers.push(flow)
        return
      }

      let account = accountMap.get(accountId)
      if (!account) {
        account = {
          accountId,
          accountName,
          paymentCount: 0,
          paymentCents: 0,
          refundCount: 0,
          refundCents: 0,
          netCents: 0,
        }
        accountMap.set(accountId, account)
      }

      if (expenseCents > 0) {
        alipayPaymentCount += 1
        alipayPaymentCents += expenseCents
        account.paymentCount += 1
        account.paymentCents += expenseCents
      }
      if (incomeCents > 0) {
        alipayRefundCount += 1
        alipayRefundCents += incomeCents
        account.refundCount += 1
        account.refundCents += incomeCents
      }

      if (kind === 'order_payment' && orderNo) {
        const list = directPaymentsByOrder.get(orderNo) ?? []
        list.push(parsed)
        directPaymentsByOrder.set(orderNo, list)
      } else if (kind === 'order_refund' && orderNo) {
        const list = directRefundsByOrder.get(orderNo) ?? []
        list.push(parsed)
        directRefundsByOrder.set(orderNo, list)
      } else if (kind === 'online_payment') {
        onlinePayments.push(parsed)
      } else if (kind === 'other_income') {
        otherIncomes.push(flow)
      } else if (kind === 'other_expense') {
        otherExpenses.push(flow)
      }
    })
  }
  for (const account of accountMap.values()) {
    account.netCents = account.paymentCents - account.refundCents
  }

  // ---------- Parse Alibaba ----------
  const alibabaOrders = new Map<string, ParsedAlibabaOrder>()
  if (alibabaUsable) {
    for (const row of input.alibabaOrders.rows) {
      const orderNo = cell(row['订单编号'])
      if (!orderNo) continue
      const rawAmountText = cell(row['实付款(元)'])
      const amountParsed = parseMoneyCell(rawAmountText)
      const amountInvalid = rawAmountText !== '' && amountParsed === null
      if (amountInvalid) {
        warnings.push(
          `阿里巴巴订单明细 订单 ${orderNo} 实付款(元) 无法解析：${rawAmountText}`,
        )
      }
      const amountCents = amountParsed === null ? 0 : amountParsed
      const paidStamp = parseLocalStamp(row['订单付款时间'])
      const paidRaw = cell(row['订单付款时间'])
      const status = cell(row['订单状态']) || null
      const title = cell(row['货品标题'])
      const existing = alibabaOrders.get(orderNo)
      if (!existing) {
        alibabaOrders.set(orderNo, {
          orderNo,
          titles: title ? [title] : [],
          amountCents,
          paidTime: paidStamp ? paidStamp.text : paidRaw || null,
          paidTimeMs: paidStamp ? paidStamp.ms : null,
          status,
          conflict: amountInvalid,
        })
      } else {
        if (title && !existing.titles.includes(title)) existing.titles.push(title)
        if (
          existing.amountCents !== amountCents ||
          existing.paidTime !== (paidStamp ? paidStamp.text : paidRaw || null) ||
          existing.status !== status
        ) {
          existing.conflict = true
        }
      }
    }
  }

  // ---------- Parse WPS registration ----------
  const pendingRegistrations: PendingRegistrationRow[] = []
  let pendingPurchaseCents = 0
  let pendingRefundCents = 0
  const directRegistrations = new Map<string, RegistrationDetailRow[]>()
  const multiGroups = new Map<
    string,
    { orderNos: string[]; rows: ParsedRegistrationRow[] }
  >()

  if (wpsUsable) {
    for (const row of input.purchaseRegistration.rows) {
      const rawPurchaseNo = cell(row['采购单号'])
      const purchaseOrderNos = parseRegistrationOrderNos(rawPurchaseNo)
      const rawPurchaseAmount = cell(row['登记采购金额']) || null
      const rawRefundAmount = cell(row['登记退款金额']) || null
      const purchase = parseRegistrationAmount(rawPurchaseAmount)
      const refund = parseRegistrationAmount(rawRefundAmount)
      const parsedRow: ParsedRegistrationRow = {
        storeName: cell(row['店铺']),
        date: cell(row['日期']),
        subOrderNo: cell(row['子订单编号']),
        rawPurchaseNo,
        purchaseOrderNos,
        purchaseAmountCents: purchase.cents,
        refundAmountCents: refund.cents,
        rawPurchaseAmount,
        rawRefundAmount,
        invalidAmount: purchase.invalid || refund.invalid,
      }

      if (purchaseOrderNos.length === 0) {
        pendingRegistrations.push({
          storeName: parsedRow.storeName,
          date: parsedRow.date,
          subOrderNo: parsedRow.subOrderNo,
          rawPurchaseNo,
          purchaseOrderNos,
          rawPurchaseAmount,
          rawRefundAmount,
          reason: 'missing_order_no',
          relatedOrderNos: [],
        })
        pendingPurchaseCents += purchase.cents
        pendingRefundCents += refund.cents
        continue
      }
      if (parsedRow.invalidAmount) {
        pendingRegistrations.push({
          storeName: parsedRow.storeName,
          date: parsedRow.date,
          subOrderNo: parsedRow.subOrderNo,
          rawPurchaseNo,
          purchaseOrderNos,
          rawPurchaseAmount,
          rawRefundAmount,
          reason: 'invalid_amount',
          relatedOrderNos: purchaseOrderNos,
        })
        pendingPurchaseCents += purchase.cents
        pendingRefundCents += refund.cents
        continue
      }
      if (purchaseOrderNos.length === 1) {
        const orderNo = purchaseOrderNos[0]
        const detail: RegistrationDetailRow = {
          storeName: parsedRow.storeName,
          date: parsedRow.date,
          subOrderNo: parsedRow.subOrderNo,
          rawPurchaseNo,
          purchaseOrderNos,
          purchaseAmountCents: parsedRow.purchaseAmountCents,
          refundAmountCents: parsedRow.refundAmountCents,
          assignment: 'direct',
          rawPurchaseAmount,
          rawRefundAmount,
        }
        const list = directRegistrations.get(orderNo) ?? []
        list.push(detail)
        directRegistrations.set(orderNo, list)
        continue
      }
      const sortedKey = [...purchaseOrderNos].sort().join('|')
      const group = multiGroups.get(sortedKey)
      if (group) {
        group.rows.push(parsedRow)
      } else {
        multiGroups.set(sortedKey, {
          orderNos: [...purchaseOrderNos].sort(),
          rows: [parsedRow],
        })
      }
    }
  }

  // ---------- Batch matching ----------
  const batchAllocations = new Map<string, { accountId: string; transaction: OrderAlipayTransaction }[]>()
  const unmatchedPayments: UnmatchedPaymentFlow[] = []
  const alipayOrderCandidates = [...alibabaOrders.values()].filter(
    (order) =>
      order.paidTimeMs !== null &&
      order.amountCents > 0 &&
      !directPaymentsByOrder.has(order.orderNo),
  )

  const batchCandidates: OnlinePaymentCandidate[] = onlinePayments.map((parsed) => {
    if (!alibabaUsable) {
      return { parsed, candidates: [], solutions: [], aborted: false }
    }
    if (parsed.occurredMs === null) {
      return { parsed, candidates: [], solutions: [], aborted: false }
    }
    const candidates = alipayOrderCandidates.filter(
      (order) =>
        order.paidTimeMs !== null &&
        Math.abs(order.paidTimeMs - (parsed.occurredMs as number)) <= BATCH_WINDOW_MS,
    )
    const result = subsetSolutionsForTarget(
      candidates.map((item) => ({ item, amount: item.amountCents })),
      parsed.flow.expenseCents,
    )
    return { parsed, candidates, solutions: result.solutions, aborted: result.aborted }
  })

  const acceptedBatch = new Set<number>()
  for (let i = 0; i < batchCandidates.length; i++) {
    const current = batchCandidates[i]
    if (!alibabaUsable) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'missing_alibaba_source',
        reasonText: '缺少阿里巴巴订单明细，无法匹配批量付款',
        candidateOrders: [],
        exactSubsetCount: 0,
      })
      continue
    }
    if (current.parsed.occurredMs === null) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'no_candidates',
        reasonText: '发生时间无法解析，无法匹配批量付款',
        candidateOrders: [],
        exactSubsetCount: 0,
      })
      continue
    }
    if (current.candidates.length === 0) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'no_candidates',
        reasonText: '时间窗口内没有候选 1688 订单',
        candidateOrders: [],
        exactSubsetCount: 0,
      })
      continue
    }
    const publicCandidates = current.candidates
      .map((order) => ({
        orderNo: order.orderNo,
        amountCents: order.amountCents,
        paidTime: order.paidTime,
      }))
      .sort((a, b) => (a.paidTime ?? '').localeCompare(b.paidTime ?? '') || a.orderNo.localeCompare(b.orderNo))
    if (current.aborted || current.solutions.length > 1) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'ambiguous_subset',
        reasonText: '时间窗口内存在多个金额相等的订单组合，无法唯一确定',
        candidateOrders: publicCandidates,
        exactSubsetCount: Math.max(2, current.solutions.length),
      })
      continue
    }
    if (current.solutions.length === 0) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'no_exact_subset',
        reasonText: '附近订单金额无法整单精确求和到本笔付款金额',
        candidateOrders: publicCandidates,
        exactSubsetCount: 0,
      })
      continue
    }

    const onlySolution = current.solutions[0]
    let conflict = false
    for (let j = 0; j < batchCandidates.length && !conflict; j++) {
      if (i === j) continue
      const other = batchCandidates[j]
      for (const order of onlySolution) {
        if (
          other.solutions.some((solution) =>
            solution.some((otherOrder) => otherOrder.orderNo === order.orderNo),
          ) ||
          (other.aborted &&
            other.candidates.some((candidate) => candidate.orderNo === order.orderNo)) ||
          hasSolutionContaining(
            other.candidates,
            other.parsed.flow.expenseCents,
            order.orderNo,
          )
        ) {
          conflict = true
          break
        }
      }
    }
    if (conflict) {
      unmatchedPayments.push({
        flow: current.parsed.flow,
        reason: 'conflict',
        reasonText: '与其他采购支付宝付款的候选订单冲突，未自动匹配',
        candidateOrders: publicCandidates,
        exactSubsetCount: 1,
      })
      continue
    }
    acceptedBatch.add(i)
  }

  for (const index of acceptedBatch) {
    const current = batchCandidates[index]
    const solution = current.solutions[0]
    for (const order of solution) {
      const transaction: OrderAlipayTransaction = {
        flowKey: current.parsed.flow.flowKey,
        accountId: current.parsed.flow.accountId,
        accountName: current.parsed.flow.accountName,
        flowNo: current.parsed.flow.flowNo,
        occurredAt: current.parsed.flow.occurredAt,
        kind: 'batch_payment',
        amountCents: order.amountCents,
        wholeAmountCents: current.parsed.flow.expenseCents,
        productName: current.parsed.flow.productName,
        remark: current.parsed.flow.remark,
        businessType: current.parsed.flow.businessType,
        merchantOrderNo: current.parsed.flow.merchantOrderNo,
      }
      const list = batchAllocations.get(order.orderNo) ?? []
      list.push({ accountId: current.parsed.flow.accountId, transaction })
      batchAllocations.set(order.orderNo, list)
    }
  }

  for (const flow of otherExpenses) {
    unmatchedPayments.push({
      flow,
      reason: 'other_expense',
      reasonText: '未关联到 1688 订单的支出流水',
      candidateOrders: [],
      exactSubsetCount: 0,
    })
  }

  // ---------- Build mutable orders ----------
  const orderKeys = new Set<string>()
  for (const key of alibabaOrders.keys()) orderKeys.add(key)
  for (const key of directPaymentsByOrder.keys()) orderKeys.add(key)
  for (const key of batchAllocations.keys()) orderKeys.add(key)
  for (const key of directRegistrations.keys()) orderKeys.add(key)
  // Multi-order groups with valid amounts reference possible orders.
  for (const group of multiGroups.values()) {
    for (const orderNo of group.orderNos) orderKeys.add(orderNo)
  }

  const mutableOrders = new Map<string, MutableOrder>()

  const createOrder = (orderNo: string): MutableOrder => {
    let order = mutableOrders.get(orderNo)
    if (!order) {
      order = {
        orderNo,
        alibaba: alibabaOrders.get(orderNo) ?? null,
        transactions: [],
        directPaidCents: 0,
        batchPaidCents: 0,
        refundCents: 0,
        paymentAccountIds: new Set<string>(),
        registrationRows: [],
        pendingReferenced: false,
      }
      mutableOrders.set(orderNo, order)
    }
    return order
  }

  for (const orderNo of orderKeys) createOrder(orderNo)

  // Direct payments
  for (const [orderNo, list] of directPaymentsByOrder) {
    const order = createOrder(orderNo)
    for (const parsed of list) {
      const amount = parsed.flow.expenseCents
      order.directPaidCents += amount
      order.paymentAccountIds.add(parsed.flow.accountId)
      order.transactions.push({
        flowKey: parsed.flow.flowKey,
        accountId: parsed.flow.accountId,
        accountName: parsed.flow.accountName,
        flowNo: parsed.flow.flowNo,
        occurredAt: parsed.flow.occurredAt,
        kind: 'payment',
        amountCents: amount,
        wholeAmountCents: amount,
        productName: parsed.flow.productName,
        remark: parsed.flow.remark,
        businessType: parsed.flow.businessType,
        merchantOrderNo: parsed.flow.merchantOrderNo,
      })
    }
  }

  // Batch payments
  for (const [orderNo, list] of batchAllocations) {
    const order = createOrder(orderNo)
    for (const entry of list) {
      order.batchPaidCents += entry.transaction.amountCents
      order.paymentAccountIds.add(entry.accountId)
      order.transactions.push(entry.transaction)
    }
  }

  // Direct order refunds
  const unmatchedIncomes: UnmatchedIncomeFlow[] = []
  for (const [orderNo, list] of directRefundsByOrder) {
    const order = mutableOrders.get(orderNo)
    for (const parsed of list) {
      const amount = parsed.flow.incomeCents
      const transaction: OrderAlipayTransaction = {
        flowKey: parsed.flow.flowKey,
        accountId: parsed.flow.accountId,
        accountName: parsed.flow.accountName,
        flowNo: parsed.flow.flowNo,
        occurredAt: parsed.flow.occurredAt,
        kind: 'refund',
        amountCents: amount,
        wholeAmountCents: amount,
        productName: parsed.flow.productName,
        remark: parsed.flow.remark,
        businessType: parsed.flow.businessType,
        merchantOrderNo: parsed.flow.merchantOrderNo,
      }
      if (order) {
        order.refundCents += amount
        order.transactions.push(transaction)
      } else {
        unmatchedIncomes.push({
          flow: parsed.flow,
          reasonText: '订单不在本期订单范围（可能为跨月订单退款）',
        })
      }
    }
  }
  for (const flow of otherIncomes) {
    unmatchedIncomes.push({
      flow,
      reasonText: '未关联到 1688 订单的收入流水',
    })
  }

  // Direct registrations
  for (const [orderNo, rows] of directRegistrations) {
    const order = createOrder(orderNo)
    order.registrationRows.push(...rows)
  }

  // Multi-order WPS groups
  for (const group of multiGroups.values()) {
    let resolved = false
    const allReferencedPaid = group.orderNos.every((orderNo) => {
      const order = mutableOrders.get(orderNo)
      return order !== undefined && order.directPaidCents + order.batchPaidCents > 0
    })
    if (group.rows.length === group.orderNos.length && allReferencedPaid) {
      const orderNetByNo = new Map<string, number>()
      for (const orderNo of group.orderNos) {
        const order = mutableOrders.get(orderNo)
        const paid = order ? order.directPaidCents + order.batchPaidCents : 0
        const refund = order ? order.refundCents : 0
        orderNetByNo.set(orderNo, paid - refund)
      }
      const candidatesByRow = group.rows.map((row) => {
        const net = row.purchaseAmountCents - row.refundAmountCents
        return group.orderNos.filter((orderNo) => orderNetByNo.get(orderNo) === net)
      })
      const assignments: Array<string | null> = new Array(group.rows.length).fill(null)
      const used = new Set<string>()
      const found: Array<Array<string | null>> = []
      const walk = (index: number): void => {
        if (found.length >= 2) return
        if (index >= group.rows.length) {
          found.push([...assignments])
          return
        }
        for (const orderNo of candidatesByRow[index]) {
          if (used.has(orderNo)) continue
          used.add(orderNo)
          assignments[index] = orderNo
          walk(index + 1)
          assignments[index] = null
          used.delete(orderNo)
        }
      }
      walk(0)
      if (found.length === 1) {
        resolved = true
        group.rows.forEach((row, index) => {
          const orderNo = found[0][index]
          if (!orderNo) return
          const order = createOrder(orderNo)
          order.registrationRows.push({
            storeName: row.storeName,
            date: row.date,
            subOrderNo: row.subOrderNo,
            rawPurchaseNo: row.rawPurchaseNo,
            purchaseOrderNos: row.purchaseOrderNos,
            purchaseAmountCents: row.purchaseAmountCents,
            refundAmountCents: row.refundAmountCents,
            assignment: 'multi_order_unique',
            rawPurchaseAmount: row.rawPurchaseAmount,
            rawRefundAmount: row.rawRefundAmount,
          })
        })
      }
    }

    if (!resolved) {
      for (const row of group.rows) {
        pendingRegistrations.push({
          storeName: row.storeName,
          date: row.date,
          subOrderNo: row.subOrderNo,
          rawPurchaseNo: row.rawPurchaseNo,
          purchaseOrderNos: row.purchaseOrderNos,
          rawPurchaseAmount: row.rawPurchaseAmount,
          rawRefundAmount: row.rawRefundAmount,
          reason: 'multi_order_unresolved',
          relatedOrderNos: group.orderNos,
        })
        pendingPurchaseCents += row.purchaseAmountCents
        pendingRefundCents += row.refundAmountCents
      }
      for (const orderNo of group.orderNos) {
        const order = mutableOrders.get(orderNo)
        if (order) order.pendingReferenced = true
      }
    }
  }

  // ---------- Finalize orders ----------
  const finalOrders: OrderReconciliationRow[] = []
  const issueCounts = emptyIssueCounts()

  for (const order of mutableOrders.values()) {
    const alipayPaidCents = order.directPaidCents + order.batchPaidCents
    const alipayRefundCents = order.refundCents
    const alipayNetCents = alipayPaidCents - alipayRefundCents
    const registeredPurchaseCents = order.registrationRows.reduce(
      (sum, row) => sum + row.purchaseAmountCents,
      0,
    )
    const registeredRefundCents = order.registrationRows.reduce(
      (sum, row) => sum + row.refundAmountCents,
      0,
    )
    const registeredNetCents = registeredPurchaseCents - registeredRefundCents
    const netDiffCents = registeredNetCents - alipayNetCents
    const stores = [
      ...new Set(
        order.registrationRows.map((row) => row.storeName).filter((store) => store !== ''),
      ),
    ].sort()
    const paymentAccountIds = [...order.paymentAccountIds].sort()
    const issues: OrderIssue[] = []

    if (
      alipayPaidCents > 0 &&
      order.registrationRows.length === 0 &&
      !order.pendingReferenced
    ) {
      issues.push({ code: 'missing_registration', message: issueMessage('missing_registration') })
    }
    if (
      alipayPaidCents > 0 &&
      order.registrationRows.length > 0 &&
      registeredPurchaseCents !== alipayPaidCents
    ) {
      const diff = registeredPurchaseCents - alipayPaidCents
      issues.push({
        code: 'purchase_diff',
        message: issueMessage('purchase_diff', diff),
        amountCents: diff,
      })
    }
    if (
      alipayPaidCents > 0 &&
      order.registrationRows.length > 0 &&
      registeredRefundCents !== alipayRefundCents
    ) {
      const diff = registeredRefundCents - alipayRefundCents
      issues.push({
        code: 'refund_diff',
        message: issueMessage('refund_diff', diff),
        amountCents: diff,
      })
    }
    const inAlibaba = order.alibaba !== null
    if (!inAlibaba && (alipayPaidCents > 0 || order.registrationRows.length > 0)) {
      issues.push({ code: 'alibaba_missing', message: issueMessage('alibaba_missing') })
    }
    if (inAlibaba) {
      const alibaba = order.alibaba as ParsedAlibabaOrder
      const paidMismatch =
        alipayPaidCents > 0 &&
        (alibaba.amountCents !== alipayPaidCents || alibaba.paidTime === null)
      if (alibaba.conflict || paidMismatch) {
        const diff = alipayPaidCents > 0 ? alibaba.amountCents - alipayPaidCents : undefined
        issues.push({
          code: 'alibaba_diff',
          message: issueMessage('alibaba_diff', diff),
          ...(diff === undefined ? {} : { amountCents: diff }),
        })
      }
    }
    if (
      inAlibaba &&
      order.alibaba?.paidTime !== null &&
      (order.alibaba?.amountCents ?? 0) > 0 &&
      alipayPaidCents === 0
    ) {
      issues.push({
        code: 'alipay_payment_unmatched',
        message: issueMessage('alipay_payment_unmatched'),
      })
    }
    if (order.pendingReferenced) {
      issues.push({ code: 'registration_pending', message: issueMessage('registration_pending') })
    }
    if (paymentAccountIds.length > 1) {
      const diff = undefined
      issues.push({
        code: 'multi_account_payment',
        message: issueMessage('multi_account_payment', diff),
      })
    }
    if (stores.length > 1) {
      issues.push({
        code: 'multi_store_registration',
        message: issueMessage('multi_store_registration'),
      })
    }

    issues.sort((a, b) => ISSUE_ORDER.indexOf(a.code) - ISSUE_ORDER.indexOf(b.code))
    for (const issue of issues) issueCounts[issue.code] += 1

    let status: OrderStatus
    if (issues.length > 0) status = 'abnormal'
    else if (inAlibaba && alipayPaidCents === 0 && order.alibaba?.paidTime !== null && order.alibaba?.amountCents === 0) {
      status = 'zero_paid'
    } else if (inAlibaba && (order.alibaba?.paidTime === null || order.alibaba === null)) {
      status = 'unpaid'
    } else if (alipayPaidCents > 0) {
      status = 'consistent'
    } else {
      status = 'unpaid'
    }

    finalOrders.push({
      orderNo: order.orderNo,
      title: order.alibaba ? order.alibaba.titles.join(' / ') : '',
      stores,
      paidTime: order.alibaba ? order.alibaba.paidTime : null,
      alibabaStatus: order.alibaba ? order.alibaba.status : null,
      inAlibaba,
      alibabaAmountCents: order.alibaba ? order.alibaba.amountCents : null,
      alipayPaidCents,
      alipayRefundCents,
      alipayNetCents,
      registeredPurchaseCents,
      registeredRefundCents,
      registeredNetCents,
      netDiffCents,
      paymentAccountIds,
      registrationRowCount: order.registrationRows.length,
      status,
      issues,
      transactions: [...order.transactions].sort(
        (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.flowKey.localeCompare(b.flowKey),
      ),
      registrationRows: [...order.registrationRows],
    })
  }

  finalOrders.sort((a, b) => {
    if (a.paidTime === null && b.paidTime === null) return a.orderNo.localeCompare(b.orderNo)
    if (a.paidTime === null) return 1
    if (b.paidTime === null) return -1
    return b.paidTime.localeCompare(a.paidTime) || a.orderNo.localeCompare(b.orderNo)
  })

  // ---------- Summaries ----------
  const allocatedPaymentCents = finalOrders.reduce((sum, row) => sum + row.alipayPaidCents, 0)
  const allocatedRefundCents = finalOrders.reduce((sum, row) => sum + row.alipayRefundCents, 0)

  let alibabaPaidOrderCount = 0
  let alibabaPaidCents = 0
  for (const order of alibabaOrders.values()) {
    if (order.paidTime !== null && order.amountCents > 0) {
      alibabaPaidOrderCount += 1
      alibabaPaidCents += order.amountCents
    }
  }

  const registeredOrders = finalOrders.filter((row) => row.registrationRowCount > 0)
  const abnormalOrders = finalOrders.filter((row) => row.issues.length > 0)
  const missingOrders = finalOrders.filter((row) =>
    row.issues.some((issue) => issue.code === 'missing_registration'),
  )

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
    alibabaOrderCount: alibabaOrders.size,
    alibabaPaidOrderCount,
    alibabaPaidCents,
    alibabaDiffCents: allocatedPaymentCents - alibabaPaidCents,
    registeredNetCents: registeredOrders.reduce((sum, row) => sum + row.registeredNetCents, 0),
    registeredOrderCount: registeredOrders.length,
    registeredNetDiffCents: registeredOrders.reduce((sum, row) => sum + row.netDiffCents, 0),
    abnormalOrderCount: abnormalOrders.length,
    issueCounts,
    pendingRegistrationCount: pendingRegistrations.length,
    pendingRegistrationPurchaseCents: pendingPurchaseCents,
    pendingRegistrationRefundCents: pendingRefundCents,
  }

  // Store summaries
  const storeNames = new Set<string>()
  for (const order of finalOrders) {
    for (const row of order.registrationRows) {
      if (row.storeName) storeNames.add(row.storeName)
    }
  }
  const storeSummaries: StoreReconciliationSummary[] = [...storeNames]
    .sort((a, b) => a.localeCompare(b))
    .map((storeName) => {
      let registeredOrderCount = 0
      let alipayPaidCents = 0
      let alipayRefundCents = 0
      let alipayNetCents = 0
      let registeredPurchaseCents = 0
      let registeredRefundCents = 0
      let registeredNetCents = 0
      let abnormalOrderCount = 0
      let multiStoreOrderCount = 0
      for (const order of finalOrders) {
        const ownRows = order.registrationRows.filter((row) => row.storeName === storeName)
        if (ownRows.length === 0) continue
        registeredOrderCount += 1
        for (const row of ownRows) {
          registeredPurchaseCents += row.purchaseAmountCents
          registeredRefundCents += row.refundAmountCents
          registeredNetCents += row.purchaseAmountCents - row.refundAmountCents
        }
        if (order.stores.length === 1) {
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

  const unregisteredSummary: UnregisteredSummary = {
    missingOrderCount: missingOrders.length,
    alipayNetCents: missingOrders.reduce((sum, row) => sum + row.alipayNetCents, 0),
  }

  unmatchedPayments.sort(
    (a, b) =>
      b.flow.occurredAt.localeCompare(a.flow.occurredAt) ||
      a.flow.flowKey.localeCompare(b.flow.flowKey),
  )
  unmatchedIncomes.sort(
    (a, b) =>
      b.flow.occurredAt.localeCompare(a.flow.occurredAt) ||
      a.flow.flowKey.localeCompare(b.flow.flowKey),
  )
  transfers.sort(
    (a, b) =>
      b.occurredAt.localeCompare(a.occurredAt) || a.flowKey.localeCompare(b.flowKey),
  )
  const accounts = [...accountMap.values()].sort((a, b) =>
    a.accountId.localeCompare(b.accountId),
  )

  return {
    period: input.period,
    sources: {
      procurementAlipay: alipayStatus.status,
      alibabaOrders: alibabaStatus.status,
      purchaseRegistration: wpsStatus.status,
    },
    warnings,
    accounts,
    summary,
    orders: finalOrders,
    storeSummaries,
    unregisteredSummary,
    pendingRegistrations,
    unmatchedPayments,
    unmatchedIncomes,
    transfers,
  }
}
