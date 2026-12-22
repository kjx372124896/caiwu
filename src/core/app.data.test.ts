import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import { writeCollectionRows } from './data/tables'
import { openDatabase, type Db } from './db/database'
import { ALIPAY_BILL_HEADERS } from './imports/alipayBill'

const NOW = '2026-12-19T00:00:00.000Z'
const ACCOUNT_ID = '20886427316302000156'
const HEADER_LINE = ALIPAY_BILL_HEADERS.join(',')
const ROW_INCOME =
  '1570854945065821200\t,20261101020070011540200042199857\t,T200P1\t,商品A\t,2026-11-01 12:00:42,对方公司\t,100.00,0.00,6357.66,支付宝,交易付款,备注A\t'
const ROW_EXPENSE =
  '1570855798455620200\t,P20261101091206a3947dd0828d\t,\t,\t,2026-11-01 13:00:00,2088************0156\t,0.00,-200.00,6157.66,支付宝,在线支付,\t'

function sampleAlipayCsv(rows: string[]): string {
  return [
    '#支付宝账务明细查询',
    '#账号：[20886427316302000156]',
    '#起始日期：[2026年11月01日 00:00:00]   终止日期：[2026年12月01日 00:00:00]',
    '#-----------------------------------------账务明细列表----------------------------------------',
    HEADER_LINE,
    ...rows,
    '#-----------------------------------------账务明细列表结束------------------------------------',
    '#导出时间：[2026年12月01日 06:15:28]',
    '',
  ].join('\r\n')
}

interface RawSeed {
  id: string
  source?: string
  period?: string
  ownerId?: string
  ownerName?: string
  current?: boolean
  importedAt?: string
  withFile?: boolean
}

