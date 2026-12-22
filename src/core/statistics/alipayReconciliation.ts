import { formatCents, parseYuanToCents } from '../money'

export type AlipayReconciliationRawRow = Record<string, string | null>

export interface AlipaySourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: AlipayReconciliationRawRow[]
}

export interface AlipayAccountBalanceRow {
  accountId: string
  accountName: string
  openingBalanceCents: number
  totalIncomeCents: number
  totalExpenseCents: number
  closingBalanceCents: number
  lastRecordedBalanceCents: number
  balanceDifferenceCents: number
  rowCount: number
}

export interface AlipaySourceResult {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
  warnings: string[]
  accounts: AlipayAccountBalanceRow[]
}

export interface AlipayReconciliationInput {
  period: string
  store: AlipaySourceInput
  procurement: AlipaySourceInput
}

export interface AlipayReconciliationResult {
  period: string
  store: AlipaySourceResult
  procurement: AlipaySourceResult
}

const STORE_LABEL = '店铺支付宝账单'
const PROCUREMENT_LABEL = '采购支付宝账单'
const DATE_TIME_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function parseTimeKey(value: unknown): number | null {
  const match = DATE_TIME_RE.exec(text(value))
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = match[4] === undefined ? 0 : Number(match[4])
  const minute = match[5] === undefined ? 0 : Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  if (
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    hour < 0 || hour > 23 ||
    minute < 0 || minute > 59 ||
    second < 0 || second > 59
  ) {
    return null
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const probe = new Date(ms)
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second
  ) {
    return null
  }
  return ms
}

function parseAmount(value: unknown): number {
  const raw = text(value)
  if (raw === '') return 0
  return Math.abs(parseYuanToCents(raw))
}

function parseBalance(value: unknown): number {
  const raw = text(value)
  if (raw === '') throw new Error('empty balance')
  return parseYuanToCents(raw)
}

interface ParsedRow {
  rowIndex: number
  accountId: string
  accountName: string | null
  timeKey: number | null
  incomeCents: number
  expenseCents: number
  balanceCents: number
}

interface AccountAccumulator {
  accountId: string
  accountName: string | null
  rows: ParsedRow[]
}

function reconcileSource(input: AlipaySourceInput, label: string): AlipaySourceResult {
  const base: AlipaySourceResult = {
    tableFound: input.tableFound,
    rowCount: input.rows.length,
    missingColumns: [...input.missingColumns],
    warnings: [],
    accounts: [],
  }
  if (!input.tableFound) {
    base.warnings.push(`缺少数据表：${label}`)
    return base
  }
  if (input.missingColumns.length > 0) {
    base.warnings.push(`数据表「${label}」缺少列：${input.missingColumns.join('、')}`)
    return base
  }

  const dateWarnings: string[] = []
  let invalidAmountRows = 0
  const byAccount = new Map<string, AccountAccumulator>()

  input.rows.forEach((raw, rowIndex) => {
    let incomeCents: number
    let expenseCents: number
    let balanceCents: number
    try {
      incomeCents = parseAmount(raw['收入金额（+元）'])
      expenseCents = parseAmount(raw['支出金额（-元）'])
      balanceCents = parseBalance(raw['账户余额（元）'])
    } catch {
      invalidAmountRows += 1
      return
    }

    const timeKey = parseTimeKey(raw['发生时间'])
    if (timeKey === null) {
      dateWarnings.push(`${label} 第 ${rowIndex + 1} 行发生时间无法解析`)
    }
    const accountId = text(raw['账号编号']) || '未知账号'
    const accountName = text(raw['账号名称']) || null
    let acc = byAccount.get(accountId)
    if (!acc) {
      acc = { accountId, accountName, rows: [] }
      byAccount.set(accountId, acc)
    } else if (!acc.accountName && accountName) {
      acc.accountName = accountName
    }
    acc.rows.push({
      rowIndex,
      accountId,
      accountName,
      timeKey,
      incomeCents,
      expenseCents,
      balanceCents,
    })
  })

  const accounts: AlipayAccountBalanceRow[] = [...byAccount.values()]
    .map((acc) => {
      const chronological = [...acc.rows].sort((a, b) => {
        const aKey = a.timeKey ?? Number.POSITIVE_INFINITY
        const bKey = b.timeKey ?? Number.POSITIVE_INFINITY
        return aKey === bKey ? a.rowIndex - b.rowIndex : aKey - bKey
      })
      const first = chronological[0]
      const last = chronological[chronological.length - 1]
      const totalIncomeCents = chronological.reduce((sum, item) => sum + item.incomeCents, 0)
      const totalExpenseCents = chronological.reduce((sum, item) => sum + item.expenseCents, 0)
      const openingBalanceCents = first.balanceCents - first.incomeCents + first.expenseCents
      const closingBalanceCents = openingBalanceCents + totalIncomeCents - totalExpenseCents
      return {
        accountId: acc.accountId,
        accountName: acc.accountName ?? `账号 ${acc.accountId}`,
        openingBalanceCents,
        totalIncomeCents,
        totalExpenseCents,
        closingBalanceCents,
        lastRecordedBalanceCents: last.balanceCents,
        balanceDifferenceCents: closingBalanceCents - last.balanceCents,
        rowCount: chronological.length,
      }
    })
    .sort((a, b) => a.accountId.localeCompare(b.accountId))

  const warnings = [...dateWarnings]
  if (invalidAmountRows > 0) {
    warnings.push(`${label} 有 ${invalidAmountRows} 行金额格式错误已跳过`)
  }
  for (const account of accounts) {
    if (account.balanceDifferenceCents !== 0) {
      warnings.push(
        `${label} 账号 ${account.accountName}（${account.accountId}）期末余额与最后流水余额不一致：` +
          `计算 ${formatCents(account.closingBalanceCents)}，流水 ${formatCents(account.lastRecordedBalanceCents)}`,
      )
    }
  }

  return { ...base, warnings, accounts }
}

export function reconcileAlipay(input: AlipayReconciliationInput): AlipayReconciliationResult {
  return {
    period: input.period,
    store: reconcileSource(input.store, STORE_LABEL),
    procurement: reconcileSource(input.procurement, PROCUREMENT_LABEL),
  }
}
