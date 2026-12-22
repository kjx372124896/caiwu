import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { writeCollectionRows } from '../data/tables'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { computeStatisticItem } from './compute'
import type { StatContext, StatItem, StatResult, StoreAccount } from './types'

const PERIOD = '2026-11'
const NOW = '2026-12-19T00:00:00.000Z'

const STORES: StoreAccount[] = [
  { id: 's1', name: '联调店' },
  { id: 's2', name: '测试店' },
]

let ctx: { db: Db; close: () => void }

beforeEach(() => {
  ctx = createTestDb()
})

afterEach(() => {
  ctx.close()
})

function emptyResult(): StatResult {
  return { metrics: [], details: [], exceptions: [] }
}

describe('computeStatisticItem', () => {
  it('rejects invalid periods before running the item', async () => {
    let called = 0
    const item: StatItem<any> = {
      id: 'demo',
      name: '演示统计',
      description: '',
      paramFields: [],
      paramsSchema: z.object({}),
      run: () => {
        called++
        return emptyResult()
      },
    }
    for (const period of ['2026-13', '2026-00', '2026-1', '26-11', 'not-a-period', '']) {
      await expect(
        computeStatisticItem(ctx.db, item, { period, params: {}, stores: STORES }),
      ).rejects.toThrow(`无效的期间 period：${period}`)
    }
    expect(called).toBe(0)
  })

  it('rejects params that fail the item schema with the Chinese prefix', async () => {
    let called = 0
    const item: StatItem<{ flag: boolean }> = {
      id: 'demo',
      name: '演示统计',
      description: '',
      paramFields: [],
      paramsSchema: z.object({ flag: z.boolean() }),
      run: () => {
        called++
        return emptyResult()
      },
    }
    await expect(
      computeStatisticItem(ctx.db, item, { period: PERIOD, params: { flag: 'x' }, stores: STORES }),
    ).rejects.toThrow(/^统计参数不合法：/)
    await expect(
      computeStatisticItem(ctx.db, item, { period: PERIOD, params: { flag: 'x' }, stores: STORES }),
    ).rejects.toThrow(/flag/)
    expect(called).toBe(0)
  })

  it('passes period, parsed params, stores and a queryable db to item.run', async () => {
    const calls: {
      period: string
      params: unknown
      stores: StoreAccount[]
      hasQueryRows: boolean
      hasLog: boolean
    }[] = []
    const item: StatItem<{ flag: boolean; label: string }> = {
      id: 'demo',
      name: '演示统计',
      description: '',
      paramFields: [],
      paramsSchema: z.object({
        flag: z.boolean().default(true),
        label: z.string().default('默认'),
      }),
      run: (runCtx: StatContext, params) => {
        const hasLog = typeof runCtx.log === 'function'
        if (hasLog) runCtx.log('记录日志')
        calls.push({
          period: runCtx.period,
          params,
          stores: runCtx.stores,
          hasQueryRows: typeof (runCtx.db as { queryRows?: unknown }).queryRows === 'function',
          hasLog,
        })
        return emptyResult()
      },
    }
    const res = await computeStatisticItem(ctx.db, item, {
      period: PERIOD,
      params: { flag: false },
      stores: STORES,
    })
    expect(res).toEqual(emptyResult())
    expect(calls).toEqual([
      {
        period: PERIOD,
        params: { flag: false, label: '默认' },
        stores: STORES,
        hasQueryRows: true,
        hasLog: true,
      },
    ])
  })

  it('lets items query dynamic tables with ? placeholders against local sqlite', async () => {
    ctx.db
      .prepare(
        `INSERT INTO "原始文件"
           ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
            "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
         VALUES (?,?,?,?,'jst-orders',?,'account',?,'店铺账号',?,1,'done',?,NULL)`,
      )
      .run('rf-1', 'raw/2026-11/rf-1.json', 'rf-1.json', 'hash-rf-1', PERIOD, 'acc-1', 'batch-1', NOW)
    writeCollectionRows(ctx.db, {
      itemId: 'jst-orders',
      tableName: '聚水潭订单明细',
      title: '聚水潭订单明细',
      rawFileId: 'rf-1',
      accountId: 'acc-1',
      period: PERIOD,
      rows: [
        { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100 },
        { 店铺名称: '联调店', 内部订单号: 'A2', 卖家实收: 50 },
        { 店铺名称: '测试店', 内部订单号: 'T1', 卖家实收: 200 },
      ],
      now: NOW,
    })
    const item: StatItem<{ storeName: string }> = {
      id: 'dynamic-query-demo',
      name: '动态表查询演示',
      description: '',
      paramFields: [],
      paramsSchema: z.object({ storeName: z.string() }),
      run: async (runCtx, params) => {
        if (!('queryRows' in runCtx.db)) throw new Error('统计项需要查询接口')
        const rows = await runCtx.db.queryRows<{ 内部订单号: string; 卖家实收: string }>(
          `SELECT "内部订单号","卖家实收" FROM "聚水潭订单明细" WHERE "店铺名称" = ? ORDER BY "行序号"`,
          [params.storeName],
        )
        return {
          metrics: [
            {
              storeId: 's1',
              key: 'rows',
              label: '行数',
              valueCents: rows.length,
            },
          ],
          details: rows.map((row) => ({ orderNo: row.内部订单号, sales: row.卖家实收 })),
          exceptions: [],
        }
      },
    }
    const res = await computeStatisticItem(ctx.db, item, {
      period: PERIOD,
      params: { storeName: '联调店' },
      stores: STORES,
    })
    expect(res.metrics).toEqual([{ storeId: 's1', key: 'rows', label: '行数', valueCents: 2 }])
    expect(res.details).toEqual([
      { orderNo: 'A1', sales: '100' },
      { orderNo: 'A2', sales: '50' },
    ])
  })

  it('preserves the Chinese error message thrown by item.run', async () => {
    const item: StatItem<any> = {
      id: 'failing',
      name: '失败演示',
      description: '',
      paramFields: [],
      paramsSchema: z.object({}),
      run: () => {
        throw new Error('数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细')
      },
    }
    let caught: unknown
    try {
      await computeStatisticItem(ctx.db, item, { period: PERIOD, params: {}, stores: STORES })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(Error)
    const message = (caught as Error).message
    expect(message).toBe('数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细')
    expect(message).not.toContain('PostgreSQL')
  })
})
