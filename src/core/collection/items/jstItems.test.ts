import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatasetRegistry } from '../../data/datasets'
import { type Db, migrate, openDatabase } from '../../db/database'
import { importRawFile, type RawFile } from '../../imports/rawFiles'
import { createCollectionRegistry } from '../registry'
import { parseResultMarker } from '../runtime'
import type { CollectionItem, ParseInput, ScriptContext } from '../types'
import { BUILTIN_COLLECTION_ITEMS, BUILTIN_DATASETS } from './index'
import { jstOrdersItem } from './jstOrders'
import { jstRefundsItem } from './jstRefunds'
import {
  JST_PARAM_FIELDS,
  PENDING_SCRIPT_MESSAGE,
  jstParamsSchema,
  pendingScript,
} from './jstShared'

let dir: string
let db: Db
let rawRoot: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jst-items-'))
  rawRoot = join(dir, 'raw')
  db = openDatabase(':memory:')
  migrate(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

async function writeWorkbook(name: string, rows: (string | number | null)[][]): Promise<string> {
  const file = join(dir, name)
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  for (const row of rows) ws.addRow(row)
  await wb.xlsx.writeFile(file)
  return file
}

function importFile(file: string, source: string, period = '2026-11'): RawFile {
  return importRawFile(db, {
    sourceFile: file,
    rawRoot,
    source,
    period,
    ownerType: 'account',
    ownerId: 'acc1',
  })
}

function defaultParams(item: CollectionItem): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of item.paramFields) out[field.key] = field.default
  return out
}

function parseInput(rawFile: RawFile, params: Record<string, unknown>): ParseInput {
  return { rawFile, period: '2026-11', accountId: 'acc1', params, log: () => {} }
}

async function parseOrders(
  rawFile: RawFile,
  overrides: Record<string, unknown> = {},
): Promise<ReturnType<NonNullable<CollectionItem['parse']>>> {
  // expenseColumn 默认为 ''（可空）；这里显式映射到「支出」列以验证支出解析。
  const params = { ...defaultParams(jstOrdersItem), expenseColumn: '支出', ...overrides }
  return jstOrdersItem.parse!(parseInput(rawFile, params))
}

async function parseRefunds(
  rawFile: RawFile,
  overrides: Record<string, unknown> = {},
): Promise<ReturnType<NonNullable<CollectionItem['parse']>>> {
  const params = { ...defaultParams(jstRefundsItem), ...overrides }
  return jstRefundsItem.parse!(parseInput(rawFile, params))
}

const ORDER_HEADER = ['店铺', '订单编号', '订单日期', '实付金额', '支出']

