import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { CollectionItem, ScriptContext, ScriptResult } from './collection/types'
import { openDatabase } from './db/database'
import type { EgoProfile } from './profiles/egoCli'

describe('workbench collection with local sqlite storage', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  function openApp(opts: {
    runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
    runLoginScript?: (script: string) => Promise<ScriptResult>
    profiles?: EgoProfile[]
  } = {}): WorkbenchApp {
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => opts.profiles ?? [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => {
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
      runScript: opts.runScript,
      runLoginScript: opts.runLoginScript,
    })
    apps.push(app)
    return app
  }

  function jsonRunScript(rows: unknown[] | string): (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult> {
    return async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      const file = join(ctx.outDir, 'report.json')
      writeFileSync(file, typeof rows === 'string' ? rows : JSON.stringify(rows), 'utf8')
      return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
    }
  }

  async function prepareBinding(app: WorkbenchApp): Promise<{ accountId: string; accountName: string }> {
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '店A' })
    const defaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: cat.id,
      accountIds: [account.id],
      params: defaults,
      enabled: true,
    })
    return { accountId: account.id, accountName: account.name }
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-collection-'))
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

  it('ingests script downloads into local sqlite and saves raw files under dataDir/raw', async () => {
    const app = openApp({
      runScript: jsonRunScript([{ 内部订单号: 1 }, { 内部订单号: 2 }]),
    })
    const { accountId, accountName } = await prepareBinding(app)

    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run).toMatchObject({
      status: 'success',
      accountId,
      accountName,
      rowCounts: { 'jst-orders': 2 },
    })
    expect(run.rawFileIds).toHaveLength(1)

    const rawFiles = await app.data.listRawFiles({ period: '2026-11', source: 'jst-orders' })
    expect(rawFiles).toHaveLength(1)
    expect(rawFiles[0]).toMatchObject({
      id: run.rawFileIds[0],
      source: 'jst-orders',
      period: '2026-11',
      ownerId: accountId,
      ownerName: accountName,
      parseStatus: 'done',
      isCurrent: true,
    })
    expect(rawFiles[0].path).toMatch(
      new RegExp(`^raw/2026-11/jst-orders/account-${accountId}/`),
    )

    const rawPath = join(dataDir, ...rawFiles[0].path.split('/'))
    expect(existsSync(rawPath)).toBe(true)
    expect(rawPath.startsWith(join(dataDir, 'raw') + sep)).toBe(true)
    expect(await app.data.revealRawFile(run.rawFileIds[0])).toBe(resolve(rawPath))

    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      const rows = db
        .prepare(`SELECT COUNT(*) AS n FROM "聚水潭订单明细" WHERE "原始文件编号" = ?`)
        .get(run.rawFileIds[0]) as { n: number }
      expect(Number(rows.n)).toBe(2)
    } finally {
      db.close()
    }
    expect(app.collection.latestRuns()['jst-orders']?.status).toBe('success')
    expect(app.collection.listBatches()).toHaveLength(1)
  })

  it('records a failed run when the downloaded file cannot be parsed', async () => {
    const app = openApp({ runScript: jsonRunScript('{bad') })
    await prepareBinding(app)

    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toContain('解析失败：')
    expect(run.rawFileIds).toHaveLength(1)
    expect(run.rowCounts).toEqual({})

    const rawFiles = await app.data.listRawFiles()
    expect(rawFiles).toHaveLength(1)
    expect(rawFiles[0].parseStatus).toBe('failed')
  })

  it('blocks account deletion when local raw files reference the account', async () => {
    const app = openApp({ runScript: jsonRunScript([{ 内部订单号: 1 }]) })
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '店A' })
    const defaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: cat.id,
      accountIds: [account.id],
      params: defaults,
      enabled: true,
    })
    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    expect(app.collection.getBatch(batchId).runs[0].status).toBe('success')
    expect((await app.data.listRawFiles()).some((file) => file.ownerId === account.id)).toBe(true)

    app.collection.saveBinding('jst-orders', {
      categoryId: cat.id,
      accountIds: [],
      params: defaults,
      enabled: true,
    })
    await expect(app.accounts.remove(account.id)).rejects.toThrow('账号已有采集数据，不能删除')
    expect(app.accounts.get(account.id).id).toBe(account.id)
    expect(existsSync(join(app.settings.getProfileRoot(), account.profileDirName))).toBe(true)

    const other = await app.accounts.create({ categoryId: cat.id, name: '店B' })
    await expect(app.accounts.remove(other.id)).resolves.toBeUndefined()
    expect(() => app.accounts.get(other.id)).toThrow('账号不存在')
  })

  it('auto-relogins via the password toolbox and retries a collection run once on login_required', async () => {
    const profiles: EgoProfile[] = []
    const loginScripts: string[] = []
    let collectionCalls = 0
    const app = openApp({
      profiles,
      runLoginScript: async (script) => {
        loginScripts.push(script)
        return {
          status: 'ok',
          downloads: [],
          data: { outcome: 'auto_login_success', message: '' },
        }
      },
      runScript: async (_item, ctx) => {
        collectionCalls += 1
        if (collectionCalls === 1) {
          return { status: 'login_required', message: '需要登录', downloads: [] }
        }
        const file = join(ctx.outDir, 'report.json')
        writeFileSync(file, JSON.stringify([{ 内部订单号: 1 }]), 'utf8')
        return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
      },
    })
    const { accountId } = await prepareBinding(app)
    profiles.push({
      id: app.accounts.get(accountId).profileDirName,
      name: '店A',
      isDefault: false,
    })

    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run.status).toBe('success')
    expect(collectionCalls).toBe(2)
    expect(loginScripts).toHaveLength(1)
    expect(loginScripts[0]).toContain('"mode":"auto-login"')
    expect(app.accounts.get(accountId).loginStatus).toBe('ready')
  })

  it('keeps a run login_required with the auto-login reason and marks the account expired when auto-login fails', async () => {
    const profiles: EgoProfile[] = []
    const loginScripts: string[] = []
    let collectionCalls = 0
    const app = openApp({
      profiles,
      runLoginScript: async (script) => {
        loginScripts.push(script)
        return {
          status: 'ok',
          downloads: [],
          data: {
            outcome: 'manual_login_required',
            message: '需要完成验证或扫码，请打开环境手动登录',
          },
        }
      },
      runScript: async () => {
        collectionCalls += 1
        return { status: 'login_required', message: '需要登录', downloads: [] }
      },
    })
    const { accountId } = await prepareBinding(app)
    profiles.push({
      id: app.accounts.get(accountId).profileDirName,
      name: '店A',
      isDefault: false,
    })

    const { batchId } = await app.collection.runItem('jst-orders', { period: '2026-11' })
    await app.collection.whenIdle()
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run.status).toBe('login_required')
    expect(run.message).toContain('需要完成验证或扫码，请打开环境手动登录')
    expect(run.message).toContain('自动登录未成功：')
    expect(collectionCalls).toBe(1)
    expect(loginScripts).toHaveLength(1)
    expect(loginScripts[0]).toContain('"mode":"auto-login"')
    expect(app.accounts.get(accountId).loginStatus).toBe('expired')
  })
})
