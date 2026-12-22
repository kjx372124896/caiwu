import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCollectionRows } from '../data/tables'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { loadAlipayReconciliation } from './alipayReconciliationStore'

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
  input: { id: string; source: string; period: string; current: boolean; accountId: string },
): void {
  db.prepare(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
     VALUES (?,?,?,?,?,?,'account',?,?,?,?,'done',?,NULL)`,
  ).run(
    input.id,
    `raw/${input.id}`,
    `${input.id}.csv`,
    input.id,
    input.source,
    input.period,
    input.accountId,
    input.accountId,
    input.id,
    input.current ? 1 : 0,
    NOW,
  )
}

function billRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    发生时间: '2026-11-01 08:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '-100.00',
    '账户余额（元）': '900.00',
    ...overrides,
  }
}

function appendRows(
  db: Db,
  input: {
    itemId: string
    tableName: string
    rawFileId: string
    accountId: string
    period: string
    rows: Record<string, unknown>[]
  },
): void {
  writeCollectionRows(db, {
    itemId: input.itemId,
    tableName: input.tableName,
    title: input.tableName,
    rawFileId: input.rawFileId,
    accountId: input.accountId,
    period: input.period,
    now: NOW,
    rows: input.rows,
  })
}

describe('loadAlipayReconciliation', () => {
  it('reads current period rows for both store and procurement Alipay tables', async () => {
    addRawFile(ctx.db, {
      id: 'rf-store-11',
      source: 'store-alipay-bill',
      period: '2026-11',
      current: true,
      accountId: '2088001',
    })
    appendRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      rawFileId: 'rf-store-11',
      accountId: '2088001',
      period: '2026-11',
      rows: [billRow()],
    })
    addRawFile(ctx.db, {
      id: 'rf-store-10',
      source: 'store-alipay-bill',
      period: '2026-10',
      current: true,
      accountId: '2088001',
    })
    appendRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      rawFileId: 'rf-store-10',
      accountId: '2088001',
      period: '2026-10',
      rows: [billRow({ '账户余额（元）': '500.00' })],
    })
    addRawFile(ctx.db, {
      id: 'rf-store-old',
      source: 'store-alipay-bill',
      period: '2026-11',
      current: false,
      accountId: '2088999',
    })
    appendRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      rawFileId: 'rf-store-old',
      accountId: '2088999',
      period: '2026-11',
      rows: [billRow({ '账户余额（元）': '999.00' })],
    })
    addRawFile(ctx.db, {
      id: 'rf-proc-11',
      source: 'procurement-alipay-bill',
      period: '2026-11',
      current: true,
      accountId: '2088002',
    })
    appendRows(ctx.db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      rawFileId: 'rf-proc-11',
      accountId: '2088002',
      period: '2026-11',
      rows: [
        billRow({
          '收入金额（+元）': '10.00',
          '支出金额（-元）': '0.00',
          '账户余额（元）': '710.00',
        }),
      ],
    })

    const result = await loadAlipayReconciliation(ctx.db, '2026-11')

    expect(result.period).toBe('2026-11')
    expect(result.store.rowCount).toBe(1)
    expect(result.store.accounts).toEqual([
      {
        accountId: '2088001',
        accountName: '账号 2088001',
        openingBalanceCents: 100000,
        totalIncomeCents: 0,
        totalExpenseCents: 10000,
        closingBalanceCents: 90000,
        lastRecordedBalanceCents: 90000,
        balanceDifferenceCents: 0,
        rowCount: 1,
      },
    ])
    expect(result.procurement.accounts).toEqual([
      {
        accountId: '2088002',
        accountName: '账号 2088002',
        openingBalanceCents: 70000,
        totalIncomeCents: 1000,
        totalExpenseCents: 0,
        closingBalanceCents: 71000,
        lastRecordedBalanceCents: 71000,
        balanceDifferenceCents: 0,
        rowCount: 1,
      },
    ])
  })

  it('reads the system account id and optional account name column when present', async () => {
    addRawFile(ctx.db, {
      id: 'rf-store-11',
      source: 'store-alipay-bill',
      period: '2026-11',
      current: true,
      accountId: '2088001',
    })
    appendRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      rawFileId: 'rf-store-11',
      accountId: '2088001',
      period: '2026-11',
      rows: [billRow({ 账号名称: '店铺主账号' })],
    })
    addRawFile(ctx.db, {
      id: 'rf-proc-11',
      source: 'procurement-alipay-bill',
      period: '2026-11',
      current: true,
      accountId: '2088002',
    })
    appendRows(ctx.db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      rawFileId: 'rf-proc-11',
      accountId: '2088002',
      period: '2026-11',
      rows: [billRow({ 账号名称: '采购主账号' })],
    })

    const result = await loadAlipayReconciliation(ctx.db, '2026-11')

    expect(result.store.accounts[0]).toMatchObject({
      accountId: '2088001',
      accountName: '店铺主账号',
    })
    expect(result.procurement.accounts[0]).toMatchObject({
      accountId: '2088002',
      accountName: '采购主账号',
    })
  })

  it('returns warnings when both tables are missing', async () => {
    const result = await loadAlipayReconciliation(ctx.db, '2026-11')
    expect(result.store.tableFound).toBe(false)
    expect(result.store.warnings).toEqual(['缺少数据表：店铺支付宝账单'])
    expect(result.procurement.tableFound).toBe(false)
    expect(result.procurement.warnings).toEqual(['缺少数据表：采购支付宝账单'])
  })

  it('reports missing required columns for a source', async () => {
    addRawFile(ctx.db, {
      id: 'rf-store-11',
      source: 'store-alipay-bill',
      period: '2026-11',
      current: true,
      accountId: '2088001',
    })
    appendRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      rawFileId: 'rf-store-11',
      accountId: '2088001',
      period: '2026-11',
      rows: [{ 发生时间: '2026-11-01 08:00:00' }],
    })

    const result = await loadAlipayReconciliation(ctx.db, '2026-11')

    expect(result.store.missingColumns).toEqual([
      '收入金额（+元）',
      '支出金额（-元）',
      '账户余额（元）',
    ])
    expect(result.store.accounts).toEqual([])
    expect(result.store.warnings).toEqual([
      '数据表「店铺支付宝账单」缺少列：收入金额（+元）、支出金额（-元）、账户余额（元）',
    ])
  })

  it('rejects an invalid period', async () => {
    await expect(loadAlipayReconciliation(ctx.db, '2026-13')).rejects.toThrow(
      '无效的账期 period：2026-13',
    )
  })
})
