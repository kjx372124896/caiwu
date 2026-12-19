import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestPgDb } from '../../../server/db/testDb'
import { writeCollectionRows } from '../../../server/data/tables'
import { computeStatisticItem } from '../../../server/statistics/compute'
import type { PgDb } from '../../../server/db/pgDb'
import type { StoreAccount } from '../types'
import { storeSalesExpenseItem } from './storeSalesExpense'

const PERIOD = '2026-11'
const NOW = '2026-12-19T00:00:00.000Z'

const STORES: StoreAccount[] = [
  { id: 's1', name: '联调店' },
  { id: 's2', name: '测试店' },
  { id: 's3', name: '无单店' },
]

let ctx: Awaited<ReturnType<typeof createTestPgDb>>

beforeEach(async () => {
  ctx = await createTestPgDb()
})

afterEach(async () => {
  await ctx.cleanup()
})

async function seedRawFile(
  db: PgDb,
  input: { id: string; period?: string; isCurrent?: boolean; accountId?: string; importedAt?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
     VALUES ($1,$2,$3,$4,'jst-orders',$5,'account',$6,'店铺账号',$7,$8,'done',$9,NULL)`,
    [
      input.id,
      `raw/${input.period ?? PERIOD}/jst-orders/account-${input.accountId ?? 'acc-1'}/${input.id}.json`,
      `${input.id}.json`,
      `hash-${input.id}`,
      input.period ?? PERIOD,
      input.accountId ?? 'acc-1',
      `batch-${input.id}`,
      input.isCurrent ?? true,
      input.importedAt ?? NOW,
    ],
  )
}

async function seedRows(
  db: PgDb,
  rawFileId: string,
  period: string,
  accountId: string,
  rows: Record<string, unknown>[],
): Promise<void> {
  await writeCollectionRows(db, {
    itemId: 'jst-orders',
    tableName: '聚水潭订单明细',
    title: '聚水潭订单明细',
    rawFileId,
    accountId,
    period,
    rows,
    now: NOW,
  })
}

function metricsFor(res: Awaited<ReturnType<typeof computeStatisticItem>>, storeId: string) {
  return Object.fromEntries(
    res.metrics
      .filter((m) => m.storeId === storeId)
      .map((m) => [m.key, { label: m.label, valueCents: m.valueCents }]),
  )
}

describe('storeSalesExpenseItem', () => {
  it('exposes metadata and new column mapping parameters', async () => {
    expect(storeSalesExpenseItem.id).toBe('store-sales-expense')
    expect(storeSalesExpenseItem.name).toBe('每店月度销售额与支出')
    expect(storeSalesExpenseItem.description).toBe(
      '按聚水潭订单明细（动态数据表）计算每店销售额、支出与净额',
    )
    expect(storeSalesExpenseItem.paramFields).toEqual([
      { key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺名称' },
      { key: 'orderNoColumn', label: '订单号列', kind: 'text', default: '内部订单号' },
      { key: 'salesColumn', label: '销售额列', kind: 'text', default: '卖家实收' },
      { key: 'expenseColumn', label: '支出列', kind: 'text', default: '' },
    ])
    expect(storeSalesExpenseItem.paramsSchema.parse({})).toEqual({
      storeColumn: '店铺名称',
      orderNoColumn: '内部订单号',
      salesColumn: '卖家实收',
      expenseColumn: '',
    })
  })

  it('computes per-store metrics, details and unknown_store from current-period rows', async () => {
    await seedRawFile(ctx.db, { id: 'rf-1' })
    await seedRawFile(ctx.db, { id: 'rf-2', accountId: 'acc-2' })
    await seedRawFile(ctx.db, { id: 'rf-old', isCurrent: false })
    await seedRawFile(ctx.db, { id: 'rf-oct', period: '2026-10' })

    await seedRows(ctx.db, 'rf-1', PERIOD, 'acc-1', [
      { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100 },
      { 店铺名称: '联调店', 内部订单号: 'A2', 卖家实收: 50 },
      { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 0 },
    ])
    await seedRows(ctx.db, 'rf-2', PERIOD, 'acc-2', [
      { 店铺名称: '测试店', 内部订单号: 'T1', 卖家实收: 200 },
      { 店铺名称: '  测试店  ', 内部订单号: 'T2', 卖家实收: 30 },
      { 店铺名称: '幽灵店', 内部订单号: 'B1', 卖家实收: 700 },
    ])
    await seedRows(ctx.db, 'rf-old', PERIOD, 'acc-1', [
      { 店铺名称: '联调店', 内部订单号: 'OLD1', 卖家实收: 999 },
    ])
    await seedRows(ctx.db, 'rf-oct', '2026-10', 'acc-1', [
      { 店铺名称: '联调店', 内部订单号: 'OCT1', 卖家实收: 888 },
    ])

    const res = await computeStatisticItem(ctx.db, storeSalesExpenseItem, {
      period: PERIOD,
      params: {},
      stores: STORES,
    })

    expect(metricsFor(res, 's1')).toEqual({
      sales_cents: { label: '销售额', valueCents: 15000 },
      expense_cents: { label: '支出', valueCents: 0 },
      net_cents: { label: '净额', valueCents: 15000 },
    })
    expect(metricsFor(res, 's2')).toEqual({
      sales_cents: { label: '销售额', valueCents: 23000 },
      expense_cents: { label: '支出', valueCents: 0 },
      net_cents: { label: '净额', valueCents: 23000 },
    })
    expect(metricsFor(res, 's3')).toEqual({
      sales_cents: { label: '销售额', valueCents: 0 },
      expense_cents: { label: '支出', valueCents: 0 },
      net_cents: { label: '净额', valueCents: 0 },
    })
    expect(res.metrics.map((m) => `${m.storeId}:${m.key}`)).toEqual([
      's1:sales_cents', 's1:expense_cents', 's1:net_cents',
      's2:sales_cents', 's2:expense_cents', 's2:net_cents',
      's3:sales_cents', 's3:expense_cents', 's3:net_cents',
    ])

    expect(res.details).toEqual([
      {
        storeId: 's1',
        storeName: '联调店',
        orderCount: 2,
        orderSalesCents: 15000,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 0,
        salesCents: 15000,
        netCents: 15000,
      },
      {
        storeId: 's2',
        storeName: '测试店',
        orderCount: 2,
        orderSalesCents: 23000,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 0,
        salesCents: 23000,
        netCents: 23000,
      },
      {
        storeId: 's3',
        storeName: '无单店',
        orderCount: 0,
        orderSalesCents: 0,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 0,
        salesCents: 0,
        netCents: 0,
      },
    ])
    expect(res.exceptions).toEqual([
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
    ])
  })

  it('uses configured column mappings for sales and expense', async () => {
    await seedRawFile(ctx.db, { id: 'rf-custom' })
    await seedRows(ctx.db, 'rf-custom', PERIOD, 'acc-1', [
      {
        店铺名称: '联调店',
        内部订单号: 'X1',
        卖家实收: 10,
        卖家实收金额: 25.5,
        支出: 5.5,
      },
    ])
    const res = await computeStatisticItem(ctx.db, storeSalesExpenseItem, {
      period: PERIOD,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收金额', expenseColumn: '支出' },
      stores: [{ id: 's1', name: '联调店' }],
    })
    expect(metricsFor(res, 's1')).toEqual({
      sales_cents: { label: '销售额', valueCents: 2550 },
      expense_cents: { label: '支出', valueCents: 550 },
      net_cents: { label: '净额', valueCents: 2000 },
    })
  })

  it('reports missing table and missing column errors', async () => {
    await expect(
      computeStatisticItem(ctx.db, storeSalesExpenseItem, { period: PERIOD, params: {}, stores: STORES }),
    ).rejects.toThrow('数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细')

    await seedRawFile(ctx.db, { id: 'rf-1' })
    await seedRows(ctx.db, 'rf-1', PERIOD, 'acc-1', [
      { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100 },
    ])
    await expect(
      computeStatisticItem(ctx.db, storeSalesExpenseItem, {
        period: PERIOD,
        params: { salesColumn: '不存在列' },
        stores: STORES,
      }),
    ).rejects.toThrow('数据表「聚水潭订单明细」缺少列：不存在列')
  })

  it('handles empty, formatted, negative and invalid amounts', async () => {
    await seedRawFile(ctx.db, { id: 'rf-edge' })
    await seedRows(ctx.db, 'rf-edge', PERIOD, 'acc-1', [
      { 店铺名称: '联调店', 内部订单号: 'BAD1', 卖家实收: 'abc' },
      { 店铺名称: '联调店', 内部订单号: 'OK1', 卖家实收: '¥1,000.50' },
      { 店铺名称: '联调店', 内部订单号: 'OK2', 卖家实收: '-20' },
      { 店铺名称: '联调店', 内部订单号: 'EMPTY1', 卖家实收: null },
      { 店铺名称: '幽灵店', 内部订单号: 'G1', 卖家实收: 'xyz' },
    ])
    const badRow = await ctx.db.queryRows<{ 行序号: string }>(
      `SELECT "行序号" FROM "聚水潭订单明细" WHERE "内部订单号" = 'BAD1'`,
    )
    const res = await computeStatisticItem(ctx.db, storeSalesExpenseItem, {
      period: PERIOD,
      params: {},
      stores: STORES,
    })
    expect(metricsFor(res, 's1').sales_cents.valueCents).toBe(98050)
    expect(res.details.find((d) => d.storeId === 's1')?.orderCount).toBe(3)
    expect(res.exceptions).toEqual([
      {
        type: 'invalid_amount',
        storeId: 's1',
        refKey: String(badRow[0].行序号),
        amountCents: null,
        message: '金额格式错误：卖家实收 = abc',
      },
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
    ])
  })
})
