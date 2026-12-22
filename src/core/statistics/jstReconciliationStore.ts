import { type Db } from '../db/database'
import { getCollectionTableMeta } from '../data/tables'
import {
  reconcileJstOrders,
  type JstReconciliationRawRow,
  type JstReconciliationResult,
} from './jstReconciliation'

const JST_ORDERS_ITEM_ID = 'jst-orders'
const REQUIRED_COLUMNS = [
  '店铺名称',
  '付款日期',
  '店铺状态',
  '退款状态',
  '卖家实收',
  '订单退款金额',
]

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

export async function loadJstReconciliation(db: Db): Promise<JstReconciliationResult> {
  const meta = getCollectionTableMeta(db, JST_ORDERS_ITEM_ID)
  if (!meta) {
    return reconcileJstOrders({ tableFound: false, missingColumns: [], rows: [] })
  }

  const physicalByHeader = new Map(
    meta.columns.map((column) => [column.原始表头, column.物理列名]),
  )
  const missingColumns = REQUIRED_COLUMNS.filter((column) => !physicalByHeader.has(column))
  if (missingColumns.length > 0) {
    return reconcileJstOrders({ tableFound: true, missingColumns, rows: [] })
  }

  const selectParts = [
    't."账期" AS "账期"',
    ...REQUIRED_COLUMNS.map(
      (column) =>
        `t.${quoteIdent(physicalByHeader.get(column) as string)} AS ${quoteIdent(column)}`,
    ),
  ]
  const rows = db
    .prepare(
      `SELECT ${selectParts.join(', ')}
         FROM ${quoteIdent(meta.tableName)} t
         JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
        WHERE rf."是否当前" = 1
        ORDER BY t."行序号"`,
    )
    .all() as unknown as Record<string, unknown>[]
  const normalized: JstReconciliationRawRow[] = rows.map((row) => {
    const out: JstReconciliationRawRow = {}
    for (const key of Object.keys(row)) {
      const value = row[key]
      out[key] = value === null || value === undefined ? null : String(value)
    }
    return out
  })

  return reconcileJstOrders({ tableFound: true, missingColumns: [], rows: normalized })
}
