import { parseYuanToCents } from '../money'

export type ReconciliationRawRow = Record<string, string | null>

export interface ReconciliationSourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: ReconciliationRawRow[]
}

export interface ReconciliationSourceStatus {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
}

export interface ManualAlipayMatch {
  accountId: string
  transactionNo: string
  orderNos: string[]
  differenceReason: string
  createdBy?: string | null
  createdAt?: string
}

export interface ManualRegistrationMatch {
  registrationKey: string
  orderNos: string[]
  createdBy?: string | null
  createdAt?: string
}

export interface ProcurementReconciliationInput {
  period: string
  procurementAlipay: ReconciliationSourceInput
  alibabaOrders: ReconciliationSourceInput
  purchaseRegistration: ReconciliationSourceInput
  manualAlipayMatches?: ManualAlipayMatch[]
  manualRegistrationMatches?: ManualRegistrationMatch[]
}

export type MatchSource = 'auto' | 'manual'

export type AlipayFlowStatus = 'matched' | 'manual' | 'unmatched' | 'cross_month_refund' | 'excluded'

export interface AlipayMatchRow {
  flowKey: string
  accountId: string
  accountName: string
  transactionNo: string | null
  merchantOrderNo: string | null
  occurredAt: string
  direction: 'expense' | 'income'
  amountCents: number
  productName: string | null
  remark: string | null
  businessType: string | null
  status: AlipayFlowStatus
  matchedOrderNos: string[]
  stores: string[]
  differenceReason: string | null
}

export type OrderAlipayStatus = 'matched' | 'manual' | 'unmatched' | 'no_payment'

export interface OrderAlipayFlowRef {
  flowKey: string
  accountId: string
  accountName: string
  transactionNo: string | null
  occurredAt: string
  direction: 'expense' | 'income'
  amountCents: number
}

export interface OrderAlipayMatchRow {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  inAlibaba: boolean
  status: OrderAlipayStatus
  matchSource: MatchSource | null
  manualMatchKey: { accountId: string; transactionNo: string } | null
  flows: OrderAlipayFlowRef[]
  stores: string[]
}

export type RegistrationRowStatus = 'matched' | 'manual' | 'unmatched'

export interface RegistrationMatchRow {
  key: string
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  purchaseAmountCents: number
  refundAmountCents: number
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
  status: RegistrationRowStatus
  matchSource: MatchSource | null
  matchedOrderNos: string[]
  unmatchedReason: string | null
}

export type OrderRegistrationStatus = 'matched' | 'manual' | 'unregistered' | 'no_payment'

export interface OrderRegistrationMatchRow {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  inAlibaba: boolean
  status: OrderRegistrationStatus
  matchSource: MatchSource | null
  manualMatchKey: string | null
  stores: string[]
  registeredPurchaseCents: number
  registeredRefundCents: number
}

export interface ProcurementReconciliationResult {
  period: string
  sources: {
    procurementAlipay: ReconciliationSourceStatus
    alibabaOrders: ReconciliationSourceStatus
    purchaseRegistration: ReconciliationSourceStatus
  }
  warnings: string[]
  alipayRows: AlipayMatchRow[]
  orderAlipayRows: OrderAlipayMatchRow[]
  registrationRows: RegistrationMatchRow[]
  orderRegistrationRows: OrderRegistrationMatchRow[]
  staleManualMatches: number
}

export interface RegistrationKeyInput {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
}

export interface SaveAlipayManualMatchInput {
  period: string
  accountId: string
  transactionNo: string
  orderNos: string[]
  differenceReason?: string
}
export interface RemoveAlipayManualMatchInput {
  period: string
  accountId: string
  transactionNo: string
}
export interface SaveRegistrationManualMatchInput {
  period: string
  registrationKey: string
  orderNos: string[]
}
export interface RemoveRegistrationManualMatchInput {
  period: string
  registrationKey: string
}

export interface AlipayManualMatchCheck {
  ok: boolean
  message?: string
  differenceCents: number
  normalizedReason: string
}

