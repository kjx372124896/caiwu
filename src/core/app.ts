import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  createAccountService,
  type Account,
  type AccountService,
} from './accounts/accounts'
import {
  createLoginService,
  type LoginBatchError,
  type LoginBatchResult,
  type LoginCheckProgress,
  type LoginCheckResult,
} from './accounts/loginService'
import { createAutomationLock, type AutomationOwner } from './automationLock'
import {
  createCategoryService,
  seedBuiltInCategories,
  type Category,
  type CategoryField,
  type CategoryRelation,
  type CategoryService,
} from './accounts/categories'
import { BUILTIN_COLLECTION_ITEMS } from './collection/items/index'
import { createCollectionRegistry } from './collection/registry'
import { runEgoScript } from './collection/runtime'
import {
  createCollectionRunner,
  type CollectionBatch,
  type CollectionBatchSummary,
  type CollectionBinding,
  type CollectionRun,
  type CollectionRunner,
} from './collection/runner'
import type {
  CollectionItem,
  CollectionItemInfo,
  ScriptContext,
  ScriptResult,
  WpsSpreadsheetInspectResult,
} from './collection/types'
import { listDatasets, queryDataset, type DatasetDef, type DatasetQueryInput, type DatasetQueryResult, type RawFileInfo } from './data/datasets'
import { exportDatasetToFile, writeExcelFile, type DatasetExportInput, type ExcelExportTableInput } from './data/excelExport'
import {
  getRawFileDownload,
  hasAccountData,
  importManualBillAndIngest,
  importRawFileAndIngest,
  listRawFiles,
  type IngestRawFileResult,
} from './data/rawFiles'
import {
  listBillAccountMappings,
  removeBillAccountMapping,
  saveBillAccountMapping,
} from './data/accountMappings'
import type { BillAccountMapping } from './imports/accountMappings'
import { migrate, openDatabase } from './db/database'
import { readLocalConfig, writeLocalConfig } from './settings/localConfig'
import { ensureBuiltInWpsAccount } from './accounts/wpsAccount'
import { syncBuiltinAccountLoginUrls } from './accounts/loginDefaults'
import { WPS_ACCOUNT_ID } from './accounts/wpsConstants'
import {
  createWpsSpreadsheetService,
  type WpsSpreadsheetEntry,
  type WpsSpreadsheet,
} from './accounts/wpsSpreadsheets'
import { WPS_PURCHASE_ITEM_ID, wpsPurchaseParamsSchema } from './collection/items/wpsPurchaseRegistration'
import { buildWpsInspectSpreadsheetScript } from './collection/items/wpsPurchaseRegistrationScript'
import { createEgoCli, type EgoCli } from './profiles/egoCli'
import { createProfileBrowser, type ProfileBrowser } from './profiles/profileBrowser'

export interface WorkbenchApp {
  settings: {
    getProfileRoot(): string
    setProfileRoot(path: string): void
  }
  categories: {
    list(): Category[]
    create(input: { name: string; profilePrefix?: string }): Category
    rename(id: string, name: string): void
    updateProfilePrefix(id: string, prefix: string): void
    remove(id: string): void
  }
  categoryFields: {
    listByCategory(categoryId: string): CategoryField[]
    create(categoryId: string, input: { key: string; label: string }): CategoryField
    update(id: string, input: { label: string }): void
    remove(id: string): void
  }
  relations: {
    list(): CategoryRelation[]
    create(input: Parameters<CategoryService['relations']['create']>[0]): CategoryRelation
    update(
      id: string,
      input: Parameters<CategoryService['relations']['update']>[1],
    ): void
    remove(id: string): void
  }
  accounts: {
    list(filter?: { categoryId?: string }): Account[]
    get(id: string): Account
    create(input: Parameters<AccountService['create']>[0]): Promise<Account>
    rename(id: string, name: string): void
    setDefaultLoginUrl(id: string, url: string): void
    updateFields(id: string, fields: Record<string, string>): void
    setLinks(accountId: string, relationId: string, toAccountIds: string[]): void
    checkLoginStatus(id: string): Promise<LoginCheckResult>
    checkAllLoginStatus(
      onProgress?: (progress: LoginCheckProgress) => void,
    ): Promise<LoginBatchResult>
    openEnv(id: string): Promise<void>
    remove(id: string): Promise<void>
  }
  collection: {
    items(): CollectionItemInfo[]
    bindings(): CollectionBinding[]
    saveBinding(
      itemId: string,
      input: Parameters<CollectionRunner['saveBinding']>[1],
    ): CollectionBinding
    run(input: { period: string }): Promise<{ batchId: string }>
    runItem(itemId: string, input: { period: string }): Promise<{ batchId: string }>
    latestRuns(): Record<string, CollectionRun | null>
    getBatch(batchId: string): CollectionBatch
    listBatches(limit?: number): CollectionBatchSummary[]
    retryRun(runId: string): Promise<{ runId: string }>
    cancelBatch(batchId: string): void
    inspectWpsSpreadsheet(input: {
      spreadsheetId: string
      sheetName?: string
      headerRow?: number
      previewRows?: number
    }): Promise<WpsSpreadsheetInspectResult>
    /** Test-only helper (not part of WorkbenchApi / CHANNELS): resolves when the active run queue is idle. */
    whenIdle(): Promise<void>
  }
  wpsSpreadsheets: {
    list(filter?: { accountId?: string }): WpsSpreadsheet[]
    replaceForAccount(accountId: string, entries: WpsSpreadsheetEntry[]): WpsSpreadsheet[]
  }
  data: {
    datasets(): Promise<DatasetDef[]>
    queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>
    listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>
    /** Resolves the local raw file path (inside the data dir) for revealing in the OS file manager. */
    revealRawFile(id: string): Promise<string>
    importManualBill(input: {
      datasetId: string
      filePath: string
      fileName: string
    }): Promise<IngestRawFileResult>
    listBillAccountMappings(datasetId: string): Promise<BillAccountMapping[]>
    saveBillAccountMapping(input: {
      datasetId: string
      accountId: string
      accountName: string
    }): Promise<BillAccountMapping>
    removeBillAccountMapping(input: {
      datasetId: string
      accountId: string
    }): Promise<void>
    exportDataset(
      input: DatasetExportInput & { filePath: string },
    ): Promise<{ filePath: string; rowCount: number }>
    exportTable(
      input: ExcelExportTableInput & { filePath: string },
    ): Promise<{ filePath: string; rowCount: number }>
  }
  dataDir(): string
  close(): void
}

