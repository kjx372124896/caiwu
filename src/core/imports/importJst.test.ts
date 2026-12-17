import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../db/database'
import { importJstRecords, type ImportJstInput } from './importJst'
import type { JstColumnMapping } from './jstParser'

const mapping: JstColumnMapping = {
  storeColumn: '店铺',
  orderNoColumn: '订单编号',
  dateColumn: '付款时间',
  amountColumn: '实付金额',
  expenseColumn: '运费',
}

const row = (overrides: Record<string, string | number | Date | null> = {}) => ({
  店铺: '联调店',
  订单编号: 'TB001',
  付款时间: '2026/11/3 10:05:00',
  实付金额: '1,234.50',
  运费: null,
  ...overrides,
})

function insertAccount(db: Db, id: string, type: string, name = id): void {
  db.prepare('INSERT INTO accounts (id, type, name, profile_dir, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    type,
    name,
    `dir-${id}`,
    new Date().toISOString(),
  )
}

function insertStore(db: Db, id: string, name: string, storeAccountId: string, jstAccountId: string | null): void {
  db.prepare(
    `INSERT INTO stores (id, name, store_account_id, jst_account_id, enabled, note, created_at)
     VALUES (?, ?, ?, ?, 1, '', ?)`,
  ).run(id, name, storeAccountId, jstAccountId, new Date().toISOString())
}

function insertRawFile(db: Db, id: string, source: string, parseStatus = 'pending'): void {
  db.prepare(
    `INSERT INTO raw_files
       (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
     VALUES (?, ?, ?, ?, '2026-11', 'account', 'acc-jst-1', ?, 1, ?, ?)`,
  ).run(id, `/raw/${id}.xlsx`, `sha-${id}`, source, `batch-${id}`, parseStatus, new Date().toISOString())
}

interface OrderRow {
  raw_file_id: string
  store_id: string
  order_no: string
  biz_date: string
  amount_cents: number
  expense_cents: number
  raw_json: string
}

function listOrders(db: Db): OrderRow[] {
  const rows = db
    .prepare(
      `SELECT raw_file_id, store_id, order_no, biz_date, amount_cents, expense_cents, raw_json
       FROM jst_orders ORDER BY id`,
    )
    .all() as Record<string, unknown>[]
  return rows.map((r) => ({
    raw_file_id: r.raw_file_id as string,
    store_id: r.store_id as string,
    order_no: r.order_no as string,
    biz_date: r.biz_date as string,
    amount_cents: Number(r.amount_cents),
    expense_cents: Number(r.expense_cents),
    raw_json: r.raw_json as string,
  }))
}

interface RefundRow {
  raw_file_id: string
  store_id: string
  order_no: string
  biz_date: string
  amount_cents: number
  raw_json: string
}

function listRefunds(db: Db): RefundRow[] {
  const rows = db
    .prepare(
      `SELECT raw_file_id, store_id, order_no, biz_date, amount_cents, raw_json
       FROM jst_refunds ORDER BY id`,
    )
    .all() as Record<string, unknown>[]
  return rows.map((r) => ({
    raw_file_id: r.raw_file_id as string,
    store_id: r.store_id as string,
    order_no: r.order_no as string,
    biz_date: r.biz_date as string,
    amount_cents: Number(r.amount_cents),
    raw_json: r.raw_json as string,
  }))
}

function parseStatus(db: Db, id: string): string {
  const row = db.prepare('SELECT parse_status FROM raw_files WHERE id = ?').get(id) as { parse_status: string }
  return row.parse_status
}