export function registrationRowKey(input: RegistrationKeyInput): string {
  return JSON.stringify(
    [
      input.storeName,
      input.date,
      input.subOrderNo,
      input.rawPurchaseNo,
      input.rawPurchaseAmount ?? '',
      input.rawRefundAmount ?? '',
    ].map((value) => value.trim()),
  )
}

const BATCH_WINDOW_MS = 10_000
const ORDER_PREFIX_RE = /^T50060NP(\d+)$/
const SUBSET_NODE_LIMIT = 2_000_000

interface LocalStamp {
  text: string
  ms: number
}

type FlowKind =
  | 'order_payment'
  | 'order_refund'
  | 'online_payment'
  | 'transfer'
  | 'other_income'
  | 'other_expense'

interface ParsedFlow {
  row: AlipayMatchRow
  kind: FlowKind
  orderNo: string | null
  occurredMs: number | null
  manualDifferenceReason: string | null
}

interface ParsedAlibabaOrder {
  orderNo: string
  titles: string[]
  amountCents: number
  paidTime: string | null
  paidTimeMs: number | null
  status: string | null
}

interface ParsedRegistrationRow {
  key: string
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

interface MutableOrder {
  orderNo: string
  alibaba: ParsedAlibabaOrder | null
  flows: Array<{ ref: OrderAlipayFlowRef; manual: boolean; payment: boolean }>
  paidCents: number
  refundCents: number
  manualPaymentKey: { accountId: string; transactionNo: string } | null
  manualRegistrationKey: string | null
  registrations: Array<{ row: ParsedRegistrationRow; manual: boolean }>
}

interface OnlinePaymentCandidate {
  parsed: ParsedFlow
  candidates: ParsedAlibabaOrder[]
  solutions: ParsedAlibabaOrder[][]
  aborted: boolean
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

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

export function reconcileProcurement(
  input: ProcurementReconciliationInput,
): ProcurementReconciliationResult {
  const alipayStatus = sourceStatusAndWarnings(input.procurementAlipay, '采购支付宝账单')
  const alibabaStatus = sourceStatusAndWarnings(input.alibabaOrders, '阿里巴巴订单明细')
  const wpsStatus = sourceStatusAndWarnings(input.purchaseRegistration, '采购登记明细')
  const warnings = [...alipayStatus.warnings, ...alibabaStatus.warnings, ...wpsStatus.warnings]

  const alipayUsable = sourceUsable(input.procurementAlipay)
  const alibabaUsable = sourceUsable(input.alibabaOrders)
  const wpsUsable = sourceUsable(input.purchaseRegistration)

  // ---------- Parse Alipay ----------
  const flows: ParsedFlow[] = []

  if (alipayUsable) {
    input.procurementAlipay.rows.forEach((row, rowIndex) => {
      const accountId = cell(row['账号编号']) || '未知账号'
      const accountName = cell(row['账号名称']) || `账号 ${accountId}`
      const transactionNo = cell(row['账务流水号']) || null
      const occurredRaw = cell(row['发生时间'])
      const stamp = parseLocalStamp(occurredRaw)
      if (occurredRaw && !stamp) {
        warnings.push(
          `采购支付宝账单 流水 ${transactionNo ?? `第 ${rowIndex + 1} 行`} 发生时间无法解析：${occurredRaw}`,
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
          `采购支付宝账单 流水 ${transactionNo ?? `第 ${rowIndex + 1} 行`} 金额无法解析：${invalidParts.join('；')}`,
        )
        return
      }
      const incomeCents = Math.abs(incomeParsed ?? 0)
      const expenseCents = Math.abs(expenseParsed ?? 0)
      if (incomeCents === 0 && expenseCents === 0) return

      const businessType = cell(row['业务类型']) || null
      const merchantOrderNo = cell(row['商户订单号']) || null
      const productName = cell(row['商品名称']) || null
      const remark = cell(row['备注']) || null
      const direction: 'expense' | 'income' = expenseCents > 0 ? 'expense' : 'income'

      const rowData: AlipayMatchRow = {
        flowKey: `${accountId}:${transactionNo ?? `row-${rowIndex}`}`,
        accountId,
        accountName,
        transactionNo,
        merchantOrderNo,
        occurredAt: stamp ? stamp.text : occurredRaw,
        direction,
        amountCents: expenseCents > 0 ? expenseCents : incomeCents,
        productName,
        remark,
        businessType,
        status: 'unmatched',
        matchedOrderNos: [],
        stores: [],
        differenceReason: null,
      }

      let kind: FlowKind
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

      flows.push({ row: rowData, kind, orderNo, occurredMs: stamp ? stamp.ms : null, manualDifferenceReason: null })
    })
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
        warnings.push(`阿里巴巴订单明细 订单 ${orderNo} 实付款(元) 无法解析：${rawAmountText}`)
      }
      const amountCents = amountParsed === null ? 0 : amountParsed
      const paidStamp = parseLocalStamp(row['订单付款时间'])
      const paidRaw = cell(row['订单付款时间'])
      const status = cell(row['订单状态']) || null
      const title = cell(row['货品标题'])
      const paidTime = paidStamp ? paidStamp.text : paidRaw || null
      const existing = alibabaOrders.get(orderNo)
      if (!existing) {
        alibabaOrders.set(orderNo, {
          orderNo,
          titles: title ? [title] : [],
          amountCents,
          paidTime,
          paidTimeMs: paidStamp ? paidStamp.ms : null,
          status,
        })
      } else {
        if (title && !existing.titles.includes(title)) existing.titles.push(title)
      }
    }
  }

