import { parseYuanToCents } from '../money'

export type JstReconciliationRawRow = Record<string, string | null>

export interface JstReconciliationSourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: JstReconciliationRawRow[]
}

export interface JstReconciliationSourceStatus {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
}

export interface JstReconciliationRow {
  storeName: string
  month: string
  sellerReceiptByStoreStatusCents: Record<string, number>
  orderRefundByRefundStatusCents: Record<string, number>
}

export interface JstReconciliationResult {
  source: JstReconciliationSourceStatus
  warnings: string[]
  storeStatuses: string[]
  refundStatuses: string[]
  rows: JstReconciliationRow[]
}

const TABLE_TITLE = '聚水潭订单明细'
const UNKNOWN_MONTH = '未知月份'
const UNKNOWN_STATUS = '未填写'
const MONTH_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/
const DATE_PREFIX_RE = /^(\d{4}-(?:0[1-9]|1[0-2]))/

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function resolveMonth(paymentDate: unknown, period: unknown): string {
  const dateMatch = DATE_PREFIX_RE.exec(text(paymentDate))
  if (dateMatch) return dateMatch[1]
  const rawPeriod = text(period)
  return MONTH_RE.test(rawPeriod) ? rawPeriod : UNKNOWN_MONTH
}

function parseAmount(value: unknown): number {
  const raw = text(value)
  if (raw === '') return 0
  return parseYuanToCents(raw)
}

interface Accumulator {
  storeName: string
  month: string
  sellerReceipt: Map<string, number>
  orderRefund: Map<string, number>
}

function addStatus(statuses: string[], status: string): void {
  if (!statuses.includes(status)) statuses.push(status)
}

function compareRows(a: JstReconciliationRow, b: JstReconciliationRow): number {
  if (a.month !== b.month) {
    if (a.month === UNKNOWN_MONTH) return 1
    if (b.month === UNKNOWN_MONTH) return -1
    return b.month.localeCompare(a.month)
  }
  return a.storeName.localeCompare(b.storeName, 'zh-CN')
}

export function reconcileJstOrders(source: JstReconciliationSourceInput): JstReconciliationResult {
  const base: JstReconciliationResult = {
    source: {
      tableFound: source.tableFound,
      rowCount: source.rows.length,
      missingColumns: [...source.missingColumns],
    },
    warnings: [],
    storeStatuses: [],
    refundStatuses: [],
    rows: [],
  }

  if (!source.tableFound) {
    base.warnings.push(`缺少数据表：${TABLE_TITLE}`)
    return base
  }
  if (source.missingColumns.length > 0) {
    base.warnings.push(`数据表「${TABLE_TITLE}」缺少列：${source.missingColumns.join('、')}`)
    return base
  }

  const storeStatuses: string[] = []
  const refundStatuses: string[] = []
  const accumulators = new Map<string, Accumulator>()
  let invalidRows = 0

  for (const raw of source.rows) {
    let sellerCents: number
    let refundCents: number
    try {
      sellerCents = parseAmount(raw['卖家实收'])
      refundCents = parseAmount(raw['订单退款金额'])
    } catch {
      invalidRows += 1
      continue
    }

    const storeName = text(raw['店铺名称']) || UNKNOWN_STATUS
    const month = resolveMonth(raw['付款日期'], raw['账期'])
    const storeStatus = text(raw['店铺状态']) || UNKNOWN_STATUS
    const refundStatus = text(raw['退款状态']) || UNKNOWN_STATUS
    addStatus(storeStatuses, storeStatus)
    addStatus(refundStatuses, refundStatus)

    const key = `${storeName}\u0000${month}`
    let acc = accumulators.get(key)
    if (!acc) {
      acc = {
        storeName,
        month,
        sellerReceipt: new Map(),
        orderRefund: new Map(),
      }
      accumulators.set(key, acc)
    }
    acc.sellerReceipt.set(storeStatus, (acc.sellerReceipt.get(storeStatus) ?? 0) + sellerCents)
    acc.orderRefund.set(refundStatus, (acc.orderRefund.get(refundStatus) ?? 0) + refundCents)
  }

  const rows: JstReconciliationRow[] = [...accumulators.values()].map((acc) => {
    const sellerReceiptByStoreStatusCents: Record<string, number> = {}
    for (const status of storeStatuses) {
      sellerReceiptByStoreStatusCents[status] = acc.sellerReceipt.get(status) ?? 0
    }
    const orderRefundByRefundStatusCents: Record<string, number> = {}
    for (const status of refundStatuses) {
      orderRefundByRefundStatusCents[status] = acc.orderRefund.get(status) ?? 0
    }
    return {
      storeName: acc.storeName,
      month: acc.month,
      sellerReceiptByStoreStatusCents,
      orderRefundByRefundStatusCents,
    }
  })
  rows.sort(compareRows)

  if (invalidRows > 0) base.warnings.push(`有 ${invalidRows} 行金额格式错误已跳过`)

  return {
    ...base,
    storeStatuses,
    refundStatuses,
    rows,
  }
}