describe('jstOrdersItem', () => {
  it('exposes item metadata, dataset and param fields', () => {
    expect(jstOrdersItem.id).toBe('jst-orders')
    expect(jstOrdersItem.name).toBe('聚水潭-订单明细')
    expect(jstOrdersItem.categoryHint).toBe('聚水潭')
    expect(jstOrdersItem.description).toBeTruthy()
    expect(jstOrdersItem.paramFields).toBe(JST_PARAM_FIELDS)
    expect(jstOrdersItem.datasets).toEqual([
      {
        id: 'jst-orders',
        title: '聚水潭订单明细',
        itemId: 'jst-orders',
        table: 'jst_orders',
        columns: [
          { key: 'store_name', label: '店铺', kind: 'text' },
          { key: 'order_no', label: '订单号', kind: 'text' },
          { key: 'biz_date', label: '业务日期', kind: 'date' },
          { key: 'amount_cents', label: '金额', kind: 'money' },
          { key: 'expense_cents', label: '支出', kind: 'money' },
        ],
      },
    ])
  })

  it('parses order rows into the jst-orders dataset', async () => {
    const file = await writeWorkbook('order.xlsx', [
      ORDER_HEADER,
      ['联调店', 'A1', '2026-11-01', 100, 10],
      ['  测试店  ', 'A2', '2026-11-02', 25.5, ''],
    ])
    const rawFile = importFile(file, 'jst-orders')

    const out = await parseOrders(rawFile)

    expect(out.rows).toHaveLength(1)
    expect(out.rows[0].datasetId).toBe('jst-orders')
    const rows = out.rows[0].rows
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      store_name: '联调店',
      order_no: 'A1',
      biz_date: '2026-11-01',
      amount_cents: 10000,
      expense_cents: 1000,
    })
    expect(rows[1]).toMatchObject({
      store_name: '测试店',
      order_no: 'A2',
      biz_date: '2026-11-02',
      amount_cents: 2550,
      expense_cents: 0,
    })
    expect(typeof rows[0].raw_json).toBe('string')
    expect(typeof rows[1].raw_json).toBe('string')
    expect(JSON.parse(rows[0].raw_json as string)).toMatchObject({ 店铺: '联调店', 订单编号: 'A1' })
    expect(JSON.parse(rows[1].raw_json as string)).toMatchObject({ 店铺: '测试店', 订单编号: 'A2' })
    expect(out.errors).toEqual([])
  })

  it('omits the expense column when expenseColumn is empty and parses expense_cents as 0', async () => {
    const file = await writeWorkbook('order-no-expense.xlsx', [
      ORDER_HEADER,
      ['联调店', 'A1', '2026-11-01', 100, 10],
    ])
    const rawFile = importFile(file, 'jst-orders')

    const out = await parseOrders(rawFile, { expenseColumn: '' })

    expect(out.errors).toEqual([])
    expect(out.rows[0].rows).toHaveLength(1)
    expect(out.rows[0].rows[0].expense_cents).toBe(0)
  })

  it('keeps valid rows and reports error rowNumber as the Excel row number', async () => {
    const file = await writeWorkbook('order-invalid.xlsx', [
      ORDER_HEADER,
      ['联调店', 'A1', '2026-11-01', 100, 10],
      ['联调店', 'A2', '2026-11-02', 'abc', 5],
      ['联调店', 'A3', '2026-11-03', 50, 0],
    ])
    const rawFile = importFile(file, 'jst-orders')

    const out = await parseOrders(rawFile)

    expect(out.errors).toHaveLength(1)
    expect(out.errors[0].rowNumber).toBe(3)
    expect(out.errors[0].message).toMatch(/invalid amount/)
    const rows = out.rows[0].rows
    expect(rows.map((row) => row.order_no)).toEqual(['A1', 'A3'])
  })

  it('throws when a mapped column is missing from the header', async () => {
    const file = await writeWorkbook('order-missing-col.xlsx', [
      ORDER_HEADER,
      ['联调店', 'A1', '2026-11-01', 100, 10],
    ])
    const rawFile = importFile(file, 'jst-orders')

    await expect(parseOrders(rawFile, { amountColumn: '不存在' })).rejects.toThrow(
      '列映射中的列不存在于表头：不存在',
    )
    await expect(parseOrders(rawFile, { expenseColumn: '不存在支出' })).rejects.toThrow(
      /列映射中的列不存在于表头/,
    )
  })

  it('throws when required mapping fields are empty after trimming', async () => {
    const file = await writeWorkbook('order-empty-mapping.xlsx', [
      ORDER_HEADER,
      ['联调店', 'A1', '2026-11-01', 100, 10],
    ])
    const rawFile = importFile(file, 'jst-orders')

    await expect(
      parseOrders(rawFile, { storeColumn: '  ', orderNoColumn: '' }),
    ).rejects.toThrow('列映射必填项不能为空：店铺列、订单号列')
    await expect(parseOrders(rawFile, { amountColumn: '   ' })).rejects.toThrow(
      '列映射必填项不能为空：金额列',
    )
  })

  it('throws when the header row is empty', async () => {
    const file = await writeWorkbook('order-empty-header.xlsx', [[], ['联调店', 'A1', '2026-11-01', 100, 10]])
    const rawFile = importFile(file, 'jst-orders')

    await expect(parseOrders(rawFile)).rejects.toThrow(
      '表头为空，无法导入：请检查工作表第 1 行是否包含表头',
    )
  })
})

describe('jstRefundsItem', () => {
  it('exposes item metadata, dataset and four param fields', () => {
    expect(jstRefundsItem.id).toBe('jst-refunds')
    expect(jstRefundsItem.name).toBe('聚水潭-售后明细')
    expect(jstRefundsItem.categoryHint).toBe('聚水潭')
    expect(jstRefundsItem.description).toBeTruthy()
    expect(jstRefundsItem.paramFields.map((field) => field.key)).toEqual([
      'storeColumn',
      'orderNoColumn',
      'dateColumn',
      'amountColumn',
    ])
    expect(jstRefundsItem.datasets).toEqual([
      {
        id: 'jst-refunds',
        title: '聚水潭售后明细',
        itemId: 'jst-refunds',
        table: 'jst_refunds',
        columns: [
          { key: 'store_name', label: '店铺', kind: 'text' },
          { key: 'order_no', label: '订单号', kind: 'text' },
          { key: 'biz_date', label: '业务日期', kind: 'date' },
          { key: 'amount_cents', label: '退款金额', kind: 'money' },
        ],
      },
    ])
  })

  it('parses refund rows without an expense_cents key', async () => {
    const file = await writeWorkbook('refund.xlsx', [
      ['店铺', '订单编号', '订单日期', '退款金额'],
      ['联调店', 'R1', '2026-11-03', 8.5],
    ])
    const rawFile = importFile(file, 'jst-refunds')

    const out = await parseRefunds(rawFile, { amountColumn: '退款金额', expenseColumn: '' })

    expect(out.rows).toHaveLength(1)
    expect(out.rows[0].datasetId).toBe('jst-refunds')
    const rows = out.rows[0].rows
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      store_name: '联调店',
      order_no: 'R1',
      biz_date: '2026-11-03',
      amount_cents: 850,
    })
    expect('expense_cents' in rows[0]).toBe(false)
    expect(JSON.parse(rows[0].raw_json as string)).toMatchObject({ 店铺: '联调店', 退款金额: 8.5 })
    expect(out.errors).toEqual([])
  })

  it('throws when the default amount column is not in the refund header', async () => {
    const file = await writeWorkbook('refund-missing-amount.xlsx', [
      ['店铺', '订单编号', '订单日期', '退款金额'],
      ['联调店', 'R1', '2026-11-03', 8.5],
    ])
    const rawFile = importFile(file, 'jst-refunds')

    await expect(parseRefunds(rawFile)).rejects.toThrow('列映射中的列不存在于表头：实付金额')
  })
})

