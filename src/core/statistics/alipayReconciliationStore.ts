import { type Db } from '../db/database'
import { getCollectionTableMeta } from '../data/tables'
import {
  reconcileAlipay,
  type AlipayReconciliationRawRow,
  type AlipayReconciliationResult,
  type AlipaySourceInput,
} from './alipayReconciliation'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const REQUIRED_COLUMNS = [
  '账号编号',
  '发生时间',
  '收入金额（+元）',
  '支出金额（-元）',
  '账户余额（元）',
]
const OPTIONAL_COLUMNS = ['账号名称']

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

function validatePeriod(period: string): void {
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new Error(`无效的账期 period：${String(period)}`)
  }
}

function readSource(db: Db, itemId: string, period: string): AlipaySourceInput {
  const meta = getCollectionTableMeta(db, itemId)
  if (!meta) return { tableFound: false, missingColumns: [], rows: [] }

  const physicalByHeader = new Map(
    meta.columns.map((column) => [column.原始表头, column.物理列名]),
  )
  const missingColumns = REQUIRED_COLUMNS.filter(
    (column) => column !== '账号编号' && !physicalByHeader.has(column),
  )
  if (missingColumns.length > 0) {
    return { tableFound: true, missingColumns, rows: [] }
  }

  const selectParts: string[] = []
  for (const column of [...REQUIRED_COLUMNS, ...OPTIONAL_COLUMNS]) {
    if (physicalByHeader.has(column)) {
      selectParts.push(
        `t.${quoteIdent(physicalByHeader.get(column) as string)} AS ${quoteIdent(column)}`,
      )
    } else if (column === '账号编号') {
      selectParts.push('t."账号编号" AS "账号编号"')
    } else {
      selectParts.push(`NULL AS ${quoteIdent(column)}`)
    }
  }

  const rows = db
    .prepare(
      `SELECT ${selectParts.join(', ')}
         FROM ${quoteIdent(meta.tableName)} t
         JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
        WHERE rf."是否当前" = 1 AND t."账期" = ?
        ORDER BY t."行序号"`,
    )
    .all(period) as unknown as Record<string, unknown>[]
  const normalized: AlipayReconciliationRawRow[] = rows.map((row) => {
    const out: AlipayReconciliationRawRow = {}
    for (const key of Object.keys(row)) {
      const value = row[key]
      out[key] = value === null || value === undefined ? null : String(value)
    }
    return out
  })

  return { tableFound: true, missingColumns: [], rows: normalized }
}

export async function loadAlipayReconciliation(
  db: Db,
  period: string,
): Promise<AlipayReconciliationResult> {
  validatePeriod(period)
  const store = readSource(db, 'store-alipay-bill', period)
  const procurement = readSource(db, 'procurement-alipay-bill', period)
  return reconcileAlipay({ period, store, procurement })
}
