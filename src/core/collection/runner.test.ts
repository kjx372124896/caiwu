import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { IngestRawFileResult } from '../data/rawFiles'
import type { LoginStatus } from '../accounts/accounts'
import type { LoginCheckResult } from '../accounts/loginService'
import { type Db, migrate, openDatabase } from '../db/database'
import { type CollectionRegistry, createCollectionRegistry } from './registry'
import { type CollectionRunner, createCollectionRunner } from './runner'
import type { CollectionItem, ScriptContext, ScriptResult } from './types'
import { wpsPurchaseRegistrationItem } from './items/wpsPurchaseRegistration'
import { WPS_ACCOUNT_ID, WPS_CATEGORY_ID } from '../accounts/wpsConstants'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeDemoItem(overrides: Partial<CollectionItem> = {}): CollectionItem {
  return {
    id: 'demo',
    name: '演示采集',
    description: '演示采集项',
    categoryHint: '演示',
    paramFields: [{ key: 'prefix', label: '前缀', kind: 'text', default: 'x' }],
    paramsSchema: z.object({ prefix: z.string().default('x') }),
    tableName: '演示数据',
    tableTitle: '演示数据',
    buildScript: (ctx) => 'SCRIPT ' + ctx.taskSpaceName,
    ...overrides,
  }
}

function makeIngestResult(
  id: string,
  overrides: Partial<IngestRawFileResult> = {},
): IngestRawFileResult {
  return {
    rawFile: {
      id,
      path: `raw/2026-11/demo/account-acc-1/${id}.json`,
      sha256: `sha-${id}`,
      source: 'demo',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'acc-1',
      ownerName: 'acc-1',
      batchId: `batch-${id}`,
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-01T00:00:00.000Z',
    },
    parseStatus: 'done',
    rowCount: 0,
    parseErrors: [],
    failure: null,
    tableName: '演示数据',
    columnCount: 0,
    ...overrides,
  }
}

interface Harness {
  db: Db
  tmpRoot: string
  registry: CollectionRegistry
  addCategory(id: string, name?: string): void
  addAccount(id: string, categoryId: string, name: string): void
  addField(categoryId: string, id: string, key: string, label: string): void
  addFieldValue(accountId: string, fieldId: string, value: string): void
  addRelation(id: string, name: string, fromCategoryId: string, toCategoryId: string): void
  addLink(relationId: string, fromAccountId: string, toAccountId: string): void
  runner(
    runScript: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>,
    ingest: ReturnType<typeof vi.fn>,
    extra?: {
      now?: () => Date
      newId?: () => string
      autoRelogin?: (accountId: string) => Promise<LoginCheckResult>
      setLoginStatus?: (accountId: string, status: LoginStatus) => void
    },
  ): CollectionRunner
}

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), 'wb-runner-'))
  tempDirs.push(root)
  const tmpRoot = join(root, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const db = openDatabase(':memory:')
  migrate(db)
  const registry = createCollectionRegistry()
  registry.register(makeDemoItem())
  registry.register(wpsPurchaseRegistrationItem)
  const ts = () => new Date().toISOString()

  return {
    db,
    tmpRoot,
    registry,
    addCategory(id, name = id) {
      db.prepare(
        `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
      ).run(id, name, id.toLowerCase(), ts(), ts())
    },
    addAccount(id, categoryId, name) {
      db.prepare(
        `INSERT INTO accounts
           (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ready', '', ?, ?)`,
      ).run(id, categoryId, name, `dir-${id}`, ts(), ts())
    },
    addField(categoryId, id, key, label) {
      db.prepare(
        'INSERT INTO category_fields (id, category_id, key, label, sort_order) VALUES (?, ?, ?, ?, 0)',
      ).run(id, categoryId, key, label)
    },
    addFieldValue(accountId, fieldId, value) {
      db.prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)').run(
        accountId,
        fieldId,
        value,
      )
    },
    addRelation(id, name, fromCategoryId, toCategoryId) {
      db.prepare(
        `INSERT INTO category_relations
           (id, name, from_category_id, to_category_id, from_cardinality, to_cardinality, created_at)
         VALUES (?, ?, ?, ?, 'one', 'many', ?)`,
      ).run(id, name, fromCategoryId, toCategoryId, ts())
    },
    addLink(relationId, fromAccountId, toAccountId) {
      db.prepare(
        'INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)',
      ).run(relationId, fromAccountId, toAccountId)
    },
    runner(runScript, ingest, extra) {
      return createCollectionRunner(db, {
        registry,
        tmpRoot,
        runScript,
        ingest: ingest as never,
        ...extra,
      })
    },
  }
}

