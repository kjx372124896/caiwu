import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../db/database'
import { MIGRATIONS } from '../db/schema'
import { createTestDb } from '../db/testDb'
import { getCollectionTableMeta, listCollectionTables, writeCollectionRows } from './tables'
import type { WriteCollectionRowsInput } from './tables'

let ctx: { db: Db; close(): void }

beforeAll(() => {
  ctx = createTestDb()
})

afterAll(() => {
  ctx.close()
})

const NOW = '2026-12-19T00:00:00.000Z'

const CHINESE_BUSINESS_TABLES = [
  '原始文件',
  '采集数据表',
  '采集数据表列',
  '支付宝账单账号映射',
]

const REMOVED_STATISTICS_TABLES = [
  '手工支付宝匹配',
  '手工支付宝匹配订单',
  '手工登记匹配',
  '手工登记匹配订单',
]

function tableNames(db: Db): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
  ).map((row) => row.name)
}

function physicalColumns(db: Db, tableName: string): string[] {
  return (
    db.prepare(`PRAGMA table_info("${tableName.replace(/"/g, '""')}")`).all() as {
      name: string
    }[]
  ).map((row) => row.name)
}

describe('local chinese business tables migration', () => {
  it('creates v13 chinese tables while keeping existing operational tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const names = tableNames(db)
    for (const table of CHINESE_BUSINESS_TABLES) expect(names).toContain(table)
    for (const table of REMOVED_STATISTICS_TABLES) expect(names).not.toContain(table)
    expect(names).toContain('accounts')
    expect(names).toContain('collection_runs')
    db.close()
  })

  it('upgrades a v12 file database without losing existing rows and is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-v12-'))
    const file = join(dir, 'data.db')
    try {
      let db = openDatabase(file)
      db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
      for (const migration of MIGRATIONS.filter((entry) => entry.version <= 12)) {
        db.exec(migration.sql)
        migration.up?.(db)
        db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
          migration.version,
          'x',
        )
      }
      db.prepare(
        `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
         VALUES ('cat-1', '聚水潭', 'jst', 1, 'x', 'x')`,
      ).run()
      db.prepare(
        `INSERT INTO accounts (id, category_id, name, profile_dir_name, created_at, updated_at)
         VALUES ('acc-1', 'cat-1', '老账号', 'jst-old', 'x', 'x')`,
      ).run()
      db.prepare(
        `INSERT INTO collection_bindings (item_id, category_id, account_ids_json, params_json, enabled, updated_at)
         VALUES ('jst-orders', 'cat-1', '["acc-1"]', '{"exportFields":"内部订单号"}', 1, 'x')`,
      ).run()
      db.close()

      // 第一次打开升级到最新版本
      db = openDatabase(file)
      migrate(db)
      migrate(db)
      expect(db.prepare('SELECT id, name FROM accounts WHERE id = ?').get('acc-1')).toEqual({
        id: 'acc-1',
        name: '老账号',
      })
      expect(
        db
          .prepare('SELECT item_id, params_json FROM collection_bindings WHERE item_id = ?')
          .get('jst-orders'),
      ).toEqual({ item_id: 'jst-orders', params_json: '{"exportFields":"内部订单号"}' })
      const names = tableNames(db)
      for (const table of CHINESE_BUSINESS_TABLES) expect(names).toContain(table)
      for (const table of REMOVED_STATISTICS_TABLES) expect(names).not.toContain(table)
      expect(
        db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(),
      ).toEqual({ version: 14 })
      db.close()

      // 第二次打开不重复执行迁移、不报错
      db = openDatabase(file)
      migrate(db)
      expect(db.prepare('SELECT name FROM accounts WHERE id = ?').get('acc-1')).toEqual({
        name: '老账号',
      })
      expect(
        db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(),
      ).toEqual({ version: 14 })
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function write(overrides: Partial<WriteCollectionRowsInput> = {}) {
  return writeCollectionRows(ctx.db, {
    itemId: 'jst-orders',
    tableName: '聚水潭订单明细',
    title: '聚水潭订单明细',
    rawFileId: 'rf-1',
    accountId: 'acc-1',
    period: '2026-11',
    now: NOW,
    rows: [],
    ...overrides,
  })
}

