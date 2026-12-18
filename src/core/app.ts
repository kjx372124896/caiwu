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
  type Category,
  type CategoryField,
  type CategoryRelation,
  type CategoryService,
} from './accounts/categories'
import { BUILTIN_COLLECTION_ITEMS, BUILTIN_DATASETS } from './collection/items/index'
import { createCollectionRegistry } from './collection/registry'
import { runEgoScript } from './collection/runtime'
import {
  createCollectionRunner,
  type CollectionBatch,
  type CollectionBatchSummary,
  type CollectionBinding,
  type CollectionRunner,
} from './collection/runner'
import type {
  CollectionItem,
  CollectionItemInfo,
  ScriptContext,
  ScriptResult,
} from './collection/types'
import {
  createDatasetRegistry,
  getRawFilePath,
  listRawFiles,
  queryDataset as runDatasetQuery,
  type DatasetDef,
  type DatasetQueryInput,
  type DatasetQueryResult,
  type RawFileInfo,
} from './data/datasets'
import { migrate, openDatabase } from './db/database'
import { createEgoCli, type EgoCli } from './profiles/egoCli'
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
    updateFields(id: string, fields: Record<string, string>): void
    setLinks(accountId: string, relationId: string, toAccountIds: string[]): void
    refreshLoginStatus(id: string): Promise<LoginStatus>
    remove(id: string): void
  }
  collection: {
    items(): CollectionItemInfo[]
    bindings(): CollectionBinding[]
    saveBinding(
      itemId: string,
      input: Parameters<CollectionRunner['saveBinding']>[1],
    ): CollectionBinding
    run(input: { period: string }): Promise<{ batchId: string }>
    getBatch(batchId: string): CollectionBatch
    listBatches(limit?: number): CollectionBatchSummary[]
    retryRun(runId: string): Promise<{ runId: string }>
    cancelBatch(batchId: string): void
    /** Test-only helper (not part of WorkbenchApi / CHANNELS): resolves when the active run queue is idle. */
    whenIdle(): Promise<void>
  }
  data: {
    datasets(): DatasetDef[]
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
  runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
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

  const getProfileRoot = (): string => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'profile_root'").get() as
      | { value: string }
      | undefined
    if (row) return row.value
    db.prepare("INSERT INTO settings (key, value) VALUES ('profile_root', ?)").run(defaultProfileRoot)
    return defaultProfileRoot
  }

  const setProfileRoot = (path: string): void => {
    const trimmed = path.trim()
    if (!trimmed) throw new Error('环境根目录不能为空')
    const resolved = resolve(trimmed)
    mkdirSync(resolved, { recursive: true })
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('profile_root', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(resolved)
  }

  const categories = createCategoryService(db, { now, newId })
  const accounts = createAccountService(db, { profileRoot: getProfileRoot, ego, now, newId })

  const collectionRegistry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) collectionRegistry.register(item)

  const datasetRegistry = createDatasetRegistry()
  for (const def of BUILTIN_DATASETS) datasetRegistry.register(def)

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
    const def = datasetRegistry.get(datasetId)
    return runDatasetQuery(db, def, query)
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
      updateFields: (id, fields) => accounts.updateFields(id, fields),
      setLinks: (accountId, relationId, toAccountIds) =>
        accounts.setLinks(accountId, relationId, toAccountIds),
      refreshLoginStatus: (id) => accounts.refreshLoginStatus(id),
      remove: (id) => accounts.remove(id),
    },
    collection: {
      items: () => collectionRegistry.listInfo(),
      bindings: () => collectionRunner.bindings(),
      saveBinding: (itemId, input) => collectionRunner.saveBinding(itemId, input),
      run: (input) => collectionRunner.run(input),
      getBatch: (batchId) => collectionRunner.getBatch(batchId),
      listBatches: (limit) => collectionRunner.listBatches(limit),
      retryRun: (runId) => collectionRunner.retryRun(runId),
      cancelBatch: (batchId) => collectionRunner.cancelBatch(batchId),
      whenIdle: () => collectionRunner.whenIdle(),
    },
    data: {
      datasets: () => datasetRegistry.list(),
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