  // ---------- Parse registration ----------
  const registrationRowsParsed: ParsedRegistrationRow[] = []
  const seenRegistrationKeys = new Set<string>()
  if (wpsUsable) {
    for (const row of input.purchaseRegistration.rows) {
      const storeName = cell(row['店铺'])
      const date = cell(row['日期'])
      const subOrderNo = cell(row['子订单编号'])
      const rawPurchaseNo = cell(row['采购单号'])
      const rawPurchaseAmount = cell(row['登记采购金额']) || null
      const rawRefundAmount = cell(row['登记退款金额']) || null
      if (
        !storeName &&
        !date &&
        !subOrderNo &&
        !rawPurchaseNo &&
        !rawPurchaseAmount &&
        !rawRefundAmount
      ) {
        continue
      }
      const purchase = parseRegistrationAmount(rawPurchaseAmount)
      const refund = parseRegistrationAmount(rawRefundAmount)
      const registrationKey = registrationRowKey({
        storeName,
        date,
        subOrderNo,
        rawPurchaseNo,
        rawPurchaseAmount,
        rawRefundAmount,
      })
      if (seenRegistrationKeys.has(registrationKey)) continue
      seenRegistrationKeys.add(registrationKey)
      registrationRowsParsed.push({
        key: registrationKey,
        storeName,
        date,
        subOrderNo,
        rawPurchaseNo,
        purchaseOrderNos: parseRegistrationOrderNos(rawPurchaseNo),
        purchaseAmountCents: purchase.cents,
        refundAmountCents: refund.cents,
        rawPurchaseAmount,
        rawRefundAmount,
        invalidAmount: purchase.invalid || refund.invalid,
      })
    }
  }

  // ---------- Build order universe ----------
  const orderNos = new Set<string>(alibabaOrders.keys())
  for (const flow of flows) {
    if (flow.kind === 'order_payment' && flow.orderNo) orderNos.add(flow.orderNo)
  }
  for (const row of registrationRowsParsed) {
    if (row.invalidAmount) continue
    for (const orderNo of row.purchaseOrderNos) orderNos.add(orderNo)
  }

