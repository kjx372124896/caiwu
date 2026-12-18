import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ZodError, z } from 'zod'
import { type Db, migrate, openDatabase } from '../db/database'
import { importRawFile } from '../imports/rawFiles'
import { type CollectionRegistry, createCollectionRegistry } from './registry'
import { type CollectionRunner, createCollectionRunner } from './runner'
import type { CollectionItem, ScriptContext, ScriptResult } from './types'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Harness {
  db: Db
  rawRoot: string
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
    extra?: { now?: () => Date; newId?: () => string },
  ): CollectionRunner
}

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), 'wb-runner-'))
  tempDirs.push(root)
  const rawRoot = join(root, 'raw')
  const tmpRoot = join(root, 'tmp')
  mkdirSync(rawRoot, { recursive: true })
  mkdirSync(tmpRoot, { recursive: true })
  const db = openDatabase(':memory:')
  migrate(db)
  const registry = createCollectionRegistry()
  const ts = () => new Date().toISOString()

  return {
    db,
    rawRoot,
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
    runner(runScript, extra) {
      return createCollectionRunner(db, {
        registry,
        rawRoot,
        tmpRoot,
        runScript,
        ...extra,
      })
    },
  }
}

function makeDemoItem(overrides: Partial<CollectionItem> = {}): CollectionItem {
  return {
    id: 'demo',
    name: '演示采集',
    description: '演示采集项',
    categoryHint: '演示',
    paramFields: [{ key: 'prefix', label: '前缀', kind: 'text', default: 'x' }],
    paramsSchema: z.object({ prefix: z.string().default('x') }),
    datasets: [
      {
        id: 'demo',
        title: '演示',
        itemId: 'demo',
        table: 'jst_orders',
        columns: [
          { key: 'store_name', label: '店铺', kind: 'text' },
          { key: 'order_no', label: '订单号', kind: 'text' },
          { key: 'biz_date', label: '日期', kind: 'date' },
          { key: 'amount_cents', label: '金额', kind: 'money' },
          { key: 'expense_cents', label: '支出', kind: 'money' },
        ],
      },
    ],
    buildScript: (ctx) => 'SCRIPT ' + ctx.taskSpaceName,
    parse: () => ({
      rows: [
        {
          datasetId: 'demo',
          rows: [
            {
              store_name: ' 联调店 ',
              order_no: 'A1',
              biz_date: '2026-11-01',
              amount_cents: 1000,
              expense_cents: 100,
            },
          ],
        },
      ],
      errors: [],
    }),
    ...overrides,
  }
}

function writeReport(ctx: ScriptContext, content = 'xlsx-bytes'): ScriptResult {
  const file = join(ctx.outDir, 'report.xlsx')
  writeFileSync(file, content)
  return { status: 'ok', downloads: [{ path: file, name: 'report.xlsx' }] }
}

function count(h: Harness, table: string): number {
  const row = h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
  return Number(row.n)
}

