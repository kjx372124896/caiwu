import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerApiClient } from '../shared/serverApi'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { TokenStore } from './settings/localConfig'

describe('workbench data delegation', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  const openApp = (opts: {
    token?: string | null
    serverUrl?: string
    factory?: (opts2: {
      baseUrl: string
      token: string | null
      onUnauthorized: () => void
    }) => ServerApiClient
  } = {}): WorkbenchApp => {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ serverUrl: opts.serverUrl ?? '', profileRoot: defaultRoot }),
      'utf8',
    )
    const tokenStore: TokenStore = {
      get: () => opts.token ?? null,
      set: () => {},
    }
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => {}, removeProfile: async () => {} },
      tokenStore,
      serverClientFactory: opts.factory,
    })
    apps.push(app)
    return app
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-data-'))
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

  it('forwards datasets, queryDataset, listRawFiles and revealRawFile to the server client', async () => {
    const datasets = vi.fn().mockResolvedValue([
      { id: 'jst-orders', title: '聚水潭订单明细', itemId: 'jst-orders', table: '聚水潭订单明细', columns: [] },
    ])
    const queryDataset = vi.fn().mockResolvedValue({ columns: [], rows: [], total: 0 })
    const listRawFiles = vi.fn().mockResolvedValue([])
    const downloadRawFile = vi.fn().mockImplementation(async (id: string, destDir: string) => join(destDir, `${id}.json`))
    const importManualBill = vi.fn().mockResolvedValue({ rowCount: 2 })
    const mapping = {
      datasetId: 'store-alipay-bill',
      accountId: '2088',
      accountName: '一号店',
      updatedAt: '2026-12-19T00:00:00.000Z',
    }
    const listBillAccountMappings = vi.fn().mockResolvedValue([mapping])
    const saveBillAccountMapping = vi.fn().mockResolvedValue(mapping)
    const removeBillAccountMapping = vi.fn().mockResolvedValue(undefined)
    const factory = vi.fn((opts: { baseUrl: string; token: string | null }) => ({
      datasets,
      queryDataset,
      listRawFiles,
      downloadRawFile,
      importManualBill,
      listBillAccountMappings,
      saveBillAccountMapping,
      removeBillAccountMapping,
      health: async () => ({ ok: true, version: '1' }),
      login: async () => ({ token: 't', expiresAt: '', user: { id: 'u', username: 'admin', displayName: '管理员' } }),
      logout: async () => {},
      me: async () => ({ id: 'u', username: 'admin', displayName: '管理员' }),
      ingestRawFile: async () => { throw new Error('unused') },
      hasAccountData: async () => false,
      computeStatistic: async () => ({ metrics: [], details: [], exceptions: [] }),
    }) as unknown as ServerApiClient)
    const app = openApp({ token: 'tok', serverUrl: 'http://srv', factory })

    expect(await app.data.datasets()).toHaveLength(1)
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://srv', token: 'tok' }),
    )
    const queryInput = { datasetId: 'jst-orders', keyword: 'abc', limit: 10 }
    await app.data.queryDataset(queryInput)
    expect(queryDataset).toHaveBeenCalledWith(queryInput)
    await app.data.listRawFiles({ period: '2026-11' })
    expect(listRawFiles).toHaveBeenCalledWith({ period: '2026-11' })
    const revealed = await app.data.revealRawFile('rf-1')
    expect(downloadRawFile).toHaveBeenCalledWith('rf-1', join(dataDir, 'raw-cache', 'rf-1'))
    expect(revealed).toBe(join(dataDir, 'raw-cache', 'rf-1', 'rf-1.json'))
    const manualInput = { datasetId: 'store-alipay-bill', filePath: 'C:/tmp/bill.csv', fileName: 'bill.csv' }
    await app.data.importManualBill(manualInput)
    expect(importManualBill).toHaveBeenCalledWith(manualInput)
    expect(await app.data.listBillAccountMappings('store-alipay-bill')).toEqual([mapping])
    expect(listBillAccountMappings).toHaveBeenCalledWith('store-alipay-bill')
    const saveInput = { datasetId: 'store-alipay-bill', accountId: '2088', accountName: '一号店' }
    expect(await app.data.saveBillAccountMapping(saveInput)).toEqual(mapping)
    expect(saveBillAccountMapping).toHaveBeenCalledWith(saveInput)
    const removeInput = { datasetId: 'store-alipay-bill', accountId: '2088' }
    await expect(app.data.removeBillAccountMapping(removeInput)).resolves.toBeUndefined()
    expect(removeBillAccountMapping).toHaveBeenCalledWith(removeInput)
  })

  it('throws a login error when not logged in', async () => {
    const app = openApp({ token: null, serverUrl: '' })
    await expect(app.data.datasets()).rejects.toThrow('未登录，请先连接服务端')
    await expect(app.data.queryDataset({ datasetId: 'jst-orders' })).rejects.toThrow(
      '未登录，请先连接服务端',
    )
    await expect(app.data.listRawFiles()).rejects.toThrow('未登录，请先连接服务端')
    await expect(app.data.revealRawFile('rf-1')).rejects.toThrow('未登录，请先连接服务端')
    await expect(app.data.importManualBill({ datasetId: 'store-alipay-bill', filePath: 'a', fileName: 'a.csv' })).rejects.toThrow('未登录，请先连接服务端')
    await expect(app.data.listBillAccountMappings('store-alipay-bill')).rejects.toThrow(
      '未登录，请先连接服务端',
    )
    await expect(
      app.data.saveBillAccountMapping({
        datasetId: 'store-alipay-bill',
        accountId: '2088',
        accountName: '一号店',
      }),
    ).rejects.toThrow('未登录，请先连接服务端')
    await expect(
      app.data.removeBillAccountMapping({ datasetId: 'store-alipay-bill', accountId: '2088' }),
    ).rejects.toThrow('未登录，请先连接服务端')
  })
})
