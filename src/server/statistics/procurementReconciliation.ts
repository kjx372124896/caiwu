import {
  reconcileProcurement,
  type ProcurementReconciliationResult,
  type ReconciliationRawRow,
  type ReconciliationSourceInput,
} from '../../core/statistics/procurementReconciliation'
import { getCollectionTableMeta } from '../data/tables'
import { quoteIdent, type PgDb } from '../db/pgDb'
import { ValidationError } from '../httpError'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

const ALIPAY_REQUIRED = [
  '账号编号',
  '账务流水号',
  '业务流水号',
  '商户订单号',
  '商品名称',
  '发生时间',
  '收入金额（+元）',
  '支出金额（-元）',
  '业务类型',
  '备注',
]
const ALIPAY_OPTIONAL = ['账号名称']
const ALIBABA_REQUIRED = ['订单编号', '实付款(元)', '订单状态', '订单付款时间']
const ALIBABA_OPTIONAL = ['货品标题']
const WPS_REQUIRED = ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额']

async function readDynamicSource(
  db: PgDb,
  itemId: string,
  period: string,
  requiredColumns: string[],
  optionalColumns: string[],
): Promise<ReconciliationSourceInput> {
  const meta = await getCollectionTableMeta(db, itemId)
  if (!meta) return { tableFound: false, missingColumns: [], rows: [] }

  const physicalByHeader = new Map(
    meta.columns.map((column) => [column.原始表头, column.物理列名]),
  )
  const missingColumns = requiredColumns.filter(
    (column) => column !== '账号编号' && !physicalByHeader.has(column),
  )
  if (missingColumns.length > 0) {
    return { tableFound: true, missingColumns, rows: [] }
  }

  const selectParts: string[] = []
  for (const column of [...requiredColumns, ...optionalColumns]) {
    if (physicalByHeader.has(column)) {
      selectParts.push(
        `t.${quoteIdent(physicalByHeader.get(column) as string)} AS ${quoteIdent(column)}`,
      )
    } else if (column === '账号编号') {
      selectParts.push('t."账号编号" AS "账号编号"')
    } else {
      selectParts.push(`NULL::text AS ${quoteIdent(column)}`)
    }
  }

  const rows = await db.queryRows<Record<string, unknown>>(
    `SELECT ${selectParts.join(', ')}
       FROM ${quoteIdent(meta.tableName)} t
       JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
      WHERE rf."是否当前" = true AND t."账期" = $1`,
    [period],
  )

  const normalized: ReconciliationRawRow[] = rows.map((row) => {
    const out: ReconciliationRawRow = {}
    for (const key of Object.keys(row)) {
      const value = row[key]
      out[key] = value === null || value === undefined ? null : String(value)
    }
    return out
  })

  return { tableFound: true, missingColumns: [], rows: normalized }
}

export async function loadProcurementReconciliation(
  db: PgDb,
  period: string,
): Promise<ProcurementReconciliationResult> {
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new ValidationError(`无效的账期 period：${String(period)}`)
  }
  const [procurementAlipay, alibabaOrders, purchaseRegistration] = await Promise.all([
    readDynamicSource(
      db,
      'procurement-alipay-bill',
      period,
      ALIPAY_REQUIRED,
      ALIPAY_OPTIONAL,
    ),
    readDynamicSource(db, 'alibaba-orders', period, ALIBABA_REQUIRED, ALIBABA_OPTIONAL),
    readDynamicSource(db, 'wps-purchase-registration', period, WPS_REQUIRED, []),
  ])
  return reconcileProcurement({
    period,
    procurementAlipay,
    alibabaOrders,
    purchaseRegistration,
  })
}