  const orders = new Map<string, MutableOrder>()
  const getOrder = (orderNo: string): MutableOrder => {
    let order = orders.get(orderNo)
    if (!order) {
      order = {
        orderNo,
        alibaba: alibabaOrders.get(orderNo) ?? null,
        flows: [],
        paidCents: 0,
        refundCents: 0,
        manualPaymentKey: null,
        manualRegistrationKey: null,
        registrations: [],
      }
      orders.set(orderNo, order)
    }
    return order
  }
  for (const orderNo of orderNos) getOrder(orderNo)

  const addFlowToOrder = (
    order: MutableOrder,
    flow: ParsedFlow,
    options: { payment: boolean; allocatedCents: number; manual?: boolean },
  ): void => {
    order.flows.push({
      ref: {
        flowKey: flow.row.flowKey,
        accountId: flow.row.accountId,
        accountName: flow.row.accountName,
        transactionNo: flow.row.transactionNo,
        occurredAt: flow.row.occurredAt,
        direction: flow.row.direction,
        amountCents: flow.row.amountCents,
      },
      manual: options.manual ?? false,
      payment: options.payment,
    })
    if (options.payment) order.paidCents += options.allocatedCents
    else order.refundCents += options.allocatedCents
  }

  // ---------- Apply manual matches first (manual claims take precedence) ----------
  let staleManualMatches = 0
  const manualFlowKeys = new Set<string>()
  const manualAlipayOrderClaims = new Set<string>()
  const manualRegRowKeys = new Set<string>()
  const manualRegOrderClaims = new Set<string>()
  const manualRegAssignment = new Map<ParsedRegistrationRow, { orderNos: string[] }>()

  const flowByKey = new Map<string, ParsedFlow>()
  for (const flow of flows) {
    if (flow.row.transactionNo !== null) {
      flowByKey.set(`${flow.row.accountId}:${flow.row.transactionNo}`, flow)
    }
  }
  for (const entry of input.manualAlipayMatches ?? []) {
    const accountId = cell(entry.accountId)
    const transactionNo = cell(entry.transactionNo)
    const flowKey = `${accountId}:${transactionNo}`
    const targetFlow = transactionNo ? flowByKey.get(flowKey) : undefined
    const orderNos = sortedUnique((entry.orderNos ?? []).map(cell).filter(Boolean))
    const valid =
      targetFlow !== undefined &&
      targetFlow.row.direction === 'expense' &&
      (targetFlow.kind === 'online_payment' || targetFlow.kind === 'other_expense') &&
      !manualFlowKeys.has(flowKey) &&
      orderNos.length > 0 &&
      orderNos.every((orderNo) => alibabaOrders.has(orderNo) && !manualAlipayOrderClaims.has(orderNo))
    if (!valid || !targetFlow) {
      staleManualMatches += 1
      continue
    }
    manualFlowKeys.add(flowKey)
    targetFlow.row.status = 'manual'
    targetFlow.row.matchedOrderNos = orderNos
    const reason = cell(entry.differenceReason)
    targetFlow.row.differenceReason = reason === '' ? null : reason
    for (const orderNo of orderNos) {
      manualAlipayOrderClaims.add(orderNo)
      const order = getOrder(orderNo)
      order.manualPaymentKey = { accountId, transactionNo }
      addFlowToOrder(order, targetFlow, {
        payment: true,
        allocatedCents: targetFlow.row.amountCents,
        manual: true,
      })
    }
  }

  const regRowByKey = new Map<string, ParsedRegistrationRow>()
  for (const row of registrationRowsParsed) {
    if (!regRowByKey.has(row.key)) regRowByKey.set(row.key, row)
  }
  for (const entry of input.manualRegistrationMatches ?? []) {
    const key = cell(entry.registrationKey)
    const row = regRowByKey.get(key)
    const orderNos = sortedUnique((entry.orderNos ?? []).map(cell).filter(Boolean))
    const valid =
      row !== undefined &&
      !manualRegRowKeys.has(key) &&
      orderNos.length > 0 &&
      orderNos.every((orderNo) => alibabaOrders.has(orderNo) && !manualRegOrderClaims.has(orderNo))
    if (!valid || !row) {
      staleManualMatches += 1
      continue
    }
    manualRegRowKeys.add(key)
    manualRegAssignment.set(row, { orderNos })
    for (const orderNo of orderNos) {
      manualRegOrderClaims.add(orderNo)
      const order = getOrder(orderNo)
      order.manualRegistrationKey = key
      order.registrations.push({ row, manual: true })
    }
  }