export function createWorkbenchApp(options: {
  dataDir: string
  defaultProfileRoot: string
  ego?: EgoCli
  profileBrowser?: ProfileBrowser
  runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
  runInspectScript?: (script: string) => Promise<ScriptResult>
  runLoginScript?: (script: string) => Promise<ScriptResult>
  now?: () => Date
  newId?: () => string
}): WorkbenchApp {
  const { dataDir, defaultProfileRoot } = options
  const now = options.now ?? (() => new Date())
  const newId = options.newId ?? randomUUID
  const ego = options.ego ?? createEgoCli()

  mkdirSync(dataDir, { recursive: true })
  const db = openDatabase(join(dataDir, 'data.db'))
  migrate(db)
  seedBuiltInCategories(db, { now })
  ensureBuiltInWpsAccount(db, { now })
  syncBuiltinAccountLoginUrls(db)

  const configPath = join(dataDir, 'config.json')

  const getProfileRoot = (): string => {
    const config = readLocalConfig(configPath)
    if (config?.profileRoot) return config.profileRoot
    return defaultProfileRoot
  }

  const setProfileRoot = (path: string): void => {
    const trimmed = path.trim()
    if (!trimmed) throw new Error('环境根目录不能为空')
    const resolved = resolve(trimmed)
    mkdirSync(resolved, { recursive: true })
    writeLocalConfig(configPath, { profileRoot: resolved })
  }

  const categories = createCategoryService(db, { now, newId })
  const accounts = createAccountService(db, {
    profileRoot: getProfileRoot,
    ego,
    now,
    newId,
    profileBrowser: options.profileBrowser ?? createProfileBrowser(),
    hasCollectedData: async (accountId) => hasAccountData(db, accountId),
  })

  const collectionRegistry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) collectionRegistry.register(item)

  const defaultRunScript = async (item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> =>
    (await runEgoScript({ script: item.buildScript(ctx) })).result

  const runLoginScript =
    options.runLoginScript ??
    (async (script: string): Promise<ScriptResult> =>
      (await runEgoScript({ script, timeoutMs: 150000 })).result)
  const loginService = createLoginService(db, { ego, runLoginScript, now, newId })

  const collectionRunner = createCollectionRunner(db, {
    registry: collectionRegistry,
    tmpRoot: join(dataDir, 'tmp', 'collect'),
    ingest: (input) => importRawFileAndIngest(db, collectionRegistry, input, { dataDir, now, newId }),
    runScript: options.runScript ?? defaultRunScript,
    autoRelogin: (id) => loginService.autoLoginAccount(id),
    setLoginStatus: (id, status) => loginService.markLoginStatus(id, status),
    now,
    newId,
  })
  const wpsSpreadsheets = createWpsSpreadsheetService(db, { now, newId })
  const runInspectScript =
    options.runInspectScript ??
    (async (script: string): Promise<ScriptResult> =>
      (await runEgoScript({ script, timeoutMs: 60000 })).result)

  const automationLock = createAutomationLock()
  const withAutomationLock = async <T>(
    owner: AutomationOwner,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const release = automationLock.acquire(owner)
    try {
      return await fn()
    } finally {
      release()
    }
  }
  // Holds the collection lock until the background run queue drains; startup errors release it immediately.
  const startCollection = async <T>(start: () => Promise<T>): Promise<T> => {
    const release = automationLock.acquire('collection')
    let started: T
    try {
      started = await start()
    } catch (err) {
      release()
      throw err
    }
    void collectionRunner.whenIdle().then(release, release)
    return started
  }

  const inspectWpsSpreadsheetUnlocked: WorkbenchApp['collection']['inspectWpsSpreadsheet'] = async (input) => {
    const spreadsheet = wpsSpreadsheets.list().find((row) => row.id === input?.spreadsheetId)
    if (!spreadsheet) throw new Error('在线表格绑定不存在或已删除，请重新配置')
    const wpsAccount = accounts.get(WPS_ACCOUNT_ID)
    const script = buildWpsInspectSpreadsheetScript({
      taskSpaceName: 'wb-wps-inspect-' + newId().slice(0, 8),
      profileDirName: wpsAccount.profileDirName,
      url: spreadsheet.url,
      sheetName: input.sheetName,
      headerRow: input.headerRow,
      previewRows: input.previewRows,
    })
    const result = await runInspectScript(script)
    if (result.status === 'login_required') {
      throw new Error('WPS 登录已失效，请先打开 WPS 环境登录后再读取')
    }
    if (result.status !== 'ok') {
      const message = result.message || '读取金山文档表格失败'
      if (/Profile not found|profile\s+not\s+found/i.test(message)) {
        throw new Error('WPS 环境尚未初始化，请先在账号管理 → WPS 点击「打开环境」完成登录后再读取')
      }
      throw new Error(message)
    }
    const data =
      result.data && typeof result.data === 'object'
        ? (result.data as Record<string, unknown>)
        : null
    if (input.sheetName && input.previewRows) {
      const rawRows = data && Array.isArray(data.rows) ? data.rows : null
      if (!rawRows) throw new Error('读取金山文档前几行失败：返回数据无效')
      const previewRows = rawRows.map((row) =>
        Array.isArray(row)
          ? row.map((cell) => (typeof cell === 'string' ? cell : String(cell ?? '')))
          : [],
      )
      const firstRow =
        data && Number.isFinite(Number(data.firstRow)) && Number(data.firstRow) >= 1
          ? Math.trunc(Number(data.firstRow))
          : 1
      return { previewRows, firstRow }
    }
    if (input.sheetName) {
      const columns =
        data && Array.isArray(data.columns)
          ? data.columns.filter((entry): entry is string => typeof entry === 'string')
          : null
      if (!columns) throw new Error('读取金山文档表头失败：返回数据无效')
      return { columns }
    }
    const sheets =
      data && Array.isArray(data.sheets)
        ? data.sheets.filter((entry): entry is string => typeof entry === 'string')
        : null
    if (!sheets) throw new Error('读取金山文档子表失败：返回数据无效')
    return { sheets }
  }

  const inspectWpsSpreadsheet: WorkbenchApp['collection']['inspectWpsSpreadsheet'] = (input) =>
    withAutomationLock('wps-inspect', () => inspectWpsSpreadsheetUnlocked(input))

  // Native deletion yields to other IPC calls. Keep collection writes from adding references meanwhile.
  const removingAccounts = new Set<string>()
  const assertNoAccountRemoval = (): void => {
    if (removingAccounts.size > 0) throw new Error('账号正在删除，请完成后再操作采集')
  }
  const assertAccountNotRemoving = (id: string): void => {
    if (removingAccounts.has(id)) throw new Error('账号正在删除，请等待完成')
  }

  return {
    settings: { getProfileRoot, setProfileRoot },
    categories: {
      list: () => categories.list(),
      create: (input) => categories.create(input),
      rename: (id, name) => categories.rename(id, name),
      updateProfilePrefix: (id, prefix) => categories.updateProfilePrefix(id, prefix),
      remove: (id) => categories.remove(id),
    },
    categoryFields: {
      listByCategory: (categoryId) => categories.fields.listByCategory(categoryId),
      create: (categoryId, input) => categories.fields.create(categoryId, input),
      update: (id, input) => categories.fields.update(id, input),
      remove: (id) => categories.fields.remove(id),
    },
    relations: {
      list: () => categories.relations.list(),
      create: (input) => categories.relations.create(input),
      update: (id, input) => categories.relations.update(id, input),
      remove: (id) => categories.relations.remove(id),
    },
    accounts: {
      list: (filter) => accounts.list(filter),
      get: (id) => accounts.get(id),
      create: (input) => accounts.create(input),
      rename: (id, name) => accounts.rename(id, name),
      setDefaultLoginUrl: (id, url) => accounts.setDefaultLoginUrl(id, url),
      updateFields: (id, fields) => accounts.updateFields(id, fields),
      setLinks: (accountId, relationId, toAccountIds) =>
        accounts.setLinks(accountId, relationId, toAccountIds),
      checkLoginStatus: async (id) => {
        assertAccountNotRemoving(id)
        return withAutomationLock('login-check', () => loginService.checkLoginStatus(id))
      },
      checkAllLoginStatus: (onProgress) =>
        withAutomationLock('login-check', async () => {
          const list = accounts.list()
          const total = list.length
          const results: LoginCheckResult[] = []
          const errors: LoginBatchError[] = []
          for (const [i, account] of list.entries()) {
            try {
              onProgress?.({
                accountId: account.id,
                accountName: account.name,
                index: i + 1,
                total,
              })
            } catch {
              // 进度回调异常不应中断整批检测
            }
            try {
              results.push(await loginService.checkLoginStatus(account.id))
            } catch (err) {
              errors.push({
                accountId: account.id,
                accountName: account.name,
                message: err instanceof Error ? err.message : String(err),
              })
            }
          }
          return { results, errors }
        }),
      openEnv: async (id) => {
        assertAccountNotRemoving(id)
        await withAutomationLock('open-env', () => accounts.openEnv(id))
      },
      remove: async (id) => {
        assertAccountNotRemoving(id)
        removingAccounts.add(id)
        try {
          // Finish existing downloads first so their raw-data protection is checked before deletion.
          await collectionRunner.whenIdle()
          await withAutomationLock('account-remove', () => accounts.remove(id))
        } finally {
          removingAccounts.delete(id)
        }
      },
    },
    collection: {
      items: () => collectionRegistry.listInfo(),
      bindings: () => collectionRunner.bindings(),
      saveBinding: (itemId, input) => {
        assertNoAccountRemoval()
        if (itemId === WPS_PURCHASE_ITEM_ID) {
          const params = wpsPurchaseParamsSchema.parse(input.params)
          const known = new Set(wpsSpreadsheets.list().map((row) => row.id))
          for (const table of params.tables) {
            if (!known.has(table.spreadsheetId)) {
              throw new Error('在线表格绑定不存在或已删除，请重新配置')
            }
          }
          const wpsAccount = accounts.get(WPS_ACCOUNT_ID)
          return collectionRunner.saveBinding(itemId, {
            ...input,
            categoryId: wpsAccount.categoryId,
            accountIds: [WPS_ACCOUNT_ID],
            params: params as unknown as Record<string, unknown>,
          })
        }
        return collectionRunner.saveBinding(itemId, input)
      },
      run: async (input) => {
        assertNoAccountRemoval()
        return startCollection(() => collectionRunner.run(input))
      },
      runItem: async (itemId, input) => {
        assertNoAccountRemoval()
        return startCollection(() => collectionRunner.runItem(itemId, input))
      },
      latestRuns: () => collectionRunner.latestRuns(),
      getBatch: (batchId) => collectionRunner.getBatch(batchId),
      listBatches: (limit) => collectionRunner.listBatches(limit),
      retryRun: async (runId) => {
        assertNoAccountRemoval()
        return startCollection(() => collectionRunner.retryRun(runId))
      },
      cancelBatch: (batchId) => collectionRunner.cancelBatch(batchId),
      inspectWpsSpreadsheet,
      whenIdle: () => collectionRunner.whenIdle(),
    },
    wpsSpreadsheets: {
      list: (filter) => wpsSpreadsheets.list(filter),
      replaceForAccount: (accountId, entries) =>
        wpsSpreadsheets.replaceForAccount(accountId, entries),
    },
    data: {
      datasets: async () => listDatasets(db),
      queryDataset: async (input) => queryDataset(db, input),
      listRawFiles: async (filter) => listRawFiles(db, filter),
      revealRawFile: async (id) => getRawFileDownload(db, dataDir, id).absolutePath,
      importManualBill: async (input) =>
        importManualBillAndIngest(db, input, { dataDir, now, newId }),
      listBillAccountMappings: async (datasetId) => listBillAccountMappings(db, datasetId),
      saveBillAccountMapping: async (input) => saveBillAccountMapping(db, input, now()),
      removeBillAccountMapping: async (input) => removeBillAccountMapping(db, input),
      exportDataset: async (input) => {
        const rowCount = await exportDatasetToFile(db, input)
        return { filePath: input.filePath, rowCount }
      },
      exportTable: async (input) => {
        const rowCount = await writeExcelFile(input.filePath, input)
        return { filePath: input.filePath, rowCount }
      },
    },
    dataDir: () => dataDir,
    close: () => db.close(),
  }
}