describe('importJstRecords', () => {
  let db: Db

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    insertAccount(db, 'acc-store-1', 'store', '联调店主账号')
    insertAccount(db, 'acc-jst-1', 'jst', '聚水潭账号')
    insertStore(db, 'store-1', '联调店', 'acc-store-1', 'acc-jst-1')
    insertRawFile(db, 'rf-order-1', 'jst_order')
    insertRawFile(db, 'rf-refund-1', 'jst_refund')
  })

  afterEach(() => {
    db.close()
  })

  const input = (overrides: Partial<ImportJstInput>): ImportJstInput => ({
    rawFileId: 'rf-order-1',
    kind: 'order',
    rows: [],
    mapping,
    ...overrides,
  })

  it('imports order rows with store_id, expense_cents and raw_json and marks the file done', () => {
    const rows = [
      row({ 运费: '8.00' }),
      row({ 订单编号: 'TB002', 付款时间: '2026-11-04', 实付金额: 20 }),
    ]

    const result = importJstRecords(db, input({ rows }))

    expect(result).toEqual({ inserted: 2, errors: [] })
    expect(listOrders(db)).toEqual([
      {
        raw_file_id: 'rf-order-1',
        store_id: 'store-1',
        order_no: 'TB001',
        biz_date: '2026-11-03',
        amount_cents: 123450,
        expense_cents: 800,
        raw_json: JSON.stringify(rows[0]),
      },
      {
        raw_file_id: 'rf-order-1',
        store_id: 'store-1',
        order_no: 'TB002',
        biz_date: '2026-11-04',
        amount_cents: 2000,
        expense_cents: 0,
        raw_json: JSON.stringify(rows[1]),
      },
    ])
    expect(parseStatus(db, 'rf-order-1')).toBe('done')
    expect(parseStatus(db, 'rf-refund-1')).toBe('pending')
  })

  it('matches store names with surrounding whitespace', () => {
    const rows = [row({ 店铺: '  联调店  ' })]

    const result = importJstRecords(db, input({ rows }))

    expect(result).toEqual({ inserted: 1, errors: [] })
    const orders = listOrders(db)
    expect(orders).toHaveLength(1)
    expect(orders[0].store_id).toBe('store-1')
    expect(orders[0].order_no).toBe('TB001')
    expect(orders[0].raw_json).toBe(JSON.stringify(rows[0]))
  })

  it('reports unknown stores and invalid rows as errors while still inserting valid rows', () => {
    const rows = [
      row({ 店铺: ' 不存在店 ', 订单编号: 'X1' }),
      row({ 订单编号: 'TB001' }),
      row({ 订单编号: 'TB002', 实付金额: 'bad' }),
      row({ 店铺: '也不存在', 订单编号: 'X2' }),
    ]

    const result = importJstRecords(db, input({ rows }))

    expect(result.inserted).toBe(1)
    expect(result.errors.map((e) => e.rowNumber)).toEqual([2, 4, 5])
    expect(result.errors[0].message).toContain('不存在店')
    expect(result.errors[1].message).toMatch(/amount/i)
    expect(result.errors[2].message).toContain('也不存在')
    expect(listOrders(db).map((o) => o.order_no)).toEqual(['TB001'])
    expect(parseStatus(db, 'rf-order-1')).toBe('done')
  })

  it('skips blank rows without errors and reports later rows at their true Excel row number', () => {
    const blank = { 店铺: null, 订单编号: null, 付款时间: null, 实付金额: null, 运费: null }
    const rows = [row(), blank, row({ 店铺: '不存在店', 订单编号: 'X1' })]

    const result = importJstRecords(db, input({ rows }))

    expect(result.inserted).toBe(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0].rowNumber).toBe(4)
    expect(result.errors[0].message).toContain('不存在店')
    expect(listOrders(db).map((o) => o.order_no)).toEqual(['TB001'])
  })

  it('imports refund rows into jst_refunds', () => {
    const rows = [row({ 订单编号: 'RF001', 付款时间: '2026-11-05', 实付金额: '8.80', 运费: '1.00' })]

    const result = importJstRecords(db, input({ rawFileId: 'rf-refund-1', kind: 'refund', rows }))

    expect(result).toEqual({ inserted: 1, errors: [] })
    expect(listRefunds(db)).toEqual([
      {
        raw_file_id: 'rf-refund-1',
        store_id: 'store-1',
        order_no: 'RF001',
        biz_date: '2026-11-05',
        amount_cents: 880,
        raw_json: JSON.stringify(rows[0]),
      },
    ])
    expect(listOrders(db)).toEqual([])
    expect(parseStatus(db, 'rf-refund-1')).toBe('done')
    expect(parseStatus(db, 'rf-order-1')).toBe('pending')
  })

  it('throws when the raw file source does not match the import kind', () => {
    const rows = [row()]

    expect(() =>
      importJstRecords(db, input({ rawFileId: 'rf-order-1', kind: 'refund', rows })),
    ).toThrow(/source/i)
    expect(() =>
      importJstRecords(db, input({ rawFileId: 'rf-refund-1', kind: 'order', rows })),
    ).toThrow(/source/i)
    expect(listOrders(db)).toEqual([])
    expect(listRefunds(db)).toEqual([])
    expect(parseStatus(db, 'rf-order-1')).toBe('pending')
    expect(parseStatus(db, 'rf-refund-1')).toBe('pending')
  })

  it('throws when the raw file does not exist', () => {
    expect(() => importJstRecords(db, input({ rawFileId: 'missing', rows: [row()] }))).toThrow(/raw file/i)
    expect(listOrders(db)).toEqual([])
  })

  it('rejects a mapping whose column is missing from the header and keeps previously parsed rows', () => {
    const rows = [row(), row({ 订单编号: 'TB002' })]
    importJstRecords(db, input({ rows }))
    expect(listOrders(db)).toHaveLength(2)
    expect(parseStatus(db, 'rf-order-1')).toBe('done')

    expect(() =>
      importJstRecords(db, input({ rows, mapping: { ...mapping, dateColumn: '下单时间' } })),
    ).toThrow('列映射中的列不存在于表头：下单时间')
    expect(listOrders(db).map((o) => o.order_no)).toEqual(['TB001', 'TB002'])
    expect(parseStatus(db, 'rf-order-1')).toBe('done')

    // The optional expense column is validated too when it is provided and non-empty.
    expect(() =>
      importJstRecords(db, input({ rows, mapping: { ...mapping, expenseColumn: '运费险' } })),
    ).toThrow('列映射中的列不存在于表头：运费险')
    expect(listOrders(db).map((o) => o.order_no)).toEqual(['TB001', 'TB002'])
    expect(parseStatus(db, 'rf-order-1')).toBe('done')
  })

  it('rejects empty required mapping fields before touching existing rows', () => {
    importJstRecords(db, input({ rows: [row()] }))

    expect(() =>
      importJstRecords(
        db,
        input({ rows: [row({ 订单编号: 'TB999' })], mapping: { ...mapping, orderNoColumn: '   ' } }),
      ),
    ).toThrow('列映射必填项不能为空：订单号列')
    expect(() =>
      importJstRecords(db, input({ rows: [row()], mapping: { ...mapping, amountColumn: '' } })),
    ).toThrow('列映射必填项不能为空：金额列')
    expect(listOrders(db).map((o) => o.order_no)).toEqual(['TB001'])
    expect(parseStatus(db, 'rf-order-1')).toBe('done')
  })

  it('rejects rows with no header keys', () => {
    expect(() => importJstRecords(db, input({ rows: [] }))).toThrow(/表头为空/)
    expect(() => importJstRecords(db, input({ rows: [{}] }))).toThrow(/表头为空/)
    expect(listOrders(db)).toEqual([])
    expect(parseStatus(db, 'rf-order-1')).toBe('pending')
  })

  it('re-importing the same rawFileId replaces its old rows without touching other files', () => {
    insertRawFile(db, 'rf-order-2', 'jst_order')
    importJstRecords(db, input({ rawFileId: 'rf-order-2', rows: [row({ 订单编号: 'OTHER-1' })] }))
    importJstRecords(
      db,
      input({
        rows: [row({ 订单编号: 'TB001' }), row({ 订单编号: 'TB002' })],
      }),
    )

    const second = importJstRecords(
      db,
      input({
        rows: [row({ 订单编号: 'TB001' }), row({ 订单编号: 'TB003' })],
      }),
    )

    expect(second).toEqual({ inserted: 2, errors: [] })
    const orders = listOrders(db)
    expect(orders.filter((o) => o.raw_file_id === 'rf-order-1').map((o) => o.order_no)).toEqual(['TB001', 'TB003'])
    expect(orders.filter((o) => o.raw_file_id === 'rf-order-2').map((o) => o.order_no)).toEqual(['OTHER-1'])
    expect(orders).toHaveLength(3)
    expect(parseStatus(db, 'rf-order-1')).toBe('done')
  })
})
