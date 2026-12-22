import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_COLLECTION_ITEMS } from '../collection/items/index'
import { createCollectionRegistry, type CollectionRegistry } from '../collection/registry'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import { ALIPAY_BILL_HEADERS } from '../imports/alipayBill'
import { saveBillAccountMapping } from './accountMappings'
import {
  getRawFileDownload,
  hasAccountData,
  importManualBillAndIngest,
  importRawFileAndIngest,
  listRawFiles,
  type IngestRawFileInput,
} from './rawFiles'

let ctx: { db: Db; close(): void }
let dataDir: string
let workDir: string
let registry: CollectionRegistry

beforeEach(() => {
  ctx = createTestDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-raw-files-data-'))
  workDir = mkdtempSync(join(tmpdir(), 'wb-raw-files-src-'))
  registry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) registry.register(item)
})

afterEach(() => {
  ctx.close()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
})

let fileSeq = 0

function makeJsonFile(rows: unknown, name = 'data.json'): string {
  const dir = join(workDir, String(fileSeq++))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, typeof rows === 'string' ? rows : JSON.stringify(rows), 'utf8')
  return file
}

function ingest(
  filePath: string,
  overrides: Partial<IngestRawFileInput> = {},
  deps: { dataDir: string; now?: () => Date; newId?: () => string } = { dataDir },
) {
  return importRawFileAndIngest(
    ctx.db,
    registry,
    {
      itemId: 'jst-orders',
      period: '2026-11',
      accountId: 'acc-1',
      accountName: '二组',
      params: {},
      filePath,
      fileName: basename(filePath),
      ...overrides,
    },
    deps,
  )
}

