import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { ALIPAY_BILL_HEADERS } from '../imports/alipayBill'
import {
  MANUAL_BILL_ACCOUNT_NAME_COLUMN,
  MANUAL_BILL_COLUMNS,
} from '../imports/manualDatasets'
import {
  getBillAccountMapping,
  listBillAccountMappings,
  removeBillAccountMapping,
  saveBillAccountMapping,
} from './accountMappings'
import { getCollectionTableMeta, writeCollectionRows } from './tables'

let ctx: { db: Db; close(): void }
let seq = 0

const NOW = '2026-12-19T00:00:00.000Z'

beforeEach(() => {
  ctx = createTestDb()
  seq = 0
})

afterEach(() => {
  ctx.close()
})

function seedRawFile(input: {
  source: 'store-alipay-bill' | 'procurement-alipay-bill'
  accountId: string
  ownerName?: string
  period?: string
}): string {
  seq += 1
  const id = `rf-mapping-${seq}`
  ctx.db
    .prepare(
      `INSERT INTO "原始文件"
         ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
          "版本批次编号","是否当前","解析状态","采集时间")
       VALUES (?,?,?,?,?,?,'account',?,?,?,1,'done',?)`,
    )
    .run(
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
    )
  return id
}

function manualRow(overrides: Record<string, string | null>): Record<string, string | null> {
  const row: Record<string, string | null> = {}
  for (const column of MANUAL_BILL_COLUMNS) row[column] = null
  return { ...row, ...overrides }
}

function accountNameOf(table: string, rawFileId: string): string | null {
  const row = ctx.db
    .prepare(`SELECT "账号名称" FROM "${table}" WHERE "原始文件编号" = ?`)
    .get(rawFileId) as { 账号名称: string | null } | undefined
  return row?.账号名称 ?? null
}

function ownerNameOf(rawFileId: string): string | undefined {
  const row = ctx.db
    .prepare(`SELECT "所属名称" FROM "原始文件" WHERE "编号" = ?`)
    .get(rawFileId) as { 所属名称: string } | undefined
  return row?.所属名称
}

