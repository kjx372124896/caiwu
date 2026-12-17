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

  const storeRows = db.prepare('SELECT id, name FROM stores').all() as { id: string; name: string }[]
  const storeIds = new Map<string, string>()
  for (const store of storeRows) storeIds.set(store.name.trim(), store.id)

  const parsed = parseJstRows(input.rows, input.mapping)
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
