import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
import { openDatabase } from '../core/db/database'
import { CHANNELS } from '../shared/channels'
import { registerIpc, type IpcExtras } from './ipc'

const EXPECTED_TREE: Record<string, string[]> = {
  auth: ['status', 'login', 'logout'],
  settings: ['getProfileRoot', 'setProfileRoot'],
  categories: ['list', 'create', 'rename', 'updateProfilePrefix', 'remove'],
  categoryFields: ['listByCategory', 'create', 'update', 'remove'],
  relations: ['list', 'create', 'update', 'remove'],
  accounts: [
    'list',
    'create',
    'rename',
    'setDefaultLoginUrl',
    'updateFields',
    'setLinks',
    'refreshLoginStatus',
    'remove',
    'openEnv',
  ],
  collection: [
    'items',
    'bindings',
    'saveBinding',
    'run',
    'runItem',
    'latestRuns',
    'getBatch',
    'listBatches',
    'retryRun',
    'cancelBatch',
    'inspectWpsSpreadsheet',
  ],
  data: [
    'datasets',
    'queryDataset',
    'listRawFiles',
    'revealRawFile',
    'importManualBill',
    'listBillAccountMappings',
    'saveBillAccountMapping',
    'removeBillAccountMapping',
  ],
  wpsSpreadsheets: ['list', 'replaceForAccount'],
  statistics: ['items', 'bindings', 'saveBinding', 'run', 'latest', 'procurementReconciliation'],
  exceptions: ['setDisposition'],
}

function leafChannels(): string[] {
  const tree = CHANNELS as unknown as Record<string, Record<string, string>>
  return Object.values(tree).flatMap((domain) => Object.values(domain))
}

describe('ipc channels', () => {
  it('matches the WorkbenchApi domain/method tree with unique channel names', () => {
    const actualTree = Object.fromEntries(
      Object.entries(CHANNELS as unknown as Record<string, Record<string, string>>).map(
        ([domain, methods]) => [domain, Object.keys(methods)],
      ),
    )
    expect(actualTree).toEqual(EXPECTED_TREE)

    const channels = leafChannels()
    expect(new Set(channels).size).toBe(channels.length)
    expect(channels).toHaveLength(55)

    const tree = CHANNELS as unknown as Record<string, Record<string, string>>
    for (const [domain, methods] of Object.entries(tree)) {
      for (const [method, channel] of Object.entries(methods)) {
        expect(channel).toBe(`wb:${domain}:${method}`)
      }
    }
    expect('whenIdle' in CHANNELS.collection).toBe(false)
  })
})