describe('bill account mappings', () => {
  it('saves, lists, updates and removes mappings', () => {
    const accountId = '20880000000000000001'
    const now = new Date('2026-12-19T01:02:03.000Z')
    const saved = saveBillAccountMapping(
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
    expect(listBillAccountMappings(ctx.db, 'store-alipay-bill')).toContainEqual(saved)
    expect(getBillAccountMapping(ctx.db, 'store-alipay-bill', accountId)).toEqual(saved)

    const stored = ctx.db
      .prepare(
        `SELECT "数据集编号","账号编号","账号名称","更新时间" FROM "支付宝账单账号映射"
          WHERE "数据集编号" = ? AND "账号编号" = ?`,
      )
      .get('store-alipay-bill', accountId) as Record<string, string> | undefined
    expect(stored).toEqual({
      数据集编号: 'store-alipay-bill',
      账号编号: accountId,
      账号名称: '一号店',
      更新时间: '2026-12-19T01:02:03.000Z',
    })

    const updated = saveBillAccountMapping(
      ctx.db,
      { datasetId: 'store-alipay-bill', accountId, accountName: '一号店改' },
      new Date('2026-12-19T02:00:00.000Z'),
    )
    expect(updated.accountName).toBe('一号店改')
    const afterUpdate = listBillAccountMappings(ctx.db, 'store-alipay-bill')
    expect(afterUpdate.filter((item) => item.accountId === accountId)).toEqual([updated])

    removeBillAccountMapping(ctx.db, { datasetId: 'store-alipay-bill', accountId })
    const afterRemove = listBillAccountMappings(ctx.db, 'store-alipay-bill')
    expect(afterRemove.filter((item) => item.accountId === accountId)).toEqual([])
    expect(getBillAccountMapping(ctx.db, 'store-alipay-bill', accountId)).toBeNull()
  })

  it('keeps mappings isolated per bill dataset', () => {
    const accountId = '20880000000000000002'
    saveBillAccountMapping(ctx.db, {
      datasetId: 'store-alipay-bill',
      accountId,
      accountName: '店铺名',
    })
    saveBillAccountMapping(ctx.db, {
      datasetId: 'procurement-alipay-bill',
      accountId,
      accountName: '采购名',
    })
    const store = listBillAccountMappings(ctx.db, 'store-alipay-bill')
    const procurement = listBillAccountMappings(ctx.db, 'procurement-alipay-bill')
    expect(store.find((item) => item.accountId === accountId)?.accountName).toBe('店铺名')
    expect(procurement.find((item) => item.accountId === accountId)?.accountName).toBe('采购名')
    expect(getBillAccountMapping(ctx.db, 'store-alipay-bill', '20889999999999999999')).toBeNull()
  })

  it('validates dataset, account and name', () => {
    expect(() =>
      saveBillAccountMapping(ctx.db, {
        datasetId: 'missing',
        accountId: '20880000000000000003',
        accountName: '名称',
      }),
    ).toThrow('未知的手动导入数据表')
    expect(
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '20880000000000000003',
        accountName: '名称',
      }),
    ).toMatchObject({ accountId: '20880000000000000003' })
    expect(() =>
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '   ',
        accountName: '名称',
      }),
    ).toThrow('支付宝账号不能为空')
    expect(() =>
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '../x',
        accountName: '名称',
      }),
    ).toThrow('支付宝账号格式不正确')
    expect(() =>
      saveBillAccountMapping(ctx.db, {
        datasetId: 'store-alipay-bill',
        accountId: '20880000000000000003',
        accountName: '   ',
      }),
    ).toThrow('账号名称不能为空')
    expect(() => listBillAccountMappings(ctx.db, 'missing')).toThrow('未知的手动导入数据表')
    expect(() => getBillAccountMapping(ctx.db, 'missing', '20880000000000000003')).toThrow(
      '未知的手动导入数据表',
    )
    expect(() => removeBillAccountMapping(ctx.db, { datasetId: 'missing', accountId: '1' })).toThrow(
      '未知的手动导入数据表',
    )
  })

  it('backfills historical rows and raw file owner names when a mapping changes', () => {
    const accountId = '20880000000000000005'
    const rawFileId = seedRawFile({
      source: 'store-alipay-bill',
      accountId,
      ownerName: '旧名称',
    })
    writeCollectionRows(ctx.db, {
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      title: '店铺支付宝账单',
      rawFileId,
      accountId,
      period: '2026-11',
      now: NOW,
      rows: [manualRow({ 账号名称: '旧名称', 账务流水号: 'FLOW-1' })],
    })

    saveBillAccountMapping(ctx.db, {
      datasetId: 'store-alipay-bill',
      accountId,
      accountName: '新名称',
    })

    expect(accountNameOf('店铺支付宝账单', rawFileId)).toBe('新名称')
    expect(ownerNameOf(rawFileId)).toBe('新名称')

    removeBillAccountMapping(ctx.db, { datasetId: 'store-alipay-bill', accountId })
    expect(accountNameOf('店铺支付宝账单', rawFileId)).toBe('新名称')
  })

  it('adds the account-name column to legacy tables and backfills existing rows', () => {
    const accountId = '20880000000000000006'
    const rawFileId = seedRawFile({ source: 'procurement-alipay-bill', accountId })
    const legacyRow: Record<string, string | null> = {}
    for (const header of ALIPAY_BILL_HEADERS) {
      legacyRow[header] = header === '账务流水号' ? 'LEGACY-1' : null
    }
    writeCollectionRows(ctx.db, {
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
      getCollectionTableMeta(ctx.db, 'procurement-alipay-bill')?.columns.map(
        (column) => column.原始表头,
      ),
    ).toEqual([...ALIPAY_BILL_HEADERS])

    saveBillAccountMapping(ctx.db, {
      datasetId: 'procurement-alipay-bill',
      accountId,
      accountName: '采购旧店',
    })

    const meta = getCollectionTableMeta(ctx.db, 'procurement-alipay-bill')
    expect(meta?.columns.map((column) => column.原始表头)).toEqual([
      MANUAL_BILL_ACCOUNT_NAME_COLUMN,
      ...ALIPAY_BILL_HEADERS,
    ])
    expect(accountNameOf('采购支付宝账单', rawFileId)).toBe('采购旧店')
    expect(ownerNameOf(rawFileId)).toBe('采购旧店')
  })

  it('does not fail when the dataset table has not been created yet', () => {
    const accountId = '20880000000000000007'
    const rawFileId = seedRawFile({ source: 'procurement-alipay-bill', accountId })
    expect(getCollectionTableMeta(ctx.db, 'procurement-alipay-bill')).toBeNull()

    const saved = saveBillAccountMapping(ctx.db, {
      datasetId: 'procurement-alipay-bill',
      accountId,
      accountName: '未建表店',
    })
    expect(saved.accountName).toBe('未建表店')
    expect(getCollectionTableMeta(ctx.db, 'procurement-alipay-bill')).toBeNull()
    expect(ownerNameOf(rawFileId)).toBe('未建表店')
  })
})
