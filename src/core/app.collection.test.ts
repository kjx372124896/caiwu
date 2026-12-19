import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IngestRawFileResult, ServerApiClient } from '../shared/serverApi'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import { createServerApiClient } from './server/client'
import type { TokenStore } from './settings/localConfig'
import type { CollectionItem, ScriptContext, ScriptResult } from './collection/types'

function ingestResult(id: string, rowCount = 1): IngestRawFileResult {
  return {
    rawFile: {
      id,
      path: `raw/2026-11/jst-orders/account-x/${id}.json`,
      sha256: 'h',
      source: 'jst-orders',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'x',
      ownerName: '账号',
      batchId: 'b',
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-01T00:00:00.000Z',
    },
    parseStatus: 'done',
    rowCount,
    parseErrors: [],
    failure: null,
    tableName: '聚水潭订单明细',
    columnCount: 2,
  }
}

describe('workbench collection with server upload', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  function fakeClient(overrides: Partial<ServerApiClient> = {}): ServerApiClient {
    return {
      health: vi.fn().mockResolvedValue({ ok: true, version: '1' }),
      login: vi.fn().mockResolvedValue({
        token: 'tok',
        expiresAt: '2026-12-26T00:00:00.000Z',
        user: { id: 'u1', username: 'admin', displayName: '管理员' },
      }),
      logout: vi.fn().mockResolvedValue(undefined),
      me: vi.fn().mockResolvedValue({ id: 'u1', username: 'admin', displayName: '管理员' }),
      ingestRawFile: vi.fn().mockResolvedValue(ingestResult('rf-1')),
      downloadRawFile: vi.fn(),
      datasets: vi.fn().mockResolvedValue([]),
      queryDataset: vi.fn(),
      listRawFiles: vi.fn().mockResolvedValue([]),
      hasAccountData: vi.fn().mockResolvedValue(false),
      computeStatistic: vi.fn(),
      ...overrides,
    } as unknown as ServerApiClient
  }

  function openApp(opts: {
    client?: ServerApiClient
    token?: string | null
    runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
  } = {}): WorkbenchApp {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ serverUrl: opts.token === null ? '' : 'http://srv', profileRoot: defaultRoot }),
      'utf8',
    )
    const tokenStore: TokenStore = {
      get: () => opts.token ?? 'tok',
      set: () => {},
    }
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => {
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
      tokenStore,
      serverClientFactory: () => opts.client ?? fakeClient(),
      runScript: opts.runScript,
    })
    apps.push(app)
    return app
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

  it('uploads downloads to the server and keeps local batch/run history', async () => {
    const ingestRawFile = vi.fn().mockResolvedValue(ingestResult('rf-42', 2))
    const client = fakeClient({ ingestRawFile })
    const runScript = async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      const file = join(ctx.outDir, 'report.json')
      writeFileSync(file, JSON.stringify([{ 内部订单号: 1 }, { 内部订单号: 2 }]), 'utf8')
      return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
    }
    const app = openApp({ client, runScript })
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
    const batch = app.collection.getBatch(batchId)
    expect(batch.runs[0]).toMatchObject({
      status: 'success',
      accountId: account.id,
      accountName: '店A',
      rawFileIds: ['rf-42'],
      rowCounts: { 'jst-orders': 2 },
    })
    expect(ingestRawFile).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 'jst-orders',
        period: '2026-11',
        accountId: account.id,
        accountName: '店A',
        fileName: 'report.json',
      }),
    )
    expect(app.collection.latestRuns()['jst-orders']?.status).toBe('success')
    expect(app.collection.listBatches()).toHaveLength(1)
  })

  it('records a failed run when not logged in', async () => {
    const runScript = async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      const file = join(ctx.outDir, 'report.json')
      writeFileSync(file, '[]', 'utf8')
      return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
    }
    const app = openApp({ client: fakeClient(), token: null, runScript })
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
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toContain('未登录')
  })

  it('records a Chinese upload failure when the server is unreachable', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const client = createServerApiClient({ baseUrl: 'http://srv', token: 'tok', fetchImpl })
    const runScript = async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      const file = join(ctx.outDir, 'report.json')
      writeFileSync(file, '[]', 'utf8')
      return { status: 'ok', downloads: [{ path: file, name: 'report.json' }] }
    }
    const app = openApp({ client, runScript })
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
    const run = app.collection.getBatch(batchId).runs[0]
    expect(run.status).toBe('failed')
    expect(run.message).toContain('入库失败：无法连接服务端')
  })

  it('blocks account deletion when server reports collected data and allows it otherwise', async () => {
    const hasAccountData = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const client = fakeClient({ hasAccountData })
    const app = openApp({ client })
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '店A' })
    await expect(app.accounts.remove(account.id)).rejects.toThrow('账号已有采集数据，不能删除')
    expect(app.accounts.get(account.id).id).toBe(account.id)
    expect(existsSync(join(app.settings.getProfileRoot(), account.profileDirName))).toBe(true)

    await expect(app.accounts.remove(account.id)).resolves.toBeUndefined()
    expect(() => app.accounts.get(account.id)).toThrow('账号不存在')
    expect(hasAccountData).toHaveBeenCalledTimes(2)
  })
})