describe('jstShared', () => {
  it('exposes default param fields and schema defaults', () => {
    expect(JST_PARAM_FIELDS.map((field) => [field.key, field.label, field.kind, field.default])).toEqual([
      ['storeColumn', '店铺列', 'text', '店铺'],
      ['orderNoColumn', '订单号列', 'text', '订单编号'],
      ['dateColumn', '日期列', 'text', '订单日期'],
      ['amountColumn', '金额列', 'text', '实付金额'],
      ['expenseColumn', '支出列（可空）', 'text', ''],
    ])

    expect(jstParamsSchema({ withExpense: true }).parse({})).toEqual({
      storeColumn: '店铺',
      orderNoColumn: '订单编号',
      dateColumn: '订单日期',
      amountColumn: '实付金额',
      expenseColumn: '',
    })
    expect(jstParamsSchema({ withExpense: false }).parse({})).toEqual({
      storeColumn: '店铺',
      orderNoColumn: '订单编号',
      dateColumn: '订单日期',
      amountColumn: '实付金额',
    })
    expect(jstParamsSchema({ withExpense: true }).parse({ expenseColumn: '  支出  ' })).toMatchObject({
      expenseColumn: '支出',
    })
    expect(jstParamsSchema({ withExpense: true }).safeParse({ amountColumn: '   ' }).success).toBe(false)
    expect(jstParamsSchema({ withExpense: true }).safeParse({ orderNoColumn: '' }).success).toBe(false)
  })

  it('builds a placeholder script that reports failed via the result marker', () => {
    const script = pendingScript('聚水潭-订单明细')
    expect(script).toContain('__WB_RESULT__')
    expect(script).toContain('status')
    expect(script).toContain('failed')

    const lines: string[] = []
    new Function('console', script)({ log: (line: string) => lines.push(line) })
    expect(parseResultMarker(lines.join('\n'))).toEqual({
      status: 'failed',
      message: `${PENDING_SCRIPT_MESSAGE}：聚水潭-订单明细`,
      downloads: [],
    })
  })

  it('buildScript on both items returns the placeholder script', () => {
    const ctx = {} as ScriptContext
    const ordersScript = jstOrdersItem.buildScript(ctx)
    expect(ordersScript).toContain('__WB_RESULT__')
    expect(ordersScript).toContain('status')
    expect(ordersScript).toContain('failed')

    const lines: string[] = []
    new Function('console', jstRefundsItem.buildScript(ctx))({
      log: (line: string) => lines.push(line),
    })
    expect(parseResultMarker(lines.join('\n'))).toEqual({
      status: 'failed',
      message: `${PENDING_SCRIPT_MESSAGE}：聚水潭-售后明细`,
      downloads: [],
    })
  })
})

describe('built-in collection items and datasets', () => {
  it('exports both items and both dataset defs', () => {
    expect(BUILTIN_COLLECTION_ITEMS).toEqual([jstOrdersItem, jstRefundsItem])
    expect(BUILTIN_DATASETS.map((def) => def.id)).toEqual(['jst-orders', 'jst-refunds'])
  })

  it('registers into the collection and dataset registries without throwing', () => {
    const items = createCollectionRegistry()
    for (const item of BUILTIN_COLLECTION_ITEMS) items.register(item)
    expect(items.list().map((item) => item.id)).toEqual(['jst-orders', 'jst-refunds'])
    expect(items.get('jst-orders')).toBe(jstOrdersItem)
    expect(items.get('jst-refunds')).toBe(jstRefundsItem)

    const datasets = createDatasetRegistry()
    for (const def of BUILTIN_DATASETS) datasets.register(def)
    expect(datasets.list().map((def) => def.id)).toEqual(['jst-orders', 'jst-refunds'])
    expect(datasets.get('jst-orders').table).toBe('jst_orders')
    expect(datasets.get('jst-refunds').table).toBe('jst_refunds')
  })
})