  // ---------- Automatic Alipay matching ----------
  const directPaymentsByOrder = new Map<string, ParsedFlow[]>()
  const directRefundsByOrder = new Map<string, ParsedFlow[]>()
  const onlinePayments: ParsedFlow[] = []

  for (const flow of flows) {
    if (flow.row.status === 'manual') continue
    if (flow.kind === 'transfer') {
      flow.row.status = 'excluded'
    } else if (flow.kind === 'order_payment' && flow.orderNo) {
      const list = directPaymentsByOrder.get(flow.orderNo) ?? []
      list.push(flow)
      directPaymentsByOrder.set(flow.orderNo, list)
    } else if (flow.kind === 'order_refund' && flow.orderNo) {
      const list = directRefundsByOrder.get(flow.orderNo) ?? []
      list.push(flow)
      directRefundsByOrder.set(flow.orderNo, list)
    } else if (flow.kind === 'online_payment') {
      onlinePayments.push(flow)
    } else if (flow.kind === 'other_income') {
      flow.row.status = 'cross_month_refund'
    } else {
      flow.row.status = 'unmatched'
    }
  }

  for (const [orderNo, list] of directPaymentsByOrder) {
    const order = getOrder(orderNo)
    for (const flow of list) {
      flow.row.status = 'matched'
      flow.row.matchedOrderNos = [orderNo]
      addFlowToOrder(order, flow, { payment: true, allocatedCents: flow.row.amountCents })
    }
  }
  for (const [orderNo, list] of directRefundsByOrder) {
    const order = orders.get(orderNo)
    if (!order) {
      for (const flow of list) flow.row.status = 'cross_month_refund'
      continue
    }
    for (const flow of list) {
      flow.row.status = 'matched'
      flow.row.matchedOrderNos = [orderNo]
      addFlowToOrder(order, flow, { payment: false, allocatedCents: flow.row.amountCents })
    }
  }

  // Online payment batch matching (exact unique subset within ±10s).
  const alipayOrderCandidates = [...alibabaOrders.values()].filter(
    (order) =>
      order.paidTimeMs !== null &&
      order.amountCents > 0 &&
      !directPaymentsByOrder.has(order.orderNo) &&
      !manualAlipayOrderClaims.has(order.orderNo),
  )
  const batchCandidates: OnlinePaymentCandidate[] = onlinePayments.map((parsed) => {
    if (!alibabaUsable || parsed.occurredMs === null) {
      return { parsed, candidates: [], solutions: [], aborted: false }
    }
    const candidates = alipayOrderCandidates.filter(
      (order) =>
        order.paidTimeMs !== null &&
        Math.abs(order.paidTimeMs - (parsed.occurredMs as number)) <= BATCH_WINDOW_MS,
    )
    const result = subsetSolutionsForTarget(
      candidates.map((item) => ({ item, amount: item.amountCents })),
      parsed.row.amountCents,
    )
    return { parsed, candidates, solutions: result.solutions, aborted: result.aborted }
  })