describe('registerIpc', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let app: WorkbenchApp
  let handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
  const openProfile = vi.fn<
    (root: string, dirName: string, options?: { displayName?: string; startUrl?: string }) => Promise<void>
  >()
  let showItemInFolder: ReturnType<typeof vi.fn<IpcExtras['showItemInFolder']>>
  const importManualBill = vi.fn()
  const listBillAccountMappings = vi.fn()
  const saveBillAccountMapping = vi.fn()
  const removeBillAccountMapping = vi.fn()
  const procurementReconciliation = vi.fn()

  const call = async (channel: string, ...args: unknown[]): Promise<unknown> => {
    const listener = handlers.get(channel)
    if (!listener) throw new Error(`no handler registered for ${channel}`)
    return await listener({}, ...args)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-ipc-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile,
        removeProfile: async (root, dir) => { rmSync(join(root, dir), { recursive: true, force: true }) },
      },
      tokenStore: { get: () => 'tok', set: () => {} },
      serverClientFactory: () => ({
        health: async () => ({ ok: true, version: '1' }),
        login: async () => ({ token: 'tok', expiresAt: '', user: { id: 'u1', username: 'admin', displayName: '管理员' } }),
        logout: async () => {},
        me: async () => ({ id: 'u1', username: 'admin', displayName: '管理员' }),
        ingestRawFile: async () => { throw new Error('unused') },
        importManualBill,
        listBillAccountMappings,
        saveBillAccountMapping,
        removeBillAccountMapping,
        downloadRawFile: async (id: string, destDir: string) => {
          if (id === 'missing') throw new Error('原始文件不存在：missing')
          return join(destDir, 'cached.json')
        },
        datasets: async () => [],
        queryDataset: async () => ({ columns: [], rows: [], total: 0 }),
        listRawFiles: async () => [],
        hasAccountData: async () => false,
        computeStatistic: async () => ({ metrics: [], details: [], exceptions: [] }),
        procurementReconciliation,
      }) as unknown as Parameters<typeof createWorkbenchApp>[0]['serverClientFactory'] extends ((o: infer O) => infer R) | undefined ? R : never,
    })
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ serverUrl: 'http://srv', profileRoot: defaultRoot }), 'utf8')
    handlers = new Map()
    openProfile.mockReset().mockResolvedValue(undefined)
    importManualBill.mockReset().mockResolvedValue({ rowCount: 0 })
    listBillAccountMappings.mockReset().mockResolvedValue([])
    saveBillAccountMapping.mockReset().mockResolvedValue({})
    removeBillAccountMapping.mockReset().mockResolvedValue(undefined)
    procurementReconciliation.mockReset().mockResolvedValue({ period: '2026-11' })
    showItemInFolder = vi.fn<IpcExtras['showItemInFolder']>(() => {})
    const fakeIpc = {
      handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, listener)
      },
    }
    registerIpc(fakeIpc as unknown as Pick<IpcMain, 'handle'>, app, { showItemInFolder })
  })

  afterEach(() => {
    app.close()
    rmSync(base, { recursive: true, force: true })
  })

  it('registers exactly one handler for every channel leaf', () => {
    const channels = leafChannels()
    expect([...handlers.keys()].sort()).toEqual([...channels].sort())
    expect(handlers.size).toBe(channels.length)
  })

  it('forwards calls to app services and opens the account browser profile', async () => {
    expect(await call(CHANNELS.settings.getProfileRoot)).toBe(defaultRoot)
    const otherRoot = join(base, 'custom-ego')
    await call(CHANNELS.settings.setProfileRoot, otherRoot)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))

    const builtIns = (await call(CHANNELS.categories.list)) as {
      id: string
      name: string
      isBuiltin: boolean
    }[]
    expect(builtIns.map((c) => c.name)).toEqual(['聚水潭', '店铺账号', '阿里巴巴', 'WPS'])
    expect(builtIns.every((c) => c.isBuiltin)).toBe(true)
    const category = builtIns.find((c) => c.name === '聚水潭')!
    const secondCategory = builtIns.find((c) => c.name === '店铺账号')!
    const customCategory = (await call(CHANNELS.categories.create, {
      name: '联调自建分类',
      profilePrefix: 'custom',
    })) as { id: string; name: string; isBuiltin: boolean }
    expect(customCategory.isBuiltin).toBe(false)
    expect(((await call(CHANNELS.categories.list)) as { name: string }[]).map((c) => c.name)).toContain(
      '联调自建分类',
    )
    await call(CHANNELS.categories.remove, customCategory.id)
    await expect(call(CHANNELS.categories.remove, category.id)).rejects.toThrow('内置分类不能删除')
    expect(((await call(CHANNELS.categories.list)) as { id: string }[]).map((c) => c.id)).toEqual(
      builtIns.map((c) => c.id),
    )
    const relation = (await call(CHANNELS.relations.create, {
      name: '绑定支付宝',
      fromCategoryId: category.id,
      toCategoryId: secondCategory.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })) as { id: string; name: string }
    await call(CHANNELS.relations.update, relation.id, {
      name: '主账号绑定支付宝',
      fromCardinality: 'many',
      toCardinality: 'one',
    })
    expect(app.relations.list()[0]).toMatchObject({
      id: relation.id,
      name: '主账号绑定支付宝',
      fromCardinality: 'many',
      toCardinality: 'one',
    })

    const account = (await call(CHANNELS.accounts.create, {
      categoryId: category.id,
      name: '联调店',
    })) as { id: string; profileDirName: string }
    expect(account.profileDirName).toBeTruthy()

    await call(CHANNELS.accounts.openEnv, account.id)
    expect(openProfile).toHaveBeenCalledTimes(2) // Creation initializes the profile; opening uses it again.
    expect(openProfile).toHaveBeenLastCalledWith(app.settings.getProfileRoot(), account.profileDirName)

    const loginUrl = 'https://myseller.taobao.com/home.htm'
    await call(CHANNELS.accounts.setDefaultLoginUrl, account.id, loginUrl)
    expect(((await call(CHANNELS.accounts.list)) as { id: string; defaultLoginUrl: string }[])
      .find((item) => item.id === account.id)?.defaultLoginUrl).toBe(loginUrl)
    await call(CHANNELS.accounts.openEnv, account.id)
    expect(openProfile).toHaveBeenLastCalledWith(
      app.settings.getProfileRoot(), account.profileDirName, { startUrl: loginUrl },
    )

    expect(((await call(CHANNELS.collection.items)) as { id: string }[]).map((i) => i.id)).toEqual([
      'jst-orders',
      'alibaba-orders',
      'store-account-balance',
      'wps-purchase-registration',
    ])
    expect(((await call(CHANNELS.statistics.items)) as { id: string }[]).map((i) => i.id)).toEqual([
      'store-sales-expense',
    ])
    expect(await call(CHANNELS.data.datasets)).toEqual([])
    expect(await call(CHANNELS.collection.latestRuns)).toEqual({
      'jst-orders': null,
      'alibaba-orders': null,
      'store-account-balance': null,
      'wps-purchase-registration': null,
    })
    await expect(
      call(CHANNELS.collection.runItem, 'jst-orders', { period: '2026-11' }),
    ).rejects.toThrow('请先配置账号分类')
    expect(await call(CHANNELS.collection.listBatches)).toEqual([])
    expect(await call(CHANNELS.data.listRawFiles)).toEqual([])
    expect(await call(CHANNELS.statistics.latest, 'store-sales-expense', '2026-11')).toBeNull()
    expect(await call(CHANNELS.statistics.procurementReconciliation, '2026-11')).toEqual({
      period: '2026-11',
    })
    expect(procurementReconciliation).toHaveBeenCalledWith('2026-11')

    await expect(
      call(CHANNELS.statistics.saveBinding, 'store-sales-expense', {
        storeCategoryId: 'missing',
        enabled: true,
        params: {},
      }),
    ).rejects.toThrow('分类不存在：missing')
  })

  it('creates accounts through IPC with a typed category and exposes that category for collection bindings', async () => {
    const account = (await call(CHANNELS.accounts.create, {
      categoryName: ' 聚水潭 ', name: '一号',
    })) as { id: string; categoryId: string }
    expect(await call(CHANNELS.categories.list)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: account.categoryId, name: '聚水潭', isBuiltin: true }),
    ]))
    expect(await call(CHANNELS.accounts.list, { categoryId: account.categoryId })).toEqual([
      expect.objectContaining({ id: account.id, name: '一号' }),
    ])
    await call(CHANNELS.collection.saveBinding, 'jst-orders', {
      categoryId: account.categoryId, accountIds: [account.id], enabled: true, params: {},
    })
    expect(await call(CHANNELS.collection.bindings)).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: 'jst-orders', categoryId: account.categoryId, accountIds: [account.id] }),
    ]))
  })

  it('reveals a raw file in its folder with the downloaded cache path', async () => {
    await call(CHANNELS.data.revealRawFile, 'rf-1')
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
    expect(showItemInFolder).toHaveBeenCalledWith(join(dataDir, 'raw-cache', 'rf-1', 'cached.json'))
    await expect(call(CHANNELS.data.revealRawFile, 'missing')).rejects.toThrow(
      '原始文件不存在：missing',
    )
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
  })

  it('writes manual import bytes to a temp file, forwards them, and cleans up', async () => {
    let seenPath = ''
    importManualBill.mockImplementation(async (input: { filePath: string; fileName: string; datasetId: string }) => {
      seenPath = input.filePath
      expect(existsSync(input.filePath)).toBe(true)
      expect(readFileSync(input.filePath, 'utf8')).toBe('账务流水号')
      return { rowCount: 2 }
    })
    const bytes = new TextEncoder().encode('账务流水号')
    const result = await call(CHANNELS.data.importManualBill, {
      datasetId: 'store-alipay-bill',
      fileName: '20886427316302000156_202611_账务明细_1.csv',
      bytes,
    })
    expect(result).toEqual({ rowCount: 2 })
    expect(importManualBill).toHaveBeenCalledWith(
      expect.objectContaining({
        datasetId: 'store-alipay-bill',
        fileName: '20886427316302000156_202611_账务明细_1.csv',
      }),
    )
    expect(seenPath).toContain(join('tmp', 'manual-import'))
    expect(existsSync(seenPath)).toBe(false)
  })

  it('forwards bill account mapping calls', async () => {
    const mappings = [
      {
        datasetId: 'store-alipay-bill',
        accountId: '2088',
        accountName: '一号店',
        updatedAt: '2026-12-19T00:00:00.000Z',
      },
    ]
    const saved = mappings[0]
    listBillAccountMappings.mockResolvedValue(mappings)
    saveBillAccountMapping.mockResolvedValue(saved)
    removeBillAccountMapping.mockResolvedValue(undefined)

    expect(await call(CHANNELS.data.listBillAccountMappings, 'store-alipay-bill')).toEqual(mappings)
    expect(listBillAccountMappings).toHaveBeenCalledWith('store-alipay-bill')
    const saveInput = { datasetId: 'store-alipay-bill', accountId: '2088', accountName: '一号店' }
    expect(await call(CHANNELS.data.saveBillAccountMapping, saveInput)).toEqual(saved)
    expect(saveBillAccountMapping).toHaveBeenCalledWith(saveInput)
    const removeInput = { datasetId: 'store-alipay-bill', accountId: '2088' }
    expect(await call(CHANNELS.data.removeBillAccountMapping, removeInput)).toBeUndefined()
    expect(removeBillAccountMapping).toHaveBeenCalledWith(removeInput)
  })
})
