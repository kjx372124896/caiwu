import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUILTIN_COLLECTION_ITEMS } from '../../core/collection/items/index'
import { createCollectionRegistry, type CollectionRegistry } from '../../core/collection/registry'
import { createTestPgDb } from '../db/testDb'
import { hasAccountData, importRawFileAndIngest } from './rawFiles'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string
let workDir: string
let registry: CollectionRegistry

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-raw-files-data-'))
  workDir = mkdtempSync(join(tmpdir(), 'wb-raw-files-src-'))
  registry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) registry.register(item)
})

afterAll(async () => {
  await ctx.cleanup()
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
  sourceFile: string,
  overrides: Partial<Parameters<typeof importRawFileAndIngest>[2]> = {},
  deps: Parameters<typeof importRawFileAndIngest>[3] = { dataDir },
) {
  return importRawFileAndIngest(
    ctx.db,
    registry,
    {
      sourceFile,
      source: 'jst-orders',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'acc-1',
      ownerName: '二组',
      uploadUserId: 'u-1',
      params: {},
      ...overrides,
    },
    deps,
  )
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
    expect(result.rawFile.path).toMatch(
      /^raw\/2026-11\/jst-orders\/account-acc-1\/\d+-[0-9a-f]{8}-data\.json$/,
    )
    const onDisk = join(dataDir, result.rawFile.path)
    expect(existsSync(onDisk)).toBe(true)
    expect(readFileSync(onDisk, 'utf8')).toBe(content)

    const rawRows = await ctx.db.queryRows<{ 上传用户编号: string; 解析状态: string }>(
      `SELECT "上传用户编号","解析状态" FROM "原始文件" WHERE "编号" = $1`,
      [result.rawFile.id],
    )
    expect(rawRows[0]).toEqual({ 上传用户编号: 'u-1', 解析状态: 'done' })

    const rows = await ctx.db.queryRows(
      `SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = $1`,
      [result.rawFile.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ 卖家实收: '12.5', 列1: 'A1', 店铺名称: '联调店' })
  })

  it('reuses the raw file when content is identical and rewrites rows', async () => {
    const rows = [{ 内部订单号: 1, 店铺名称: '联调店', 卖家实收: 5, SKU: 'D1' }]
    const first = await ingest(makeJsonFile(rows), {
      ownerId: 'acc-dup',
      ownerName: '去重店',
    })
    const second = await ingest(makeJsonFile(rows), {
      ownerId: 'acc-dup',
      ownerName: '去重店',
    })
    expect(second.rawFile.id).toBe(first.rawFile.id)
    const rawCount = await ctx.db.queryRows<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "原始文件" WHERE "所属编号" = $1`,
      ['acc-dup'],
    )
    expect(Number(rawCount[0].n)).toBe(1)
    const dataCount = await ctx.db.queryRows<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "聚水潭订单明细" WHERE "原始文件编号" = $1`,
      [first.rawFile.id],
    )
    expect(Number(dataCount[0].n)).toBe(1)
  })

  it('marks the previous version non-current when content changes', async () => {
    const first = await ingest(makeJsonFile([{ 内部订单号: 1, 店铺名称: 'A', 卖家实收: 1, SKU: 'V1' }]), {
      ownerId: 'acc-ver',
      ownerName: '版本店',
    })
    const second = await ingest(
      makeJsonFile([
        { 内部订单号: 2, 店铺名称: 'A', 卖家实收: 2, SKU: 'V2' },
        { 内部订单号: 3, 店铺名称: 'A', 卖家实收: 3, SKU: 'V3' },
      ]),
      { ownerId: 'acc-ver', ownerName: '版本店' },
    )
    expect(second.rawFile.id).not.toBe(first.rawFile.id)

    const versions = await ctx.db.queryRows<{ 编号: string; 是否当前: boolean }>(
      `SELECT "编号","是否当前" FROM "原始文件" WHERE "所属编号" = 'acc-ver' ORDER BY "序号"`,
    )
    expect(versions).toEqual([
      { 编号: first.rawFile.id, 是否当前: false },
      { 编号: second.rawFile.id, 是否当前: true },
    ])
    const currentRows = await ctx.db.queryRows<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "聚水潭订单明细" t
         JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
        WHERE rf."是否当前" = true AND t."账号编号" = 'acc-ver'`,
    )
    expect(Number(currentRows[0].n)).toBe(2)
  })

  it('reports bad JSON as parse failure without writing rows', async () => {
    const result = await ingest(makeJsonFile('{bad'), {
      ownerId: 'acc-bad',
      ownerName: '坏文件店',
    })
    expect(result.parseStatus).toBe('failed')
    expect(result.failure?.startsWith('解析失败：')).toBe(true)
    expect(result.rowCount).toBe(0)
    const raw = await ctx.db.queryRows<{ 解析状态: string }>(
      `SELECT "解析状态" FROM "原始文件" WHERE "编号" = $1`,
      [result.rawFile.id],
    )
    expect(raw[0].解析状态).toBe('failed')
    const rows = await ctx.db.queryRows(
      `SELECT * FROM "聚水潭订单明细" WHERE "原始文件编号" = $1`,
      [result.rawFile.id],
    )
    expect(rows).toHaveLength(0)
  })

  it('skips non-object rows and records row-level errors', async () => {
    const result = await ingest(
      makeJsonFile([
        { 内部订单号: 1, 店铺名称: 'A', 卖家实收: 1, SKU: 'X1' },
        123,
        { 内部订单号: 2, 店铺名称: 'A', 卖家实收: 2, SKU: 'X2' },
      ]),
      { ownerId: 'acc-mixed', ownerName: '混排店' },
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
      ownerId: 'acc-xlsx',
      ownerName: '表格店',
      params: { exportFields: '店铺名称,内部订单号,卖家实收' },
    })
    expect(good.parseStatus).toBe('done')
    expect(good.rowCount).toBe(1)
    expect(good.failure).toBeNull()

    const badFile = await makeXlsx(['店铺名称', '内部订单号'], ['联调店', 100])
    const bad = await ingest(badFile, {
      ownerId: 'acc-xlsx-2',
      ownerName: '表格店2',
      params: { exportFields: '店铺名称,内部订单号,卖家实收' },
    })
    expect(bad.parseStatus).toBe('failed')
    expect(bad.failure).toContain('导出文件列与配置的导出字段不一致：缺少')
    expect(bad.failure).toContain('卖家实收')
  })

  it('rejects unsafe path segments and detects account data', async () => {
    const src = makeJsonFile([{ 内部订单号: 1 }])
    await expect(ingest(src, { ownerId: '../x' })).rejects.toThrow(/Invalid ownerId/)
    await expect(ingest(src, { source: 'a/b' })).rejects.toThrow(/Invalid source/)
    expect(await hasAccountData(ctx.db, 'acc-1')).toBe(true)
    expect(await hasAccountData(ctx.db, 'no-such-account')).toBe(false)
  })
})
