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
} from './collection/types'
import {
  getRawFilePath,
  listCollectionDatasets,
  listRawFiles,
  queryDataset as runDatasetQuery,
  type DatasetQueryInput,
  type DatasetQueryResult,
  type RawFileInfo,
} from './data/datasets'
import { migrate, openDatabase } from './db/database'
import { createServerApiClient } from './server/client'
import { readLocalConfig, writeLocalConfig, type TokenStore } from './settings/localConfig'
import type { AuthUser, ServerApiClient } from '../shared/serverApi'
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

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export interface WorkbenchApp {
  auth: {
    status(): Promise<{ serverUrl: string; loggedIn: boolean; user: AuthUser | null }>
    login(input: { serverUrl?: string; username: string; password: string }): Promise<AuthUser>
    logout(): Promise<void>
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
    /** Test-only helper (not part of WorkbenchApi / CHANNELS): resolves when the active run queue is idle. */
    whenIdle(): Promise<void>
  }
  data: {
    datasets(): ReturnType<typeof listCollectionDatasets>
    queryDataset(input: { datasetId: string } & DatasetQueryInput): DatasetQueryResult
    listRawFiles(filter?: { period?: string; source?: string }): RawFileInfo[]
    /** Returns the validated absolute path of a raw file on disk (Electron-free). */
    revealRawFile(id: string): string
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
  const clearAuth = (): void => {
    activeClient = null
    activeUser = null
    try {
      tokenStore.set(null)
    } catch {
      // Best effort while clearing state after an unauthorized response.
    }
  }
  const getServerClient = (): ServerApiClient => {
    if (activeClient) return activeClient
    const serverUrl = readLocalConfig(configPath)?.serverUrl ?? ''
    const token = tokenStore.get()
    if (!serverUrl || !token) throw new Error('未登录，请先连接服务端')
    activeClient = createClient({ baseUrl: serverUrl, token, onUnauthorized: clearAuth })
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
      } catch {
        clearAuth()
        return { serverUrl, loggedIn: false, user: null }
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
      activeClient = createClient({ baseUrl: rawUrl, token: result.token, onUnauthorized: clearAuth })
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
    profileRoot: getProfileRoot, ego, now, newId,
    profileBrowser: options.profileBrowser ?? createProfileBrowser(),
  })

  const collectionRegistry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) collectionRegistry.register(item)

  const statisticsRegistry = createStatisticsRegistry()
  for (const item of BUILTIN_STAT_ITEMS) statisticsRegistry.register(item)

  const defaultRunScript = async (item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> =>
    (await runEgoScript({ script: item.buildScript(ctx) })).result

  const collectionRunner = createCollectionRunner(db, {
    registry: collectionRegistry,
    rawRoot: join(dataDir, 'raw'),
    tmpRoot: join(dataDir, 'tmp', 'collect'),
    runScript: options.runScript ?? defaultRunScript,
    now,
    newId,
  })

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
      let params: unknown
      try {
        params = item.paramsSchema.parse(binding.params)
      } catch (err) {
        // Invalid stored params: record a failed run for this item and keep going.
        const message = err instanceof Error ? err.message : String(err)
        const ts = now().toISOString()
        db.prepare(
          `INSERT INTO statistics_runs
             (id, item_id, period, params_json, status, error, details_json, started_at, finished_at)
           VALUES (?, ?, ?, '{}', 'failed', ?, '[]', ?, ?)`,
        ).run(newId(), item.id, period, message, ts, ts)
        continue
      }
      try {
        const { runId } = await runStatistic(db, item, { period, params, stores }, { now, newId })
        runIds[item.id] = runId
      } catch {
        // runStatistic records the failed run itself; keep going with the remaining items.
      }
    }
    return { runIds }
  }

  const queryDataset: WorkbenchApp['data']['queryDataset'] = (input) => {
    const { datasetId, ...query } = input
    const def = listCollectionDatasets(db).find((candidate) => candidate.id === datasetId)
    if (!def) throw new Error(`数据表不存在：${datasetId}`)
    return runDatasetQuery(db, def, query)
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
      whenIdle: () => collectionRunner.whenIdle(),
    },
    data: {
      datasets: () => listCollectionDatasets(db),
      queryDataset,
      listRawFiles: (filter) => listRawFiles(db, filter),
      revealRawFile: (id) => getRawFilePath(db, join(dataDir, 'raw'), id),
    },
    statistics: {
      items: () => statisticsRegistry.listInfo(),
      bindings: () => statisticsBindings.list(),
      saveBinding: saveStatBinding,
      run: runStatistics,
      latest: (itemId, period) => getLatestStatRun(db, itemId, period),
    },
    exceptions: {
      setDisposition: (id, input) => setExceptionDisposition(db, id, input, now),
    },
    dataDir: () => dataDir,
    close: () => db.close(),
  }
}
