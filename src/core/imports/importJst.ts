import { type Db, transaction } from '../db/database'
import { parseJstRows, type JstColumnMapping, type JstRowRecord } from './jstParser'
import type { CellValue } from './sheet'

export interface ImportJstInput {
  rawFileId: string
  kind: 'order' | 'refund'
  rows: Record<string, CellValue>[]
  mapping: JstColumnMapping
}

export interface ImportJstResult {
  inserted: number
  errors: { rowNumber: number; message: string }[]
}

const REQUIRED_MAPPING_FIELDS: { key: 'storeColumn' | 'orderNoColumn' | 'dateColumn' | 'amountColumn'; label: string }[] = [
  { key: 'storeColumn', label: '店铺列' },
  { key: 'orderNoColumn', label: '订单号列' },
  { key: 'dateColumn', label: '日期列' },
  { key: 'amountColumn', label: '金额列' },
]

function normalizeMapping(mapping: JstColumnMapping, rows: Record<string, CellValue>[]): JstColumnMapping {
  const trimmed: JstColumnMapping = {
    storeColumn: (mapping.storeColumn ?? '').trim(),
    orderNoColumn: (mapping.orderNoColumn ?? '').trim(),
    dateColumn: (mapping.dateColumn ?? '').trim(),
    amountColumn: (mapping.amountColumn ?? '').trim(),
  }
  const missingRequired = REQUIRED_MAPPING_FIELDS.filter((field) => !trimmed[field.key]).map(
    (field) => field.label,
  )
  if (missingRequired.length > 0) {
    throw new Error(`列映射必填项不能为空：${missingRequired.join('、')}`)
  }
  const expenseColumn = (mapping.expenseColumn ?? '').trim()
  if (expenseColumn) trimmed.expenseColumn = expenseColumn

  const headers = new Set(Object.keys(rows[0] ?? {}))
  if (headers.size === 0) {
    throw new Error('表头为空，无法导入：请检查工作表第 1 行是否包含表头')
  }
  const mappedColumns = [
    trimmed.storeColumn,
    trimmed.orderNoColumn,
    trimmed.dateColumn,
    trimmed.amountColumn,
    ...(trimmed.expenseColumn ? [trimmed.expenseColumn] : []),
  ]
  const missingColumns = mappedColumns.filter((column) => !headers.has(column))
  if (missingColumns.length > 0) {
    throw new Error(`列映射中的列不存在于表头：${missingColumns.join('、')}`)
  }
  return trimmed
}

export function importJstRecords(db: Db, input: ImportJstInput): ImportJstResult {
  const rawFile = db.prepare('SELECT id, source FROM raw_files WHERE id = ?').get(input.rawFileId) as
    | { id: string; source: string }
    | undefined
  if (!rawFile) throw new Error(`raw file not found: ${input.rawFileId}`)

  const expectedSource = input.kind === 'order' ? 'jst_order' : 'jst_refund'
  if (rawFile.source !== expectedSource) {
    throw new Error(
      `raw file source "${rawFile.source}" does not match kind "${input.kind}" (expected "${expectedSource}")`,
    )
  }

  const mapping = normalizeMapping(input.mapping, input.rows)

  const storeRows = db.prepare('SELECT id, name FROM stores').all() as { id: string; name: string }[]
  const storeIds = new Map<string, string>()
  for (const store of storeRows) storeIds.set(store.name.trim(), store.id)

  const parsed = parseJstRows(input.rows, mapping)
  const errors = [...parsed.errors]
  const ready: { storeId: string; record: JstRowRecord }[] = []
  for (const record of parsed.records) {
    const storeId = storeIds.get(record.storeName)
    if (!storeId) {
      errors.push({ rowNumber: record.rowNumber, message: `unknown store: ${record.storeName}` })
      continue
    }
    ready.push({ storeId, record })
  }
  errors.sort((a, b) => a.rowNumber - b.rowNumber)

  transaction(db, () => {
    if (input.kind === 'order') {
      db.prepare('DELETE FROM jst_orders WHERE raw_file_id = ?').run(input.rawFileId)
      const insert = db.prepare(
        `INSERT INTO jst_orders
           (raw_file_id, store_id, order_no, biz_date, amount_cents, expense_cents, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const { storeId, record } of ready) {
        insert.run(
          input.rawFileId,
          storeId,
          record.orderNo,
          record.bizDate,
          record.amountCents,
          record.expenseCents,
          JSON.stringify(record.raw),
        )
      }
    } else {
      db.prepare('DELETE FROM jst_refunds WHERE raw_file_id = ?').run(input.rawFileId)
      const insert = db.prepare(
        `INSERT INTO jst_refunds
           (raw_file_id, store_id, order_no, biz_date, amount_cents, raw_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      for (const { storeId, record } of ready) {
        insert.run(
          input.rawFileId,
          storeId,
          record.orderNo,
          record.bizDate,
          record.amountCents,
          JSON.stringify(record.raw),
        )
      }
    }
    db.prepare("UPDATE raw_files SET parse_status = 'done' WHERE id = ?").run(input.rawFileId)
  })

  return { inserted: ready.length, errors }
}
