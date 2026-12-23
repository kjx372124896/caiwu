import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ExcelJS from 'exceljs'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
import { BUILTIN_LOGIN_URLS } from '../core/accounts/loginDefaults'
import { LOGIN_MESSAGES } from '../core/accounts/loginFlow'
import { writeCollectionRows } from '../core/data/tables'
import { openDatabase } from '../core/db/database'
import { ALIPAY_BILL_HEADERS } from '../core/imports/alipayBill'
import { CHANNELS, ACCOUNTS_LOGIN_PROGRESS_CHANNEL } from '../shared/channels'
import { registerIpc, type IpcExtras } from './ipc'
import type { UpdateService } from './updater'

const NOW = '2026-12-22T00:00:00.000Z'
const ACCOUNT_ID = '20886427316302000156'
const HEADER_LINE = ALIPAY_BILL_HEADERS.join(',')
const ROW_INCOME =
  '1570854945065821200\t,20261101020070011540200042199857\t,T200P1\t,商品A\t,2026-11-01 12:00:42,对方公司\t,100.00,0.00,6357.66,支付宝,交易付款,备注A\t'
const ROW_EXPENSE =
  '1570855798455620200\t,P20261101091206a3947dd0828d\t,\t,\t,2026-11-01 13:00:00,2088************0156\t,0.00,-200.00,6157.66,支付宝,在线支付,\t'

function sampleAlipayCsv(rows: string[]): string {
  return [
    '#支付宝账务明细查询',
    '#账号：[20886427316302000156]',
    '#起始日期：[2026年11月01日 00:00:00]   终止日期：[2026年12月01日 00:00:00]',
    '#-----------------------------------------账务明细列表----------------------------------------',
    HEADER_LINE,
    ...rows,
    '#-----------------------------------------账务明细列表结束------------------------------------',
    '#导出时间：[2026年12月01日 06:15:28]',
    '',
  ].join('\r\n')
}