  const acceptedBatch = new Set<number>()
  for (let i = 0; i < batchCandidates.length; i++) {
    const current = batchCandidates[i]
    if (!alibabaUsable || current.parsed.occurredMs === null || current.candidates.length === 0) continue
    if (current.aborted || current.solutions.length !== 1) continue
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
          hasSolutionContaining(other.candidates, other.parsed.row.amountCents, order.orderNo)
        ) {
          conflict = true
          break
        }
      }
    }
    if (!conflict) acceptedBatch.add(i)
  }

  for (const index of acceptedBatch) {
    const current = batchCandidates[index]
    const solution = current.solutions[0]
    current.parsed.row.status = 'matched'
    current.parsed.row.matchedOrderNos = sortedUnique(solution.map((order) => order.orderNo))
    for (const candidateOrder of solution) {
      const order = getOrder(candidateOrder.orderNo)
      addFlowToOrder(order, current.parsed, {
        payment: true,
        allocatedCents: candidateOrder.amountCents,
      })
    }
  }

  // ---------- Automatic registration matching ----------
  const autoRegistrationAssignment = new Map<ParsedRegistrationRow, { orderNo: string }>()
  const unmatchedRegReason = new Map<ParsedRegistrationRow, string>()
  const multiGroups = new Map<string, { orderNos: string[]; rows: ParsedRegistrationRow[] }>()

  for (const row of registrationRowsParsed) {
    if (manualRegRowKeys.has(row.key)) continue
    if (row.purchaseOrderNos.length === 0) continue
    if (row.invalidAmount) continue
    if (row.purchaseOrderNos.length === 1) {
      const orderNo = row.purchaseOrderNos[0]
      if (manualRegOrderClaims.has(orderNo)) {
        unmatchedRegReason.set(row, '订单已被其他登记匹配')
        continue
      }
      autoRegistrationAssignment.set(row, { orderNo })
      continue
    }
    const sortedKey = [...row.purchaseOrderNos].sort().join('|')
    const group = multiGroups.get(sortedKey)
    if (group) group.rows.push(row)
    else multiGroups.set(sortedKey, { orderNos: [...row.purchaseOrderNos].sort(), rows: [row] })
  }

  for (const [row, assigned] of autoRegistrationAssignment) {
    getOrder(assigned.orderNo).registrations.push({ row, manual: false })
  }

  for (const group of multiGroups.values()) {
    const claimed = group.orderNos.some((orderNo) => manualRegOrderClaims.has(orderNo))
    let resolved = false
    if (!claimed) {
      const allReferencedPaid = group.orderNos.every((orderNo) => {
        const order = orders.get(orderNo)
        return order !== undefined && order.paidCents > 0
      })
      if (group.rows.length === group.orderNos.length && allReferencedPaid) {
        const orderNetByNo = new Map<string, number>()
        for (const orderNo of group.orderNos) {
          const order = orders.get(orderNo) as MutableOrder
          orderNetByNo.set(orderNo, order.paidCents - order.refundCents)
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
            autoRegistrationAssignment.set(row, { orderNo })
            getOrder(orderNo).registrations.push({ row, manual: false })
          })
        }
      }
    }
    if (!resolved) {
      for (const row of group.rows) {
        unmatchedRegReason.set(row, claimed ? '订单已被其他登记匹配' : '多单号登记未能唯一匹配')
      }
    }
  }

  // ---------- Build registration view rows ----------
  const registrationRows: RegistrationMatchRow[] = registrationRowsParsed
    .map((row) => {
      const base = {
        key: row.key,
        storeName: row.storeName,
        date: row.date,
        subOrderNo: row.subOrderNo,
        rawPurchaseNo: row.rawPurchaseNo,
        purchaseOrderNos: row.purchaseOrderNos,
        purchaseAmountCents: row.purchaseAmountCents,
        refundAmountCents: row.refundAmountCents,
        rawPurchaseAmount: row.rawPurchaseAmount,
        rawRefundAmount: row.rawRefundAmount,
      }
      const manual = manualRegAssignment.get(row)
      if (manual) {
        return {
          ...base,
          status: 'manual' as const,
          matchSource: 'manual' as const,
          matchedOrderNos: sortedUnique(manual.orderNos),
          unmatchedReason: null,
        }
      }
      const auto = autoRegistrationAssignment.get(row)
      if (auto) {
        return {
          ...base,
          status: 'matched' as const,
          matchSource: 'auto' as const,
          matchedOrderNos: [auto.orderNo],
          unmatchedReason: null,
        }
      }
      const reason =
        unmatchedRegReason.get(row) ??
        (row.purchaseOrderNos.length === 0
          ? '无有效采购单号'
          : row.invalidAmount
            ? '登记金额无法解析'
            : row.purchaseOrderNos.length > 1
              ? '多单号登记未能唯一匹配'
              : null)
      return {
        ...base,
        status: 'unmatched' as const,
        matchSource: null,
        matchedOrderNos: [],
        unmatchedReason: reason,
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key))

  // ---------- Build order views ----------
  const orderStores = (order: MutableOrder): string[] =>
    sortedUnique(
      order.registrations.map((entry) => entry.row.storeName).filter((store) => store !== ''),
    )

  const orderAlipayRows: OrderAlipayMatchRow[] = []
  const orderRegistrationRows: OrderRegistrationMatchRow[] = []
  for (const order of orders.values()) {
    const title = order.alibaba ? order.alibaba.titles.join(' / ') : ''
    const paidTime = order.alibaba ? order.alibaba.paidTime : null
    const amountCents = order.alibaba ? order.alibaba.amountCents : null
    const inAlibaba = order.alibaba !== null
    const stores = orderStores(order)
    const flows = order.flows
      .map((entry) => entry.ref)
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.flowKey.localeCompare(b.flowKey))
    const hasPaymentFlow = order.flows.some((entry) => entry.payment)
    const manualPayment = order.flows.some((entry) => entry.payment && entry.manual)
    const alibabaPaid = paidTime !== null && amountCents !== null && amountCents > 0

    let alipayStatus: OrderAlipayStatus
    let matchSource: MatchSource | null = null
    if (flows.length > 0) {
      alipayStatus = manualPayment ? 'manual' : 'matched'
      matchSource = manualPayment ? 'manual' : 'auto'
    } else if (alibabaPaid) {
      alipayStatus = 'unmatched'
    } else {
      alipayStatus = 'no_payment'
    }
    orderAlipayRows.push({
      orderNo: order.orderNo,
      title,
      paidTime,
      amountCents,
      inAlibaba,
      status: alipayStatus,
      matchSource,
      manualMatchKey: order.manualPaymentKey,
      flows,
      stores,
    })

    const hasRegistration = order.registrations.length > 0
    const manualRegistration = order.registrations.some((entry) => entry.manual)
    let registrationStatus: OrderRegistrationStatus
    let regSource: MatchSource | null = null
    if (hasRegistration) {
      registrationStatus = manualRegistration ? 'manual' : 'matched'
      regSource = manualRegistration ? 'manual' : 'auto'
    } else if (alibabaPaid || hasPaymentFlow) {
      registrationStatus = 'unregistered'
    } else {
      registrationStatus = 'no_payment'
    }
    orderRegistrationRows.push({
      orderNo: order.orderNo,
      title,
      paidTime,
      amountCents,
      inAlibaba,
      status: registrationStatus,
      matchSource: regSource,
      manualMatchKey: order.manualRegistrationKey,
      stores,
      registeredPurchaseCents: order.registrations.reduce(
        (sum, entry) => sum + entry.row.purchaseAmountCents,
        0,
      ),
      registeredRefundCents: order.registrations.reduce(
        (sum, entry) => sum + entry.row.refundAmountCents,
        0,
      ),
    })
  }

  // ---------- Build Alipay view rows ----------
  for (const flow of flows) {
    if (flow.row.status === 'matched' || flow.row.status === 'manual') {
      const stores: string[] = []
      for (const orderNo of flow.row.matchedOrderNos) {
        const order = orders.get(orderNo)
        if (order) stores.push(...orderStores(order))
      }
      flow.row.stores = sortedUnique(stores)
    }
  }
  const alipayRows = flows
    .map((flow) => flow.row)
    .sort(
      (a, b) =>
        b.occurredAt.localeCompare(a.occurredAt) || a.flowKey.localeCompare(b.flowKey),
    )

  const sortOrders = <T extends { orderNo: string; paidTime: string | null }>(rows: T[]): T[] =>
    rows.sort((a, b) => {
      if (a.paidTime === null && b.paidTime === null) return a.orderNo.localeCompare(b.orderNo)
      if (a.paidTime === null) return 1
      if (b.paidTime === null) return -1
      return b.paidTime.localeCompare(a.paidTime) || a.orderNo.localeCompare(b.orderNo)
    })
  sortOrders(orderAlipayRows)
  sortOrders(orderRegistrationRows)

  return {
    period: input.period,
    sources: {
      procurementAlipay: alipayStatus.status,
      alibabaOrders: alibabaStatus.status,
      purchaseRegistration: wpsStatus.status,
    },
    warnings,
    alipayRows,
    orderAlipayRows,
    registrationRows,
    orderRegistrationRows,
    staleManualMatches,
  }
}

