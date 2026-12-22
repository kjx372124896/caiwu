import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCollectionRows } from '../data/tables'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { loadJstReconciliation } from './jstReconciliationStore'

let ctx: { db: Db; close(): void }

beforeEach(() => {
  ctx = createTestDb()
})

afterEach(() => {
  ctx.close()
})

const NOW = '2026-12-22T00:00:00.000Z'

function addRawFile(
  db: Db,
  input: { id: string; period: string; current: boolean },
): void {
  db.prepare(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
     VALUES (?,?,?,?,'jst-orders',?,'account','acc-1','店铺账号',?,?,'done',?,NULL)`,
  ).run(
    input.id,
    `raw/${input.id}`,
    `${input.id}.xlsx`,
    input.id,
    input.period,
    input.id,
    input.current ? 1 : 0,
    NOW,
  )
}

function jstRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    店铺名称: '店铺A',
    付款日期: '2026-11-01 10:00:00',
    店铺状态: '交易成功',
    退款状态: '未申请退款',
    卖家实收: '100',
    订单退款金额: '0',
    ...overrides,
  }
}

function appendRows(
  db: Db,
  input: { rawFileId: string; period: string; rows: Record<string, unknown>[] },
): void {
  writeCollectionRows(db, {
    itemId: 'jst-orders',
    tableName: '聚水潭订单明细',
    title: '聚水潭订单明细',
    rawFileId: input.rawFileId,
    accountId: 'acc-1',
    period: input.period,
    now: NOW,
    rows: input.rows,
  })
}

describe('loadJstReconciliation', () => {
  it('reads current rows across periods and excludes superseded files', async () => {
    addRawFile(ctx.db, { id: 'rf-11', period: '2026-11', current: true })
    appendRows(ctx.db, {
      rawFileId: 'rf-11',
      period: '2026-11',
      rows: [
        jstRow(),
        jstRow({
          店铺状态: '等待卖家发货',
          退款状态: '成功退款',
          卖家实收: '50',
          订单退款金额: '20',
        }),
      ],
    })
    addRawFile(ctx.db, { id: 'rf-10', period: '2026-10', current: true })
    appendRows(ctx.db, {
      rawFileId: 'rf-10',
      period: '2026-10',
      rows: [jstRow({ 付款日期: '2026-10-05 09:00:00' })],
    })
    addRawFile(ctx.db, { id: 'rf-09', period: '2026-09', current: false })
    appendRows(ctx.db, {
      rawFileId: 'rf-09',
      period: '2026-09',
      rows: [jstRow({ 店铺名称: '旧店铺', 付款日期: '2026-09-05 09:00:00' })],
    })

    const result = await loadJstReconciliation(ctx.db)

    expect(result.source).toEqual({ tableFound: true, rowCount: 3, missingColumns: [] })
    expect(result.storeStatuses).toEqual(['交易成功', '等待卖家发货'])
    expect(result.refundStatuses).toEqual(['未申请退款', '成功退款'])
    expect(result.rows).toEqual([
      {
        storeName: '店铺A',
        month: '2026-11',
        sellerReceiptByStoreStatusCents: { 交易成功: 10000, 等待卖家发货: 5000 },
        orderRefundByRefundStatusCents: { 未申请退款: 0, 成功退款: 2000 },
      },
      {
        storeName: '店铺A',
        month: '2026-10',
        sellerReceiptByStoreStatusCents: { 交易成功: 10000, 等待卖家发货: 0 },
        orderRefundByRefundStatusCents: { 未申请退款: 0, 成功退款: 0 },
      },
    ])
  })

  it('returns a warning when the table does not exist', async () => {
    const result = await loadJstReconciliation(ctx.db)
    expect(result.source.tableFound).toBe(false)
    expect(result.rows).toEqual([])
    expect(result.warnings).toEqual(['缺少数据表：聚水潭订单明细'])
  })

  it('reports required columns that are missing from the dynamic table', async () => {
    addRawFile(ctx.db, { id: 'rf-11', period: '2026-11', current: true })
    appendRows(ctx.db, {
      rawFileId: 'rf-11',
      period: '2026-11',
      rows: [{ 店铺名称: '店铺A', 卖家实收: '100' }],
    })

    const result = await loadJstReconciliation(ctx.db)

    expect(result.source.missingColumns).toEqual([
      '付款日期',
      '店铺状态',
      '退款状态',
      '订单退款金额',
    ])
    expect(result.rows).toEqual([])
    expect(result.warnings).toEqual([
      '数据表「聚水潭订单明细」缺少列：付款日期、店铺状态、退款状态、订单退款金额',
    ])
  })
})
