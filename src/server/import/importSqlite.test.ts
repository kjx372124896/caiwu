import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeCollectionRows as writeLegacyRows } from '../../core/collection/tables'
import { migrate, openDatabase } from '../../core/db/database'
import { createTestPgDb } from '../db/testDb'
import { importLegacySqlite } from './importSqlite'

const tempDirs: string[] = []
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // best effort cleanup
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Fixture {
  root: string
  sqlitePath: string
  rawDir: string
  dataDir: string
  sourcePath: string
  content: string
}

const LEGACY_RAW_PATH = '/old/raw/2026-11/jst-orders/account-acc-1/report.json'
const CONTENT = JSON.stringify([{ 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' }])

function buildFixture(opts: {
  writeRawFile?: boolean
  rawFiles?: Array<Record<string, unknown>>
  legacyRawPath?: string
} = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'wb-import-'))
  tempDirs.push(root)
  const sqlitePath = join(root, 'data.db')
  const rawDir = join(root, 'legacy-raw')
  const dataDir = join(root, 'server-data')
  const sourcePath = join(rawDir, '2026-11', 'jst-orders', 'account-acc-1', 'report.json')
  const now = '2026-12-18T00:00:00.000Z'

  const db = openDatabase(sqlitePath)
  try {
    migrate(db)
    db.prepare(
      `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at, is_builtin)
       VALUES ('cat-1', '聚水潭', 'jst', 0, ?, ?, 0)`,
    ).run(now, now)
    db.prepare(
      `INSERT INTO accounts
         (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
       VALUES ('acc-1', 'cat-1', '二组', '二组', 'pending_login', '', ?, ?)`,
    ).run(now, now)
    const rawFiles = opts.rawFiles ?? [
      {
        id: 'rf-1',
        path: opts.legacyRawPath ?? LEGACY_RAW_PATH,
        sha256: 'h1',
        source: 'jst-orders',
        period: '2026-11',
        owner_type: 'account',
        owner_id: 'acc-1',
        batch_id: 'b-1',
        is_current: 1,
        parse_status: 'done',
        imported_at: now,
      },
    ]
    for (const file of rawFiles) {
      db.prepare(
        `INSERT INTO raw_files
           (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        file.id as string,
        file.path as string,
        file.sha256 as string,
        file.source as string,
        file.period as string,
        file.owner_type as string,
        file.owner_id as string,
        file.batch_id as string,
        file.is_current as number,
        file.parse_status as string,
        file.imported_at as string,
      )
    }
    writeLegacyRows(db, {
      itemId: 'jst-orders',
      tableName: 'jst_orders_data',
      title: '聚水潭订单明细',
      rawFileId: 'rf-1',
      accountId: 'acc-1',
      period: '2026-11',
      rows: [{ 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' }],
      now,
    })
  } finally {
    db.close()
  }

  if (opts.writeRawFile !== false) {
    mkdirSync(join(rawDir, '2026-11', 'jst-orders', 'account-acc-1'), { recursive: true })
    writeFileSync(sourcePath, CONTENT, 'utf8')
  }

  return { root, sqlitePath, rawDir, dataDir, sourcePath, content: CONTENT }
}

async function pg() {
  const ctx = await createTestPgDb()
  cleanups.push(ctx.cleanup)
  return ctx
}

describe('legacy SQLite importer', () => {
  it('imports raw files and dynamic tables into PostgreSQL with Chinese names', async () => {
    const fixture = buildFixture()
    const ctx = await pg()
    const importedAt = new Date('2026-12-19T00:00:00.000Z')

    const summary = await importLegacySqlite({
      sqlitePath: fixture.sqlitePath,
      rawDir: fixture.rawDir,
      dataDir: fixture.dataDir,
      db: ctx.db,
      now: () => importedAt,
    })
    expect(summary).toEqual({ rawFiles: 1, tables: ['聚水潭订单明细'], rows: 1 })

    const rawRows = await ctx.db.queryRows(`SELECT * FROM "原始文件"`)
    expect(rawRows).toHaveLength(1)
    expect(rawRows[0]).toMatchObject({
      编号: 'rf-1',
      原始文件名: 'report.json',
      存储路径: 'raw/2026-11/jst-orders/account-acc-1/report.json',
      哈希: 'h1',
      来源: 'jst-orders',
      账期: '2026-11',
      所属类型: 'account',
      所属编号: 'acc-1',
      所属名称: '二组',
      版本批次编号: 'b-1',
      是否当前: true,
      解析状态: 'done',
      上传用户编号: null,
    })
    const copied = join(fixture.dataDir, 'raw/2026-11/jst-orders/account-acc-1/report.json')
    expect(existsSync(copied)).toBe(true)
    expect(readFileSync(copied, 'utf8')).toBe(fixture.content)

    const metas = await ctx.db.queryRows(
      `SELECT "采集项编号","表名","标题" FROM "采集数据表" ORDER BY "序号"`,
    )
    expect(metas).toEqual([{ 采集项编号: 'jst-orders', 表名: '聚水潭订单明细', 标题: '聚水潭订单明细' }])
    const columns = await ctx.db.queryRows(
      `SELECT "原始表头","物理列名","类型提示" FROM "采集数据表列" ORDER BY "列序号"`,
    )
    expect(columns).toEqual([
      { 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '数字' },
      { 原始表头: '店铺名称', 物理列名: '店铺名称', 类型提示: '文本' },
      { 原始表头: '卖家实收', 物理列名: '卖家实收', 类型提示: '数字' },
      { 原始表头: 'SKU', 物理列名: '列1', 类型提示: '文本' },
    ])
    const rows = await ctx.db.queryRows(
      `SELECT "原始文件编号","账号编号","账期","内部订单号","店铺名称","卖家实收","列1"
         FROM "聚水潭订单明细" ORDER BY "行序号"`,
    )
    expect(rows).toEqual([
      {
        原始文件编号: 'rf-1',
        账号编号: 'acc-1',
        账期: '2026-11',
        内部订单号: '2450750',
        店铺名称: '联调店',
        卖家实收: '12.5',
        列1: 'A1',
      },
    ])

    await expect(
      importLegacySqlite({
        sqlitePath: fixture.sqlitePath,
        rawDir: fixture.rawDir,
        dataDir: fixture.dataDir,
        db: ctx.db,
        now: () => importedAt,
      }),
    ).rejects.toThrow('目标数据库已有业务数据，拒绝导入')
  })

  it('refuses import when the target already has a 原始文件 row', async () => {
    const fixture = buildFixture()
    const ctx = await pg()
    await ctx.db.query(
      `INSERT INTO "原始文件"
         ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
          "版本批次编号","是否当前","解析状态","采集时间")
       VALUES ('existing','raw/x','x.json','h','jst-orders','2026-11','account','acc-x','','b',true,'done',$1)`,
      ['2026-12-01T00:00:00.000Z'],
    )

    await expect(
      importLegacySqlite({
        sqlitePath: fixture.sqlitePath,
        rawDir: fixture.rawDir,
        dataDir: fixture.dataDir,
        db: ctx.db,
      }),
    ).rejects.toThrow('目标数据库已有业务数据，拒绝导入')
  })

  it('fails with 原始文件不存在 and inserts no 原始文件 row when a source raw file is missing', async () => {
    const fixture = buildFixture({ writeRawFile: false })
    const ctx = await pg()

    await expect(
      importLegacySqlite({
        sqlitePath: fixture.sqlitePath,
        rawDir: fixture.rawDir,
        dataDir: fixture.dataDir,
        db: ctx.db,
      }),
    ).rejects.toThrow('原始文件不存在')
    const rawRows = await ctx.db.queryRows<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "原始文件"`)
    expect(rawRows[0].n).toBe('0')
    expect(existsSync(join(fixture.dataDir, 'raw'))).toBe(false)
  })

  it('rejects path traversal and invalid legacy fields before copying or inserting anything', async () => {
    const cases: Array<{ name: string; raw: Record<string, unknown>; error: RegExp }> = [
      {
        name: 'source traversal',
        raw: { source: '../evil' },
        error: /Invalid source/,
      },
      {
        name: 'ownerId traversal',
        raw: { owner_id: 'acc/../../x' },
        error: /Invalid ownerId/,
      },
      {
        name: 'invalid period',
        raw: { period: '../bad' },
        error: /Invalid period/,
      },
      {
        name: 'invalid ownerType',
        raw: { owner_type: 'account/../x' },
        error: /Invalid ownerType/,
      },
    ]
    for (const testCase of cases) {
      const fixture = buildFixture({
        rawFiles: [
          {
            id: 'rf-1',
            path: LEGACY_RAW_PATH,
            sha256: 'h1',
            source: 'jst-orders',
            period: '2026-11',
            owner_type: 'account',
            owner_id: 'acc-1',
            batch_id: 'b-1',
            is_current: 1,
            parse_status: 'done',
            imported_at: '2026-12-18T00:00:00.000Z',
            ...testCase.raw,
          },
        ],
      })
      const ctx = await pg()
      try {
        await expect(
          importLegacySqlite({
            sqlitePath: fixture.sqlitePath,
            rawDir: fixture.rawDir,
            dataDir: fixture.dataDir,
            db: ctx.db,
          }),
          testCase.name,
        ).rejects.toThrow(testCase.error)
        const rawRows = await ctx.db.queryRows<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM "原始文件"`,
        )
        expect(rawRows[0].n, testCase.name).toBe('0')
        expect(existsSync(join(fixture.dataDir, 'raw')), testCase.name).toBe(false)
      } finally {
        await ctx.cleanup()
      }
    }
  })

  it('extracts Windows legacy raw paths safely', async () => {
    const fixture = buildFixture({
      legacyRawPath: 'C:\\old\\raw\\2026-11\\jst-orders\\account-acc-1\\report.json',
    })
    const ctx = await pg()
    const summary = await importLegacySqlite({
      sqlitePath: fixture.sqlitePath,
      rawDir: fixture.rawDir,
      dataDir: fixture.dataDir,
      db: ctx.db,
    })
    expect(summary.rawFiles).toBe(1)
    const rawRows = await ctx.db.queryRows<{ 原始文件名: string; 存储路径: string }>(
      `SELECT "原始文件名","存储路径" FROM "原始文件" WHERE "编号" = 'rf-1'`,
    )
    expect(rawRows[0]).toEqual({
      原始文件名: 'report.json',
      存储路径: 'raw/2026-11/jst-orders/account-acc-1/report.json',
    })
    expect(existsSync(join(fixture.dataDir, 'raw/2026-11/jst-orders/account-acc-1/report.json'))).toBe(
      true,
    )
  })

  it('rolls back database writes and removes copied files when a later import step fails', async () => {
    const fixture = buildFixture()
    const ctx = await pg()
    await ctx.db.query(
      `CREATE FUNCTION fail_meta_insert() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'import boom'; END $$`,
    )
    await ctx.db.query(
      `CREATE TRIGGER fail_meta_insert BEFORE INSERT ON "采集数据表"
       FOR EACH ROW EXECUTE FUNCTION fail_meta_insert()`,
    )

    await expect(
      importLegacySqlite({
        sqlitePath: fixture.sqlitePath,
        rawDir: fixture.rawDir,
        dataDir: fixture.dataDir,
        db: ctx.db,
      }),
    ).rejects.toThrow('import boom')
    const rawRows = await ctx.db.queryRows<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "原始文件"`)
    expect(rawRows[0].n).toBe('0')
    const dynamic = await ctx.db.queryRows<{ t: string | null }>(
      `SELECT to_regclass('"聚水潭订单明细"')::text AS t`,
    )
    expect(dynamic[0].t).toBeNull()
    expect(existsSync(join(fixture.dataDir, 'raw/2026-11/jst-orders/account-acc-1/report.json'))).toBe(
      false,
    )
  })
})
