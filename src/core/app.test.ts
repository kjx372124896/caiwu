import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import { BUILTIN_LOGIN_URLS } from './accounts/loginDefaults'
import { LOGIN_MESSAGES } from './accounts/loginFlow'
import type { LoginCheckProgress } from './accounts/loginService'
import {
  WPS_ACCOUNT_ID,
  WPS_ACCOUNT_NAME,
  WPS_PROFILE_DIR_NAME,
} from './accounts/wpsConstants'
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

  it('syncs built-in account login pages on startup and keeps custom account login pages', async () => {
    const jstUrl = BUILTIN_LOGIN_URLS['聚水潭']
    const app = openApp({ ego: { listProfiles: async () => [] } })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const customCategory = app.categories.create({ name: '自建分类' })
    const jst = await app.accounts.create({ categoryId: jstCategory.id, name: '聚水潭一号' })
    const custom = await app.accounts.create({ categoryId: customCategory.id, name: '自建一号' })
    app.accounts.setDefaultLoginUrl(custom.id, 'https://custom.test/login')
    expect(jst.defaultLoginUrl).toBe(jstUrl)
    app.close()

    const db = openDatabase(join(dataDir, 'data.db'))
    db.prepare('UPDATE accounts SET default_login_url = ? WHERE id = ?').run('', jst.id)
    db.close()

    const reopened = openApp({ ego: { listProfiles: async () => [] } })
    expect(reopened.accounts.get(jst.id).defaultLoginUrl).toBe(jstUrl)
    expect(reopened.accounts.get(custom.id).defaultLoginUrl).toBe('https://custom.test/login')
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

  it('checks real login status through the login script and updates the account list', async () => {
    let profiles: EgoProfile[] = []
    const scripts: string[] = []
    const ego: EgoCli = { listProfiles: async () => profiles }
    const app = openApp({
      ego,
      runLoginScript: async (script) => {
        scripts.push(script)
        return { status: 'ok', downloads: [], data: { outcome: 'auto_login_success', message: '' } }
      },
    })

    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '联调账号' })
    expect(account.loginStatus).toBe('pending_login')

    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    await expect(app.accounts.checkLoginStatus(account.id)).resolves.toEqual({
      accountId: account.id,
      status: 'ready',
      outcome: 'auto_login_success',
      message: '',
    })
    expect(app.accounts.list().find((a) => a.id === account.id)!.loginStatus).toBe('ready')
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain('"mode":"check"')
  })

  it('reports pending_login without running the login script when the ego profile is missing', async () => {
    let scriptCalls = 0
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runLoginScript: async () => {
        scriptCalls += 1
        return { status: 'ok', downloads: [], data: { outcome: 'already_logged_in', message: '' } }
      },
    })

    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '联调账号' })

    await expect(app.accounts.checkLoginStatus(account.id)).resolves.toEqual({
      accountId: account.id,
      status: 'pending_login',
      outcome: 'profile_missing',
      message: LOGIN_MESSAGES.profileMissing,
    })
    expect(scriptCalls).toBe(0)
    expect(app.accounts.list().find((a) => a.id === account.id)!.loginStatus).toBe('pending_login')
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

  it('blocks other automation while a collection task runs, then unlocks once idle', async () => {
    let finishCollection!: (result: ScriptResult) => void
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<ScriptResult>((resolve) => { finishCollection = resolve })
    const app = openApp({
      ego: { listProfiles: async () => [] },
      runScript: async () => { started(); return pending },
    })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const storeCategory = app.categories.list().find((c) => c.name === '店铺账号')!
    const account = await app.accounts.create({ categoryId: jstCategory.id, name: '测试账号' })
    const store = await app.accounts.create({ categoryId: storeCategory.id, name: '店铺一号' })
    const rows = app.wpsSpreadsheets.replaceForAccount('builtin-wps-account', [
      { storeAccountId: store.id, url: 'https://www.kdocs.cn/l/abc' },
    ])
    app.collection.saveBinding('jst-orders', {
      categoryId: jstCategory.id, accountIds: [account.id], enabled: true,
      params: app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params,
    })
    await app.collection.run({ period: '2026-11' })
    await entered
    try {
      await expect(app.accounts.checkLoginStatus(account.id)).rejects.toThrow(
        '当前有采集任务正在运行，请等待结束后再检测登录状态',
      )
      await expect(app.accounts.openEnv(account.id)).rejects.toThrow(
        '当前有采集任务正在运行，请等待结束后再操作',
      )
      await expect(
        app.collection.inspectWpsSpreadsheet({ spreadsheetId: rows[0].id }),
      ).rejects.toThrow('当前有采集任务正在运行，请等待结束后再操作')
    } finally {
      finishCollection({ status: 'failed', message: 'No download', downloads: [] })
    }
    await app.collection.whenIdle()
    await expect(app.accounts.openEnv(account.id)).resolves.toBeUndefined()
    await expect(app.accounts.checkLoginStatus(account.id)).resolves.toMatchObject({
      accountId: account.id,
      outcome: 'profile_missing',
    })
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: 'missing' }),
    ).rejects.toThrow('在线表格绑定不存在或已删除，请重新配置')
  })

  it('blocks collection, WPS inspection and profile opening while a login check runs', async () => {
    let profiles: EgoProfile[] = []
    let finishCheck!: (result: ScriptResult) => void
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<ScriptResult>((resolve) => { finishCheck = resolve })
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async () => { started(); return pending },
    })
    const account = await app.accounts.create({ categoryName: '聚水潭', name: '联调账号' })
    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    const checking = app.accounts.checkLoginStatus(account.id)
    await entered
    try {
      await expect(app.collection.run({ period: '2026-11' })).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
      await expect(app.collection.runItem('jst-orders', { period: '2026-11' })).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
      await expect(app.collection.retryRun('unused')).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
      await expect(
        app.collection.inspectWpsSpreadsheet({ spreadsheetId: 'unused' }),
      ).rejects.toThrow('正在检测登录状态，请等待完成后再操作')
      await expect(app.accounts.openEnv(account.id)).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
    } finally {
      finishCheck({
        status: 'ok',
        downloads: [],
        data: { outcome: 'already_logged_in', message: '' },
      })
    }
    await expect(checking).resolves.toMatchObject({ accountId: account.id, status: 'ready' })
    await expect(app.accounts.openEnv(account.id)).resolves.toBeUndefined()
    await expect(app.collection.runItem('jst-refunds', { period: '2026-11' })).rejects.toThrow(
      '未注册的采集项：jst-refunds',
    )
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: 'missing' }),
    ).rejects.toThrow('在线表格绑定不存在或已删除，请重新配置')
  })

  it('rejects account removal while a login check runs and allows it afterwards', async () => {
    let profiles: EgoProfile[] = []
    let finishCheck!: (result: ScriptResult) => void
    let started!: () => void
    let removedProfiles = 0
    const entered = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<ScriptResult>((resolve) => { finishCheck = resolve })
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async () => { started(); return pending },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => {
          removedProfiles += 1
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
    })
    const account = await app.accounts.create({ categoryName: '聚水潭', name: '联调账号' })
    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    const checking = app.accounts.checkLoginStatus(account.id)
    await entered
    try {
      await expect(app.accounts.remove(account.id)).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
      expect(app.accounts.get(account.id).id).toBe(account.id)
      expect(removedProfiles).toBe(0)
    } finally {
      finishCheck({
        status: 'ok',
        downloads: [],
        data: { outcome: 'already_logged_in', message: '' },
      })
    }
    await checking
    await expect(app.accounts.remove(account.id)).resolves.toBeUndefined()
    expect(app.accounts.list().map((x) => x.id)).not.toContain(account.id)
    expect(removedProfiles).toBe(1)
  })

  it('rejects concurrent login status checks', async () => {
    let profiles: EgoProfile[] = []
    let finishCheck!: (result: ScriptResult) => void
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<ScriptResult>((resolve) => { finishCheck = resolve })
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async () => { started(); return pending },
    })
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const first = await app.accounts.create({ categoryId: cat.id, name: '账号一' })
    const second = await app.accounts.create({ categoryId: cat.id, name: '账号二' })
    profiles = [first, second].map((a) => ({ id: a.profileDirName, name: a.name, isDefault: true }))
    const checking = app.accounts.checkLoginStatus(first.id)
    await entered
    try {
      await expect(app.accounts.checkLoginStatus(first.id)).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
      await expect(app.accounts.checkLoginStatus(second.id)).rejects.toThrow(
        '正在检测登录状态，请等待完成后再操作',
      )
    } finally {
      finishCheck({
        status: 'ok',
        downloads: [],
        data: { outcome: 'already_logged_in', message: '' },
      })
    }
    await expect(checking).resolves.toMatchObject({ accountId: first.id, status: 'ready' })
    await expect(app.accounts.checkLoginStatus(second.id)).resolves.toMatchObject({
      accountId: second.id,
      status: 'ready',
    })
  })

  it('checks all accounts sequentially while holding the login-check lock for the whole batch', async () => {
    let profiles: EgoProfile[] = []
    const finishers: Array<(result: ScriptResult) => void> = []
    const startedSignals: Array<() => void> = []
    const nextStarted = (): Promise<void> =>
      new Promise<void>((resolve) => {
        startedSignals.push(resolve)
      })
    const scripts: string[] = []
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async (script) => {
        scripts.push(script)
        startedSignals.shift()?.()
        return new Promise<ScriptResult>((resolve) => {
          finishers.push(resolve)
        })
      },
    })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: jstCategory.id, name: '批量一号' })
    profiles = [
      { id: account.profileDirName, name: account.name, isDefault: true },
      { id: WPS_PROFILE_DIR_NAME, name: WPS_ACCOUNT_NAME, isDefault: false },
    ]
    expect(app.accounts.list().map((a) => a.id)).toEqual([account.id, WPS_ACCOUNT_ID])

    const progress: LoginCheckProgress[] = []
    const firstStarted = nextStarted()
    const secondStarted = nextStarted()
    const batch = app.accounts.checkAllLoginStatus((p) => progress.push(p))
    await firstStarted
    await expect(app.collection.runItem('jst-orders', { period: '2026-11' })).rejects.toThrow(
      '正在检测登录状态，请等待完成后再操作',
    )
    expect(scripts).toHaveLength(1)
    expect(progress).toEqual([
      { index: 1, total: 2, accountId: account.id, accountName: account.name },
    ])
    finishers.shift()!({
      status: 'ok',
      downloads: [],
      data: { outcome: 'auto_login_success', message: '' },
    })
    // The second account starts only after the first script has settled.
    await secondStarted
    expect(progress).toEqual([
      { index: 1, total: 2, accountId: account.id, accountName: account.name },
      { index: 2, total: 2, accountId: WPS_ACCOUNT_ID, accountName: WPS_ACCOUNT_NAME },
    ])
    finishers.shift()!({
      status: 'ok',
      downloads: [],
      data: { outcome: 'already_logged_in', message: '' },
    })
    await expect(batch).resolves.toEqual({
      results: [
        {
          accountId: account.id,
          status: 'ready',
          outcome: 'auto_login_success',
          message: '',
        },
        {
          accountId: WPS_ACCOUNT_ID,
          status: 'ready',
          outcome: 'already_logged_in',
          message: '',
        },
      ],
      errors: [],
    })
    expect(app.accounts.list().map((a) => [a.id, a.loginStatus])).toEqual([
      [account.id, 'ready'],
      [WPS_ACCOUNT_ID, 'ready'],
    ])
  })

  it('records per-account batch errors and continues checking the remaining accounts', async () => {
    let profiles: EgoProfile[] = []
    const scripts: string[] = []
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async (script) => {
        scripts.push(script)
        if (scripts.length === 1) throw new Error('脚本执行失败：浏览器启动异常')
        return { status: 'ok', downloads: [], data: { outcome: 'already_logged_in', message: '' } }
      },
    })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const first = await app.accounts.create({ categoryId: jstCategory.id, name: '账号一' })
    const second = await app.accounts.create({ categoryId: jstCategory.id, name: '账号二' })
    profiles = [first, second].map((a) => ({
      id: a.profileDirName,
      name: a.name,
      isDefault: false,
    }))
    profiles.push({ id: WPS_PROFILE_DIR_NAME, name: WPS_ACCOUNT_NAME, isDefault: false })
    const progress: LoginCheckProgress[] = []

    await expect(app.accounts.checkAllLoginStatus((p) => progress.push(p))).resolves.toEqual({
      results: [
        {
          accountId: second.id,
          status: 'ready',
          outcome: 'already_logged_in',
          message: '',
        },
        {
          accountId: WPS_ACCOUNT_ID,
          status: 'ready',
          outcome: 'already_logged_in',
          message: '',
        },
      ],
      errors: [
        { accountId: first.id, accountName: '账号一', message: '脚本执行失败：浏览器启动异常' },
      ],
    })
    expect(progress).toEqual([
      { index: 1, total: 3, accountId: first.id, accountName: '账号一' },
      { index: 2, total: 3, accountId: second.id, accountName: '账号二' },
      { index: 3, total: 3, accountId: WPS_ACCOUNT_ID, accountName: WPS_ACCOUNT_NAME },
    ])
    expect(scripts).toHaveLength(3)
    expect(app.accounts.list().map((a) => [a.id, a.loginStatus])).toEqual([
      [first.id, 'pending_login'],
      [second.id, 'ready'],
      [WPS_ACCOUNT_ID, 'ready'],
    ])
  })

  it('continues checking all accounts when the progress callback throws', async () => {
    let profiles: EgoProfile[] = []
    const scripts: string[] = []
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async (script) => {
        scripts.push(script)
        return { status: 'ok', downloads: [], data: { outcome: 'already_logged_in', message: '' } }
      },
    })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const first = await app.accounts.create({ categoryId: jstCategory.id, name: '账号一' })
    const second = await app.accounts.create({ categoryId: jstCategory.id, name: '账号二' })
    profiles = [first, second].map((a) => ({
      id: a.profileDirName,
      name: a.name,
      isDefault: false,
    }))
    profiles.push({ id: WPS_PROFILE_DIR_NAME, name: WPS_ACCOUNT_NAME, isDefault: false })
    const seen: number[] = []

    const batch = await app.accounts.checkAllLoginStatus((p) => {
      seen.push(p.index)
      if (p.index === 1) throw new Error('progress callback failed')
    })

    expect(seen).toEqual([1, 2, 3])
    expect(scripts).toHaveLength(3)
    expect(batch).toEqual({
      results: [
        { accountId: first.id, status: 'ready', outcome: 'already_logged_in', message: '' },
        { accountId: second.id, status: 'ready', outcome: 'already_logged_in', message: '' },
        { accountId: WPS_ACCOUNT_ID, status: 'ready', outcome: 'already_logged_in', message: '' },
      ],
      errors: [],
    })
  })

  it('includes the built-in WPS account in accounts.list() order and skips its script when the profile is missing', async () => {
    let profiles: EgoProfile[] = []
    const scripts: string[] = []
    const app = openApp({
      ego: { listProfiles: async () => profiles },
      runLoginScript: async (script) => {
        scripts.push(script)
        return { status: 'ok', downloads: [], data: { outcome: 'already_logged_in', message: '' } }
      },
    })
    const jstCategory = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: jstCategory.id, name: '检测一号' })
    profiles = [{ id: account.profileDirName, name: account.name, isDefault: true }]
    expect(app.accounts.list().map((a) => a.id)).toEqual([account.id, WPS_ACCOUNT_ID])
    const progress: LoginCheckProgress[] = []

    const batch = await app.accounts.checkAllLoginStatus((p) => progress.push(p))
    expect(batch).toEqual({
      results: [
        {
          accountId: account.id,
          status: 'ready',
          outcome: 'already_logged_in',
          message: '',
        },
        {
          accountId: WPS_ACCOUNT_ID,
          status: 'pending_login',
          outcome: 'profile_missing',
          message: LOGIN_MESSAGES.profileMissing,
        },
      ],
      errors: [],
    })
    expect(progress).toEqual([
      { index: 1, total: 2, accountId: account.id, accountName: account.name },
      { index: 2, total: 2, accountId: WPS_ACCOUNT_ID, accountName: WPS_ACCOUNT_NAME },
    ])
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain(account.profileDirName)
  })

  it('releases the collection lock when runner startup fails', async () => {
    const app = openApp({ ego: { listProfiles: async () => [] } })
    await expect(app.collection.run({ period: 'bad' })).rejects.toThrow('无效的账期')
    await expect(app.collection.runItem('jst-orders', { period: '2026-11' })).rejects.toThrow(
      '请先配置账号分类',
    )
    await expect(app.collection.retryRun('missing-run')).rejects.toThrow('采集记录不存在')
    await expect(
      app.collection.inspectWpsSpreadsheet({ spreadsheetId: 'missing' }),
    ).rejects.toThrow('在线表格绑定不存在或已删除，请重新配置')
    await expect(app.accounts.openEnv('builtin-wps-account')).resolves.toBeUndefined()
  })

})