function countRows(sql: string, ...params: (string | number | null)[]): number {
  const row = ctx.db.prepare(sql).get(...params) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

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

function writeCsv(text: string, fileName = '20886427316302000156_202611_账务明细_1.csv'): string {
  const dir = join(workDir, `csv-${fileSeq++}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, fileName)
  writeFileSync(file, text, 'utf8')
  return file
}

describe('raw file ingestion', () => {
  it('stores file, registers current raw file and writes Chinese dynamic table rows', async () => {
    const content = JSON.stringify([
      { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' },
    ])
    const src = makeJsonFile(content)
    const result = await ingest(src)

    expect(result.parseStatus).toBe('done')
    expect(result.rowCount).toBe(1)
    expect(result.failure).toBeNull()
    expect(result.tableName).toBe('聚水潭订单明细')
    expect(result.columnCount).toBe(4)
    expect(result.rawFile.isCurrent).toBe(true)
    expect(result.rawFile.ownerName).toBe('二组')
    expect(result.rawFile.ownerId).toBe('acc-1')
    expect(result.rawFile.source).toBe('jst-orders')
    expect(result.rawFile.period).toBe('2026-11')
    expect(result.rawFile.path).toMatch(
      /^raw\/2026-11\/jst-orders\/account-acc-1\/\d+-[0-9a-f]{8}-data\.json$/,
    )
    const onDisk = join(dataDir, result.rawFile.path)
    expect(existsSync(onDisk)).toBe(true)
    expect(readFileSync(onDisk, 'utf8')).toBe(content)

    const rawRow = ctx.db
      .prepare(`SELECT "上传用户编号","解析状态" FROM "原始文件" WHERE "编号" = ?`)
      .get(result.rawFile.id) as Record<string, unknown> | undefined
    expect(rawRow).toEqual({ 上传用户编号: null, 解析状态: 'done' })

    const rows = ctx.db
      .prepare(`SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`)
      .all(result.rawFile.id) as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ 卖家实收: '12.5', 列1: 'A1', 店铺名称: '联调店' })
  })

  it('reuses the raw file when content is identical and rewrites rows', async () => {
    const rows = [{ 内部订单号: 1, 店铺名称: '联调店', 卖家实收: 5, SKU: 'D1' }]
    const first = await ingest(makeJsonFile(rows), {
      accountId: 'acc-dup',
      accountName: '去重店',
    })
    const second = await ingest(makeJsonFile(rows), {
      accountId: 'acc-dup',
      accountName: '去重店',
    })
    expect(second.rawFile.id).toBe(first.rawFile.id)
    expect(countRows(`SELECT COUNT(*) AS n FROM "原始文件" WHERE "所属编号" = ?`, 'acc-dup')).toBe(1)
    expect(
      countRows(`SELECT COUNT(*) AS n FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`, first.rawFile.id),
    ).toBe(1)
  })

  it('marks the previous version non-current when content changes', async () => {
    const first = await ingest(makeJsonFile([{ 内部订单号: 1, 店铺名称: 'A', 卖家实收: 1, SKU: 'V1' }]), {
      accountId: 'acc-ver',
      accountName: '版本店',
    })
    const second = await ingest(
      makeJsonFile([
        { 内部订单号: 2, 店铺名称: 'A', 卖家实收: 2, SKU: 'V2' },
        { 内部订单号: 3, 店铺名称: 'A', 卖家实收: 3, SKU: 'V3' },
      ]),
      { accountId: 'acc-ver', accountName: '版本店' },
    )
    expect(second.rawFile.id).not.toBe(first.rawFile.id)

    const versions = ctx.db
      .prepare(
        `SELECT "编号","是否当前" FROM "原始文件" WHERE "所属编号" = 'acc-ver' ORDER BY "序号"`,
      )
      .all() as { 编号: string; 是否当前: number }[]
    expect(versions).toEqual([
      { 编号: first.rawFile.id, 是否当前: 0 },
      { 编号: second.rawFile.id, 是否当前: 1 },
    ])
    expect(
      countRows(
        `SELECT COUNT(*) AS n FROM "聚水潭订单明细" t
           JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
          WHERE rf."是否当前" = 1 AND t."账号编号" = 'acc-ver'`,
      ),
    ).toBe(2)
  })

  it('rejects ingesting a stored raw file whose path escapes the data dir', async () => {
    const content = JSON.stringify([{ 内部订单号: 9, 店铺名称: '越界店', 卖家实收: 9, SKU: 'E1' }])
    const src = makeJsonFile(content, 'escape.json')
    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex')
    ctx.db
      .prepare(
        `INSERT INTO "原始文件"
           ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
            "版本批次编号","是否当前","解析状态","采集时间")
         VALUES ('rf-escape-ingest','../outside.json','escape.json',?,'jst-orders','2026-11','account','acc-escape-ingest','越界店','batch-escape-ingest',1,'done','2026-12-19T00:00:00.000Z')`,
      )
      .run(sha256)
    const outsidePath = resolve(dataDir, '..', 'outside.json')
    expect(existsSync(outsidePath)).toBe(false)

    await expect(
      ingest(src, { accountId: 'acc-escape-ingest', accountName: '越界店' }),
    ).rejects.toThrow('原始文件路径超出数据目录')

    expect(existsSync(outsidePath)).toBe(false)
    expect(countRows(`SELECT COUNT(*) AS n FROM "采集数据表"`)).toBe(0)
    const raw = ctx.db
      .prepare(`SELECT "解析状态" FROM "原始文件" WHERE "编号" = 'rf-escape-ingest'`)
      .get() as { 解析状态: string } | undefined
    expect(raw?.解析状态).toBe('done')
  })

  it('promotes an earlier version back to current when its content is re-imported', async () => {
    const first = await ingest(
      makeJsonFile([{ 内部订单号: 1, 店铺名称: 'A', 卖家实收: 10, SKU: 'A1' }]),
      { accountId: 'acc-promote', accountName: '回归店' },
    )
    const second = await ingest(
      makeJsonFile([{ 内部订单号: 2, 店铺名称: 'A', 卖家实收: 20, SKU: 'B1' }]),
      { accountId: 'acc-promote', accountName: '回归店' },
    )
    const third = await ingest(
      makeJsonFile([{ 内部订单号: 1, 店铺名称: 'A', 卖家实收: 10, SKU: 'A1' }]),
      { accountId: 'acc-promote', accountName: '回归店' },
    )
    expect(third.rawFile.id).toBe(first.rawFile.id)
    expect(third.rawFile.isCurrent).toBe(true)
    expect(third.parseStatus).toBe('done')
    expect(third.rowCount).toBe(1)

    const versions = ctx.db
      .prepare(
        `SELECT "编号","是否当前" FROM "原始文件" WHERE "所属编号" = 'acc-promote' ORDER BY "序号"`,
      )
      .all() as { 编号: string; 是否当前: number }[]
    expect(versions).toEqual([
      { 编号: first.rawFile.id, 是否当前: 1 },
      { 编号: second.rawFile.id, 是否当前: 0 },
    ])
    expect(
      countRows(
        `SELECT COUNT(*) AS n FROM "原始文件" WHERE "所属编号" = 'acc-promote' AND "是否当前" = 1`,
      ),
    ).toBe(1)
    const currentRows = ctx.db
      .prepare(
        `SELECT t."原始文件编号","内部订单号","卖家实收" FROM "聚水潭订单明细" t
           JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
          WHERE rf."是否当前" = 1 AND t."账号编号" = 'acc-promote' ORDER BY t."行序号"`,
      )
      .all() as Record<string, unknown>[]
    expect(currentRows).toEqual([
      { 原始文件编号: first.rawFile.id, 内部订单号: '1', 卖家实收: '10' },
    ])
  })

  it('reports bad JSON as parse failure without writing rows', async () => {
    await ingest(makeJsonFile([{ 内部订单号: 1 }]), {
      accountId: 'acc-good',
      accountName: '正常店',
    })
    const result = await ingest(makeJsonFile('{bad'), {
      accountId: 'acc-bad',
      accountName: '坏文件店',
    })
    expect(result.parseStatus).toBe('failed')
    expect(result.failure?.startsWith('解析失败：')).toBe(true)
    expect(result.rowCount).toBe(0)
    const raw = ctx.db
      .prepare(`SELECT "解析状态" FROM "原始文件" WHERE "编号" = ?`)
      .get(result.rawFile.id) as { 解析状态: string } | undefined
    expect(raw?.解析状态).toBe('failed')
    expect(
      countRows(`SELECT COUNT(*) AS n FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`, result.rawFile.id),
    ).toBe(0)
  })

  it('fails for non-array JSON and unsupported extensions', async () => {
    const nonArray = await ingest(makeJsonFile('{"a":1}'), {
      accountId: 'acc-root',
      accountName: '非数组店',
    })
    expect(nonArray.parseStatus).toBe('failed')
    expect(nonArray.failure).toContain('解析失败')
    expect(nonArray.rowCount).toBe(0)
    const raw = ctx.db
      .prepare(`SELECT "解析状态" FROM "原始文件" WHERE "编号" = ?`)
      .get(nonArray.rawFile.id) as { 解析状态: string } | undefined
    expect(raw?.解析状态).toBe('failed')

    const unsupported = await ingest(makeJsonFile('hello', 'data.txt'), {
      accountId: 'acc-txt',
      accountName: '文本店',
    })
    expect(unsupported.parseStatus).toBe('failed')
    expect(unsupported.failure).toContain('解析失败')
    expect(unsupported.failure).toContain('不支持的文件格式')
    expect(unsupported.rowCount).toBe(0)
  })

  it('skips non-object rows and records row-level errors', async () => {
    const result = await ingest(
      makeJsonFile([
        { 内部订单号: 1, 店铺名称: 'A', 卖家实收: 1, SKU: 'X1' },
        123,
        { 内部订单号: 2, 店铺名称: 'A', 卖家实收: 2, SKU: 'X2' },
      ]),
      { accountId: 'acc-mixed', accountName: '混排店' },
    )
    expect(result.parseStatus).toBe('done')
    expect(result.failure).toBeNull()
    expect(result.rowCount).toBe(2)
    expect(result.parseErrors).toEqual([{ rowNumber: 2, message: '不是对象' }])
  })

  it('validates export fields for xlsx uploads', async () => {
    async function makeXlsx(headers: string[], values: unknown[]): Promise<string> {
      const file = join(workDir, `${fileSeq++}-orders.xlsx`)
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('订单')
      ws.addRow(headers)
      ws.addRow(values)
      await wb.xlsx.writeFile(file)
      return file
    }
    const goodFile = await makeXlsx(['店铺名称', '内部订单号', '卖家实收'], ['联调店', 100, 25.5])
    const good = await ingest(goodFile, {
      accountId: 'acc-xlsx',
      accountName: '表格店',
      params: { exportFields: '店铺名称,内部订单号,卖家实收' },
    })
    expect(good.parseStatus).toBe('done')
    expect(good.rowCount).toBe(1)
    expect(good.failure).toBeNull()

    const badFile = await makeXlsx(['店铺名称', '内部订单号'], ['联调店', 100])
    const bad = await ingest(badFile, {
      accountId: 'acc-xlsx-2',
      accountName: '表格店2',
      params: { exportFields: '店铺名称,内部订单号,卖家实收' },
    })
    expect(bad.parseStatus).toBe('failed')
    expect(bad.failure).toContain('导出文件列与配置的导出字段不一致：缺少')
    expect(bad.failure).toContain('卖家实收')
  })

  it('requires an account mapping before importing a manual alipay bill', async () => {
    const file = writeCsv(sampleAlipayCsv([ROW_INCOME]))
    await expect(
      importManualBillAndIngest(
        ctx.db,
        { datasetId: 'store-alipay-bill', filePath: file, fileName: basename(file) },
        { dataDir },
      ),
    ).rejects.toThrow('账单账号 20886427316302000156 未配置账号映射')
  })

  it('imports a manual alipay bill csv using the mapped account name', async () => {
    const accountId = '20886427316302000156'
    saveBillAccountMapping(
      ctx.db,
      { datasetId: 'store-alipay-bill', accountId, accountName: '一号店' },
      new Date('2026-12-19T00:00:00.000Z'),
    )
    const file = writeCsv(sampleAlipayCsv([ROW_INCOME, ROW_EXPENSE]))
    const result = await importManualBillAndIngest(
      ctx.db,
      { datasetId: 'store-alipay-bill', filePath: file, fileName: basename(file) },
      { dataDir },
    )
    expect(result.parseStatus).toBe('done')
    expect(result.failure).toBeNull()
    expect(result.rowCount).toBe(2)
    expect(result.parseErrors).toEqual([])
    expect(result.tableName).toBe('店铺支付宝账单')
    expect(result.rawFile.source).toBe('store-alipay-bill')
    expect(result.rawFile.period).toBe('2026-11')
    expect(result.rawFile.ownerId).toBe(accountId)
    expect(result.rawFile.ownerName).toBe('一号店')
    expect(result.rawFile.isCurrent).toBe(true)
    expect(result.rawFile.path).toMatch(
      /^raw\/2026-11\/store-alipay-bill\/account-20886427316302000156\//,
    )

    const rows = ctx.db
      .prepare(
        `SELECT "账号名称","账务流水号","收入金额（+元）","支出金额（-元）" FROM "店铺支付宝账单"
          WHERE "原始文件编号" = ? ORDER BY "行序号"`,
      )
      .all(result.rawFile.id) as Record<string, string | null>[]
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      账号名称: '一号店',
      账务流水号: '1570854945065821200',
      '收入金额（+元）': '100.00',
      '支出金额（-元）': '0.00',
    })
    expect(rows[1]).toMatchObject({
      账号名称: '一号店',
      账务流水号: '1570855798455620200',
      '收入金额（+元）': '0.00',
      '支出金额（-元）': '-200.00',
    })
  })

  it('rejects unsafe path segments and detects account data', async () => {
    const src = makeJsonFile([{ 内部订单号: 1 }])
    await expect(ingest(src, { accountId: '../x' })).rejects.toThrow(/Invalid accountId/)
    await expect(ingest(src, { accountId: 'a/b' })).rejects.toThrow(/Invalid accountId/)
    await expect(ingest(src, { itemId: '..' })).rejects.toThrow(/Invalid itemId/)
    await expect(ingest(src, { itemId: 'a/b' })).rejects.toThrow(/Invalid itemId/)
    await ingest(src, { accountId: 'acc-safe' })
    expect(hasAccountData(ctx.db, 'acc-safe')).toBe(true)
    expect(hasAccountData(ctx.db, 'no-such-account')).toBe(false)
  })

  it('lists raw files from the raw file table and filters by period or source', async () => {
    const older = await ingest(
      makeJsonFile([{ 内部订单号: 1 }]),
      { period: '2026-10', accountId: 'acc-list', accountName: '列表店' },
      { dataDir, now: () => new Date('2026-11-01T00:00:00.000Z') },
    )
    const newer = await ingest(
      makeJsonFile([{ 内部订单号: 2 }]),
      { period: '2026-11', accountId: 'acc-list', accountName: '列表店' },
      { dataDir, now: () => new Date('2026-12-01T00:00:00.000Z') },
    )
    ctx.db
      .prepare(`UPDATE "原始文件" SET "所属名称" = ? WHERE "编号" = ?`)
      .run('改名店', older.rawFile.id)

    const all = listRawFiles(ctx.db)
    expect(all.map((item) => item.id)).toEqual([newer.rawFile.id, older.rawFile.id])
    expect(all.find((item) => item.id === older.rawFile.id)?.ownerName).toBe('改名店')

    expect(listRawFiles(ctx.db, { period: '2026-10' }).map((item) => item.id)).toEqual([
      older.rawFile.id,
    ])
    expect(listRawFiles(ctx.db, { source: 'jst-orders' })).toHaveLength(2)
    expect(listRawFiles(ctx.db, { source: 'other-item' })).toEqual([])
  })

  it('resolves raw file downloads inside the data dir and rejects escaping paths', async () => {
    const result = await ingest(makeJsonFile([{ 内部订单号: 1 }]))
    const download = getRawFileDownload(ctx.db, dataDir, result.rawFile.id)
    expect(download.absolutePath).toBe(resolve(dataDir, result.rawFile.path))
    expect(download.fileName).toBe('data.json')
    expect(existsSync(download.absolutePath)).toBe(true)

    ctx.db
      .prepare(
        `INSERT INTO "原始文件"
           ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
            "版本批次编号","是否当前","解析状态","采集时间")
         VALUES ('rf-escape','../outside.txt','outside.txt','hash-escape','jst-orders','2026-11','account','acc-escape','越界店','batch-escape',1,'done','2026-12-19T00:00:00.000Z')`,
      )
      .run()
    expect(() => getRawFileDownload(ctx.db, dataDir, 'rf-escape')).toThrow('原始文件路径超出数据目录')
    expect(() => getRawFileDownload(ctx.db, dataDir, 'missing-id')).toThrow('原始文件不存在')
  })
})