describe('local dynamic tables', () => {
  it('creates Chinese table, columns, metadata and text values', () => {
    const meta = write({
      rows: [
        { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, 备注: null, SKU: 'A1' },
        { 内部订单号: 2450609, 店铺名称: '测试店', 卖家实收: 0, 备注: '取消', SKU: 'A2' },
      ],
    })
    expect(meta.columns).toEqual([
      { 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '数字' },
      { 原始表头: '店铺名称', 物理列名: '店铺名称', 类型提示: '文本' },
      { 原始表头: '卖家实收', 物理列名: '卖家实收', 类型提示: '数字' },
      { 原始表头: '备注', 物理列名: '备注', 类型提示: '文本' },
      { 原始表头: 'SKU', 物理列名: '列1', 类型提示: '文本' },
    ])
    expect(physicalColumns(ctx.db, '聚水潭订单明细')).toEqual([
      '行序号', '原始文件编号', '账号编号', '账期', '内部订单号', '店铺名称', '卖家实收', '备注', '列1',
    ])
    const stored = ctx.db
      .prepare(
        `SELECT "原始表头","列序号","物理列名","类型提示" FROM "采集数据表列"
          WHERE "采集项编号" = ? ORDER BY "列序号"`,
      )
      .all('jst-orders') as Record<string, unknown>[]
    expect(stored.map((row) => ({ ...row }))).toEqual([
      { 原始表头: '内部订单号', 列序号: 1, 物理列名: '内部订单号', 类型提示: '数字' },
      { 原始表头: '店铺名称', 列序号: 2, 物理列名: '店铺名称', 类型提示: '文本' },
      { 原始表头: '卖家实收', 列序号: 3, 物理列名: '卖家实收', 类型提示: '数字' },
      { 原始表头: '备注', 列序号: 4, 物理列名: '备注', 类型提示: '文本' },
      { 原始表头: 'SKU', 列序号: 5, 物理列名: '列1', 类型提示: '文本' },
    ])
    const rows = ctx.db.prepare(`SELECT * FROM "聚水潭订单明细" ORDER BY "行序号"`).all()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      原始文件编号: 'rf-1',
      账号编号: 'acc-1',
      账期: '2026-11',
      内部订单号: '2450750',
      店铺名称: '联调店',
      卖家实收: '12.5',
      备注: null,
      列1: 'A1',
    })
    expect(rows[1]).toMatchObject({
      内部订单号: '2450609',
      店铺名称: '测试店',
      卖家实收: '0',
      备注: '取消',
      列1: 'A2',
    })

    expect(getCollectionTableMeta(ctx.db, 'jst-orders')).toEqual(meta)
    expect(listCollectionTables(ctx.db)).toEqual([meta])
  })

  it('maps headers that collide with system columns or table name to 列N', () => {
    const meta = write({
      itemId: 'alibaba-orders',
      tableName: '阿里巴巴订单明细',
      title: '阿里巴巴订单明细',
      rawFileId: 'rf-ali',
      rows: [{ 账期: '2026-11', 阿里巴巴订单明细: '应映射', 内部订单号: 'A-1' }],
    })
    expect(meta.columns).toEqual([
      { 原始表头: '账期', 物理列名: '列1', 类型提示: '文本' },
      { 原始表头: '阿里巴巴订单明细', 物理列名: '列2', 类型提示: '文本' },
      { 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '文本' },
    ])
    const row = ctx.db
      .prepare(`SELECT "原始文件编号","账期","列1","列2","内部订单号" FROM "阿里巴巴订单明细"`)
      .get()
    expect(row).toMatchObject({ 原始文件编号: 'rf-ali', 账期: '2026-11', 列1: '2026-11', 列2: '应映射', 内部订单号: 'A-1' })
  })

  it('creates fixed columns even when there are no rows', () => {
    const meta = write({
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rows: [],
      fixedColumns: ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额'],
    })
    expect(meta.columns.map((column) => column.原始表头)).toEqual([
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])
    expect(physicalColumns(ctx.db, '采购登记明细')).toEqual([
      '行序号', '原始文件编号', '账号编号', '账期',
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])

    const withRows = write({
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rawFileId: 'rf-wps',
      rows: [{ 店铺: '店铺一号', 日期: '2026-11-02', 子订单编号: 'SO-1', 采购单号: 'PO-1', 登记采购金额: '10', 登记退款金额: '0' }],
      fixedColumns: ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额'],
    })
    expect(withRows.columns.map((column) => column.原始表头)).toEqual([
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])
  })

  it('creates indexes on raw file id and period for dynamic tables', () => {
    write({ rows: [] })
    const indexes = ctx.db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
      .all('聚水潭订单明细') as { name: string; sql: string }[]
    expect(indexes).toHaveLength(2)
    expect(indexes.some((index) => index.sql.includes('("原始文件编号")'))).toBe(true)
    expect(indexes.some((index) => index.sql.includes('("账期")'))).toBe(true)
    expect(indexes.every((index) => /[\u4e00-\u9fff]/.test(index.name))).toBe(true)
  })

  it('replaces rows for the same rawFileId and appends new columns for new headers', () => {
    write({
      rawFileId: 'rf-1',
      rows: [
        { 内部订单号: 1, 店铺名称: '联调店', 卖家实收: 1, 备注: null, SKU: 'B1' },
        { 内部订单号: 2, 店铺名称: '联调店', 卖家实收: 2, 备注: null, SKU: 'B2' },
        { 内部订单号: 3, 店铺名称: '联调店', 卖家实收: 3, 备注: null, SKU: 'B3' },
      ],
    })
    let rows = ctx.db
      .prepare(`SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`)
      .all('rf-1')
    expect(rows).toHaveLength(3)

    write({
      rawFileId: 'rf-1',
      rows: [{ 内部订单号: 9, 店铺名称: '联调店', 卖家实收: 9, 备注: null, SKU: 'C1' }],
    })
    rows = ctx.db
      .prepare(`SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`)
      .all('rf-1')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ 内部订单号: '9', 列1: 'C1' })

    const updated = write({
      rawFileId: 'rf-2',
      rows: [
        { 内部订单号: 10, 店铺名称: '测试店', 卖家实收: 20, 备注: null, SKU: 'D1', 买家实付金额: 25 },
      ],
    })
    expect(updated.columns.map((column) => column.原始表头)).toEqual([
      '内部订单号', '店铺名称', '卖家实收', '备注', 'SKU', '买家实付金额',
    ])
    expect(physicalColumns(ctx.db, '聚水潭订单明细')).toEqual([
      '行序号', '原始文件编号', '账号编号', '账期',
      '内部订单号', '店铺名称', '卖家实收', '备注', '列1', '买家实付金额',
    ])
    const colMeta = ctx.db
      .prepare(
        `SELECT "原始表头","物理列名" FROM "采集数据表列"
          WHERE "采集项编号" = ? ORDER BY "列序号"`,
      )
      .all('jst-orders') as Record<string, unknown>[]
    expect(colMeta).toHaveLength(6)
    const all = ctx.db.prepare(`SELECT * FROM "聚水潭订单明细" ORDER BY "行序号"`).all()
    expect(all).toHaveLength(2)
  })

  it('rejects invalid table names and mismatched table names', () => {
    expect(() => write({ tableName: 'jst_orders_data' })).toThrow('数据表名不合法')
    expect(() => write({ tableName: '..' })).toThrow('数据表名不合法')
    expect(() => write({ itemId: 'jst-orders', tableName: '其他表', title: '其他' })).toThrow(
      '数据表配置不一致',
    )
  })
})