describe('workbench data services on local sqlite', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  const openApp = (): WorkbenchApp => {
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => {}, removeProfile: async () => {} },
      now: () => new Date(NOW),
    })
    apps.push(app)
    return app
  }

  function withDb<T>(fn: (db: Db) => T): T {
    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }

  function seedRawFile(db: Db, seed: RawSeed): string {
    const period = seed.period ?? '2026-11'
    const source = seed.source ?? 'jst-orders'
    const ownerId = seed.ownerId ?? 'acc-1'
    const storagePath = `raw/${period}/${source}/account-${ownerId}/${seed.id}.json`
    if (seed.withFile) {
      const absolute = join(dataDir, ...storagePath.split('/'))
      mkdirSync(join(absolute, '..'), { recursive: true })
      writeFileSync(absolute, '[]', 'utf8')
    }
    db.prepare(
      `INSERT INTO "原始文件"
         ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
          "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
       VALUES (?,?,?,?,?,?,'account',?,?,?,?,'done',?,NULL)`,
    ).run(
      seed.id,
      storagePath,
      `${seed.id}.json`,
      `sha-${seed.id}`,
      source,
      period,
      ownerId,
      seed.ownerName ?? '二组',
      `batch-${seed.id}`,
      seed.current === false ? 0 : 1,
      seed.importedAt ?? NOW,
    )
    return seed.id
  }

  function seedRows(
    db: Db,
    input: {
      rawFileId: string
      period?: string
      rows: Record<string, unknown>[]
      itemId?: string
      tableName?: string
      title?: string
    },
  ): void {
    writeCollectionRows(db, {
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

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-data-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // already closed
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('serves datasets, queries current rows, lists raw files and reveals local raw paths', async () => {
    const app = openApp()
    withDb((db) => {
      seedRawFile(db, {
        id: 'rf-cur',
        current: true,
        importedAt: '2026-12-01T00:00:00.000Z',
        withFile: true,
      })
      seedRows(db, {
        rawFileId: 'rf-cur',
        rows: [
          { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' },
          { 内部订单号: 2450751, 店铺名称: '测试店', 卖家实收: 30, SKU: 'abc' },
        ],
      })
      seedRawFile(db, {
        id: 'rf-old',
        period: '2026-10',
        current: false,
        importedAt: '2026-11-01T00:00:00.000Z',
      })
      seedRows(db, {
        rawFileId: 'rf-old',
        period: '2026-10',
        rows: [{ 内部订单号: 999, 店铺名称: '旧店', 卖家实收: 1, SKU: 'OLD' }],
      })
    })

    const datasets = await app.data.datasets()
    expect(datasets.map((dataset) => dataset.id)).toEqual(
      expect.arrayContaining(['jst-orders', 'store-alipay-bill', 'procurement-alipay-bill']),
    )
    const jstDataset = datasets.find((dataset) => dataset.id === 'jst-orders')!
    expect(jstDataset).toMatchObject({
      title: '聚水潭订单明细',
      itemId: 'jst-orders',
      table: '聚水潭订单明细',
      manualImport: false,
    })
    expect(jstDataset.columns.map((column) => column.key)).toEqual(
      expect.arrayContaining(['内部订单号', '店铺名称', '卖家实收', 'SKU']),
    )
    expect(datasets.find((dataset) => dataset.id === 'store-alipay-bill')).toMatchObject({
      manualImport: true,
      table: '店铺支付宝账单',
    })

    const all = await app.data.queryDataset({ datasetId: 'jst-orders', period: '2026-11' })
    expect(all.total).toBe(2)
    expect(all.rows.map((row) => row.内部订单号)).toEqual(
      expect.arrayContaining(['2450750', '2450751']),
    )
    expect(all.rows.find((row) => row.内部订单号 === '2450750')).toMatchObject({
      店铺名称: '联调店',
      卖家实收: '12.5',
      SKU: 'A1',
    })
    expect(all.columns.map((column) => column.key)).toEqual(
      expect.arrayContaining(['内部订单号', '店铺名称', '卖家实收', 'SKU']),
    )

    const keyword = await app.data.queryDataset({ datasetId: 'jst-orders', keyword: '联调店' })
    expect(keyword.total).toBe(1)
    expect(keyword.rows[0].内部订单号).toBe('2450750')

    const filtered = await app.data.queryDataset({
      datasetId: 'jst-orders',
      filters: { SKU: 'abc' },
    })
    expect(filtered.total).toBe(1)
    expect(filtered.rows[0].内部订单号).toBe('2450751')

    await expect(
      app.data.queryDataset({ datasetId: 'jst-orders', filters: { 不存在列: 'x' } }),
    ).rejects.toThrow('未知过滤列：不存在列')
    await expect(app.data.queryDataset({ datasetId: 'missing' })).rejects.toThrow(
      '数据表不存在：missing',
    )
    const manualQuery = await app.data.queryDataset({ datasetId: 'store-alipay-bill' })
    expect(manualQuery.rows).toEqual([])
    expect(manualQuery.columns.map((column) => column.key)).toContain('账号名称')

    const rawFiles = await app.data.listRawFiles()
    expect(rawFiles.map((file) => file.id)).toEqual(['rf-cur', 'rf-old'])
    expect(rawFiles[0]).toMatchObject({
      source: 'jst-orders',
      period: '2026-11',
      ownerId: 'acc-1',
      ownerName: '二组',
      parseStatus: 'done',
      isCurrent: true,
    })
    expect((await app.data.listRawFiles({ period: '2026-11' })).map((file) => file.id)).toEqual([
      'rf-cur',
    ])
    expect((await app.data.listRawFiles({ source: 'jst-orders' })).map((file) => file.id)).toEqual([
      'rf-cur',
      'rf-old',
    ])
    expect(await app.data.listRawFiles({ source: 'other' })).toEqual([])

    const revealed = await app.data.revealRawFile('rf-cur')
    expect(revealed).toBe(
      resolve(dataDir, 'raw', '2026-11', 'jst-orders', 'account-acc-1', 'rf-cur.json'),
    )
    expect(existsSync(revealed)).toBe(true)
    await expect(app.data.revealRawFile('missing')).rejects.toThrow('原始文件不存在：missing')
  })

  it('imports a manual bill CSV through account mappings and persists mapping changes', async () => {
    const app = openApp()
    const csvPath = join(base, '20886427316302000156_202611_账务明细_1.csv')
    writeFileSync(csvPath, sampleAlipayCsv([ROW_INCOME, ROW_EXPENSE]), 'utf8')

    expect(await app.data.listBillAccountMappings('store-alipay-bill')).toEqual([])
    await expect(
      app.data.importManualBill({
        datasetId: 'store-alipay-bill',
        filePath: csvPath,
        fileName: '20886427316302000156_202611_账务明细_1.csv',
      }),
    ).rejects.toThrow(`账单账号 ${ACCOUNT_ID} 未配置账号映射`)

    const mapping = await app.data.saveBillAccountMapping({
      datasetId: 'store-alipay-bill',
      accountId: ACCOUNT_ID,
      accountName: ' 一号店 ',
    })
    expect(mapping).toEqual({
      datasetId: 'store-alipay-bill',
      accountId: ACCOUNT_ID,
      accountName: '一号店',
      updatedAt: NOW,
    })
    expect(await app.data.listBillAccountMappings('store-alipay-bill')).toEqual([mapping])
    await expect(
      app.data.saveBillAccountMapping({
        datasetId: 'store-alipay-bill',
        accountId: ACCOUNT_ID,
        accountName: '   ',
      }),
    ).rejects.toThrow('账号名称不能为空')
    await expect(app.data.listBillAccountMappings('missing')).rejects.toThrow(
      '未知的手动导入数据表：missing',
    )

    const imported = await app.data.importManualBill({
      datasetId: 'store-alipay-bill',
      filePath: csvPath,
      fileName: '20886427316302000156_202611_账务明细_1.csv',
    })
    expect(imported).toMatchObject({
      parseStatus: 'done',
      failure: null,
      rowCount: 2,
      parseErrors: [],
      tableName: '店铺支付宝账单',
    })
    expect(imported.rawFile).toMatchObject({
      source: 'store-alipay-bill',
      period: '2026-11',
      ownerId: ACCOUNT_ID,
      ownerName: '一号店',
      isCurrent: true,
    })
    expect(imported.rawFile.path).toMatch(
      new RegExp(`^raw/2026-11/store-alipay-bill/account-${ACCOUNT_ID}/`),
    )
    expect(existsSync(join(dataDir, ...imported.rawFile.path.split('/')))).toBe(true)
    expect((await app.data.listRawFiles({ source: 'store-alipay-bill' })).map((file) => file.id)).toEqual([
      imported.rawFile.id,
    ])

    const importedRows = await app.data.queryDataset({
      datasetId: 'store-alipay-bill',
      period: '2026-11',
    })
    expect(importedRows.total).toBe(2)
    expect(importedRows.rows.map((row) => row.账务流水号)).toEqual(
      expect.arrayContaining(['1570854945065821200', '1570855798455620200']),
    )
    expect(importedRows.rows.every((row) => row.账号名称 === '一号店')).toBe(true)

    const renamed = await app.data.saveBillAccountMapping({
      datasetId: 'store-alipay-bill',
      accountId: ACCOUNT_ID,
      accountName: '二号店',
    })
    expect(renamed.accountName).toBe('二号店')
    expect((await app.data.listRawFiles({ source: 'store-alipay-bill' }))[0].ownerName).toBe('二号店')
    const renamedRows = await app.data.queryDataset({
      datasetId: 'store-alipay-bill',
      period: '2026-11',
    })
    expect(renamedRows.rows.every((row) => row.账号名称 === '二号店')).toBe(true)

    await expect(
      app.data.removeBillAccountMapping({ datasetId: 'store-alipay-bill', accountId: ACCOUNT_ID }),
    ).resolves.toBeUndefined()
    expect(await app.data.listBillAccountMappings('store-alipay-bill')).toEqual([])
  })
})
