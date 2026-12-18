import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { CollectionItem, ScriptContext, ScriptResult } from './collection/types'
import { openDatabase } from './db/database'
import type { EgoCli, EgoProfile } from './profiles/egoCli'

async function writeXlsx(file: string, rows: (string | number | null)[][]): Promise<void> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  for (const row of rows) ws.addRow(row)
  await wb.xlsx.writeFile(file)
}

async function fakeRunScript(item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> {
  const file = join(ctx.outDir, 'report.xlsx')
  if (item.id === 'jst-orders') {
    await writeXlsx(file, [
      ['店铺', '订单编号', '订单日期', '实付金额', '支出'],
      ['联调店', 'A1', '2026-11-01', 100, 10],
    ])
  } else if (item.id === 'jst-refunds') {
    await writeXlsx(file, [
      ['店铺', '订单编号', '订单日期', '实付金额'],
      ['联调店', 'X999', '2026-11-03', 5],
    ])
  } else {
    return { status: 'failed', message: `unexpected item ${item.id}`, downloads: [] }
  }
  return { status: 'ok', downloads: [{ path: file, name: 'report.xlsx' }] }
}

describe('workbench app', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  type AppOptions = Parameters<typeof createWorkbenchApp>[0]

  const openApp = (overrides: Partial<AppOptions> = {}): WorkbenchApp => {
    const app = createWorkbenchApp({ dataDir, defaultProfileRoot: defaultRoot, ...overrides })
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
    app.close()

    const reopened = openApp()
    expect(reopened.settings.getProfileRoot()).toBe(resolve(otherRoot))
  })

  it('rejects a blank profile root', () => {
    const app = openApp()
    expect(() => app.settings.setProfileRoot('   ')).toThrow()
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)
  })

  it('delegates category, field, relation and account management', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] } })

    const catA = app.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const catB = app.categories.create({ name: '店铺支付宝' })
    expect(app.categories.list().map((c) => c.id)).toEqual([catA.id, catB.id])
    app.categories.rename(catB.id, '支付宝')
    app.categories.updateProfilePrefix(catB.id, 'alipay')
    expect(app.categories.list()[1]).toMatchObject({ name: '支付宝', profilePrefix: 'alipay' })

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
    app.accounts.remove(b.id)
    app.accounts.remove(a.id)
    app.categoryFields.remove(field.id)
    expect(app.categoryFields.listByCategory(catA.id)).toEqual([])
    app.relations.remove(rel.id)
    app.categories.remove(catA.id)
    app.categories.remove(catB.id)
    expect(app.categories.list()).toEqual([])
  })

  it('passes through accounts.refreshLoginStatus to the ego profile list', async () => {
    let profiles: EgoProfile[] = []
    const ego: EgoCli = { listProfiles: async () => profiles }
    const app = openApp({ ego })

    const cat = app.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const account = await app.accounts.create({ categoryId: cat.id, name: '联调账号' })
    expect(account.loginStatus).toBe('pending_login')

    await expect(app.accounts.refreshLoginStatus(account.id)).resolves.toBe('pending_login')
    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    await expect(app.accounts.refreshLoginStatus(account.id)).resolves.toBe('ready')
    expect(app.accounts.list()[0].loginStatus).toBe('ready')
  })

  it('wires collection, datasets, statistics and exceptions end to end', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] }, runScript: fakeRunScript })

    const jstCat = app.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const storeCat = app.categories.create({ name: '店铺', profilePrefix: 'store' })
    const alipayCat = app.categories.create({ name: '店铺支付宝', profilePrefix: 'alipay' })
    const relation = app.relations.create({
      name: '店铺支付宝',
      fromCategoryId: storeCat.id,
      toCategoryId: alipayCat.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })
    expect(relation.fromCategoryId).toBe(storeCat.id)

    const jstAccount = await app.accounts.create({ categoryId: jstCat.id, name: '聚水潭联调账号' })
    const storeAccount = await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    expect(jstAccount.loginStatus).toBe('pending_login')
    expect(storeAccount.loginStatus).toBe('pending_login')

    expect(app.collection.items().map((i) => i.id)).toEqual(['jst-orders', 'jst-refunds'])
    const initialBindings = app.collection.bindings()
    const ordersDefault = initialBindings.find((b) => b.itemId === 'jst-orders')!.params
    const refundsDefault = initialBindings.find((b) => b.itemId === 'jst-refunds')!.params

    const savedOrders = app.collection.saveBinding('jst-orders', {
      categoryId: jstCat.id,
      accountIds: [],
      params: { ...ordersDefault, expenseColumn: '支出' },
      enabled: true,
    })
    expect(savedOrders).toMatchObject({ itemId: 'jst-orders', categoryId: jstCat.id, enabled: true })
    app.collection.saveBinding('jst-refunds', {
      categoryId: jstCat.id,
      accountIds: [],
      params: refundsDefault,
      enabled: false,
    })

    const first = await app.collection.run({ period: '2026-11' })
    await app.collection.whenIdle()
    const firstBatch = app.collection.getBatch(first.batchId)
    expect(firstBatch.period).toBe('2026-11')
    expect(firstBatch.runs).toHaveLength(1)
    expect(firstBatch.runs[0]).toMatchObject({
      itemId: 'jst-orders',
      status: 'success',
      accountId: jstAccount.id,
      accountName: jstAccount.name,
    })
    expect(app.collection.listBatches()).toHaveLength(1)
    expect(app.collection.listBatches(1)[0].id).toBe(first.batchId)

    expect(app.data.datasets().map((d) => d.id)).toEqual(['jst-orders', 'jst-refunds'])
    const ordersResult = app.data.queryDataset({ datasetId: 'jst-orders', period: '2026-11' })
    expect(ordersResult.total).toBe(1)
    expect(ordersResult.rows).toHaveLength(1)
    expect(ordersResult.rows[0]).toMatchObject({
      store_name: '联调店',
      order_no: 'A1',
      amount_cents: 10000,
      expense_cents: 1000,
    })
    expect(() => app.data.queryDataset({ datasetId: 'nope' })).toThrow('未注册的数据集：nope')

    const rawFiles = app.data.listRawFiles({ period: '2026-11' })
    expect(rawFiles).toHaveLength(1)
    expect(rawFiles[0].source).toBe('jst-orders')
    expect(rawFiles[0].ownerId).toBe(jstAccount.id)
    expect(rawFiles[0].ownerName).toBe(jstAccount.name)
    expect(app.data.revealRawFile(rawFiles[0].id)).toBe(resolve(rawFiles[0].path))
    expect(() => app.data.revealRawFile('missing')).toThrow('原始文件不存在：missing')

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
      params: statBindings[0].params,
    })
    expect(savedStat.storeCategoryId).toBe(storeCat.id)

    await expect(app.statistics.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')
    expect(app.statistics.latest('store-sales-expense', '2026-13')).toBeNull()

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
    expect(latest.exceptions).toEqual([])

    // Second collection run enables refunds: refund for X999 has no matching order -> orphan_refund exception.
    app.collection.saveBinding('jst-refunds', {
      categoryId: jstCat.id,
      accountIds: [],
      params: refundsDefault,
      enabled: true,
    })
    const second = await app.collection.run({ period: '2026-11' })
    await app.collection.whenIdle()
    const secondBatch = app.collection.getBatch(second.batchId)
    expect(secondBatch.runs.map((r) => [r.itemId, r.status])).toEqual([
      ['jst-orders', 'success'],
      ['jst-refunds', 'success'],
    ])
    const refundsResult = app.data.queryDataset({ datasetId: 'jst-refunds', period: '2026-11' })
    expect(refundsResult.total).toBe(1)
    expect(refundsResult.rows[0]).toMatchObject({
      store_name: '联调店',
      order_no: 'X999',
      amount_cents: 500,
    })

    await app.statistics.run({ period: '2026-11' })
    latest = app.statistics.latest('store-sales-expense', '2026-11')!
    expect(latest.exceptions).toHaveLength(1)
    const exception = latest.exceptions[0]
    expect(exception).toMatchObject({
      itemId: 'store-sales-expense',
      type: 'orphan_refund',
      storeId: storeAccount.id,
      refKey: `${storeAccount.id}:X999`,
      amountCents: 500,
      disposition: 'pending',
    })
    expect(metric(latest, 'sales_cents')).toBe(10000)
    expect(metric(latest, 'expense_cents')).toBe(1000)
    expect(metric(latest, 'net_cents')).toBe(9000)

    app.exceptions.setDisposition(exception.id, {
      disposition: 'handled',
      note: '已核对',
      handledBy: '财务',
    })
    latest = app.statistics.latest('store-sales-expense', '2026-11')!
    const updated = latest.exceptions.find((e) => e.id === exception.id)!
    expect(updated.disposition).toBe('handled')
    expect(updated.note).toBe('已核对')
    expect(updated.handledBy).toBe('财务')
    expect(updated.handledAt).not.toBeNull()
    expect(() => app.exceptions.setDisposition(999999, { disposition: 'ignored' })).toThrow(
      '异常记录不存在：999999',
    )
  })

  it('records a failed run and continues when stored statistics binding params are invalid', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] } })
    const storeCat = app.categories.create({ name: '店铺', profilePrefix: 'store' })
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { includeRefunds: true },
    })
    const rawDb = openDatabase(join(dataDir, 'data.db'))
    rawDb
      .prepare("UPDATE stat_bindings SET params_json = ? WHERE stat_item_id = 'store-sales-expense'")
      .run('{"includeRefunds":"bad"}')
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
    const cat = app.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    await app.accounts.create({ categoryId: cat.id, name: '账号' })
    const defaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: cat.id,
      accountIds: [],
      params: { ...defaults, expenseColumn: '支出' },
      enabled: true,
    })
    app.collection.saveBinding('jst-refunds', {
      categoryId: null,
      accountIds: [],
      params: {},
      enabled: false,
    })

    const { batchId } = await app.collection.run({ period: '2026-12' })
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
})
