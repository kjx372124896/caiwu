import { MoneyParseError, parseYuanToCents } from '../money'
import type { CellValue } from './sheet'

export interface JstColumnMapping {
  storeColumn: string
  orderNoColumn: string
  dateColumn: string
  amountColumn: string
  expenseColumn?: string
}

export interface JstRowRecord {
  rowNumber: number
  storeName: string
  orderNo: string
  bizDate: string
  amountCents: number
  expenseCents: number
  raw: Record<string, CellValue>
}

export interface JstParseResult {
  records: JstRowRecord[]
  errors: { rowNumber: number; message: string }[]
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

function formatYmd(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`
}

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)
const DAY_MS = 86_400_000
const DATE_STRING_RE = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/

export function toBizDate(v: CellValue): string | null {
  if (v === null || v === undefined) return null

  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return formatYmd(v.getFullYear(), v.getMonth() + 1, v.getDate())
  }

  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    const date = new Date(EXCEL_EPOCH_MS + Math.round(v * DAY_MS))
    if (Number.isNaN(date.getTime())) return null
    return formatYmd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
  }

  if (typeof v === 'string') {
    const match = DATE_STRING_RE.exec(v.trim())
    if (!match) return null
    return formatYmd(Number(match[1]), Number(match[3]), Number(match[4]))
  }

  return null
}

function toTrimmedString(value: CellValue | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') return String(value)
  return ''
}

function isBlank(value: CellValue | undefined): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

function parseAmount(value: CellValue | undefined, label: string): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new MoneyParseError(`Invalid ${label}: ${String(value)}`)
  }
  return parseYuanToCents(value)
}

export function parseJstRows(rows: Record<string, CellValue>[], mapping: JstColumnMapping): JstParseResult {
  const records: JstRowRecord[] = []
  const errors: { rowNumber: number; message: string }[] = []

  rows.forEach((row, index) => {
    const rowNumber = index + 2

    const mappedColumns = [
      mapping.storeColumn,
      mapping.orderNoColumn,
      mapping.dateColumn,
      mapping.amountColumn,
      ...(mapping.expenseColumn ? [mapping.expenseColumn] : []),
    ]
    if (mappedColumns.every((column) => isBlank(row[column]))) return

    const storeName = toTrimmedString(row[mapping.storeColumn])
    if (!storeName) {
      errors.push({ rowNumber, message: `missing store name in column "${mapping.storeColumn}"` })
      return
    }

    const orderNo = toTrimmedString(row[mapping.orderNoColumn])
    if (!orderNo) {
      errors.push({ rowNumber, message: `missing order number in column "${mapping.orderNoColumn}"` })
      return
    }

    const rawDate = row[mapping.dateColumn]
    const bizDate = toBizDate(rawDate ?? null)
    if (!bizDate) {
      errors.push({ rowNumber, message: `invalid date ${JSON.stringify(rawDate ?? null)} in column "${mapping.dateColumn}"` })
      return
    }

    const rawAmount = row[mapping.amountColumn]
    if (isBlank(rawAmount)) {
      errors.push({ rowNumber, message: `missing amount in column "${mapping.amountColumn}"` })
      return
    }
    let amountCents: number
    try {
      amountCents = parseAmount(rawAmount, 'amount')
    } catch (err) {
      errors.push({ rowNumber, message: `invalid amount: ${err instanceof Error ? err.message : String(err)}` })
      return
    }

    let expenseCents = 0
    if (mapping.expenseColumn) {
      const rawExpense = row[mapping.expenseColumn]
      if (!isBlank(rawExpense)) {
        try {
          expenseCents = parseAmount(rawExpense, 'expense')
        } catch (err) {
          errors.push({ rowNumber, message: `invalid expense: ${err instanceof Error ? err.message : String(err)}` })
          return
        }
      }
    }

    records.push({ rowNumber, storeName, orderNo, bizDate, amountCents, expenseCents, raw: row })
  })

  return { records, errors }
}
