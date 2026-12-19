import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Db, migrate, openDatabase } from '../db/database'
import {
  getCollectionTableMeta,
  listCollectionTables,
  parseJsonRows,
  quoteIdent,
  writeCollectionRows,
} from './tables'

const T0 = '2026-12-18T10:00:00.000Z'

let db: Db

beforeEach(() => {
  db = openDatabase(':memory:')
  migrate(db)
})

afterEach(() => {
  db.close()
})

function write(
  overrides: Partial<Parameters<typeof writeCollectionRows>[1]> & { rows: Record<string, unknown>[] },
) {
  return writeCollectionRows(db, {
    itemId: 'demo',
    tableName: 'demo_data',
    title: '演示数据',
    rawFileId: 'rf-1',
    accountId: 'acc-1',
    period: '2026-11',
    now: T0,
    ...overrides,
  })
}

describe('collection tables migration', () => {
  it('creates collection_item_tables metadata table in migration v5', () => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'collection_item_tables'")
      .get() as { name: string } | undefined
    expect(row?.name).toBe('collection_item_tables')
  })
})

describe('writeCollectionRows', () => {
  it('creates a table with system and raw field columns and keeps values as-is', () => {
    const meta = write({
      rows: [
        { 内部订单号: 2450750, 店铺: '乌琦商行（赖晓辉）', 金额: 5.5, 备注: null, 是否特殊单: '否' },
        { 内部订单号: 2450609, 店铺: 'hongjiangchi（赖晓辉）', 金额: 0, 备注: '取消' },
      ],
    })

    expect(meta).toEqual({
      itemId: 'demo',
      tableName: 'demo_data',
      title: '演示数据',
      columns: ['内部订单号', '店铺', '金额', '备注', '是否特殊单'],
      updatedAt: T0,
    })
    expect(getCollectionTableMeta(db, 'demo')).toEqual(meta)
    expect(listCollectionTables(db)).toEqual([meta])

    const columns = db
      .prepare(`PRAGMA table_info(${quoteIdent('demo_data')})`)
      .all() as { name: string }[]
    expect(columns.map((c) => c.name)).toEqual([
      '_wb_row_id',
      '_wb_raw_file_id',
      '_wb_account_id',
      '_wb_period',
      '内部订单号',
      '店铺',
      '金额',
      '备注',
      '是否特殊单',
    ])

    const rows = db
      .prepare(
        `SELECT "_wb_raw_file_id" AS rf, "_wb_account_id" AS acc, "_wb_period" AS period,
                "内部订单号" AS oid, "店铺" AS store, "金额" AS amount, "备注" AS note
         FROM "demo_data" ORDER BY "_wb_row_id"`,
      )
      .all() as Record<string, unknown>[]
    expect(rows).toEqual([
      {
        rf: 'rf-1',
        acc: 'acc-1',
        period: '2026-11',
        oid: 2450750,
        store: '乌琦商行（赖晓辉）',
        amount: 5.5,
        note: null,
      },
      {
        rf: 'rf-1',
        acc: 'acc-1',
        period: '2026-11',
        oid: 2450609,
        store: 'hongjiangchi（赖晓辉）',
        amount: 0,
        note: '取消',
      },
    ])
  })

  it('adds new columns on later writes, keeps old rows and preserves column order', () => {
    write({ rows: [{ 店铺: '店A', 数量: 1 }] })
    const meta = write({
      rawFileId: 'rf-2',
      now: '2026-12-18T11:00:00.000Z',
      rows: [{ 店铺: '店B', 新字段: 'x' }],
    })

    expect(meta.columns).toEqual(['店铺', '数量', '新字段'])
    expect(meta.updatedAt).toBe('2026-12-18T11:00:00.000Z')

    const rows = db
      .prepare(`SELECT "_wb_raw_file_id" AS rf, "店铺" AS store, "数量" AS qty, "新字段" AS extra FROM "demo_data" ORDER BY "_wb_row_id"`)
      .all() as Record<string, unknown>[]
    expect(rows).toEqual([
      { rf: 'rf-1', store: '店A', qty: 1, extra: null },
      { rf: 'rf-2', store: '店B', qty: null, extra: 'x' },
    ])
  })

  it('replaces rows for the same raw file instead of duplicating them', () => {
    write({ rows: [{ 店铺: '旧', 数量: 1 }, { 店铺: '旧2', 数量: 2 }] })
    write({ rows: [{ 店铺: '新', 数量: 3 }] })

    const rows = db.prepare(`SELECT "店铺" AS store, "数量" AS qty FROM "demo_data"`).all()
    expect(rows).toEqual([{ store: '新', qty: 3 }])
  })

  it('stores booleans and objects safely', () => {
    write({ rows: [{ 标记: true, 嵌套: { a: 1 }, 列表: [1, 2] }] })
    const row = db
      .prepare(`SELECT "标记" AS flag, "嵌套" AS nested, "列表" AS list FROM "demo_data"`)
      .get() as Record<string, unknown>
    expect(row).toEqual({ flag: 1, nested: '{"a":1}', list: '[1,2]' })
  })

  it('quotes column names containing double quotes', () => {
    const meta = write({ rows: [{ 'a"b': 'value', '带 空格': 2 }] })
    expect(meta.columns).toEqual(['a"b', '带 空格'])
    const row = db
      .prepare(`SELECT ${quoteIdent('a"b')} AS q, ${quoteIdent('带 空格')} AS s FROM "demo_data"`)
      .get() as Record<string, unknown>
    expect(row).toEqual({ q: 'value', s: 2 })
  })

  it('accepts an empty row array and still records metadata', () => {
    const meta = write({ rows: [] })
    expect(meta.columns).toEqual([])
    const count = db.prepare(`SELECT COUNT(*) AS n FROM "demo_data"`).get() as { n: number }
    expect(Number(count.n)).toBe(0)
  })

  it('rejects unsafe table names', () => {
    expect(() => write({ tableName: 'Demo; DROP TABLE raw_files', rows: [] })).toThrow(/数据表名不合法/)
  })
})

describe('parseJsonRows', () => {
  it('parses an array of objects and reports non-object entries as row errors', () => {
    const out = parseJsonRows(
      JSON.stringify([
        { a: 1 },
        'nope',
        null,
        [1, 2],
        { b: null, c: '中文' },
      ]),
    )
    expect(out.rows).toEqual([{ a: 1 }, { b: null, c: '中文' }])
    expect(out.errors).toEqual([
      { rowNumber: 2, message: '不是对象' },
      { rowNumber: 3, message: '不是对象' },
      { rowNumber: 4, message: '不是对象' },
    ])
  })

  it('rejects non-array roots and invalid JSON', () => {
    expect(() => parseJsonRows('{}')).toThrow('JSON 内容不是对象数组')
    expect(() => parseJsonRows('not json')).toThrow(/JSON 解析失败/)
  })
})
