import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUILTIN_COLLECTION_ITEMS } from '../../core/collection/items/index'
import { createCollectionRegistry, type CollectionRegistry } from '../../core/collection/registry'
import { ALIPAY_BILL_HEADERS } from '../../core/imports/alipayBill'
import { createTestPgDb } from '../db/testDb'
import { importRawFileAndIngest } from './rawFiles'
import {
  listServerDatasets,
  listServerRawFiles,
  queryServerDataset,
} from './datasets'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string
let workDir: string
let registry: CollectionRegistry
let seq = 0
let clockMs = 0

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-datasets-data-'))
  workDir = mkdtempSync(join(tmpdir(), 'wb-datasets-work-'))
  registry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) registry.register(item)
})

afterAll(async () => {
  await ctx.cleanup()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
})

async function upload(
  rows: Record<string, unknown>[],
  overrides: { ownerId?: string; ownerName?: string; period?: string } = {},
) {
  const dir = join(workDir, String(seq++))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'data.json')
  writeFileSync(file, JSON.stringify(rows), 'utf8')
  clockMs += 1000
  const ts = new Date(Date.UTC(2026, 11, 19, 0, 0, seq)).toISOString()
  return importRawFileAndIngest(
    ctx.db,
    registry,
    {
      sourceFile: file,
      fileName: 'data.json',
      source: 'jst-orders',
      period: overrides.period ?? '2026-11',
      ownerType: 'account',
      ownerId: overrides.ownerId ?? 'acc-1',
      ownerName: overrides.ownerName ?? '二组',
      uploadUserId: 'u-1',
      params: {},
    },
    { dataDir, now: () => new Date(ts), newId: () => `id-${seq}-${Math.random().toString(16).slice(2)}` },
  )
}

describe('server dataset queries', () => {
  it('lists datasets and raw files with original headers and snapshots', async () => {
    await upload([{ 内部订单号: 999, 店铺名称: 'OLD店', 卖家实收: 1, SKU: 'OLD' }])
    await upload([
      { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' },
      { 内部订单号: 2450751, 店铺名称: '测试店', 卖家实收: 30, SKU: 'abc' },
      { 内部订单号: 2450752, 店铺名称: 'ABC店', 卖家实收: 5, SKU: 'X9' },
    ])
    await upload(
      [{ 内部订单号: 888, 店铺名称: '十月店', 卖家实收: 8, SKU: 'OCT' }],
      { ownerId: 'acc-2', ownerName: '三组', period: '2026-10' },
    )

    const datasets = await listServerDatasets(ctx.db)
    expect(datasets.map((dataset) => dataset.id)).toEqual([
      'jst-orders',
      'store-alipay-bill',
      'procurement-alipay-bill',
    ])
    expect(datasets[0]).toEqual({
      id: 'jst-orders',
      title: '聚水潭订单明细',
      itemId: 'jst-orders',
      table: '聚水潭订单明细',
      manualImport: false,
      columns: [
        { key: '内部订单号', label: '内部订单号', kind: 'text' },
        { key: '店铺名称', label: '店铺名称', kind: 'text' },
        { key: '卖家实收', label: '卖家实收', kind: 'text' },
        { key: 'SKU', label: 'SKU', kind: 'text' },
      ],
    })
    expect(datasets.slice(1).map((dataset) => [dataset.title, dataset.manualImport])).toEqual([
      ['店铺支付宝账单', true],
      ['采购支付宝账单', true],
    ])
    expect(datasets[1].columns.map((column) => column.key)).toEqual([
      '账号名称',
      ...ALIPAY_BILL_HEADERS,
    ])

    const rawFiles = await listServerRawFiles(ctx.db)
    expect(rawFiles).toHaveLength(3)
    expect(rawFiles[0].ownerName).toBe('三组')
    expect(rawFiles.every((f) => typeof f.importedAt === 'string')).toBe(true)
    expect(rawFiles.map((f) => [f.ownerName, f.period, f.isCurrent])).toEqual([
      ['三组', '2026-10', true],
      ['二组', '2026-11', true],
      ['二组', '2026-11', false],
    ])
    const filtered = await listServerRawFiles(ctx.db, { period: '2026-10', source: 'jst-orders' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0].ownerName).toBe('三组')
  })

  it('queries current rows with original header keys, filters, keyword and pagination', async () => {
    const all = await queryServerDataset(ctx.db, { datasetId: 'jst-orders', period: '2026-11' })
    expect(all.total).toBe(3)
    expect(all.columns.map((c) => c.key)).toEqual(['内部订单号', '店铺名称', '卖家实收', 'SKU'])
    expect(all.rows).toHaveLength(3)
    expect(all.rows[0]).toEqual({
      内部订单号: '2450752',
      店铺名称: 'ABC店',
      卖家实收: '5',
      SKU: 'X9',
    })
    expect(all.rows.every((row) => !String(row.店铺名称).includes('OLD'))).toBe(true)

    const oct = await queryServerDataset(ctx.db, { datasetId: 'jst-orders', period: '2026-10' })
    expect(oct.total).toBe(1)
    expect(oct.rows[0].内部订单号).toBe('888')

    const keyword = await queryServerDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      keyword: 'abc',
    })
    expect(keyword.total).toBe(2)
    expect(keyword.rows.map((r) => r.内部订单号).sort()).toEqual(['2450751', '2450752'])

    const filtered = await queryServerDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      filters: { 店铺名称: '联调店' },
    })
    expect(filtered.total).toBe(1)
    expect(filtered.rows[0].内部订单号).toBe('2450750')

    const page = await queryServerDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      limit: 1,
      offset: 1,
    })
    expect(page.total).toBe(3)
    expect(page.rows).toHaveLength(1)
    expect(page.rows[0].内部订单号).toBe('2450751')

    const oldOnly = await queryServerDataset(ctx.db, {
      datasetId: 'jst-orders',
      keyword: 'OLD',
    })
    expect(oldOnly.total).toBe(0)
  })

  it('rejects unknown filter columns and dataset ids', async () => {
    await expect(
      queryServerDataset(ctx.db, { datasetId: 'jst-orders', filters: { x: '1' } }),
    ).rejects.toThrow('未知过滤列：x')
    await expect(queryServerDataset(ctx.db, { datasetId: 'nope' })).rejects.toThrow(
      '数据表不存在：nope',
    )
  })
})
