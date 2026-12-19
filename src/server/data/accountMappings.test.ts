import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALIPAY_BILL_HEADERS } from '../../core/imports/alipayBill'
import {
  MANUAL_BILL_ACCOUNT_NAME_COLUMN,
  MANUAL_BILL_COLUMNS,
} from '../../core/imports/manualDatasets'
import { createTestPgDb } from '../db/testDb'
import { ValidationError } from '../httpError'
import {
  getBillAccountMapping,
  listBillAccountMappings,
  removeBillAccountMapping,
  saveBillAccountMapping,
} from './accountMappings'
import { getCollectionTableMeta, writeCollectionRows } from './tables'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let seq = 0

const NOW = '2026-12-19T00:00:00.000Z'

beforeAll(async () => {
  ctx = await createTestPgDb()
})

afterAll(async () => {
  await ctx.cleanup()
})

async function seedRawFile(input: {
  source: 'store-alipay-bill' | 'procurement-alipay-bill'
  accountId: string
  ownerName?: string
  period?: string
}): Promise<string> {
  seq += 1
  const id = `rf-mapping-${seq}`
  await ctx.db.query(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间")
     VALUES ($1,$2,$3,$4,$5,$6,'account',$7,$8,$9,true,'done',$10)`,
    [
      id,
      `raw/${id}.csv`,
      `${id}.csv`,
      `hash-${id}`,
      input.source,
      input.period ?? '2026-11',
      input.accountId,
      input.ownerName ?? input.accountId,
      `batch-${id}`,
      NOW,
    ],
  )
  return id
}

function manualRow(overrides: Record<string, string | null>): Record<string, string | null> {
  const row: Record<string, string | null> = {}
  for (const column of MANUAL_BILL_COLUMNS) row[column] = null
  return { ...row, ...overrides }
}

describe('bill account mappings', () => {
  it('saves, lists, updates and removes mappings', async () => {
    const accountId = '20880000000000000001'
    const now = new Date('2026-12-19T01:02:03.000Z')
    const saved = await saveBillAccountMapping(
      ctx.db,
      { datasetId: 'store-alipay-bill', accountId: ` ${accountId} `, accountName: ' 一号店 ' },
      now,
    )
    expect(saved).toEqual({
      datasetId: 'store-alipay-bill',
      accountId,
      accountName: '一号店',
      updatedAt: '2026-12-19T01:02:03.000Z',
    })
    expect(await listBillAccountMappings(ctx.db, 'store-alipay-bill')).toContainEqual(saved)
    expect(await getBillAccountMapping(ctx.db, 'store-alipay-bill', accountId)).toEqual(saved)

    const updated = await saveBillAccountMapping(
      ctx.db,
      { datasetId: 'store-alipay-bill', accountId, accountName: '一号店改' },
      new Date('2026-12-19T02:00:00.000Z'),
    )
    expect(updated.accountName).toBe('一号店改')
    const afterUpdate = await listBillAccountMappings(ctx.db, 'store-alipay-bill')
    expect(afterUpdate.filter((item) => item.accountId === accountId)).toEqual([updated])

    await removeBillAccountMapping(ctx.db, { datasetId: 'store-alipay-bill', accountId })
    const afterRemove = await listBillAccountMappings(ctx.db, 'store-alipay-bill')
    expect(afterRemove.filter((item) => item.accountId === accountId)).toEqual([])
    expect(await getBillAccountMapping(ctx.db, 'store-alipay-bill', accountId)).toBeNull()
  })

  it('keeps mappings isolated per bill dataset', async () => {
    const accountId = '20880000000000000002'
    await saveBillAccountMapping(ctx.db, {
      datasetId: 'store-alipay-bill',
      accountId,
      accountName: '店铺名',
    })
    await saveBillAccountMapping(ctx.db, {
      datasetId: 'procurement-alipay-bill',
      accountId,
      accountName: '采购名',
    })
    const store = await listBillAccountMappings(ctx.db, 'store-alipay-bill')
    const procurement = await listBillAccountMappings(ctx.db, 'procurement-alipay-bill')
    expect(store.find((item) => item.accountId === accountId)?.accountName).toBe('店铺名')
    expect(procurement.find((item) => item.accountId === accountId)?.accountName).toBe('采购名')
    expect(await getBillAccountMapping(ctx.db, 'store-alipay-bill', '20889999999999999999')).toBeNull()
  })

  it('validates dataset, account and name', async () => {
    await expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'missing',
        accountId: '20880000000000000003',
        accountName: '名称',
      }),
    ).rejects.toThrow(ValidationError)
    await expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '20880000000000000003',
        accountName: '名称',
      }),
    ).resolves.toMatchObject({ accountId: '20880000000000000003' })
    await expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '   ',
        accountName: '名称',
      }),
    ).rejects.toThrow('支付宝账号不能为空')
    await expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '../x',
        accountName: '名称',
      }),
    ).rejects.toThrow('支付宝账号格式不正确')
    await expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '20880000000000000003',
        accountName: '   ',
      }),
    ).rejects.toThrow('账号名称不能为空')
    await expect(listBillAccountMappings(ctx.db, 'missing')).rejects.toThrow('未知的手动导入数据表')
  })

  it('backfills historical rows and raw file owner names when a mapping changes', async () => {
    const accountId = '20880000000000000005'
    const rawFileId = await seedRawFile({
      source: 'store-alipay-bill',
      accountId,
      ownerName: '旧名称',
    })
    await writeCollectionRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      title: '店铺支付宝账单',
      rawFileId,
      accountId,
      period: '2026-11',
      now: NOW,
      rows: [manualRow({ 账号名称: '旧名称', 账务流水号: 'FLOW-1' })],
    })

    await saveBillAccountMapping(ctx.db, {
      datasetId: 'store-alipay-bill',
      accountId,
      accountName: '新名称',
    })

    const row = await ctx.db.queryRows<{ 账号名称: string | null }>(
      `SELECT "账号名称" FROM "店铺支付宝账单" WHERE "原始文件编号" = $1`,
      [rawFileId],
    )
    expect(row[0]?.账号名称).toBe('新名称')
    const rawFile = await ctx.db.queryRows<{ 所属名称: string }>(
      `SELECT "所属名称" FROM "原始文件" WHERE "编号" = $1`,
      [rawFileId],
    )
    expect(rawFile[0]?.所属名称).toBe('新名称')

    await removeBillAccountMapping(ctx.db, { datasetId: 'store-alipay-bill', accountId })
    const kept = await ctx.db.queryRows<{ 账号名称: string | null }>(
      `SELECT "账号名称" FROM "店铺支付宝账单" WHERE "原始文件编号" = $1`,
      [rawFileId],
    )
    expect(kept[0]?.账号名称).toBe('新名称')
  })

  it('adds the account-name column to legacy tables and backfills existing rows', async () => {
    const accountId = '20880000000000000006'
    const rawFileId = await seedRawFile({ source: 'procurement-alipay-bill', accountId })
    const legacyRow: Record<string, string | null> = {}
    for (const header of ALIPAY_BILL_HEADERS) {
      legacyRow[header] = header === '账务流水号' ? 'LEGACY-1' : null
    }
    await writeCollectionRows(ctx.db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId,
      accountId,
      period: '2026-11',
      now: NOW,
      rows: [legacyRow],
    })
    expect(
      (await getCollectionTableMeta(ctx.db, 'procurement-alipay-bill'))?.columns.map(
        (column) => column.原始表头,
      ),
    ).toEqual([...ALIPAY_BILL_HEADERS])

    await saveBillAccountMapping(ctx.db, {
      datasetId: 'procurement-alipay-bill',
      accountId,
      accountName: '采购旧店',
    })

    const meta = await getCollectionTableMeta(ctx.db, 'procurement-alipay-bill')
    expect(meta?.columns.map((column) => column.原始表头)).toEqual([
      MANUAL_BILL_ACCOUNT_NAME_COLUMN,
      ...ALIPAY_BILL_HEADERS,
    ])
    const row = await ctx.db.queryRows<{ 账号名称: string | null }>(
      `SELECT "账号名称" FROM "采购支付宝账单" WHERE "原始文件编号" = $1`,
      [rawFileId],
    )
    expect(row[0]?.账号名称).toBe('采购旧店')
    const rawFile = await ctx.db.queryRows<{ 所属名称: string }>(
      `SELECT "所属名称" FROM "原始文件" WHERE "编号" = $1`,
      [rawFileId],
    )
    expect(rawFile[0]?.所属名称).toBe('采购旧店')
  })
})
