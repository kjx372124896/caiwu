import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  createAccountService,
  type Account,
  type AccountService,
  type LoginStatus,
} from './accounts/accounts'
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
import type {
  DatasetDef,
  DatasetQueryInput,
  DatasetQueryResult,
  RawFileInfo,
} from './data/datasets'
import type { BillAccountMapping } from './imports/accountMappings'
import { migrate, openDatabase } from './db/database'
import { createServerApiClient, ServerApiError } from './server/client'
import { readLocalConfig, writeLocalConfig, type TokenStore } from './settings/localConfig'
import type { AuthUser, IngestRawFileResult, ServerApiClient } from '../shared/serverApi'
import { ensureBuiltInWpsAccount } from './accounts/wpsAccount'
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
import {
  createStatisticsBindings,
  type StatBinding,
  type StatisticsBindings,
} from './statistics/bindings'
import { BUILTIN_STAT_ITEMS } from './statistics/items/index'
import { createStatisticsRegistry } from './statistics/registry'
import {
  getLatestStatRun,
  runStatistic,
  setExceptionDisposition,
  type Disposition,
  type LatestStatRun,
} from './statistics/runner'
import type { StatItemInfo } from './statistics/types'
import type { ProcurementReconciliationResult } from './statistics/procurementReconciliation'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export interface WorkbenchApp {
  auth: {
    status(): Promise<{ serverUrl: string; loggedIn: boolean; user: AuthUser | null }>
    login(input: { serverUrl?: string; username: string; password: string }): Promise<AuthUser>
    logout(): Promise<void>
    onUnauthorized(listener: () => void): () => void
  }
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
    refreshLoginStatus(id: string): Promise<LoginStatus>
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
    /** Downloads the raw file into the local cache and resolves its cached path. */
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
  }
  statistics: {
    items(): StatItemInfo[]
    bindings(): StatBinding[]
    saveBinding(
      itemId: string,
      input: Parameters<StatisticsBindings['save']>[1],
    ): StatBinding
    run(input: { period: string }): Promise<{ runIds: Record<string, string> }>
    latest(itemId: string, period: string): LatestStatRun | null
    procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>
  }
  exceptions: {
    setDisposition(
      id: number,
      input: { disposition: Disposition; note?: string; handledBy?: string },
    ): void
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
  now?: () => Date
  newId?: () => string
  tokenStore?: TokenStore
  serverClientFactory?: (opts: {
    baseUrl: string
    token: string | null
    onUnauthorized: () => void
  }) => ServerApiClient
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

  const configPath = join(dataDir, 'config.json')
  const memoryToken: { value: string | null } = { value: null }
  const tokenStore: TokenStore = options.tokenStore ?? {
    get: () => memoryToken.value,
    set: (token) => {
      memoryToken.value = token
    },
  }
  const createClient =
    options.serverClientFactory ??
    ((opts: { baseUrl: string; token: string | null; onUnauthorized: () => void }) =>
      createServerApiClient(opts))

  let activeClient: ServerApiClient | null = null
  let activeUser: AuthUser | null = null
  const unauthorizedListeners = new Set<() => void>()
  const notifyUnauthorized = (): void => {
    for (const listener of [...unauthorizedListeners]) {
      try {
        listener()
      } catch {
        // A failing listener must not break other listeners or auth state.
      }
    }
  }
  const clearAuth = (notify = false): void => {
    let hadToken = false
    try {
      hadToken = tokenStore.get() !== null
    } catch {
      hadToken = false
    }
    const hadSession = activeClient !== null || activeUser !== null || hadToken
    activeClient = null
    activeUser = null
    try {
      tokenStore.set(null)
    } catch {
      // Best effort while clearing state after an unauthorized response.
    }
    if (notify && hadSession) notifyUnauthorized()
  }
  const getServerClient = (): ServerApiClient => {
    if (activeClient) return activeClient
    const serverUrl = readLocalConfig(configPath)?.serverUrl ?? ''
    const token = tokenStore.get()
    if (!serverUrl || !token) throw new Error('未登录，请先连接服务端')
    activeClient = createClient({ baseUrl: serverUrl, token, onUnauthorized: () => clearAuth(true) })
    return activeClient
  }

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
    const config = readLocalConfig(configPath) ?? { serverUrl: '', profileRoot: defaultProfileRoot }
    writeLocalConfig(configPath, { ...config, profileRoot: resolved })
  }

  const auth: WorkbenchApp['auth'] = {
    async status() {
      const serverUrl = readLocalConfig(configPath)?.serverUrl ?? ''
      const token = tokenStore.get()
      if (!serverUrl || !token) {
        activeClient = null
        activeUser = null
        return { serverUrl, loggedIn: false, user: null }
      }
      try {
        const user = await getServerClient().me()
        activeUser = user
        return { serverUrl, loggedIn: true, user }
      } catch (err) {
        if (err instanceof ServerApiError && err.status === 401) clearAuth(true)
        return { serverUrl, loggedIn: false, user: null }
      }
    },
    onUnauthorized(listener) {
      unauthorizedListeners.add(listener)
      return () => {
        unauthorizedListeners.delete(listener)
      }
    },
    async login(input) {
      const rawUrl = (input.serverUrl ?? readLocalConfig(configPath)?.serverUrl ?? '')
        .trim()
        .replace(/\/+$/, '')
      let parsed: URL
      try {
        parsed = new URL(rawUrl)
      } catch {
        throw new Error('服务端地址必须是 http:// 或 https:// 开头的有效网址')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('服务端地址必须是 http:// 或 https:// 开头的有效网址')
      }
      const loginClient = createClient({ baseUrl: rawUrl, token: null, onUnauthorized: () => {} })
      const result = await loginClient.login({ username: input.username, password: input.password })
      const config = readLocalConfig(configPath) ?? {
        serverUrl: '',
        profileRoot: defaultProfileRoot,
      }
      writeLocalConfig(configPath, { ...config, serverUrl: rawUrl })
      tokenStore.set(result.token)
      activeClient = createClient({
        baseUrl: rawUrl,
        token: result.token,
        onUnauthorized: () => clearAuth(true),
      })
      activeUser = result.user
      return result.user
    },
    async logout() {
      if (activeClient) {
        try {
          await activeClient.logout()
        } catch {
          // Best effort logout; local session is still cleared.
        }
      }
      clearAuth()
    },
  }

  const categories = createCategoryService(db, { now, newId })
  const accounts = createAccountService(db, {
    profileRoot: getProfileRoot,
    ego,
    now,
    newId,
    profileBrowser: options.profileBrowser ?? createProfileBrowser(),
    hasCollectedData: (accountId) => getServerClient().hasAccountData(accountId),
  })

  const collectionRegistry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) collectionRegistry.register(item)

  const statisticsRegistry = createStatisticsRegistry()
  for (const item of BUILTIN_STAT_ITEMS) statisticsRegistry.register(item)

  const defaultRunScript = async (item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> =>
    (await runEgoScript({ script: item.buildScript(ctx) })).result

  const collectionRunner = createCollectionRunner(db, {
    registry: collectionRegistry,
    tmpRoot: join(dataDir, 'tmp', 'collect'),
    ingest: (input) => getServerClient().ingestRawFile(input),
    runScript: options.runScript ?? defaultRunScript,
    now,
    newId,
  })
  const wpsSpreadsheets = createWpsSpreadsheetService(db, { now, newId })
  const runInspectScript =
    options.runInspectScript ??
    (async (script: string): Promise<ScriptResult> =>
      (await runEgoScript({ script, timeoutMs: 60000 })).result)

  const inspectWpsSpreadsheet: WorkbenchApp['collection']['inspectWpsSpreadsheet'] = async (input) => {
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

  // Native deletion yields to other IPC calls. Keep collection writes from adding references meanwhile.
  const removingAccounts = new Set<string>()
  const assertNoAccountRemoval = (): void => {
    if (removingAccounts.size > 0) throw new Error('账号正在删除，请完成后再操作采集')
  }
  const assertAccountNotRemoving = (id: string): void => {
    if (removingAccounts.has(id)) throw new Error('账号正在删除，请等待完成')
  }

  const statisticsBindings = createStatisticsBindings(db, statisticsRegistry, { now })

  const saveStatBinding: WorkbenchApp['statistics']['saveBinding'] = (itemId, input) => {
    if (input.storeCategoryId !== null && input.storeCategoryId !== undefined) {
      categories.get(input.storeCategoryId)
    }
    return statisticsBindings.save(itemId, input)
  }

  const runStatistics: WorkbenchApp['statistics']['run'] = async (input) => {
    const period = input?.period
    if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
      throw new Error(`无效的账期：${String(period)}`)
    }
    const runIds: Record<string, string> = {}
    for (const binding of statisticsBindings.list()) {
      if (!binding.enabled || !binding.storeCategoryId) continue
      const item = statisticsRegistry.get(binding.itemId)
      const stores = accounts
        .list({ categoryId: binding.storeCategoryId })
        .map((account) => ({ id: account.id, name: account.name }))
      try {
        const { runId } = await runStatistic(
          db,
          item,
          { period, params: binding.params, stores },
          {
            compute: (computeInput) =>
              getServerClient().computeStatistic({
                itemId: computeInput.itemId,
                period: computeInput.period,
                params:
                  typeof computeInput.params === 'object' &&
                  computeInput.params !== null &&
                  !Array.isArray(computeInput.params)
                    ? (computeInput.params as Record<string, unknown>)
                    : {},
                stores: computeInput.stores,
              }),
            now,
            newId,
          },
        )
        runIds[item.id] = runId
      } catch {
        // runStatistic records the failed run itself; keep going with the remaining items.
      }
    }
    return { runIds }
  }

  return {
    auth,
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
      refreshLoginStatus: (id) => accounts.refreshLoginStatus(id),
      openEnv: async (id) => {
        assertAccountNotRemoving(id)
        await accounts.openEnv(id)
      },
      remove: async (id) => {
        assertAccountNotRemoving(id)
        removingAccounts.add(id)
        try {
          // Finish existing downloads first so their raw-data protection is checked before deletion.
          await collectionRunner.whenIdle()
          await accounts.remove(id)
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
        return collectionRunner.run(input)
      },
      runItem: async (itemId, input) => {
        assertNoAccountRemoval()
        return collectionRunner.runItem(itemId, input)
      },
      latestRuns: () => collectionRunner.latestRuns(),
      getBatch: (batchId) => collectionRunner.getBatch(batchId),
      listBatches: (limit) => collectionRunner.listBatches(limit),
      retryRun: async (runId) => {
        assertNoAccountRemoval()
        return collectionRunner.retryRun(runId)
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
      datasets: async () => getServerClient().datasets(),
      queryDataset: async (input) => getServerClient().queryDataset(input),
      listRawFiles: async (filter) => getServerClient().listRawFiles(filter),
      revealRawFile: async (id) =>
        getServerClient().downloadRawFile(id, join(dataDir, 'raw-cache', id)),
      importManualBill: async (input) => getServerClient().importManualBill(input),
      listBillAccountMappings: async (datasetId) =>
        getServerClient().listBillAccountMappings(datasetId),
      saveBillAccountMapping: async (input) =>
        getServerClient().saveBillAccountMapping(input),
      removeBillAccountMapping: async (input) =>
        getServerClient().removeBillAccountMapping(input),
    },
    statistics: {
      items: () => statisticsRegistry.listInfo(),
      bindings: () => statisticsBindings.list(),
      saveBinding: saveStatBinding,
      run: runStatistics,
      latest: (itemId, period) => getLatestStatRun(db, itemId, period),
      procurementReconciliation: (period) =>
        getServerClient().procurementReconciliation(period),
    },
    exceptions: {
      setDisposition: (id, input) => setExceptionDisposition(db, id, input, now),
    },
    dataDir: () => dataDir,
    close: () => db.close(),
  }
}