describe('collection runner', () => {
  it('bindings() returns defaults and saveBinding validates and persists', () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    const runner = h.runner(async (_item, ctx) => writeReport(ctx))

    expect(runner.bindings()).toEqual([
      { itemId: 'demo', categoryId: null, accountIds: [], params: { prefix: 'x' }, enabled: true },
    ])

    h.addCategory('cat1', '店铺')
    h.addCategory('cat2', '供应商')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    h.addAccount('b1', 'cat2', '供应商甲')

    const saved = runner.saveBinding('demo', {
      categoryId: 'cat1',
      accountIds: ['a1', 'a1', 'a2'],
      params: { prefix: 'y' },
      enabled: true,
    })
    expect(saved).toEqual({
      itemId: 'demo',
      categoryId: 'cat1',
      accountIds: ['a1', 'a2'],
      params: { prefix: 'y' },
      enabled: true,
    })
    expect(runner.bindings()).toEqual([saved])

    const row = h.db.prepare('SELECT * FROM collection_bindings WHERE item_id = ?').get('demo') as {
      category_id: string
      account_ids_json: string
      params_json: string
      enabled: number
    }
    expect(row.category_id).toBe('cat1')
    expect(JSON.parse(row.account_ids_json)).toEqual(['a1', 'a2'])
    expect(JSON.parse(row.params_json)).toEqual({ prefix: 'y' })
    expect(row.enabled).toBe(1)

    expect(() =>
      runner.saveBinding('demo', { categoryId: 'missing', accountIds: [], params: {}, enabled: true }),
    ).toThrow()
    expect(() =>
      runner.saveBinding('demo', { categoryId: 'cat1', accountIds: ['a1', 'b1'], params: {}, enabled: true }),
    ).toThrow(/不属于/)

    let zodErr: unknown
    try {
      runner.saveBinding('demo', {
        categoryId: 'cat1',
        accountIds: [],
        params: { prefix: 123 },
        enabled: true,
      })
    } catch (err) {
      zodErr = err
    }
    expect(zodErr).toBeInstanceOf(ZodError)

    const withDefaults = runner.saveBinding('demo', {
      categoryId: null,
      accountIds: [],
      params: {},
      enabled: false,
    })
    expect(withDefaults.params).toEqual({ prefix: 'x' })
    expect(withDefaults.enabled).toBe(false)
    const updated = h.db.prepare('SELECT enabled, params_json FROM collection_bindings WHERE item_id = ?').get(
      'demo',
    ) as { enabled: number; params_json: string }
    expect(updated.enabled).toBe(0)
    expect(JSON.parse(updated.params_json)).toEqual({ prefix: 'x' })
  })

  it('skips bindings with enabled:false during run', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    let calls = 0
    const runner = h.runner(async (_item, ctx) => {
      calls++
      return writeReport(ctx)
    })
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: false })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()
    const batch = runner.getBatch(batchId)
    expect(batch.runs).toEqual([])
    expect(calls).toBe(0)
    expect(batch.finishedAt).not.toBeNull()
  })

  it('runs a batch end-to-end: download, raw file import, parse and dataset rows', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    const runner = h.runner(async (_item, ctx) => writeReport(ctx, 'bytes-1'))
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: ['a1'], params: {}, enabled: true })

    const { batchId } = await runner.run({ period: '2026-11' })
    expect(typeof batchId).toBe('string')
    await runner.whenIdle()

    const batch = runner.getBatch(batchId)
    expect(batch.id).toBe(batchId)
    expect(batch.period).toBe('2026-11')
    expect(batch.finishedAt).not.toBeNull()
    expect(batch.runs).toHaveLength(1)
    const run = batch.runs[0]
    expect(run.status).toBe('success')
    expect(run.batchId).toBe(batchId)
    expect(run.itemId).toBe('demo')
    expect(run.itemName).toBe('演示采集')
    expect(run.accountId).toBe('a1')
    expect(run.accountName).toBe('账号A')
    expect(run.message).toBe('')
    expect(run.rawFileIds).toHaveLength(1)
    expect(run.rowCounts).toEqual({ demo: 1 })
    expect(run.parseErrors).toEqual([])
    expect(run.startedAt).not.toBeNull()
    expect(run.finishedAt).not.toBeNull()

    const rawFiles = h.db.prepare('SELECT * FROM raw_files').all() as Array<{
      id: string
      source: string
      owner_type: string
      owner_id: string
      period: string
      is_current: number
      parse_status: string
      path: string
    }>
    expect(rawFiles).toHaveLength(1)
    expect(rawFiles[0].source).toBe('demo')
    expect(rawFiles[0].owner_type).toBe('account')
    expect(rawFiles[0].owner_id).toBe('a1')
    expect(rawFiles[0].period).toBe('2026-11')
    expect(rawFiles[0].is_current).toBe(1)
    expect(rawFiles[0].parse_status).toBe('done')
    expect(rawFiles[0].id).toBe(run.rawFileIds[0])
    expect(existsSync(rawFiles[0].path)).toBe(true)

    const orders = h.db.prepare('SELECT * FROM jst_orders').all() as Array<Record<string, unknown>>
    expect(orders).toHaveLength(1)
    expect(orders[0].store_name).toBe(' 联调店 ')
    expect(orders[0].order_no).toBe('A1')
    expect(orders[0].biz_date).toBe('2026-11-01')
    expect(orders[0].amount_cents).toBe(1000)
    expect(orders[0].expense_cents).toBe(100)
    expect(orders[0].raw_file_id).toBe(rawFiles[0].id)
    expect(orders[0].account_id).toBe('a1')
    expect(orders[0].period).toBe('2026-11')

    const batchRow = h.db.prepare('SELECT finished_at FROM collection_batches WHERE id = ?').get(batchId) as {
      finished_at: string | null
    }
    expect(batchRow.finished_at).not.toBeNull()
    expect(existsSync(join(h.tmpRoot, run.id))).toBe(false)
  })

  it('runs every account of the bound category when accountIds is empty (Ruling D)', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addCategory('cat2')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    h.addAccount('b1', 'cat2', '别的分类账号')
    const runner = h.runner(async (_item, ctx) => writeReport(ctx, 'content-' + ctx.accountId))
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()
    const batch = runner.getBatch(batchId)
    expect(batch.runs.map((r) => r.accountId)).toEqual(['a1', 'a2'])
    expect(batch.runs.every((r) => r.status === 'success')).toBe(true)
    expect(count(h, 'raw_files')).toBe(2)
  })

  it('records login_required runs and continues with the remaining accounts', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    const runner = h.runner(async (_item, ctx) =>
      ctx.accountId === 'a1'
        ? { status: 'login_required', message: '需要登录', downloads: [] }
        : writeReport(ctx, 'bytes-b'),
    )
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const batch = runner.getBatch(batchId)
    expect(batch.runs).toHaveLength(2)
    expect(batch.runs[0]).toMatchObject({
      accountId: 'a1',
      status: 'login_required',
      message: '需要登录',
      rawFileIds: [],
    })
    expect(batch.runs[1]).toMatchObject({ accountId: 'a2', status: 'success' })
    expect(batch.runs[1].rawFileIds).toHaveLength(1)
    expect(batch.finishedAt).not.toBeNull()
    expect(count(h, 'raw_files')).toBe(1)

    expect(runner.listBatches()[0]).toMatchObject({
      id: batchId,
      period: '2026-11',
      total: 2,
      succeeded: 1,
      failed: 0,
      loginRequired: 1,
    })
  })

  it('retryRun creates a new run in the same batch and leaves the old run untouched', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    let a1NeedsLogin = true
    const runner = h.runner(async (_item, ctx) => {
      if (ctx.accountId === 'a1' && a1NeedsLogin) {
        return { status: 'login_required', message: '需要登录', downloads: [] }
      }
      return writeReport(ctx, 'bytes-' + ctx.runId)
    })
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const oldRun = runner.getBatch(batchId).runs.find((r) => r.status === 'login_required')
    expect(oldRun).toBeDefined()
    expect(oldRun!.accountId).toBe('a1')

    a1NeedsLogin = false
    const { runId } = await runner.retryRun(oldRun!.id)
    expect(runId).not.toBe(oldRun!.id)
    await runner.whenIdle()

    const batch = runner.getBatch(batchId)
    expect(batch.runs).toHaveLength(3)
    const retried = batch.runs.find((r) => r.id === runId)!
    expect(retried).toMatchObject({
      id: runId,
      batchId,
      itemId: 'demo',
      accountId: 'a1',
      accountName: '账号A',
      status: 'success',
    })
    expect(retried.rawFileIds).toHaveLength(1)
    expect(retried.rowCounts).toEqual({ demo: 1 })

    const oldAfter = batch.runs.find((r) => r.id === oldRun!.id)!
    expect(oldAfter.status).toBe('login_required')
    expect(oldAfter.message).toBe('需要登录')

    expect(runner.listBatches()[0]).toMatchObject({
      id: batchId,
      total: 3,
      succeeded: 2,
      failed: 0,
      loginRequired: 1,
    })
  })

  it('retryRun on a finished batch clears finishedAt while the retry runs and restores it when done', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    let attempt = 0
    let releaseRetry!: () => void
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve
    })
    let markRetryStarted!: () => void
    const retryStarted = new Promise<void>((resolve) => {
      markRetryStarted = resolve
    })
    const runner = h.runner(async (_item, ctx) => {
      attempt++
      if (attempt === 1) return { status: 'failed', message: '首次失败', downloads: [] }
      markRetryStarted()
      await retryGate
      return writeReport(ctx, 'retry-bytes')
    })
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const finished = runner.getBatch(batchId)
    expect(finished.finishedAt).not.toBeNull()
    const failedRun = finished.runs[0]
    expect(failedRun.status).toBe('failed')

    const { runId } = await runner.retryRun(failedRun.id)
    await retryStarted

    const mid = runner.getBatch(batchId)
    const midStatus = mid.runs.find((r) => r.id === runId)?.status

    releaseRetry()
    await runner.whenIdle()

    expect(mid.finishedAt).toBeNull()
    expect(midStatus).toBe('running')
    const done = runner.getBatch(batchId)
    expect(done.finishedAt).not.toBeNull()
    expect(done.runs.find((r) => r.id === runId)).toMatchObject({
      id: runId,
      status: 'success',
      rowCounts: { demo: 1 },
    })
  })

  it('rejects missing and escaping downloads before importing anything (Ruling E)', async () => {
    // Missing file (a valid download precedes it; nothing may be ingested).
    {
      const h = createHarness()
      h.registry.register(makeDemoItem())
      h.addCategory('cat1')
      h.addAccount('a1', 'cat1', '账号A')
      const runner = h.runner(async (_item, ctx) => {
        const good = join(ctx.outDir, 'good.xlsx')
        writeFileSync(good, 'good-bytes')
        return {
          status: 'ok',
          downloads: [
            { path: good, name: 'good.xlsx' },
            { path: join(ctx.outDir, 'missing.xlsx'), name: 'missing.xlsx' },
          ],
        }
      })
      runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
      const { batchId } = await runner.run({ period: '2026-11' })
      await runner.whenIdle()
      const run = runner.getBatch(batchId).runs[0]
      expect(run.status).toBe('failed')
      expect(run.message).toContain('下载文件不存在')
      expect(run.message).toContain('missing.xlsx')
      expect(run.rawFileIds).toEqual([])
      expect(count(h, 'raw_files')).toBe(0)
      expect(count(h, 'jst_orders')).toBe(0)
      expect(existsSync(join(h.tmpRoot, run.id))).toBe(false)
    }

    // Path escaping outDir.
    {
      const h = createHarness()
      h.registry.register(makeDemoItem())
      h.addCategory('cat1')
      h.addAccount('a1', 'cat1', '账号A')
      const runner = h.runner(async (_item, ctx) => {
        const evil = join(ctx.outDir, '..', 'evil.txt')
        writeFileSync(evil, 'evil-bytes')
        return { status: 'ok', downloads: [{ path: evil, name: 'evil.txt' }] }
      })
      runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
      const { batchId } = await runner.run({ period: '2026-11' })
      await runner.whenIdle()
      const run = runner.getBatch(batchId).runs[0]
      expect(run.status).toBe('failed')
      expect(run.message).toContain('超出输出目录')
      expect(run.rawFileIds).toEqual([])
      expect(count(h, 'raw_files')).toBe(0)
      expect(count(h, 'jst_orders')).toBe(0)
    }
  })

  it('marks the run failed, raw file parse_status failed, and writes no rows when parse throws', async () => {
    const h = createHarness()
    h.registry.register(
      makeDemoItem({
        parse: () => {
          throw new Error('表头为空')
        },
      }),
    )
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    const runner = h.runner(async (_item, ctx) => writeReport(ctx, 'bytes-bad'))
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const run = runner.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toContain('解析失败')
    expect(run.message).toContain('表头为空')
    expect(run.rawFileIds).toHaveLength(1)

    const raw = h.db.prepare('SELECT * FROM raw_files').get() as { id: string; parse_status: string }
    expect(raw.parse_status).toBe('failed')
    expect(raw.id).toBe(run.rawFileIds[0])
    expect(count(h, 'jst_orders')).toBe(0)
  })

  it('preserves existing dataset rows for the same raw file when parsing fails again', async () => {
    const h = createHarness()
    h.registry.register(
      makeDemoItem({
        parse: () => {
          throw new Error('表头为空')
        },
      }),
    )
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    // Pre-seed a raw file and an existing dataset row pointing at it.
    const seed = join(h.tmpRoot, 'seed.xlsx')
    writeFileSync(seed, 'same-bytes')
    const raw = importRawFile(h.db, {
      sourceFile: seed,
      rawRoot: h.rawRoot,
      source: 'demo',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'a1',
    })
    h.db
      .prepare(
        `INSERT INTO jst_orders
           (raw_file_id, account_id, period, store_name, order_no, biz_date, amount_cents, expense_cents, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(raw.id, 'a1', '2026-11', '旧店', 'OLD1', '2026-10-01', 500, 0, '{}')

    const runner = h.runner(async (_item, ctx) => writeReport(ctx, 'same-bytes'))
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const run = runner.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toContain('解析失败：表头为空')
    expect(run.rawFileIds).toEqual([raw.id])

    const rawAfter = h.db.prepare('SELECT * FROM raw_files WHERE id = ?').get(raw.id) as {
      parse_status: string
    }
    expect(rawAfter.parse_status).toBe('failed')

    const orders = h.db
      .prepare('SELECT * FROM jst_orders ORDER BY id')
      .all() as Array<{ order_no: string; raw_file_id: string }>
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ order_no: 'OLD1', raw_file_id: raw.id })
  })

  it('creates a failed run with 未绑定账号分类 when categoryId is null and does not call runScript', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    let calls = 0
    const runner = h.runner(async (_item, ctx) => {
      calls++
      return writeReport(ctx)
    })
    const explicit = runner.saveBinding('demo', {
      categoryId: null,
      accountIds: [],
      params: {},
      enabled: true,
    })
    expect(explicit).toMatchObject({ categoryId: null, enabled: true })

    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()
    const batch = runner.getBatch(batchId)
    expect(batch.runs).toHaveLength(1)
    expect(batch.runs[0]).toMatchObject({
      accountId: '',
      accountName: '',
      status: 'failed',
      message: '未绑定账号分类',
    })
    expect(batch.runs[0].finishedAt).not.toBeNull()
    expect(calls).toBe(0)
    expect(batch.finishedAt).not.toBeNull()
  })

  it('creates a failed run with 该分类下没有账号 when the bound category has no accounts', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('empty')
    let calls = 0
    const runner = h.runner(async (_item, ctx) => {
      calls++
      return writeReport(ctx)
    })
    runner.saveBinding('demo', { categoryId: 'empty', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()
    const batch = runner.getBatch(batchId)
    expect(batch.runs).toHaveLength(1)
    expect(batch.runs[0]).toMatchObject({
      accountId: '',
      status: 'failed',
      message: '该分类下没有账号',
    })
    expect(calls).toBe(0)
    expect(batch.finishedAt).not.toBeNull()
  })

  it('rejects concurrent run and retryRun with 已有采集任务正在运行', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const runner = h.runner(async (_item, ctx) => {
      calls++
      await gate
      return writeReport(ctx)
    })
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })

    await expect(runner.run({ period: '2026-11' })).rejects.toThrow(/已有采集任务正在运行/)
    const activeRun = runner.getBatch(batchId).runs[0]
    expect(['queued', 'running']).toContain(activeRun.status)
    await expect(runner.retryRun(activeRun.id)).rejects.toThrow(/已有采集任务正在运行/)
    expect(count(h, 'collection_batches')).toBe(1)

    release()
    await runner.whenIdle()
    expect(runner.getBatch(batchId).runs[0].status).toBe('success')
    expect(calls).toBe(1)

    // Lock is released once idle.
    const second = await runner.run({ period: '2026-11' })
    await runner.whenIdle()
    expect(runner.getBatch(second.batchId).runs[0].status).toBe('success')
    expect(calls).toBe(2)
  })

  it('cancelBatch lets the in-flight run finish and marks remaining runs as 已取消', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('a2', 'cat1', '账号B')
    h.addAccount('a3', 'cat1', '账号C')
    let batchId = ''
    let runner!: CollectionRunner
    const calls: string[] = []
    runner = h.runner(async (_item, ctx) => {
      calls.push(ctx.accountId)
      if (ctx.accountId === 'a1') {
        await new Promise((resolve) => setTimeout(resolve, 0))
        runner.cancelBatch(batchId)
      }
      return writeReport(ctx, 'bytes-' + ctx.accountId)
    })
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const started = await runner.run({ period: '2026-11' })
    batchId = started.batchId
    await runner.whenIdle()

    const batch = runner.getBatch(batchId)
    expect(calls).toEqual(['a1'])
    expect(batch.runs).toHaveLength(3)
    expect(batch.runs[0]).toMatchObject({ accountId: 'a1', status: 'success' })
    expect(batch.runs[1]).toMatchObject({ accountId: 'a2', status: 'failed', message: '已取消' })
    expect(batch.runs[2]).toMatchObject({ accountId: 'a3', status: 'failed', message: '已取消' })
    expect(batch.runs[1].finishedAt).not.toBeNull()
    expect(batch.runs[2].finishedAt).not.toBeNull()
    expect(batch.finishedAt).not.toBeNull()
    expect(count(h, 'raw_files')).toBe(1)
    expect(runner.listBatches()[0]).toMatchObject({
      id: batchId,
      total: 3,
      succeeded: 1,
      failed: 2,
      loginRequired: 0,
    })
  })

  it('rejects invalid periods with 无效的账期 and creates no batch', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    const runner = h.runner(async (_item, ctx) => writeReport(ctx))
    await expect(runner.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')
    await expect(runner.run({ period: '2026-00' })).rejects.toThrow(/无效的账期/)
    await expect(runner.run({ period: '202611' })).rejects.toThrow(/无效的账期/)
    await expect(runner.run({ period: '' })).rejects.toThrow(/无效的账期/)
    expect(count(h, 'collection_batches')).toBe(0)
  })

  it('builds ScriptContext with fields, links, params, outDir and taskSpaceName', async () => {
    const h = createHarness()
    h.registry.register(makeDemoItem())
    h.addCategory('cat1')
    h.addCategory('cat2')
    h.addField('cat1', 'f1', 'shop_id', '店铺ID')
    h.addField('cat2', 'f2', 'supplier_code', '供应商编码')
    h.addAccount('a1', 'cat1', '账号A')
    h.addAccount('s1', 'cat2', '供应商甲')
    h.addFieldValue('a1', 'f1', 'SHOP-001')
    h.addFieldValue('s1', 'f2', 'SUP-9')
    h.addRelation('rel1', '供应商', 'cat1', 'cat2')
    h.addRelation('rel2', '空关联', 'cat1', 'cat2')
    h.addLink('rel1', 'a1', 's1')

    let captured: ScriptContext | null = null
    const runner = h.runner(async (_item, ctx) => {
      captured = ctx
      return writeReport(ctx, 'ctx-bytes')
    })
    runner.saveBinding('demo', {
      categoryId: 'cat1',
      accountIds: ['a1'],
      params: { prefix: 'p1' },
      enabled: true,
    })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const run = runner.getBatch(batchId).runs[0]
    expect(run.status).toBe('success')
    const ctx = captured!
    expect(ctx.itemId).toBe('demo')
    expect(ctx.runId).toBe(run.id)
    expect(ctx.accountId).toBe('a1')
    expect(ctx.accountName).toBe('账号A')
    expect(ctx.profileDirName).toBe('dir-a1')
    expect(ctx.params).toEqual({ prefix: 'p1', period: '2026-11' })
    expect(ctx.fields).toEqual({ shop_id: 'SHOP-001' })
    expect(ctx.links).toEqual([
      {
        relationId: 'rel1',
        relationName: '供应商',
        accounts: [{ id: 's1', name: '供应商甲', fields: { supplier_code: 'SUP-9' } }],
      },
    ])
    expect(ctx.outDir).toBe(join(h.tmpRoot, run.id).replace(/\\/g, '/'))
    expect(ctx.outDir).not.toContain('\\')
    expect(ctx.taskSpaceName).toBe('wb-demo-' + run.id.slice(0, 8))
  })

  it('ignores extra row keys, accumulates parse errors and counts rows per dataset', async () => {
    const h = createHarness()
    h.registry.register(
      makeDemoItem({
        parse: () => ({
          rows: [
            {
              datasetId: 'demo',
              rows: [
                {
                  store_name: '店',
                  order_no: 'A1',
                  biz_date: '2026-11-01',
                  amount_cents: 100,
                  expense_cents: 10,
                  ignored_column: 'x',
                },
                { store_name: '店', order_no: 'A2', biz_date: '2026-11-01', amount_cents: 200, other: true },
              ],
            },
          ],
          errors: [{ rowNumber: 3, message: '金额异常' }],
        }),
      }),
    )
    h.addCategory('cat1')
    h.addAccount('a1', 'cat1', '账号A')
    const runner = h.runner(async (_item, ctx) => writeReport(ctx, 'many-rows'))
    runner.saveBinding('demo', { categoryId: 'cat1', accountIds: [], params: {}, enabled: true })
    const { batchId } = await runner.run({ period: '2026-11' })
    await runner.whenIdle()

    const run = runner.getBatch(batchId).runs[0]
    expect(run.status).toBe('success')
    expect(run.rowCounts).toEqual({ demo: 2 })
    expect(run.parseErrors).toEqual([{ rowNumber: 3, message: '金额异常' }])

    const orders = h.db.prepare('SELECT * FROM jst_orders ORDER BY id').all() as Array<
      Record<string, unknown>
    >
    expect(orders).toHaveLength(2)
    expect(orders[0].order_no).toBe('A1')
    expect(orders[0].expense_cents).toBe(10)
    expect(orders[1].order_no).toBe('A2')
    expect(orders[1].expense_cents).toBe(0)
    expect('ignored_column' in orders[0]).toBe(false)
  })
})
