import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { CollectionItem, ScriptContext, ScriptResult } from './collection/types'
import { migrate, openDatabase } from './db/database'
import type { EgoCli, EgoProfile } from './profiles/egoCli'

async function fakeRunScript(item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> {
  const file = join(ctx.outDir, 'report.json')
  if (item.id === 'jst-orders') {
    writeFileSync(
      file,
      JSON.stringify([
        { 店铺: '联调店', 内部订单号: 2450750, 订单日期: '2026-11-01 10:00:00', 金额: 12.5, 备注: null },
      ]),
    )
  } else {
    return { status: 'failed', message: `unexpected item ${item.id}`, downloads: [] }
  }
  return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
}

describe('workbench app', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  type AppOptions = Parameters<typeof createWorkbenchApp>[0]

  const openApp = (overrides: Partial<AppOptions> = {}): WorkbenchApp => {
    mkdirSync(dataDir, { recursive: true })
    const app = createWorkbenchApp({
      dataDir, defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => { rmSync(join(root, dir), { recursive: true, force: true }) },
      },
      ...overrides,
    })
    apps.push(app)
    return app
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // Already closed by the test itself.
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('creates dataDir, seeds profileRoot from defaultProfileRoot and persists setProfileRoot', () => {
    const app = openApp()
    expect(existsSync(dataDir)).toBe(true)
    expect(existsSync(join(dataDir, 'data.db'))).toBe(true)
    expect(app.dataDir()).toBe(dataDir)
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)

    const otherRoot = join(base, 'custom-ego')
    app.settings.setProfileRoot(`  ${otherRoot}  `)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))
    expect(existsSync(resolve(otherRoot))).toBe(true)
    expect(JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))).toEqual({
      profileRoot: resolve(otherRoot),
    })
    app.close()

    const reopened = openApp()
    expect(reopened.settings.getProfileRoot()).toBe(resolve(otherRoot))
  })

  it('rejects a blank profile root', () => {
    const app = openApp()
    expect(() => app.settings.setProfileRoot('   ')).toThrow()
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)
  })

  it('starts standalone without login and tolerates legacy config containing serverUrl', async () => {
    mkdirSync(dataDir, { recursive: true })
    const legacyRoot = join(base, 'legacy-ego')
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ serverUrl: 'http://old', profileRoot: legacyRoot }),
      'utf8',
    )
    const app = openApp()
    expect('auth' in app).toBe(false)
    expect(app.settings.getProfileRoot()).toBe(legacyRoot)

    await expect(app.data.datasets()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'store-alipay-bill' })]),
    )
    await expect(app.data.listRawFiles()).resolves.toEqual([])
    expect(app.collection.items().map((i) => i.id)).toContain('jst-orders')
    expect(app.statistics.items().map((i) => i.id)).toContain('store-sales-expense')

    const otherRoot = join(base, 'legacy-changed')
    app.settings.setProfileRoot(otherRoot)
    expect(JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))).toEqual({
      profileRoot: resolve(otherRoot),
    })
  })

  it('delegates category, field, relation and account management', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] } })
    const seeded = app.categories.list()
    expect(seeded.map((c) => c.name)).toEqual(['聚水潭', '店铺账号', '阿里巴巴', 'WPS'])
    expect(seeded.every((c) => c.isBuiltin)).toBe(true)

    const catA = seeded.find((c) => c.name === '聚水潭')!
    const catB = app.categories.create({ name: '店铺支付宝' })
    expect(catB.isBuiltin).toBe(false)
    expect(app.categories.list().map((c) => c.id)).toEqual([...seeded.map((c) => c.id), catB.id])
    app.categories.rename(catB.id, '支付宝')
    app.categories.updateProfilePrefix(catB.id, 'alipay')
    expect(app.categories.list().find((c) => c.id === catB.id)).toMatchObject({
      name: '支付宝', profilePrefix: 'alipay',
    })

    const field = app.categoryFields.create(catA.id, { key: 'shop_id', label: '店铺ID' })
    expect(app.categoryFields.listByCategory(catA.id)).toEqual([field])
    app.categoryFields.update(field.id, { label: '店铺编号' })
    expect(app.categoryFields.listByCategory(catA.id)[0].label).toBe('店铺编号')

    const rel = app.relations.create({
      name: '绑定支付宝',
      fromCategoryId: catA.id,
      toCategoryId: catB.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })
    expect(app.relations.list()).toEqual([rel])
    app.relations.update(rel.id, {
      name: '绑定支付宝2',
      fromCardinality: 'many',
      toCardinality: 'many',
    })
    expect(app.relations.list()).toEqual([
      { ...rel, name: '绑定支付宝2', fromCardinality: 'many', toCardinality: 'many' },
    ])

    const a = await app.accounts.create({ categoryId: catA.id, name: '主账号' })
    const b = await app.accounts.create({ categoryId: catB.id, name: '支付宝账号' })
    expect(app.accounts.list().map((x) => x.id)).toEqual(expect.arrayContaining([a.id, b.id]))
    expect(app.accounts.list({ categoryId: catB.id }).map((x) => x.id)).toEqual([b.id])

    app.accounts.rename(a.id, '主账号改名')
    expect(app.accounts.get(a.id).name).toBe('主账号改名')

    app.accounts.setLinks(a.id, rel.id, [b.id])
    expect(app.accounts.get(a.id).links).toEqual({ [rel.id]: [b.id] })
    app.accounts.updateFields(a.id, { shop_id: 'S2' })
    expect(app.accounts.get(a.id).fields).toEqual({ shop_id: 'S2' })

    app.accounts.setLinks(a.id, rel.id, [])
    await app.accounts.remove(b.id)
    await app.accounts.remove(a.id)
    app.categoryFields.remove(field.id)
    expect(app.categoryFields.listByCategory(catA.id)).toEqual([])
    app.relations.remove(rel.id)
    expect(() => app.categories.remove(catA.id)).toThrow('内置分类不能删除')
    app.categories.remove(catB.id)
    expect(app.categories.list().map((c) => c.name)).toEqual([
      '聚水潭', '店铺账号', '阿里巴巴', 'WPS',
    ])
  })

  it('blocks collection changes and reopening during native deletion, then unlocks after failure', async () => {
    let release!: () => void
    let started!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const entered = new Promise<void>((resolve) => { started = resolve })
    const app = openApp({
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async () => { started(); await pending; throw new Error('native refused') },
      },
    })
    const account = await app.accounts.create({ categoryName: '聚水潭', name: '测试账号' })
    const binding = {
      categoryId: account.categoryId, accountIds: [account.id], enabled: true,
      params: app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params,
    }
    const deletion = app.accounts.remove(account.id)
    const failedDeletion = expect(deletion).rejects.toThrow('native refused')
    await entered
    try {
      expect(() => app.collection.saveBinding('jst-orders', binding)).toThrow('账号正在删除')
      await expect(app.collection.run({ period: '2026-11' })).rejects.toThrow('账号正在删除')
      await expect(app.collection.runItem('jst-orders', { period: '2026-11' })).rejects.toThrow(
        '账号正在删除',
      )
      await expect(app.collection.retryRun('unused')).rejects.toThrow('账号正在删除')
      await expect(app.accounts.openEnv(account.id)).rejects.toThrow('账号正在删除')
      await expect(app.accounts.remove(account.id)).rejects.toThrow('账号正在删除')
    } finally {
      release()
      await failedDeletion
    }
    expect(app.accounts.get(account.id)).toEqual(account)
    expect(app.collection.saveBinding('jst-orders', binding).accountIds).toEqual([account.id])
  })

  it('waits for in-flight collection before invoking native profile removal', async () => {
    let finishCollection!: (result: ScriptResult) => void
    let started!: () => void
    let profileRemoved = false
    const entered = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<ScriptResult>((resolve) => { finishCollection = resolve })
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runScript: async () => { started(); return pending },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async () => { profileRemoved = true },
      },
    })
    const account = await app.accounts.create({ categoryName: '聚水潭', name: '测试账号' })
    app.collection.saveBinding('jst-orders', {
      categoryId: account.categoryId, accountIds: [], enabled: true,
      params: app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params,
    })
    await app.collection.run({ period: '2026-11' })
    await entered
    const deletion = app.accounts.remove(account.id)
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(profileRemoved).toBe(false)
      expect(app.accounts.get(account.id).id).toBe(account.id)
    } finally {
      finishCollection({ status: 'failed', message: 'No download', downloads: [] })
      await deletion
    }
    expect(profileRemoved).toBe(true)
    expect(app.accounts.list().map((x) => x.id)).toEqual(['builtin-wps-account'])
  })

  it('passes through accounts.refreshLoginStatus to the ego profile list', async () => {
    let profiles: EgoProfile[] = []
    const ego: EgoCli = { listProfiles: async () => profiles }
    const app = openApp({ ego })

    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '联调账号' })
    expect(account.loginStatus).toBe('pending_login')

    await expect(app.accounts.refreshLoginStatus(account.id)).resolves.toBe('pending_login')
    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    await expect(app.accounts.refreshLoginStatus(account.id)).resolves.toBe('ready')
    expect(app.accounts.list()[0].loginStatus).toBe('ready')
  })

  it('wires collection, dynamic data tables and raw files end to end', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] }, runScript: fakeRunScript })

    const categories = app.categories.list()
    const jstCat = categories.find((c) => c.name === '聚水潭')!
    const jstAccount = await app.accounts.create({ categoryId: jstCat.id, name: '聚水潭联调账号' })
    expect(jstAccount.loginStatus).toBe('pending_login')

    expect(app.collection.items().map((i) => i.id)).toEqual([
      'jst-orders',
      'alibaba-orders',
      'store-account-balance',
      'wps-purchase-registration',
    ])
    expect(app.collection.items().map((i) => [i.tableName, i.tableTitle])).toEqual([
      ['聚水潭订单明细', '聚水潭订单明细'],
      ['阿里巴巴订单明细', '阿里巴巴订单明细'],
      ['店铺账号余额', '店铺账号余额'],
      ['采购登记明细', '采购登记明细'],
    ])
    expect(app.collection.latestRuns()).toEqual({
      'jst-orders': null,
      'alibaba-orders': null,
      'store-account-balance': null,
      'wps-purchase-registration': null,
    })

    const savedOrders = app.collection.saveBinding('jst-orders', {
      categoryId: jstCat.id,
      accountIds: [],
      params: {},
      enabled: true,
    })
    expect(savedOrders).toMatchObject({ itemId: 'jst-orders', categoryId: jstCat.id, enabled: true })
    await expect(
      app.collection.runItem('jst-refunds', { period: '2026-11' }),
    ).rejects.toThrow('未注册的采集项：jst-refunds')

    const first = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    const firstBatch = app.collection.getBatch(first.batchId)
    expect(firstBatch.period).toBe('2026-11')
    expect(firstBatch.runs).toHaveLength(1)
    expect(firstBatch.runs[0]).toMatchObject({
      itemId: 'jst-orders',
      status: 'success',
      accountId: jstAccount.id,
      accountName: jstAccount.name,
      rowCounts: { 'jst-orders': 1 },
    })
    expect(app.collection.latestRuns()['jst-orders']?.status).toBe('success')
    expect(app.collection.listBatches()).toHaveLength(1)
    expect(app.collection.listBatches(1)[0].id).toBe(first.batchId)

    const rawFiles = await app.data.listRawFiles()
    expect(rawFiles).toHaveLength(1)
    expect(rawFiles[0]).toMatchObject({
      source: 'jst-orders',
      period: '2026-11',
      ownerId: jstAccount.id,
      ownerName: jstAccount.name,
      parseStatus: 'done',
      isCurrent: true,
    })
    const rawPath = await app.data.revealRawFile(rawFiles[0].id)
    expect(rawPath.startsWith(join(dataDir, 'raw'))).toBe(true)
    expect(existsSync(rawPath)).toBe(true)
    const datasets = await app.data.datasets()
    expect(datasets.find((dataset) => dataset.id === 'jst-orders')).toMatchObject({
      table: '聚水潭订单明细',
    })
    const queried = await app.data.queryDataset({ datasetId: 'jst-orders', period: '2026-11' })
    expect(queried.total).toBe(1)
    expect(queried.rows[0]).toMatchObject({ 店铺: '联调店', 内部订单号: '2450750' })

  })

  it('computes statistics locally and records runs, results, exceptions and dispositions', async () => {
    const runScript = async (item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      if (item.id !== 'jst-orders') {
        return { status: 'failed', message: `unexpected item ${item.id}`, downloads: [] }
      }
      const file = join(ctx.outDir, 'orders.json')
      writeFileSync(
        file,
        JSON.stringify([
          { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100, 支出: 10 },
          { 店铺名称: '联调店', 内部订单号: 'BAD1', 卖家实收: 'oops', 支出: 0 },
        ]),
        'utf8',
      )
      return { status: 'ok', downloads: [{ path: file, name: 'orders.json' }] }
    }
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runScript,
    })
    const categories = app.categories.list()
    const storeCat = categories.find((c) => c.name === '店铺账号')!
    const alipayCat = categories.find((c) => c.name === 'WPS')!
    const jstCat = categories.find((c) => c.name === '聚水潭')!
    const relation = app.relations.create({
      name: '店铺支付宝',
      fromCategoryId: storeCat.id,
      toCategoryId: alipayCat.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })
    expect(relation.fromCategoryId).toBe(storeCat.id)
    const storeAccount = await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    const jstAccount = await app.accounts.create({ categoryId: jstCat.id, name: '采集账号' })

    expect(app.statistics.items().map((i) => i.id)).toEqual(['store-sales-expense'])
    const statBindings = app.statistics.bindings()
    expect(statBindings).toHaveLength(1)
    expect(statBindings[0]).toMatchObject({
      itemId: 'store-sales-expense',
      storeCategoryId: storeCat.id,
      enabled: true,
    })
    expect(() =>
      app.statistics.saveBinding('store-sales-expense', {
        storeCategoryId: 'missing',
        enabled: true,
        params: statBindings[0].params,
      }),
    ).toThrow('分类不存在：missing')
    const savedStat = app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { ...statBindings[0].params, expenseColumn: '支出' },
    })
    expect(savedStat.storeCategoryId).toBe(storeCat.id)

    await expect(app.statistics.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')
    expect(app.statistics.latest('store-sales-expense', '2026-13')).toBeNull()

    const jstDefaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: jstCat.id,
      accountIds: [jstAccount.id],
      params: jstDefaults,
      enabled: true,
    })
    const collected = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    expect(app.collection.getBatch(collected.batchId).runs[0].status).toBe('success')

    const statRun = await app.statistics.run({ period: '2026-11' })
    expect(statRun.runIds).toEqual({ 'store-sales-expense': expect.any(String) })
    let latest = app.statistics.latest('store-sales-expense', '2026-11')!
    expect(latest).not.toBeNull()
    expect(latest.status).toBe('success')
    const metric = (run: typeof latest, key: string): number | undefined =>
      run.metrics.find((m) => m.key === key && m.storeId === storeAccount.id)?.valueCents
    expect(metric(latest, 'sales_cents')).toBe(10000)
    expect(metric(latest, 'expense_cents')).toBe(1000)
    expect(metric(latest, 'net_cents')).toBe(9000)
    expect(latest.details.find((d) => d.storeId === storeAccount.id)).toMatchObject({
      storeName: '联调店',
      orderCount: 1,
      salesCents: 10000,
      expenseCents: 1000,
      netCents: 9000,
    })
    expect(latest.exceptions).toHaveLength(1)
    const exception = latest.exceptions[0]
    expect(exception).toMatchObject({
      itemId: 'store-sales-expense',
      period: '2026-11',
      type: 'invalid_amount',
      storeId: storeAccount.id,
      amountCents: null,
      message: '金额格式错误：卖家实收 = oops',
      disposition: 'pending',
    })
    expect(exception.refKey).toMatch(/^\d+$/)

    app.exceptions.setDisposition(exception.id, {
      disposition: 'handled',
      note: '已核对',
      handledBy: '财务',
    })
    latest = app.statistics.latest('store-sales-expense', '2026-11')!
    const updated = latest.exceptions.find((e) => e.id === exception.id)!
    expect(updated).toMatchObject({
      disposition: 'handled',
      note: '已核对',
      handledBy: '财务',
    })
    expect(updated.handledAt).not.toBeNull()
    expect(() => app.exceptions.setDisposition(999999, { disposition: 'ignored' })).toThrow(
      '异常记录不存在：999999',
    )
  })

  it('records a failed run and continues when stored statistics binding params are invalid', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] } })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { includeRefunds: true },
    })
    const rawDb = openDatabase(join(dataDir, 'data.db'))
    rawDb
      .prepare("UPDATE stat_bindings SET params_json = ? WHERE stat_item_id = 'store-sales-expense'")
      .run('{"storeColumn":123}')
    rawDb.close()

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    expect(app.statistics.latest('store-sales-expense', '2026-11')).toBeNull()

    const checkDb = openDatabase(join(dataDir, 'data.db'))
    const failed = checkDb
      .prepare(
        `SELECT status, error, params_json, details_json FROM statistics_runs
          WHERE item_id = 'store-sales-expense' AND period = '2026-11'`,
      )
      .get() as {
      status: string
      error: string | null
      params_json: string
      details_json: string
    }
    expect(failed.status).toBe('failed')
    expect(failed.error).toBeTruthy()
    expect(failed.params_json).toBe('{}')
    expect(failed.details_json).toBe('[]')
    checkDb.close()
  })

  it('delegates collection.retryRun and collection.cancelBatch', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] }, runScript: fakeRunScript })
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    await app.accounts.create({ categoryId: cat.id, name: '账号' })
    const defaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: cat.id,
      accountIds: [],
      params: defaults,
      enabled: true,
    })

    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-12' })
    await app.collection.whenIdle()
    const batch = app.collection.getBatch(batchId)
    expect(batch.runs).toHaveLength(1)

    const retried = await app.collection.retryRun(batch.runs[0].id)
    await app.collection.whenIdle()
    const after = app.collection.getBatch(batchId)
    expect(after.runs.map((r) => r.id)).toEqual([batch.runs[0].id, retried.runId])
    expect(after.runs[1].status).toBe('success')
    expect(() => app.collection.cancelBatch(batchId)).not.toThrow()
    expect(app.collection.getBatch(batchId).finishedAt).not.toBeNull()
  })
  it('manages WPS spreadsheets, forces WPS binding metadata and inspects sheets/headers', async () => {
    const scripts: string[] = []
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runInspectScript: async (script) => {
        scripts.push(script)
        if (script.includes('"previewRows":10')) {
          return {
            status: 'ok',
            downloads: [],
            data: { firstRow: 1, rows: [['日期', '子订单号'], ['2026-11-02', 'SO-1']] },
          }
        }
        if (script.includes('"sheetName":"采购登记"')) {
          return { status: 'ok', downloads: [], data: { columns: ['日期', '子订单号'] } }
        }
        return { status: 'ok', downloads: [], data: { sheets: ['采购登记', '其他'] } }
      },
    } as Partial<AppOptions>)
    const categories = app.categories.list()
    const wpsCat = categories.find((c) => c.name === 'WPS')!
    const storeCat = categories.find((c) => c.name === '店铺账号')!
    const store = await app.accounts.create({ categoryId: storeCat.id, name: '店铺一号' })
    const rows = app.wpsSpreadsheets.replaceForAccount('builtin-wps-account', [
      { storeAccountId: store.id, url: 'https://www.kdocs.cn/l/abc' },
    ])
    expect(rows).toHaveLength(1)
    expect(app.wpsSpreadsheets.list()).toEqual(rows)
    expect(app.wpsSpreadsheets.list({ accountId: 'builtin-wps-account' })).toEqual(rows)

    const table = {
      spreadsheetId: rows[0].id,
      sheetName: '采购登记',
      headerRow: 1,
      columns: {
        date: '日期', subOrderNo: '子订单号', purchaseNo: '采购单号',
        purchaseAmount: '采购金额', refundAmount: '退款金额',
      },
    }
    const saved = app.collection.saveBinding('wps-purchase-registration', {
      categoryId: null,
      accountIds: [],
      params: { tables: [table] },
      enabled: true,
    })
    expect(saved.categoryId).toBe(wpsCat.id)
    expect(saved.accountIds).toEqual(['builtin-wps-account'])
    expect(() =>
      app.collection.saveBinding('wps-purchase-registration', {
        categoryId: null,
        accountIds: [],
        params: { tables: [{ ...table, spreadsheetId: 'missing' }] },
        enabled: true,
      }),
    ).toThrow(/在线表格绑定不存在/)

    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id }),
    ).resolves.toEqual({ sheets: ['采购登记', '其他'] })
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id, sheetName: '采购登记', headerRow: 2 }),
    ).resolves.toEqual({ columns: ['日期', '子订单号'] })
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id, sheetName: '采购登记', previewRows: 10 }),
    ).resolves.toEqual({
      previewRows: [['日期', '子订单号'], ['2026-11-02', 'SO-1']],
      firstRow: 1,
    })
    expect(scripts[0]).toContain('https://www.kdocs.cn/l/abc')
    expect(scripts[0]).toContain('"profileDirName":"WPS"')
    expect(scripts[1]).toContain('"sheetName":"采购登记"')
    expect(scripts[1]).toContain('"headerRow":2')
  })

  it('maps WPS inspection failures to clear errors', async () => {
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runInspectScript: async () => ({ status: 'login_required', message: '需要登录', downloads: [] }),
    } as Partial<AppOptions>)
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    const store = await app.accounts.create({ categoryId: storeCat.id, name: '店铺一号' })
    const rows = app.wpsSpreadsheets.replaceForAccount('builtin-wps-account', [
      { storeAccountId: store.id, url: 'https://www.kdocs.cn/l/abc' },
    ])
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id }),
    ).rejects.toThrow(/请先打开 WPS 环境登录/)
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: 'missing' }),
    ).rejects.toThrow(/在线表格绑定不存在/)
  })

  it('guides the user to open the WPS environment when the EGO profile is missing', async () => {
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runInspectScript: async () => ({
        status: 'failed',
        message: 'WPS 采购登记采集失败：createTaskSpace: Profile not found',
        downloads: [],
      }),
    } as Partial<AppOptions>)
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    const store = await app.accounts.create({ categoryId: storeCat.id, name: '店铺一号' })
    const rows = app.wpsSpreadsheets.replaceForAccount('builtin-wps-account', [
      { storeAccountId: store.id, url: 'https://www.kdocs.cn/l/abc' },
    ])
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id }),
    ).rejects.toThrow(/请先在账号管理.*WPS.*打开环境/)
  })

  it('saves WPS bindings when a pre-existing user WPS category was adopted', async () => {
    const base = mkdtempSync(join(tmpdir(), 'wb-app-wps-'))
    try {
      const dataDir = join(base, 'data')
      mkdirSync(dataDir, { recursive: true })
      const db = openDatabase(join(dataDir, 'data.db'))
      migrate(db)
      const now = '2026-01-01T00:00:00.000Z'
      db.prepare(
        `INSERT INTO account_categories (id, name, profile_prefix, sort_order, is_builtin, created_at, updated_at)
         VALUES ('custom-wps-cat', 'WPS', 'wps', 1, 0, ?, ?)`,
      ).run(now, now)
      db.close()
      const app = createWorkbenchApp({
        dataDir, defaultProfileRoot: defaultRoot,
        ego: { listProfiles: async () => [] },
        profileBrowser: { openProfile: async () => {}, removeProfile: async () => {} },
      })
      apps.push(app)
      const wpsAccount = app.accounts.get('builtin-wps-account')
      expect(wpsAccount.categoryId).toBe('custom-wps-cat')
      const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
      const store = await app.accounts.create({ categoryId: storeCat.id, name: '店铺一号' })
      const rows = app.wpsSpreadsheets.replaceForAccount('builtin-wps-account', [
        { storeAccountId: store.id, url: 'https://www.kdocs.cn/l/abc' },
      ])
      const saved = app.collection.saveBinding('wps-purchase-registration', {
        categoryId: null,
        accountIds: [],
        params: {
          tables: [{
            spreadsheetId: rows[0].id, sheetName: '采购', headerRow: 1,
            columns: { date: '日期', subOrderNo: '单号', purchaseNo: '采购', purchaseAmount: '金额', refundAmount: '退款' },
          }],
        },
        enabled: true,
      })
      expect(saved.categoryId).toBe('custom-wps-cat')
      expect(saved.accountIds).toEqual(['builtin-wps-account'])
      app.close()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

})