function writeJsonReport(
  ctx: ScriptContext,
  rows: unknown[] = [{ 店铺: '联调店', 数量: 1 }],
  name = 'report.json',
): ScriptResult {
  const file = join(ctx.outDir, name)
  writeFileSync(file, JSON.stringify(rows), 'utf8')
  return { status: 'ok', downloads: [{ path: file, name }] }
}

function bindDemo(h: Harness, runner: CollectionRunner, categoryId = 'cat-1', accountIds: string[] = []) {
  return runner.saveBinding('demo', {
    categoryId,
    accountIds,
    params: { prefix: 'p' },
    enabled: true,
  })
}

function autoLoginReady(overrides: Partial<LoginCheckResult> = {}): LoginCheckResult {
  return {
    accountId: 'acc-1',
    status: 'ready',
    outcome: 'auto_login_success',
    message: '',
    ...overrides,
  }
}

describe('collection runner (local orchestration)', () => {
  it('returns default bindings and validates/persists saved bindings', () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const r = h.runner(async () => ({ status: 'ok', downloads: [] }), vi.fn())

    expect(r.bindings()).toContainEqual({
      itemId: 'demo',
      categoryId: null,
      accountIds: [],
      params: { prefix: 'x' },
      enabled: true,
    })
    expect(() =>
      r.saveBinding('demo', {
        categoryId: 'cat-1',
        accountIds: ['acc-2'],
        params: { prefix: 'p' },
        enabled: true,
      }),
    ).toThrow('账号不属于该分类')
    expect(() =>
      r.saveBinding('demo', {
        categoryId: 'missing',
        accountIds: [],
        params: { prefix: 'p' },
        enabled: true,
      }),
    ).toThrow('分类不存在：missing')

    const saved = bindDemo(h, r, 'cat-1', ['acc-1'])
    expect(saved).toEqual({
      itemId: 'demo',
      categoryId: 'cat-1',
      accountIds: ['acc-1'],
      params: { prefix: 'p' },
      enabled: true,
    })
    expect(r.bindings()[0]).toEqual(saved)
  })

  it('runs a batch end-to-end, uploads downloads via ingest and stores local run history', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    let captured: ScriptContext | null = null
    const ingest = vi.fn().mockResolvedValue(
      makeIngestResult('rf-100', {
        rowCount: 2,
        columnCount: 3,
        parseErrors: [{ rowNumber: 2, message: '不是对象' }],
      }),
    )
    const r = h.runner((_item, ctx) => {
      captured = ctx
      return Promise.resolve(writeJsonReport(ctx))
    }, ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const batch = r.getBatch(batchId)
    expect(batch.period).toBe('2026-11')
    expect(batch.finishedAt).not.toBeNull()
    expect(batch.runs).toHaveLength(1)
    const run = batch.runs[0]
    expect(run).toMatchObject({
      itemId: 'demo',
      status: 'success',
      accountId: 'acc-1',
      accountName: '店A',
      rowCounts: { demo: 2 },
      rawFileIds: ['rf-100'],
      parseErrors: [{ rowNumber: 2, message: '不是对象' }],
    })
    expect(run.logText).toContain('数据表 演示数据 写入 2 行（3 个字段）')
    expect(r.latestRuns()['demo']?.status).toBe('success')
    expect(r.listBatches()).toEqual([
      expect.objectContaining({ id: batchId, total: 1, succeeded: 1, failed: 0 }),
    ])

    expect(ingest).toHaveBeenCalledTimes(1)
    const call = ingest.mock.calls[0][0]
    expect(call).toMatchObject({
      itemId: 'demo',
      period: '2026-11',
      accountId: 'acc-1',
      accountName: '店A',
      params: { prefix: 'p', period: '2026-11' },
      fileName: 'report.json',
    })
    expect(call.filePath).toBe(resolve(captured!.outDir, 'report.json'))
  })

  it('marks the run failed when ingest reports a parse failure and keeps the raw file id', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi
      .fn()
      .mockResolvedValue(
        makeIngestResult('rf-101', {
          parseStatus: 'failed',
          failure: '解析失败：JSON 解析失败',
        }),
      )
    const r = h.runner((_item, ctx) => Promise.resolve(writeJsonReport(ctx)), ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toBe('解析失败：JSON 解析失败')
    expect(run.rawFileIds).toEqual(['rf-101'])
    expect(run.rowCounts).toEqual({})
    expect(run.logText).not.toContain('写入')
  })

  it('treats an ingest exception as 入库失败', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn().mockRejectedValue(new Error('网络错误'))
    const r = h.runner((_item, ctx) => Promise.resolve(writeJsonReport(ctx)), ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toBe('入库失败：网络错误')
  })

  it('rejects escaping and missing downloads before calling ingest', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '店A')
    const outside = join(h.tmpRoot, 'outside.json')
    writeFileSync(outside, '[]', 'utf8')
    const ingest = vi.fn()
    const r = h.runner(
      async () => ({ status: 'ok', downloads: [{ path: outside, name: 'outside.json' }] }),
      ingest,
    )
    bindDemo(h, r)

    const first = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    expect(r.getBatch(first.batchId).runs[0]).toMatchObject({
      status: 'failed',
      message: '下载路径超出输出目录：outside.json',
    })
    expect(ingest).not.toHaveBeenCalled()

    const missingRunner = h.runner(async (_item, ctx) => ({
      status: 'ok',
      downloads: [{ path: join(ctx.outDir, 'missing.json'), name: 'missing.json' }],
    }), ingest)
    bindDemo(h, missingRunner)
    const second = await missingRunner.runItem('demo', { period: '2026-11' })
    await missingRunner.whenIdle()
    expect(missingRunner.getBatch(second.batchId).runs[0]).toMatchObject({
      status: 'failed',
      message: '下载文件不存在：missing.json',
    })
    expect(ingest).not.toHaveBeenCalled()
  })

  it('records login_required and continues with the remaining accounts', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '需要登录店')
    h.addAccount('acc-2', 'cat-1', '正常店')
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    const r = h.runner(async (_item, ctx) => {
      if (ctx.accountName === '需要登录店') {
        return { status: 'login_required', message: '需要登录', downloads: [] }
      }
      return writeJsonReport(ctx)
    }, ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const runs = r.getBatch(batchId).runs
    const byName = Object.fromEntries(
      runs.map((run) => [run.accountName, [run.status, run.message]]),
    )
    expect(byName).toEqual({
      需要登录店: ['login_required', '需要登录'],
      正常店: ['success', ''],
    })
    expect(ingest).toHaveBeenCalledTimes(1)
  })

  it('retryRun creates a new run in the same batch and keeps the old run', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    let failFirst = true
    const r = h.runner(async (_item, ctx) => {
      if (failFirst) {
        failFirst = false
        return { status: 'failed', message: '第一次失败', downloads: [] }
      }
      return writeJsonReport(ctx)
    }, ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const failed = r.getBatch(batchId).runs[0]
    expect(failed.status).toBe('failed')

    const retried = await r.retryRun(failed.id)
    await r.whenIdle()
    const after = r.getBatch(batchId)
    expect(after.runs.map((run) => run.id)).toEqual([failed.id, retried.runId])
    expect(after.runs[1].status).toBe('success')
    expect(after.finishedAt).not.toBeNull()
    expect(ingest).toHaveBeenCalledTimes(1)
  })

  it('cancelBatch marks queued runs cancelled while the in-flight run finishes', async () => {
    const h = createHarness()
    h.addCategory('cat-1')
    h.addAccount('acc-1', 'cat-1', '店A')
    h.addAccount('acc-2', 'cat-1', '店B')
    let release: () => void = () => {}
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    let startedResolve: () => void = () => {}
    const started = new Promise<void>((resolveStarted) => {
      startedResolve = resolveStarted
    })
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    const r = h.runner(async (_item, ctx) => {
      startedResolve()
      await gate
      return writeJsonReport(ctx)
    }, ingest)
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await started
    r.cancelBatch(batchId)
    release()
    await r.whenIdle()
    const batch = r.getBatch(batchId)
    expect(batch.runs[0].status).toBe('success')
    expect(batch.runs[1]).toMatchObject({ status: 'failed', message: '已取消' })
    expect(batch.finishedAt).not.toBeNull()
  })

  it('creates failed runs for unbound category and empty account category', async () => {
    const h = createHarness()
    h.addCategory('cat-empty')
    const r = h.runner(async () => ({ status: 'ok', downloads: [] }), vi.fn())
    const first = await r.run({ period: '2026-11' })
    await r.whenIdle()
    expect(r.getBatch(first.batchId).runs[0]).toMatchObject({
      status: 'failed',
      message: '未绑定账号分类',
    })

    r.saveBinding('demo', {
      categoryId: 'cat-empty',
      accountIds: [],
      params: { prefix: 'p' },
      enabled: true,
    })
    const second = await r.run({ period: '2026-11' })
    await r.whenIdle()
    expect(r.getBatch(second.batchId).runs[0]).toMatchObject({
      status: 'failed',
      message: '该分类下没有账号',
    })
    await expect(r.runItem('demo', { period: '2026-11' })).rejects.toThrow('该分类下没有账号')
  })

  it('rejects concurrent runs, invalid periods and builds ScriptContext with fields and links', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addCategory('cat-2', '关联分类')
    h.addAccount('acc-1', 'cat-1', '店A')
    h.addAccount('acc-2', 'cat-2', '关联店')
    h.addField('cat-1', 'f-1', 'shop_id', '店铺ID')
    h.addFieldValue('acc-1', 'f-1', 'S-1')
    h.addRelation('rel-1', '关联', 'cat-1', 'cat-2')
    h.addLink('rel-1', 'acc-1', 'acc-2')

    let captured: ScriptContext | null = null
    let release: () => void = () => {}
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const r = h.runner(async (_item, ctx) => {
      captured = ctx
      await gate
      return { status: 'ok', downloads: [] }
    }, vi.fn())
    bindDemo(h, r)

    await expect(r.runItem('demo', { period: '2026-13' })).rejects.toThrow('无效的账期')
    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await expect(r.runItem('demo', { period: '2026-11' })).rejects.toThrow('已有采集任务正在运行')
    await vi.waitFor(() => expect(captured).not.toBeNull())
    release()
    await r.whenIdle()

    expect(r.getBatch(batchId).runs[0].status).toBe('success')
    expect(captured!).toMatchObject({
      itemId: 'demo',
      accountId: 'acc-1',
      accountName: '店A',
      profileDirName: 'dir-acc-1',
      params: { prefix: 'p', period: '2026-11' },
      fields: { shop_id: 'S-1' },
      links: [
        {
          relationId: 'rel-1',
          relationName: '关联',
          accounts: [{ id: 'acc-2', name: '关联店', fields: {} }],
        },
      ],
    })
    expect(captured!.outDir).not.toContain('\\')
    expect(captured!.taskSpaceName).toMatch(/^wb-demo-/)
    expect(existsSync(join(h.tmpRoot, batchId))).toBe(false)
  })
  it('expands WPS purchase runs per selected store spreadsheet using the WPS profile', async () => {
    const h = createHarness()
    h.addCategory(WPS_CATEGORY_ID, 'WPS')
    h.addCategory('builtin-category-store', '店铺账号')
    h.db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, 'WPS', 'WPS', 'https://www.kdocs.cn/', 'ready', '', ?, ?)`,
    ).run(WPS_ACCOUNT_ID, WPS_CATEGORY_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    h.addAccount('store-1', 'builtin-category-store', '店铺一号')
    h.db.prepare(
      `UPDATE accounts SET profile_dir_name = 'store-dir-1' WHERE id = 'store-1'`,
    ).run()
    const ts = '2026-01-01T00:00:00.000Z'
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', ?, 'store-1', 'https://www.kdocs.cn/l/abc', 1, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-wps', { rowCount: 2, columnCount: 6 }))
    let captured: ScriptContext | null = null
    const r = h.runner((_item, ctx) => {
      captured = ctx
      return Promise.resolve(writeJsonReport(ctx, [{ 店铺: '店铺一号', 日期: '2026-11-02' }]))
    }, ingest)
    const table = {
      spreadsheetId: 'ws-1',
      sheetName: '采购登记',
      headerRow: 1,
      columns: {
        date: '日期', subOrderNo: '子订单号', purchaseNo: '采购单号',
        purchaseAmount: '采购金额', refundAmount: '退款金额',
      },
    }
    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: { tables: [table] },
      enabled: true,
    })

    const { batchId } = await r.runItem('wps-purchase-registration', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(run).toMatchObject({
      itemId: 'wps-purchase-registration',
      status: 'success',
      accountId: 'store-1',
      accountName: '店铺一号',
      executorAccountId: WPS_ACCOUNT_ID,
    })
    expect(captured).toMatchObject({
      accountId: 'store-1',
      accountName: '店铺一号',
      profileDirName: 'WPS',
    })
    expect(captured!.params).toMatchObject({
      period: '2026-11',
      url: 'https://www.kdocs.cn/l/abc',
      sheetName: '采购登记',
      headerRow: 1,
      storeName: '店铺一号',
    })
    expect(ingest.mock.calls[0][0]).toMatchObject({
      itemId: 'wps-purchase-registration',
      accountId: 'store-1',
      accountName: '店铺一号',
      period: '2026-11',
    })
    expect(run.executorAccountId).toBe(WPS_ACCOUNT_ID)
  })

  it('creates one WPS run per selected table and rejects missing spreadsheet bindings', async () => {
    const h = createHarness()
    h.addCategory(WPS_CATEGORY_ID, 'WPS')
    h.addCategory('builtin-category-store', '店铺账号')
    h.db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, 'WPS', 'WPS', 'https://www.kdocs.cn/', 'ready', '', ?, ?)`,
    ).run(WPS_ACCOUNT_ID, WPS_CATEGORY_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    h.addAccount('store-1', 'builtin-category-store', '店铺一号')
    h.addAccount('store-2', 'builtin-category-store', '店铺二号')
    const ts = '2026-01-01T00:00:00.000Z'
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', ?, 'store-1', 'https://www.kdocs.cn/l/a', 1, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-2', ?, 'store-2', 'https://www.kdocs.cn/l/b', 2, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 6 }))
    const r = h.runner((_item, ctx) => Promise.resolve(writeJsonReport(ctx)), ingest)
    const columns = { date: '日期', subOrderNo: '订单', purchaseNo: '采购', purchaseAmount: '金额', refundAmount: '退款' }
    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: {
        tables: [
          { spreadsheetId: 'ws-1', sheetName: '采购', headerRow: 1, columns },
          { spreadsheetId: 'ws-2', sheetName: '采购', headerRow: 1, columns },
        ],
      },
      enabled: true,
    })
    const { batchId } = await r.runItem('wps-purchase-registration', { period: '2026-11' })
    await r.whenIdle()
    const runs = r.getBatch(batchId).runs
    expect(runs.map((run) => [run.accountId, run.accountName, run.executorAccountId])).toEqual([
      ['store-1', '店铺一号', WPS_ACCOUNT_ID],
      ['store-2', '店铺二号', WPS_ACCOUNT_ID],
    ])

    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: { tables: [{ spreadsheetId: 'ws-missing', sheetName: '采购', headerRow: 1, columns }] },
      enabled: true,
    })
    await expect(r.runItem('wps-purchase-registration', { period: '2026-11' })).rejects.toThrow(
      /在线表格绑定不存在/,
    )
  })

  it('retries a WPS run with its store mapping and fails clearly when the mapping is gone', async () => {
    const h = createHarness()
    h.addCategory(WPS_CATEGORY_ID, 'WPS')
    h.addCategory('builtin-category-store', '店铺账号')
    h.db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, 'WPS', 'WPS', 'https://www.kdocs.cn/', 'ready', '', ?, ?)`,
    ).run(WPS_ACCOUNT_ID, WPS_CATEGORY_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    h.addAccount('store-1', 'builtin-category-store', '店铺一号')
    const ts = '2026-01-01T00:00:00.000Z'
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', ?, 'store-1', 'https://www.kdocs.cn/l/a', 1, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    const columns = { date: '日期', subOrderNo: '订单', purchaseNo: '采购', purchaseAmount: '金额', refundAmount: '退款' }
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 6 }))
    const r = h.runner(async () => ({ status: 'login_required', message: '需要登录', downloads: [] }), ingest)
    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: { tables: [{ spreadsheetId: 'ws-1', sheetName: '采购', headerRow: 1, columns }] },
      enabled: true,
    })
    const first = await r.runItem('wps-purchase-registration', { period: '2026-11' })
    await r.whenIdle()
    const failed = r.getBatch(first.batchId).runs[0]
    expect(failed.status).toBe('login_required')

    // Delete the spreadsheet binding, then retry should fail clearly.
    h.db.prepare('DELETE FROM wps_spreadsheets WHERE id = ?').run('ws-1')
    await expect(r.retryRun(failed.id)).rejects.toThrow(/在线表格绑定不存在/)
  })

  it('continues collecting valid WPS tables when another selected table binding is stale', async () => {
    const h = createHarness()
    h.addCategory(WPS_CATEGORY_ID, 'WPS')
    h.addCategory('builtin-category-store', '店铺账号')
    h.db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, 'WPS', 'WPS', 'https://www.kdocs.cn/', 'ready', '', ?, ?)`,
    ).run(WPS_ACCOUNT_ID, WPS_CATEGORY_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    h.addAccount('store-1', 'builtin-category-store', '店铺一号')
    const ts = '2026-01-01T00:00:00.000Z'
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', ?, 'store-1', 'https://www.kdocs.cn/l/a', 1, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    const columns = { date: '日期', subOrderNo: '订单', purchaseNo: '采购', purchaseAmount: '金额', refundAmount: '退款' }
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 6 }))
    const r = h.runner((_item, ctx) => Promise.resolve(writeJsonReport(ctx)), ingest)
    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: {
        tables: [
          { spreadsheetId: 'ws-missing', sheetName: '采购', headerRow: 1, columns },
          { spreadsheetId: 'ws-1', sheetName: '采购', headerRow: 1, columns },
        ],
      },
      enabled: true,
    })
    const { batchId } = await r.run({ period: '2026-11' })
    await r.whenIdle()
    const runs = r.getBatch(batchId).runs.filter((run) => run.itemId === 'wps-purchase-registration')
    expect(runs.some((run) => run.status === 'failed' && /在线表格绑定不存在/.test(run.message))).toBe(true)
    expect(runs.some((run) => run.status === 'success' && run.accountId === 'store-1' && run.executorAccountId === WPS_ACCOUNT_ID)).toBe(true)
  })

  it('auto-relogins with the password toolbox and retries once on login_required', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    const runScript = vi.fn(async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      if (runScript.mock.calls.length === 1) {
        return { status: 'login_required', message: '登录已失效', downloads: [] }
      }
      return writeJsonReport(ctx)
    })
    const autoRelogin = vi.fn(async () => autoLoginReady())
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(2)
    expect(autoRelogin).toHaveBeenCalledTimes(1)
    expect(autoRelogin).toHaveBeenCalledWith('acc-1')
    expect(run.status).toBe('success')
    expect(run.logText).toContain('检测到登录失效，正在尝试使用密码工具箱自动登录')
    expect(run.logText).toContain('自动登录成功，重新执行采集')
    expect(setLoginStatus).toHaveBeenCalledWith('acc-1', 'ready')
    expect(setLoginStatus).toHaveBeenCalledTimes(1)
  })

  it('cleans runDir before retrying after auto-relogin', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    let staleRemained: boolean | null = null
    const runScript = vi.fn(async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      if (runScript.mock.calls.length === 1) {
        writeFileSync(join(ctx.outDir, 'stale.tmp'), 'stale', 'utf8')
        return { status: 'login_required', message: '需要登录', downloads: [] }
      }
      staleRemained = existsSync(join(ctx.outDir, 'stale.tmp'))
      return writeJsonReport(ctx)
    })
    const autoRelogin = vi.fn(async () => autoLoginReady())
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus: vi.fn() })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(staleRemained).toBe(false)
    expect(run.status).toBe('success')
    expect(ingest).toHaveBeenCalledTimes(1)
  })

  it('stops after one retry and marks expired when the retry still requires login', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn()
    const runScript = vi.fn(async (): Promise<ScriptResult> => ({
      status: 'login_required',
      message: '需要登录',
      downloads: [],
    }))
    const autoRelogin = vi.fn(async () => autoLoginReady())
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(2)
    expect(autoRelogin).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('login_required')
    expect(run.message).toContain('自动登录后仍未登录')
    expect(setLoginStatus).toHaveBeenCalledWith('acc-1', 'expired')
    expect(setLoginStatus).not.toHaveBeenCalledWith('acc-1', 'ready')
  })

  it('keeps login_required without retrying when auto-login is not successful', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn()
    const runScript = vi.fn(async (): Promise<ScriptResult> => ({
      status: 'login_required',
      message: '需要登录',
      downloads: [],
    }))
    const autoRelogin = vi.fn(async () =>
      autoLoginReady({
        status: 'expired',
        outcome: 'manual_login_required',
        message: '需要完成验证或扫码...',
      }),
    )
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('login_required')
    expect(run.message).toContain('需要登录')
    expect(run.message).toContain('自动登录未成功：需要完成验证或扫码...')
    expect(run.logText).toContain('自动登录未成功：需要完成验证或扫码...')
    expect(setLoginStatus).not.toHaveBeenCalled()
  })

  it('keeps login_required without retrying when auto-login is not_configured with a stale ready status', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn()
    const runScript = vi.fn(async (): Promise<ScriptResult> => ({
      status: 'login_required',
      message: '需要登录',
      downloads: [],
    }))
    const autoRelogin = vi.fn(async () =>
      autoLoginReady({
        status: 'ready',
        outcome: 'not_configured',
        message: '未设置默认登录页，无法检测登录状态',
      }),
    )
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(1)
    expect(autoRelogin).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('login_required')
    expect(run.message).toContain('需要登录')
    expect(run.message).toContain('自动登录未成功：未设置默认登录页，无法检测登录状态')
    expect(run.message).not.toContain('自动登录后仍未登录')
    expect(setLoginStatus).not.toHaveBeenCalled()
  })

  it('keeps login_required without retrying when auto-login throws an infrastructure error', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn()
    const runScript = vi.fn(async (): Promise<ScriptResult> => ({
      status: 'login_required',
      message: '需要登录',
      downloads: [],
    }))
    const autoRelogin = vi.fn(async (): Promise<LoginCheckResult> => {
      throw new Error('ego-browser timed out')
    })
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('login_required')
    expect(run.message).toContain('自动登录失败：ego-browser timed out')
    expect(run.logText).toContain('自动登录失败：ego-browser timed out')
    expect(setLoginStatus).not.toHaveBeenCalled()
  })

  it('keeps plain login_required behavior when autoRelogin is not injected', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const runScript = vi.fn(async (): Promise<ScriptResult> => ({
      status: 'login_required',
      message: '需要登录',
      downloads: [],
    }))
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, vi.fn(), { setLoginStatus })
    bindDemo(h, r)

    const { batchId } = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(runScript).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('login_required')
    expect(run.message).toBe('需要登录')
    expect(setLoginStatus).not.toHaveBeenCalled()
  })

  it('auto-relogins WPS purchase runs with the WPS executor account', async () => {
    const h = createHarness()
    h.addCategory(WPS_CATEGORY_ID, 'WPS')
    h.addCategory('builtin-category-store', '店铺账号')
    h.db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, 'WPS', 'WPS', 'https://www.kdocs.cn/', 'ready', '', ?, ?)`,
    ).run(WPS_ACCOUNT_ID, WPS_CATEGORY_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    h.addAccount('store-1', 'builtin-category-store', '店铺一号')
    h.db.prepare(`UPDATE accounts SET profile_dir_name = 'store-dir-1' WHERE id = 'store-1'`).run()
    const ts = '2026-01-01T00:00:00.000Z'
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', ?, 'store-1', 'https://www.kdocs.cn/l/abc', 1, ?, ?)`,
    ).run(WPS_ACCOUNT_ID, ts, ts)
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-wps', { rowCount: 2, columnCount: 6 }))
    const captured: ScriptContext[] = []
    const runScript = vi.fn(async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      captured.push(ctx)
      if (runScript.mock.calls.length === 1) {
        return { status: 'login_required', message: 'WPS 登录失效', downloads: [] }
      }
      return writeJsonReport(ctx, [{ 店铺: '店铺一号', 日期: '2026-11-02' }])
    })
    const autoRelogin = vi.fn(async () => autoLoginReady({ accountId: WPS_ACCOUNT_ID }))
    const setLoginStatus = vi.fn()
    const r = h.runner(runScript, ingest, { autoRelogin, setLoginStatus })
    const columns = { date: '日期', subOrderNo: '订单', purchaseNo: '采购', purchaseAmount: '金额', refundAmount: '退款' }
    r.saveBinding('wps-purchase-registration', {
      categoryId: WPS_CATEGORY_ID,
      accountIds: [WPS_ACCOUNT_ID],
      params: { tables: [{ spreadsheetId: 'ws-1', sheetName: '采购', headerRow: 1, columns }] },
      enabled: true,
    })

    const { batchId } = await r.runItem('wps-purchase-registration', { period: '2026-11' })
    await r.whenIdle()
    const run = r.getBatch(batchId).runs[0]
    expect(autoRelogin).toHaveBeenCalledTimes(1)
    expect(autoRelogin).toHaveBeenCalledWith(WPS_ACCOUNT_ID)
    expect(autoRelogin).not.toHaveBeenCalledWith('store-1')
    expect(captured.map((ctx) => ctx.profileDirName)).toEqual(['WPS', 'WPS'])
    expect(run).toMatchObject({
      status: 'success',
      accountId: 'store-1',
      executorAccountId: WPS_ACCOUNT_ID,
    })
    expect(setLoginStatus).toHaveBeenCalledWith(WPS_ACCOUNT_ID, 'ready')
  })

  it('reports ready for a normal successful run and leaves status alone for plain failures', async () => {
    const h = createHarness()
    h.addCategory('cat-1', '聚水潭')
    h.addAccount('acc-1', 'cat-1', '店A')
    const ingest = vi.fn().mockResolvedValue(makeIngestResult('rf-1', { rowCount: 1, columnCount: 1 }))
    const autoRelogin = vi.fn(async () => autoLoginReady())
    const setLoginStatus = vi.fn()
    const r = h.runner((_item, ctx) => Promise.resolve(writeJsonReport(ctx)), ingest, {
      autoRelogin,
      setLoginStatus,
    })
    bindDemo(h, r)

    const first = await r.runItem('demo', { period: '2026-11' })
    await r.whenIdle()
    expect(r.getBatch(first.batchId).runs[0].status).toBe('success')
    expect(autoRelogin).not.toHaveBeenCalled()
    expect(setLoginStatus).toHaveBeenCalledWith('acc-1', 'ready')
    expect(setLoginStatus).toHaveBeenCalledTimes(1)

    const failingSetLoginStatus = vi.fn()
    const failingRunner = h.runner(
      async () => ({ status: 'failed', message: '脚本出错', downloads: [] }),
      ingest,
      { autoRelogin, setLoginStatus: failingSetLoginStatus },
    )
    bindDemo(h, failingRunner)
    const second = await failingRunner.runItem('demo', { period: '2026-11' })
    await failingRunner.whenIdle()
    expect(failingRunner.getBatch(second.batchId).runs[0]).toMatchObject({
      status: 'failed',
      message: '脚本出错',
    })
    expect(failingSetLoginStatus).not.toHaveBeenCalled()
  })

})