const EXPECTED_TREE: Record<string, string[]> = {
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
    'checkLoginStatus',
    'checkAllLoginStatus',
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
    'exportDataset',
    'exportTable',
  ],
  wpsSpreadsheets: ['list', 'replaceForAccount'],
  updates: ['getState', 'check', 'download', 'install'],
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
    expect(channels).toHaveLength(52)

    const tree = CHANNELS as unknown as Record<string, Record<string, string>>
    for (const [domain, methods] of Object.entries(tree)) {
      for (const [method, channel] of Object.entries(methods)) {
        expect(channel).toBe(`wb:${domain}:${method}`)
      }
    }
    expect('whenIdle' in CHANNELS.collection).toBe(false)
    expect('auth' in CHANNELS).toBe(false)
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
  let pickSavePath: ReturnType<typeof vi.fn<IpcExtras['pickSavePath']>>
  let updates: UpdateService

  const callWithEvent = async (
    event: unknown,
    channel: string,
    ...args: unknown[]
  ): Promise<unknown> => {
    const listener = handlers.get(channel)
    if (!listener) throw new Error(`no handler registered for ${channel}`)
    return await listener(event, ...args)
  }

  const call = (channel: string, ...args: unknown[]): Promise<unknown> =>
    callWithEvent({}, channel, ...args)

  function withDb<T>(fn: (db: ReturnType<typeof openDatabase>) => T): T {
    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }

  function seedRawFile(id: string, storagePath: string): void {
    const absolute = join(dataDir, ...storagePath.split('/'))
    mkdirSync(join(absolute, '..'), { recursive: true })
    writeFileSync(absolute, '[]', 'utf8')
    withDb((db) => {
      db.prepare(
        `INSERT INTO "原始文件"
           ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
            "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
         VALUES (?,?,?,?,'jst-orders','2026-11','account','acc-1','店A',?,1,'done',?,NULL)`,
      ).run(id, storagePath, `${id}.json`, `sha-${id}`, `batch-${id}`, NOW)
    })
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-ipc-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ serverUrl: 'http://old', profileRoot: defaultRoot }),
      'utf8',
    )
    app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile,
        removeProfile: async (root, dir) => {
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
      now: () => new Date(NOW),
    })
    handlers = new Map()
    openProfile.mockReset().mockResolvedValue(undefined)
    showItemInFolder = vi.fn<IpcExtras['showItemInFolder']>(() => {})
    pickSavePath = vi.fn<IpcExtras['pickSavePath']>(async () => null)
    const updateState = { status: 'idle' as const, currentVersion: '1.0.0' }
    updates = {
      getState: vi.fn(() => updateState),
      check: vi.fn(async () => ({ status: 'not-available' as const, currentVersion: '1.0.0' })),
      download: vi.fn(async () => ({ status: 'downloaded' as const, currentVersion: '1.0.0' })),
      install: vi.fn(async () => {}),
    }
    const fakeIpc = {
      handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, listener)
      },
    }
    registerIpc(fakeIpc as unknown as Pick<IpcMain, 'handle'>, app, {
      showItemInFolder,
      pickSavePath,
      updates,
    })
  })

  afterEach(() => {
    app.close()
    rmSync(base, { recursive: true, force: true })
  })

  it('registers exactly one handler for every channel leaf', () => {
    const channels = leafChannels()
    expect([...handlers.keys()].sort()).toEqual([...channels].sort())
    expect(handlers.size).toBe(channels.length)
    expect(handlers.has('wb:auth:status')).toBe(false)
  })

  it('forwards calls to local app services without any login channel', async () => {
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

    const jstLoginUrl = BUILTIN_LOGIN_URLS['聚水潭']
    const account = (await call(CHANNELS.accounts.create, {
      categoryId: category.id,
      name: '联调店',
    })) as { id: string; profileDirName: string }
    expect(account.profileDirName).toBeTruthy()
    const listedLoginUrl = async (id: string) =>
      ((await call(CHANNELS.accounts.list)) as { id: string; defaultLoginUrl: string }[]).find(
        (item) => item.id === id,
      )?.defaultLoginUrl
    expect(await listedLoginUrl(account.id)).toBe(jstLoginUrl)

    await call(CHANNELS.accounts.openEnv, account.id)
    expect(openProfile).toHaveBeenCalledTimes(2) // Creation initializes the profile; opening uses it again.
    expect(openProfile).toHaveBeenLastCalledWith(
      app.settings.getProfileRoot(), account.profileDirName, { startUrl: jstLoginUrl },
    )

    const loginUrl = 'https://myseller.taobao.com/home.htm'
    await expect(call(CHANNELS.accounts.setDefaultLoginUrl, account.id, loginUrl)).rejects.toThrow(
      '由系统提供，不能修改',
    )
    expect(await listedLoginUrl(account.id)).toBe(jstLoginUrl)

    const selfCategory = (await call(CHANNELS.categories.create, {
      name: '联调自建分类',
      profilePrefix: 'custom',
    })) as { id: string; name: string; isBuiltin: boolean }
    const selfAccount = (await call(CHANNELS.accounts.create, {
      categoryId: selfCategory.id,
      name: '自建店',
    })) as { id: string; profileDirName: string }
    expect(await listedLoginUrl(selfAccount.id)).toBe('')
    await call(CHANNELS.accounts.setDefaultLoginUrl, selfAccount.id, loginUrl)
    expect(await listedLoginUrl(selfAccount.id)).toBe(loginUrl)
    await call(CHANNELS.accounts.openEnv, selfAccount.id)
    expect(openProfile).toHaveBeenLastCalledWith(
      app.settings.getProfileRoot(), selfAccount.profileDirName, { startUrl: loginUrl },
    )

    expect(((await call(CHANNELS.collection.items)) as { id: string }[]).map((i) => i.id)).toEqual([
      'jst-orders',
      'alibaba-orders',
      'store-account-balance',
      'wps-purchase-registration',
    ])
    expect(((await call(CHANNELS.data.datasets)) as { id: string }[]).map((d) => d.id)).toEqual([
      'store-alipay-bill',
      'procurement-alipay-bill',
    ])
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

  it('checks login status through IPC and reports pending_login when the ego profile is missing', async () => {
    const account = (await call(CHANNELS.accounts.create, {
      categoryName: '聚水潭', name: '检测账号',
    })) as { id: string }
    await expect(call(CHANNELS.accounts.checkLoginStatus, account.id)).resolves.toEqual({
      accountId: account.id,
      status: 'pending_login',
      outcome: 'profile_missing',
      message: LOGIN_MESSAGES.profileMissing,
    })
  })

  it('checks all accounts through IPC and streams progress to the sender', async () => {
    const account = (await call(CHANNELS.accounts.create, {
      categoryName: '聚水潭', name: '批量检测账号',
    })) as { id: string; name: string }
    const listed = (await call(CHANNELS.accounts.list)) as { id: string; name: string }[]
    expect(listed.map((a) => a.id)).toEqual([account.id, 'builtin-wps-account'])

    const send = vi.fn()
    const result = await callWithEvent(
      { sender: { send } },
      CHANNELS.accounts.checkAllLoginStatus,
    )
    expect(result).toEqual({
      results: listed.map((a) => ({
        accountId: a.id,
        status: 'pending_login',
        outcome: 'profile_missing',
        message: LOGIN_MESSAGES.profileMissing,
      })),
      errors: [],
    })
    expect(send).toHaveBeenCalledTimes(listed.length)
    expect(send).toHaveBeenNthCalledWith(1, ACCOUNTS_LOGIN_PROGRESS_CHANNEL, {
      index: 1,
      total: listed.length,
      accountId: listed[0].id,
      accountName: listed[0].name,
    })
    expect(send).toHaveBeenNthCalledWith(2, ACCOUNTS_LOGIN_PROGRESS_CHANNEL, {
      index: 2,
      total: listed.length,
      accountId: listed[1].id,
      accountName: listed[1].name,
    })
  })

  it('reveals a local raw file in its folder', async () => {
    seedRawFile('rf-1', 'raw/2026-11/jst-orders/account-acc-1/rf-1.json')
    await call(CHANNELS.data.revealRawFile, 'rf-1')
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
    expect(showItemInFolder).toHaveBeenCalledWith(
      resolve(dataDir, 'raw', '2026-11', 'jst-orders', 'account-acc-1', 'rf-1.json'),
    )
    await expect(call(CHANNELS.data.revealRawFile, 'missing')).rejects.toThrow(
      '原始文件不存在：missing',
    )
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
  })

  it('writes manual import bytes to a temp file and imports the bill locally', async () => {
    await call(CHANNELS.data.saveBillAccountMapping, {
      datasetId: 'store-alipay-bill',
      accountId: ACCOUNT_ID,
      accountName: '一号店',
    })
    const bytes = new TextEncoder().encode(sampleAlipayCsv([ROW_INCOME, ROW_EXPENSE]))
    const result = (await call(CHANNELS.data.importManualBill, {
      datasetId: 'store-alipay-bill',
      fileName: '20886427316302000156_202611_账务明细_1.csv',
      bytes,
    })) as {
      parseStatus: string
      rowCount: number
      tableName: string
      rawFile: { path: string }
    }
    expect(result).toMatchObject({
      parseStatus: 'done',
      rowCount: 2,
      tableName: '店铺支付宝账单',
    })
    expect(result.rawFile.path).toMatch(
      /^raw\/2026-11\/store-alipay-bill\/account-20886427316302000156\//,
    )
    expect(existsSync(join(dataDir, ...result.rawFile.path.split('/')))).toBe(true)
    const tempRoot = join(dataDir, 'tmp', 'manual-import')
    expect(existsSync(tempRoot)).toBe(true)
    expect(readdirSync(tempRoot)).toEqual([])

    await expect(
      call(CHANNELS.data.importManualBill, {
        datasetId: 'store-alipay-bill',
        fileName: 'bad.csv',
        bytes: 'not-bytes',
      }),
    ).rejects.toThrow('无效的导入参数')
  })

  it('forwards bill account mapping calls to local sqlite', async () => {
    const saveInput = { datasetId: 'store-alipay-bill', accountId: ACCOUNT_ID, accountName: '一号店' }
    const saved = await call(CHANNELS.data.saveBillAccountMapping, saveInput)
    expect(saved).toEqual({ ...saveInput, updatedAt: NOW })
    expect(await call(CHANNELS.data.listBillAccountMappings, 'store-alipay-bill')).toEqual([saved])
    const removeInput = { datasetId: 'store-alipay-bill', accountId: ACCOUNT_ID }
    expect(await call(CHANNELS.data.removeBillAccountMapping, removeInput)).toBeUndefined()
    expect(await call(CHANNELS.data.listBillAccountMappings, 'store-alipay-bill')).toEqual([])
  })

  it('exports dataset and table rows to xlsx through the save dialog', async () => {
    seedRawFile('rf-export', 'raw/2026-11/jst-orders/account-acc-1/rf-export.json')
    withDb((db) => {
      writeCollectionRows(db, {
        itemId: 'jst-orders',
        tableName: '聚水潭订单明细',
        title: '聚水潭订单明细',
        rawFileId: 'rf-export',
        accountId: 'acc-1',
        period: '2026-11',
        rows: [
          { 店铺: '联调店', 内部订单号: 'A1', 金额: '100' },
          { 店铺: '联调店', 内部订单号: 'A2', 金额: '200' },
        ],
        now: NOW,
      })
    })

    const datasetPath = join(base, 'orders-export')
    pickSavePath.mockResolvedValueOnce(datasetPath)
    const datasetResult = await call(CHANNELS.data.exportDataset, {
      fileName: '聚水潭订单明细.xlsx',
      datasetId: 'jst-orders',
      title: '聚水潭订单明细',
      period: '2026-11',
      columns: ['内部订单号', '金额'],
    })
    expect(pickSavePath).toHaveBeenLastCalledWith('聚水潭订单明细.xlsx')
    expect(datasetResult).toEqual({
      canceled: false,
      filePath: `${datasetPath}.xlsx`,
      rowCount: 2,
    })
    expect(existsSync(`${datasetPath}.xlsx`)).toBe(true)
    const datasetBook = new ExcelJS.Workbook()
    await datasetBook.xlsx.readFile(`${datasetPath}.xlsx`)
    const datasetSheet = datasetBook.worksheets[0]
    expect(datasetSheet.name).toBe('聚水潭订单明细')
    expect(datasetSheet.getRow(1).values).toEqual([undefined, '内部订单号', '金额'])
    expect(datasetSheet.getRow(2).values).toEqual([undefined, 'A2', '200'])
    expect(datasetSheet.getRow(3).values).toEqual([undefined, 'A1', '100'])

    pickSavePath.mockResolvedValueOnce(null)
    expect(
      await call(CHANNELS.data.exportDataset, {
        fileName: '聚水潭订单明细.xlsx',
        datasetId: 'jst-orders',
      }),
    ).toEqual({ canceled: true })

    const tablePath = join(base, 'raw-files.xlsx')
    pickSavePath.mockResolvedValueOnce(tablePath)
    const tableResult = await call(CHANNELS.data.exportTable, {
      fileName: '原始报表.xlsx',
      sheetName: '原始报表',
      columns: [
        { key: 'name', label: '文件名' },
        { key: 'count', label: '行数' },
      ],
      rows: [{ name: 'rf-export.json', count: 12 }],
    })
    expect(tableResult).toEqual({ canceled: false, filePath: tablePath, rowCount: 1 })
    const tableBook = new ExcelJS.Workbook()
    await tableBook.xlsx.readFile(tablePath)
    expect(tableBook.worksheets[0].name).toBe('原始报表')
    expect(tableBook.worksheets[0].getRow(2).values).toEqual([undefined, 'rf-export.json', 12])

    await expect(
      call(CHANNELS.data.exportTable, { fileName: 'bad.xlsx', sheetName: 'x' }),
    ).rejects.toThrow('无效的导出参数')
  })

  it('forwards update service calls through IPC', async () => {
    expect(await call(CHANNELS.updates.getState)).toEqual({
      status: 'idle',
      currentVersion: '1.0.0',
    })
    expect(await call(CHANNELS.updates.check)).toEqual({
      status: 'not-available',
      currentVersion: '1.0.0',
    })
    expect(await call(CHANNELS.updates.download)).toEqual({
      status: 'downloaded',
      currentVersion: '1.0.0',
    })
    expect(await call(CHANNELS.updates.install)).toBeUndefined()
    expect(updates.install).toHaveBeenCalledTimes(1)
  })
})
