import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestPgDb } from '../db/testDb'
import { getCollectionTableMeta, listCollectionTables, writeCollectionRows } from './tables'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>

beforeAll(async () => {
  ctx = await createTestPgDb()
})

afterAll(async () => {
  await ctx.cleanup()
})

const NOW = '2026-12-19T00:00:00.000Z'

function write(overrides: Partial<Parameters<typeof writeCollectionRows>[1]> = {}) {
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

describe('server dynamic tables', () => {
  it('creates Chinese table, columns, metadata and text values', async () => {
    const meta = await write({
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
    const cols = await ctx.db.queryRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = '聚水潭订单明细'
        ORDER BY ordinal_position`,
    )
    expect(cols.map((c) => c.column_name)).toEqual([
      '行序号', '原始文件编号', '账号编号', '账期', '内部订单号', '店铺名称', '卖家实收', '备注', '列1',
    ])
    const rows = await ctx.db.queryRows(`SELECT * FROM "聚水潭订单明细" ORDER BY "行序号"`)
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
    expect(rows).toHaveLength(2)

    expect(await getCollectionTableMeta(ctx.db, 'jst-orders')).toEqual(meta)
    expect(await listCollectionTables(ctx.db)).toEqual([meta])
  })

  it('creates fixed columns even when there are no rows', async () => {
    const meta = await write({
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rows: [],
      fixedColumns: ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额'],
    })
    expect(meta.columns.map((column) => column.原始表头)).toEqual([
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])
    const cols = await ctx.db.queryRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = '采购登记明细'
        ORDER BY ordinal_position`,
    )
    expect(cols.map((c) => c.column_name)).toEqual([
      '行序号', '原始文件编号', '账号编号', '账期',
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])

    const withRows = await write({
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

  it('creates indexes on raw file id and period for dynamic tables', async () => {
    await write({ rows: [] })
    const indexes = await ctx.db.queryRows<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = '聚水潭订单明细'`,
    )
    const definitions = indexes.map((index) => index.indexdef)
    expect(definitions.some((def) => def.includes('("原始文件编号")'))).toBe(true)
    expect(definitions.some((def) => def.includes('("账期")'))).toBe(true)
    expect(indexes.every((index) => /[\u4e00-\u9fff]/.test(index.indexname))).toBe(true)
  })

  it('replaces rows for the same rawFileId and appends new columns for new headers', async () => {
    await write({
      rawFileId: 'rf-1',
      rows: [
        { 内部订单号: 1, 店铺名称: '联调店', 卖家实收: 1, 备注: null, SKU: 'B1' },
        { 内部订单号: 2, 店铺名称: '联调店', 卖家实收: 2, 备注: null, SKU: 'B2' },
        { 内部订单号: 3, 店铺名称: '联调店', 卖家实收: 3, 备注: null, SKU: 'B3' },
      ],
    })
    let rows = await ctx.db.queryRows(`SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = 'rf-1'`)
    expect(rows).toHaveLength(3)

    await write({
      rawFileId: 'rf-1',
      rows: [{ 内部订单号: 9, 店铺名称: '联调店', 卖家实收: 9, 备注: null, SKU: 'C1' }],
    })
    rows = await ctx.db.queryRows(`SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = 'rf-1'`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ 内部订单号: '9', 列1: 'C1' })

    const updated = await write({
      rawFileId: 'rf-2',
      rows: [
        { 内部订单号: 10, 店铺名称: '测试店', 卖家实收: 20, 备注: null, SKU: 'D1', 买家实付金额: 25 },
      ],
    })
    expect(updated.columns.map((c) => c.原始表头)).toEqual([
      '内部订单号', '店铺名称', '卖家实收', '备注', 'SKU', '买家实付金额',
    ])
    const cols = await ctx.db.queryRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = '聚水潭订单明细'`,
    )
    expect(cols.map((c) => c.column_name)).toContain('买家实付金额')
    const colMeta = await ctx.db.queryRows<{ 原始表头: string; 物理列名: string }>(
      `SELECT "原始表头","物理列名" FROM "采集数据表列" WHERE "采集项编号" = 'jst-orders' ORDER BY "列序号"`,
    )
    expect(colMeta).toHaveLength(6)
    const all = await ctx.db.queryRows(`SELECT * FROM "聚水潭订单明细" ORDER BY "行序号"`)
    expect(all).toHaveLength(2)
  })

  it('rejects invalid table names and mismatched table names', async () => {
    await expect(write({ tableName: 'jst_orders_data' })).rejects.toThrow('数据表名不合法')
    await expect(
      write({ itemId: 'jst-orders', tableName: '其他表', title: '其他' }),
    ).rejects.toThrow('数据表配置不一致')
  })
})