export function checkAlipayManualMatch(
  result: ProcurementReconciliationResult,
  input: { accountId: string; transactionNo: string; orderNos: string[]; differenceReason?: string },
): AlipayManualMatchCheck {
  const accountId = cell(input.accountId)
  const transactionNo = cell(input.transactionNo)
  const orderNos = sortedUnique((input.orderNos ?? []).map(cell).filter(Boolean))
  const reason = cell(input.differenceReason)
  const flow = result.alipayRows.find(
    (row) => row.accountId === accountId && row.transactionNo === transactionNo,
  )
  const fail = (message: string, differenceCents = 0, normalizedReason = ''): AlipayManualMatchCheck => ({
    ok: false,
    message,
    differenceCents,
    normalizedReason,
  })
  if (orderNos.length === 0) return fail('请至少选择一张 1688 订单')
  if (!flow || flow.direction !== 'expense') return fail('该支付宝流水当前不可匹配')
  if (flow.status === 'matched' || flow.status === 'manual') {
    return fail('该流水已匹配，不能重复匹配')
  }
  if (flow.status !== 'unmatched') return fail('该支付宝流水当前不可匹配')

  const ordersByNo = new Map(result.orderAlipayRows.map((row) => [row.orderNo, row]))
  let sumCents = 0
  for (const orderNo of orderNos) {
    const order = ordersByNo.get(orderNo)
    if (
      !order ||
      order.status !== 'unmatched' ||
      !order.inAlibaba ||
      order.amountCents === null ||
      order.paidTime === null ||
      order.amountCents <= 0
    ) {
      return fail(`订单 ${orderNo} 不可选（已匹配或无需匹配）`)
    }
    sumCents += order.amountCents
  }
  const differenceCents = sumCents - flow.amountCents
  if (differenceCents !== 0 && reason === '') {
    return fail('勾选订单合计与流水金额不一致，请填写差额原因', differenceCents, reason)
  }
  return {
    ok: true,
    differenceCents,
    normalizedReason: differenceCents === 0 ? '' : reason,
  }
}

export function checkRegistrationManualMatch(
  result: ProcurementReconciliationResult,
  input: { registrationKey: string; orderNos: string[] },
): { ok: boolean; message?: string } {
  const registrationKey = cell(input.registrationKey)
  const orderNos = sortedUnique((input.orderNos ?? []).map(cell).filter(Boolean))
  if (orderNos.length === 0) return { ok: false, message: '请至少选择一张 1688 订单' }
  const row = result.registrationRows.find((candidate) => candidate.key === registrationKey)
  if (!row || row.status !== 'unmatched') {
    return { ok: false, message: '该采购登记行当前不可匹配' }
  }
  const ordersByNo = new Map(result.orderRegistrationRows.map((candidate) => [candidate.orderNo, candidate]))
  for (const orderNo of orderNos) {
    const order = ordersByNo.get(orderNo)
    if (!order || order.status !== 'unregistered' || !order.inAlibaba) {
      return { ok: false, message: `订单 ${orderNo} 不可选（已登记或无需登记）` }
    }
  }
  return { ok: true }
}
