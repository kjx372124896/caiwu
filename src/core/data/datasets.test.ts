import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { ALIPAY_BILL_HEADERS } from '../imports/alipayBill'
import { BUILTIN_MANUAL_DATASETS } from '../imports/manualDatasets'
import { listDatasets, queryDataset } from './datasets'
import { writeCollectionRows } from './tables'

const NOW = '2026-12-19T00:00:00.000Z'

let ctx: { db: Db; close: () => void }

beforeEach(() => {
  ctx = createTestDb()
})

afterEach(() => {
  ctx.close()
})

interface RawSeed {
  id: string
  source?: string
  period?: string
  ownerId?: string
  ownerName?: string
  isCurrent?: boolean
  importedAt?: string
}

function seedRawFile(seed: RawSeed): string {
  ctx.db
    .prepare(
      `INSERT INTO "原始文件"
         ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
          "版本批次编号","是否当前","解析状态","采集时间")
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      seed.id,
      `raw/${seed.id}.json`,
      `${seed.id}.json`,
      `sha-${seed.id}`,
      seed.source ?? 'jst-orders',
      seed.period ?? '2026-11',
      'account',
      seed.ownerId ?? 'acc-1',
      seed.ownerName ?? '二组',
      `batch-${seed.id}`,
      seed.isCurrent === false ? 0 : 1,
      'done',
      seed.importedAt ?? '2026-11-01T00:00:00.000Z',
    )
  return seed.id
}

function writeRows(input: {
  rawFileId: string
  period?: string
  rows: Record<string, unknown>[]
  itemId?: string
  tableName?: string
  title?: string
}) {
  return writeCollectionRows(ctx.db, {
    itemId: input.itemId ?? 'jst-orders',
    tableName: input.tableName ?? '聚水潭订单明细',
    title: input.title ?? '聚水潭订单明细',
    rawFileId: input.rawFileId,
    accountId: 'acc-1',
    period: input.period ?? '2026-11',
    rows: input.rows,
    now: NOW,
  })
}

function manualColumns() {
  return ['账号名称', ...ALIPAY_BILL_HEADERS].map((column) => ({
    key: column,
    label: column,
    kind: 'text' as const,
  }))
}

function seedJstOrders(): void {
  seedRawFile({ id: 'rf-old', isCurrent: false, importedAt: '2026-11-01T10:00:00.000Z' })
  writeRows({
    rawFileId: 'rf-old',
    rows: [{ 内部订单号: 999, 店铺名称: 'OLD店', 卖家实收: 1, SKU: 'OLD' }],
  })
  seedRawFile({ id: 'rf-cur', importedAt: '2026-11-02T10:00:00.000Z' })
  writeRows({
    rawFileId: 'rf-cur',
    rows: [
      { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' },
      { 内部订单号: 2450751, 店铺名称: '测试店', 卖家实收: 30, SKU: 'abc' },
      { 内部订单号: 2450752, 店铺名称: 'ABC店', 卖家实收: 5, SKU: 'X9' },
    ],
  })
  seedRawFile({ id: 'rf-oct', period: '2026-10', importedAt: '2026-10-02T10:00:00.000Z' })
  writeRows({
    rawFileId: 'rf-oct',
    period: '2026-10',
    rows: [{ 内部订单号: 888, 店铺名称: '十月店', 卖家实收: 8, SKU: 'OCT' }],
  })
}

describe('listDatasets', () => {
  it('presets manual import datasets before any table exists', () => {
    expect(listDatasets(ctx.db)).toEqual([
      {
        id: 'store-alipay-bill',
        title: '店铺支付宝账单',
        itemId: 'store-alipay-bill',
        table: '店铺支付宝账单',
        columns: manualColumns(),
        manualImport: true,
        description: BUILTIN_MANUAL_DATASETS[0].description,
      },
      {
        id: 'procurement-alipay-bill',
        title: '采购支付宝账单',
        itemId: 'procurement-alipay-bill',
        table: '采购支付宝账单',
        columns: manualColumns(),
        manualImport: true,
        description: BUILTIN_MANUAL_DATASETS[1].description,
      },
    ])
  })

  it('lists collection tables from 采集数据表 with original headers and appends manual datasets', () => {
    seedRawFile({ id: 'rf-1' })
    writeRows({
      rawFileId: 'rf-1',
      rows: [{ 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' }],
    })

    const datasets = listDatasets(ctx.db)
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
    expect(datasets[1].table).toBe('店铺支付宝账单')
    expect(datasets[1].columns).toEqual(manualColumns())
  })

  it('does not duplicate manual datasets once their tables exist and keeps descriptions', () => {
    seedRawFile({ id: 'rf-1', source: 'store-alipay-bill' })
    writeRows({
      rawFileId: 'rf-1',
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      title: '店铺支付宝账单',
      rows: [{ 账号名称: '店铺A', 账务流水号: 'T1' }],
    })

    const datasets = listDatasets(ctx.db)
    expect(datasets.map((dataset) => dataset.id)).toEqual([
      'store-alipay-bill',
      'procurement-alipay-bill',
    ])
    expect(datasets[0]).toEqual({
      id: 'store-alipay-bill',
      title: '店铺支付宝账单',
      itemId: 'store-alipay-bill',
      table: '店铺支付宝账单',
      manualImport: true,
      description: BUILTIN_MANUAL_DATASETS[0].description,
      columns: [
        { key: '账号名称', label: '账号名称', kind: 'text' },
        { key: '账务流水号', label: '账务流水号', kind: 'text' },
      ],
    })
  })
})

describe('queryDataset', () => {
  it('returns current rows ordered by 行序号 desc with original header keys and text values', () => {
    seedJstOrders()

    const all = queryDataset(ctx.db, { datasetId: 'jst-orders', period: '2026-11' })
    expect(all.total).toBe(3)
    expect(all.columns.map((column) => column.key)).toEqual([
      '内部订单号',
      '店铺名称',
      '卖家实收',
      'SKU',
    ])
    expect(all.columns.every((column) => column.label === column.key && column.kind === 'text')).toBe(
      true,
    )
    expect(all.rows).toHaveLength(3)
    expect(all.rows[0]).toEqual({
      内部订单号: '2450752',
      店铺名称: 'ABC店',
      卖家实收: '5',
      SKU: 'X9',
    })
    expect(Object.keys(all.rows[0])).toEqual(['内部订单号', '店铺名称', '卖家实收', 'SKU'])
    expect(all.rows[1].内部订单号).toBe('2450751')
    expect(all.rows[2].内部订单号).toBe('2450750')
    expect(all.rows.every((row) => !String(row.店铺名称).includes('OLD'))).toBe(true)

    // Without period, rows from every period are returned (still current-only).
    const everyPeriod = queryDataset(ctx.db, { datasetId: 'jst-orders' })
    expect(everyPeriod.total).toBe(4)
    expect(everyPeriod.rows[0].内部订单号).toBe('888')
  })

  it('filters by period, keyword across multiple columns and original header filters', () => {
    seedJstOrders()

    const oct = queryDataset(ctx.db, { datasetId: 'jst-orders', period: '2026-10' })
    expect(oct.total).toBe(1)
    expect(oct.rows[0].内部订单号).toBe('888')

    const keyword = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      keyword: 'abc',
    })
    expect(keyword.total).toBe(2)
    expect(keyword.rows.map((row) => row.内部订单号).sort()).toEqual(['2450751', '2450752'])

    const numericKeyword = queryDataset(ctx.db, { datasetId: 'jst-orders', keyword: '888' })
    expect(numericKeyword.total).toBe(1)
    expect(numericKeyword.rows[0].内部订单号).toBe('888')

    const emptyKeyword = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      keyword: '',
    })
    expect(emptyKeyword.total).toBe(3)

    const filtered = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      filters: { 店铺名称: '联调店' },
    })
    expect(filtered.total).toBe(1)
    expect(filtered.rows[0].内部订单号).toBe('2450750')

    // Filters address mapped physical columns (SKU -> 列1) by their original headers.
    const mappedFilter = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      filters: { SKU: 'X9' },
    })
    expect(mappedFilter.total).toBe(1)
    expect(mappedFilter.rows[0].内部订单号).toBe('2450752')

    const emptyFilter = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      period: '2026-11',
      filters: { 店铺名称: '' },
    })
    expect(emptyFilter.total).toBe(3)

    const injected = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      filters: { 店铺名称: "%' OR '1'='1" },
    })
    expect(injected.rows).toEqual([])
    expect(injected.total).toBe(0)

    const oldOnly = queryDataset(ctx.db, { datasetId: 'jst-orders', keyword: 'OLD' })
    expect(oldOnly.total).toBe(0)
  })

  it('defaults to 100 rows per page, caps limit at 500 and applies offset', () => {
    seedRawFile({ id: 'rf-bulk' })
    const rows: Record<string, unknown>[] = []
    for (let i = 1; i <= 520; i++) {
      rows.push({
        内部订单号: `B${String(i).padStart(3, '0')}`,
        店铺名称: '测试店',
        卖家实收: i,
        SKU: 'X',
      })
    }
    writeRows({ rawFileId: 'rf-bulk', rows })

    const defaults = queryDataset(ctx.db, { datasetId: 'jst-orders' })
    expect(defaults.total).toBe(520)
    expect(defaults.rows).toHaveLength(100)
    expect(defaults.rows[0].内部订单号).toBe('B520')
    expect(defaults.rows[99].内部订单号).toBe('B421')

    const capped = queryDataset(ctx.db, { datasetId: 'jst-orders', limit: 10_000 })
    expect(capped.total).toBe(520)
    expect(capped.rows).toHaveLength(500)

    const offset = queryDataset(ctx.db, { datasetId: 'jst-orders', limit: 10, offset: 5 })
    expect(offset.total).toBe(520)
    expect(offset.rows[0].内部订单号).toBe('B515')
    expect(offset.rows[9].内部订单号).toBe('B506')

    const beyond = queryDataset(ctx.db, { datasetId: 'jst-orders', limit: 10, offset: 1000 })
    expect(beyond.rows).toEqual([])
    expect(beyond.total).toBe(520)

    const filtered = queryDataset(ctx.db, {
      datasetId: 'jst-orders',
      keyword: 'B520',
      limit: 5,
    })
    expect(filtered.total).toBe(1)
    expect(filtered.rows).toHaveLength(1)
  })

  it('rejects unknown datasets and unknown filter columns', () => {
    seedJstOrders()

    expect(() => queryDataset(ctx.db, { datasetId: 'nope' })).toThrow('数据表不存在：nope')
    expect(() =>
      queryDataset(ctx.db, { datasetId: 'jst-orders', filters: { x: '1' } }),
    ).toThrow('未知过滤列：x')
    // Physical column names are not accepted as filter keys.
    expect(() =>
      queryDataset(ctx.db, { datasetId: 'jst-orders', filters: { 列1: 'X9' } }),
    ).toThrow('未知过滤列：列1')
  })

  it('returns preset columns and no rows for manual datasets that are not built yet', () => {
    expect(queryDataset(ctx.db, { datasetId: 'store-alipay-bill' })).toEqual({
      columns: manualColumns(),
      rows: [],
      total: 0,
    })
    expect(queryDataset(ctx.db, { datasetId: 'procurement-alipay-bill' })).toEqual({
      columns: manualColumns(),
      rows: [],
      total: 0,
    })
  })

  it('queries manual dataset rows once their table exists, current rows only', () => {
    seedRawFile({ id: 'rf-a', source: 'store-alipay-bill', isCurrent: false })
    writeRows({
      rawFileId: 'rf-a',
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      title: '店铺支付宝账单',
      rows: [{ 账号名称: '店铺A', 账务流水号: 'OLD' }],
    })
    seedRawFile({ id: 'rf-b', source: 'store-alipay-bill' })
    writeRows({
      rawFileId: 'rf-b',
      itemId: 'store-alipay-bill',
      tableName: '店铺支付宝账单',
      title: '店铺支付宝账单',
      rows: [
        { 账号名称: '店铺A', 账务流水号: 'T1' },
        { 账号名称: '店铺B', 账务流水号: 'T2' },
      ],
    })

    const result = queryDataset(ctx.db, {
      datasetId: 'store-alipay-bill',
      period: '2026-11',
    })
    expect(result.total).toBe(2)
    expect(result.columns.map((column) => column.key)).toEqual(['账号名称', '账务流水号'])
    expect(result.rows[0]).toEqual({ 账号名称: '店铺B', 账务流水号: 'T2' })
    expect(result.rows.every((row) => row.账务流水号 !== 'OLD')).toBe(true)

    const filtered = queryDataset(ctx.db, {
      datasetId: 'store-alipay-bill',
      period: '2026-11',
      filters: { 账号名称: '店铺A' },
    })
    expect(filtered.total).toBe(1)
    expect(filtered.rows[0].账务流水号).toBe('T1')

    expect(
      queryDataset(ctx.db, { datasetId: 'store-alipay-bill', period: '2026-10' }).total,
    ).toBe(0)
  })

  it('handles collection tables without data columns', () => {
    seedRawFile({ id: 'rf-empty' })
    writeRows({
      rawFileId: 'rf-empty',
      itemId: 'empty-item',
      tableName: '空表',
      title: '空表',
      rows: [],
    })

    expect(listDatasets(ctx.db).find((dataset) => dataset.id === 'empty-item')?.columns).toEqual([])
    expect(queryDataset(ctx.db, { datasetId: 'empty-item' })).toEqual({
      columns: [],
      rows: [],
      total: 0,
    })
  })
})
