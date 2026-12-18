import { z, type ZodType } from 'zod'
import { parseJstRows, type JstColumnMapping } from '../../imports/jstParser'
import { readSheetRows } from '../../imports/sheet'
import type { ParamField, ParseInput, ParsedOutput } from '../types'

export interface JstItemParams {
  storeColumn: string
  orderNoColumn: string
  dateColumn: string
  amountColumn: string
  expenseColumn?: string
}

export const JST_PARAM_FIELDS: ParamField[] = [
  { key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺' },
  { key: 'orderNoColumn', label: '订单号列', kind: 'text', default: '订单编号' },
  { key: 'dateColumn', label: '日期列', kind: 'text', default: '订单日期' },
  { key: 'amountColumn', label: '金额列', kind: 'text', default: '实付金额' },
  { key: 'expenseColumn', label: '支出列（可空）', kind: 'text', default: '' },
]

export function jstParamsSchema(opts: { withExpense: boolean }): ZodType {
  const requiredFields = {
    storeColumn: z.string().trim().min(1, '店铺列不能为空').default('店铺'),
    orderNoColumn: z.string().trim().min(1, '订单号列不能为空').default('订单编号'),
    dateColumn: z.string().trim().min(1, '日期列不能为空').default('订单日期'),
    amountColumn: z.string().trim().min(1, '金额列不能为空').default('实付金额'),
  }
  if (opts.withExpense) {
    return z.object({
      ...requiredFields,
      expenseColumn: z.string().trim().default(''),
    })
  }
  return z.object(requiredFields)
}

export const PENDING_SCRIPT_MESSAGE = '聚水潭采集脚本尚未接入（待真实环境调试）'

export function pendingScript(itemName: string): string {
  const payload = {
    status: 'failed',
    message: `${PENDING_SCRIPT_MESSAGE}：${itemName}`,
    downloads: [],
  }
  return `console.log('__WB_RESULT__' + JSON.stringify(${JSON.stringify(payload)}))\n`
}

const REQUIRED_MAPPING_FIELDS: {
  key: 'storeColumn' | 'orderNoColumn' | 'dateColumn' | 'amountColumn'
  label: string
  defaultColumn: string
}[] = [
  { key: 'storeColumn', label: '店铺列', defaultColumn: '店铺' },
  { key: 'orderNoColumn', label: '订单号列', defaultColumn: '订单编号' },
  { key: 'dateColumn', label: '日期列', defaultColumn: '订单日期' },
  { key: 'amountColumn', label: '金额列', defaultColumn: '实付金额' },
]

function readParam(params: Record<string, unknown>, key: string, fallback: string): string {
  const value = params[key]
  if (value === undefined || value === null) return fallback.trim()
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function normalizeMapping(
  params: Record<string, unknown>,
  headers: Set<string>,
  withExpense: boolean,
): JstColumnMapping {
  const trimmed: JstColumnMapping = {
    storeColumn: '',
    orderNoColumn: '',
    dateColumn: '',
    amountColumn: '',
  }
  const missingRequired: string[] = []
  for (const field of REQUIRED_MAPPING_FIELDS) {
    const value = readParam(params, field.key, field.defaultColumn)
    trimmed[field.key] = value
    if (!value) missingRequired.push(field.label)
  }
  if (missingRequired.length > 0) {
    throw new Error(`列映射必填项不能为空：${missingRequired.join('、')}`)
  }
  if (withExpense) {
    const expenseColumn = readParam(params, 'expenseColumn', '')
    if (expenseColumn) trimmed.expenseColumn = expenseColumn
  }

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

export async function parseJstInput(
  input: ParseInput,
  opts: { datasetId: string; withExpense: boolean },
): Promise<ParsedOutput> {
  const rows = await readSheetRows(input.rawFile.path)
  const headers = new Set(Object.keys(rows[0] ?? {}))
  const mapping = normalizeMapping(input.params ?? {}, headers, opts.withExpense)
  const parsed = parseJstRows(rows, mapping)

  const outRows = parsed.records.map((record) => {
    const row: Record<string, unknown> = {
      store_name: record.storeName,
      order_no: record.orderNo,
      biz_date: record.bizDate,
      amount_cents: record.amountCents,
    }
    if (opts.withExpense) row.expense_cents = record.expenseCents
    row.raw_json = JSON.stringify(record.raw)
    return row
  })

  return {
    rows: [{ datasetId: opts.datasetId, rows: outRows }],
    errors: parsed.errors,
  }
}
