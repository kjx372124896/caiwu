import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { RawFileIngestor } from '../data/rawFiles'
import { type Db, transaction } from '../db/database'
import type { CollectionRegistry } from './registry'
import type { CollectionItem, ScriptContext, ScriptResult } from './types'
import type { LoginStatus } from '../accounts/accounts'
import type { LoginCheckResult } from '../accounts/loginService'
import { WPS_ACCOUNT_ID } from '../accounts/wpsConstants'
import { createWpsSpreadsheetService, type WpsSpreadsheetService } from '../accounts/wpsSpreadsheets'
import { WPS_PURCHASE_ITEM_ID } from './items/wpsPurchaseRegistration'

export interface CollectionBinding {
  itemId: string
  categoryId: string | null
  accountIds: string[]
  params: Record<string, unknown>
  enabled: boolean
}

export interface CollectionRun {
  id: string
  batchId: string
  itemId: string
  itemName: string
  accountId: string
  accountName: string
  executorAccountId: string | null
  status: 'queued' | 'running' | 'success' | 'failed' | 'login_required'
  message: string
  logText: string
  rawFileIds: string[]
  rowCounts: Record<string, number>
  parseErrors: { rowNumber?: number; message: string }[]
  startedAt: string | null
  finishedAt: string | null
}

export interface CollectionBatch {
  id: string
  period: string
  startedAt: string
  finishedAt: string | null
  runs: CollectionRun[]
}

export interface CollectionBatchSummary {
  id: string
  period: string
  startedAt: string
  finishedAt: string | null
  total: number
  succeeded: number
  failed: number
  loginRequired: number
}

export interface CollectionRunner {
  bindings(): CollectionBinding[]
  saveBinding(
    itemId: string,
    input: {
      categoryId: string | null
      accountIds: string[]
      params: Record<string, unknown>
      enabled: boolean
    },
  ): CollectionBinding
  run(input: { period: string }): Promise<{ batchId: string }>
  runItem(itemId: string, input: { period: string }): Promise<{ batchId: string }>
  latestRuns(): Record<string, CollectionRun | null>
  getBatch(batchId: string): CollectionBatch
  listBatches(limit?: number): CollectionBatchSummary[]
  retryRun(runId: string): Promise<{ runId: string }>
  cancelBatch(batchId: string): void
  whenIdle(): Promise<void>
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const MAX_LOG_LENGTH = 20000

const RUN_COLUMNS =
  'id, batch_id, item_id, account_id, account_name, executor_account_id, status, message, log_text, ' +
  'raw_file_ids_json, row_counts_json, parse_errors_json, started_at, finished_at'

interface BindingRow {
  item_id: string
  category_id: string | null
  account_ids_json: string
  params_json: string
  enabled: number
}

interface RunRow {
  id: string
  batch_id: string
  item_id: string
  account_id: string
  account_name: string
  executor_account_id: string | null
  status: string
  message: string
  log_text: string
  raw_file_ids_json: string
  row_counts_json: string
  parse_errors_json: string
  started_at: string | null
  finished_at: string | null
}

interface BatchRow {
  id: string
  period: string
  started_at: string
  finished_at: string | null
}

interface AccountRow {
  id: string
  name: string
  profile_dir_name: string
  category_id: string
}

interface QueueEntry {
  runId: string
  item: CollectionItem
  account: AccountRow
  profileAccount?: AccountRow
  params: Record<string, unknown>
}

interface WpsTarget {
  store: AccountRow
  executor: AccountRow
  params: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function appendMessage(base: string | undefined, suffix: string): string {
  return base ? `${base}；${suffix}` : suffix
}

function defaultParams(item: CollectionItem): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of item.paramFields) out[field.key] = field.default
  return out
}

function normalizeParams(item: CollectionItem, raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return defaultParams(item)
  const parsed = item.paramsSchema.safeParse(raw)
  if (parsed.success && isRecord(parsed.data)) return parsed.data
  return { ...raw }
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

function parseStringArray(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    return value.filter((entry): entry is string => typeof entry === 'string')
  } catch {
    return []
  }
}

function parseRowCounts(text: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(text)
    if (!isRecord(value)) return {}
    const out: Record<string, number> = {}
    for (const [key, count] of Object.entries(value)) {
      if (typeof count === 'number' && Number.isFinite(count)) out[key] = count
    }
    return out
  } catch {
    return {}
  }
}

function parseParseErrors(text: string): { rowNumber?: number; message: string }[] {
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    const out: { rowNumber?: number; message: string }[] = []
    for (const entry of value) {
      if (!isRecord(entry)) continue
      const item: { rowNumber?: number; message: string } = {
        message: typeof entry.message === 'string' ? entry.message : String(entry.message ?? ''),
      }
      if (typeof entry.rowNumber === 'number') item.rowNumber = entry.rowNumber
      out.push(item)
    }
    return out
  } catch {
    return []
  }
}

function buildLog(lines: string[], message: string): string {
  const all = [...lines]
  if (message && !all.includes(message)) all.push(message)
  return all
    .filter((line) => typeof line === 'string' && line !== '')
    .join('\n')
    .slice(0, MAX_LOG_LENGTH)
}

/** Validates every download before anything is imported (Ruling E). Returns the validated downloads or an error message. */
function validateDownloads(
  outDir: string,
  downloads: { path: string; name: string }[],
): { path: string; name: string }[] | string {
  const outResolved = resolve(outDir)
  const seen = new Set<string>()
  const validated: { path: string; name: string }[] = []
  for (const download of downloads) {
    if (!download || typeof download.path !== 'string') {
      return `下载路径超出输出目录：${String(download?.name ?? '')}`
    }
    const resolved = resolve(download.path)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    const rel = relative(outResolved, resolved)
    const inside =
      rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
    if (!inside) return `下载路径超出输出目录：${download.name}`
    if (!existsSync(resolved)) return `下载文件不存在：${download.name}`
    validated.push({ path: resolved, name: download.name })
  }
  return validated
}

export function createCollectionRunner(
  db: Db,
  deps: {
    registry: CollectionRegistry
    tmpRoot: string
    ingest: RawFileIngestor
    runScript: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
    autoRelogin?: (accountId: string) => Promise<LoginCheckResult>
    setLoginStatus?: (accountId: string, status: LoginStatus) => void
    wpsSpreadsheets?: Pick<WpsSpreadsheetService, 'list'>
    now?: () => Date
    newId?: () => string
  },
): CollectionRunner {
  const { registry, tmpRoot, ingest, runScript, autoRelogin, setLoginStatus } = deps
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID
  const wpsSpreadsheets = deps.wpsSpreadsheets ?? createWpsSpreadsheetService(db)

  let activeTask: Promise<void> | null = null
  let activeBatchId: string | null = null
  const cancelledBatches = new Set<string>()

  const itemNameOf = (itemId: string): string => {
    try {
      return registry.get(itemId).name
    } catch {
      return itemId
    }
  }

  const readBinding = (item: CollectionItem): CollectionBinding => {
    const row = db
      .prepare(
        'SELECT item_id, category_id, account_ids_json, params_json, enabled FROM collection_bindings WHERE item_id = ?',
      )
      .get(item.id) as BindingRow | undefined
    if (!row) {
      return {
        itemId: item.id,
        categoryId: null,
        accountIds: [],
        params: defaultParams(item),
        enabled: true,
      }
    }
    return {
      itemId: item.id,
      categoryId: row.category_id ?? null,
      accountIds: parseStringArray(row.account_ids_json),
      params: normalizeParams(item, parseJsonObject(row.params_json)),
      enabled: Number(row.enabled) === 1,
    }
  }

  const bindings = (): CollectionBinding[] => registry.list().map(readBinding)

  const saveBinding: CollectionRunner['saveBinding'] = (itemId, input) => {
    const item = registry.get(itemId)
    const parsed = item.paramsSchema.parse(input.params)
    const params: Record<string, unknown> = isRecord(parsed) ? parsed : {}

    const accountIds: string[] = []
    const seen = new Set<string>()
    for (const id of input.accountIds ?? []) {
      if (seen.has(id)) continue
      seen.add(id)
      accountIds.push(id)
    }

    const categoryId = input.categoryId ?? null
    if (categoryId !== null) {
      const category = db.prepare('SELECT id FROM account_categories WHERE id = ?').get(categoryId)
      if (!category) throw new Error(`分类不存在：${categoryId}`)
    }
    for (const accountId of accountIds) {
      const account = db
        .prepare('SELECT id, category_id FROM accounts WHERE id = ?')
        .get(accountId) as { id: string; category_id: string } | undefined
      if (!account || categoryId === null || account.category_id !== categoryId) {
        throw new Error(`账号不属于该分类：${accountId}`)
      }
    }

    const enabled = Boolean(input.enabled)
    db.prepare(
      `INSERT INTO collection_bindings
         (item_id, category_id, account_ids_json, params_json, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_id) DO UPDATE SET
         category_id = excluded.category_id,
         account_ids_json = excluded.account_ids_json,
         params_json = excluded.params_json,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    ).run(
      itemId,
      categoryId,
      JSON.stringify(accountIds),
      JSON.stringify(params),
      enabled ? 1 : 0,
      now().toISOString(),
    )

    return { itemId, categoryId, accountIds, params, enabled }
  }

  const mapRun = (row: RunRow): CollectionRun => ({
    id: row.id,
    batchId: row.batch_id,
    itemId: row.item_id,
    itemName: itemNameOf(row.item_id),
    accountId: row.account_id,
    accountName: row.account_name,
    executorAccountId: row.executor_account_id ?? null,
    status: row.status as CollectionRun['status'],
    message: row.message ?? '',
    logText: row.log_text ?? '',
    rawFileIds: parseStringArray(row.raw_file_ids_json),
    rowCounts: parseRowCounts(row.row_counts_json),
    parseErrors: parseParseErrors(row.parse_errors_json),
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
  })

  const getBatch = (batchId: string): CollectionBatch => {
    const batch = db
      .prepare('SELECT id, period, started_at, finished_at FROM collection_batches WHERE id = ?')
      .get(batchId) as BatchRow | undefined
    if (!batch) throw new Error(`采集批次不存在：${batchId}`)
    const rows = db
      .prepare(`SELECT ${RUN_COLUMNS} FROM collection_runs WHERE batch_id = ? ORDER BY rowid`)
      .all(batchId) as unknown as RunRow[]
    return {
      id: batch.id,
      period: batch.period,
      startedAt: batch.started_at,
      finishedAt: batch.finished_at ?? null,
      runs: rows.map(mapRun),
    }
  }

  const listBatches = (limit = 20): CollectionBatchSummary[] => {
    const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 20
    const rows = db
      .prepare(
        `SELECT b.id AS id, b.period AS period, b.started_at AS started_at, b.finished_at AS finished_at,
           (SELECT COUNT(*) FROM collection_runs r WHERE r.batch_id = b.id) AS total,
           (SELECT COUNT(*) FROM collection_runs r WHERE r.batch_id = b.id AND r.status = 'success') AS succeeded,
           (SELECT COUNT(*) FROM collection_runs r WHERE r.batch_id = b.id AND r.status = 'failed') AS failed,
           (SELECT COUNT(*) FROM collection_runs r WHERE r.batch_id = b.id AND r.status = 'login_required') AS login_required
         FROM collection_batches b
         ORDER BY b.started_at DESC, b.rowid DESC
         LIMIT ?`,
      )
      .all(safeLimit) as unknown as Array<{
      id: string
      period: string
      started_at: string
      finished_at: string | null
      total: number
      succeeded: number
      failed: number
      login_required: number
    }>
    return rows.map((row) => ({
      id: row.id,
      period: row.period,
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? null,
      total: Number(row.total),
      succeeded: Number(row.succeeded),
      failed: Number(row.failed),
      loginRequired: Number(row.login_required),
    }))
  }

  const loadFields = (accountId: string): Record<string, string> => {
    const rows = db
      .prepare(
        `SELECT f.key AS key, v.value AS value
         FROM account_field_values v
         JOIN category_fields f ON f.id = v.field_id
         WHERE v.account_id = ? AND v.value <> ''
         ORDER BY f.sort_order, f.key`,
      )
      .all(accountId) as unknown as Array<{ key: string; value: string }>
    const out: Record<string, string> = {}
    for (const row of rows) out[row.key] = row.value
    return out
  }

  const loadLinks = (accountId: string): ScriptContext['links'] => {
    const rows = db
      .prepare(
        `SELECT l.relation_id AS relation_id, r.name AS relation_name, a.id AS id, a.name AS name
         FROM account_links l
         JOIN category_relations r ON r.id = l.relation_id
         JOIN accounts a ON a.id = l.to_account_id
         WHERE l.from_account_id = ?
         ORDER BY r.created_at, r.rowid, l.rowid`,
      )
      .all(accountId) as unknown as Array<{
      relation_id: string
      relation_name: string
      id: string
      name: string
    }>
    const groups = new Map<string, ScriptContext['links'][number]>()
    for (const row of rows) {
      let group = groups.get(row.relation_id)
      if (!group) {
        group = { relationId: row.relation_id, relationName: row.relation_name, accounts: [] }
        groups.set(row.relation_id, group)
      }
      group.accounts.push({ id: row.id, name: row.name, fields: loadFields(row.id) })
    }
    return [...groups.values()]
  }

  const resolveAccounts = (binding: CollectionBinding): AccountRow[] => {
    if (binding.categoryId === null) return []
    if (binding.accountIds.length > 0) {
      const stmt = db.prepare(
        'SELECT id, name, profile_dir_name, category_id FROM accounts WHERE id = ?',
      )
      const accounts: AccountRow[] = []
      for (const id of binding.accountIds) {
        const row = stmt.get(id) as AccountRow | undefined
        if (row && row.category_id === binding.categoryId) accounts.push(row)
      }
      return accounts
    }
    return db
      .prepare(
        'SELECT id, name, profile_dir_name, category_id FROM accounts WHERE category_id = ? ORDER BY name, id',
      )
      .all(binding.categoryId) as unknown as AccountRow[]
  }

  const insertImmediateFailedRun = (
    batchId: string,
    item: CollectionItem,
    message: string,
  ): void => {
    const ts = now().toISOString()
    db.prepare(
      `INSERT INTO collection_runs
         (id, batch_id, item_id, account_id, account_name, executor_account_id, status, message, log_text,
          raw_file_ids_json, row_counts_json, parse_errors_json, started_at, finished_at)
       VALUES (?, ?, ?, '', '', NULL, 'failed', ?, ?, '[]', '{}', '[]', ?, ?)`,
    ).run(newId(), batchId, item.id, message, message, ts, ts)
  }

  const finalizeRun = (
    runId: string,
    status: CollectionRun['status'],
    message: string,
    logLines: string[],
    rawFileIds: string[],
    rowCounts: Record<string, number>,
    parseErrors: { rowNumber?: number; message: string }[],
  ): void => {
    const ts = now().toISOString()
    db.prepare(
      `UPDATE collection_runs
       SET status = ?, message = ?, log_text = ?, raw_file_ids_json = ?, row_counts_json = ?,
           parse_errors_json = ?, finished_at = ?
       WHERE id = ?`,
    ).run(
      status,
      message,
      buildLog(logLines, message),
      JSON.stringify(rawFileIds),
      JSON.stringify(rowCounts),
      JSON.stringify(parseErrors),
      ts,
      runId,
    )
  }

  const ingestDownload = async (
    item: CollectionItem,
    download: { path: string; name: string },
    period: string,
    account: { id: string; name: string },
    params: Record<string, unknown>,
    logLines: string[],
    rowCounts: Record<string, number>,
    parseErrors: { rowNumber?: number; message: string }[],
    rawFileIds: string[],
  ): Promise<string | null> => {
    let result
    try {
      result = await ingest({
        itemId: item.id,
        period,
        accountId: account.id,
        accountName: account.name,
        params,
        filePath: download.path,
        fileName: download.name,
      })
    } catch (err) {
      return `入库失败：${errorMessage(err)}`
    }
    rawFileIds.push(result.rawFile.id)
    parseErrors.push(...result.parseErrors)
    if (result.failure) return result.failure
    rowCounts[item.id] = (rowCounts[item.id] ?? 0) + result.rowCount
    logLines.push(
      `数据表 ${result.tableName} 写入 ${result.rowCount} 行（${result.columnCount} 个字段）`,
    )
    return null
  }

  const executeRun = async (entry: QueueEntry, period: string): Promise<void> => {
    const { runId, item, account } = entry
    // A run cancelled while still queued was already marked failed by cancelBatch.
    const current = db.prepare('SELECT status FROM collection_runs WHERE id = ?').get(runId) as
      | { status: string }
      | undefined
    if (!current || current.status !== 'queued') return

    const startedAt = now().toISOString()
    db.prepare("UPDATE collection_runs SET status = 'running', started_at = ? WHERE id = ?").run(
      startedAt,
      runId,
    )

    const runDir = join(tmpRoot, runId)
    const outDir = runDir.replace(/\\/g, '/')
    const params = { ...entry.params, period }
    const logLines: string[] = []
    const rawFileIds: string[] = []
    const rowCounts: Record<string, number> = {}
    const parseErrors: { rowNumber?: number; message: string }[] = []
    let status: CollectionRun['status'] = 'failed'
    let message = ''
    let executorId = account.id

    try {
      mkdirSync(runDir, { recursive: true })
      const executor = entry.profileAccount ?? account
      executorId = executor.id
      const ctx: ScriptContext = {
        itemId: item.id,
        runId,
        accountId: account.id,
        accountName: account.name,
        profileDirName: executor.profile_dir_name,
        params,
        fields: loadFields(executor.id),
        links: loadLinks(executor.id),
        outDir,
        taskSpaceName: 'wb-' + item.id + '-' + runId.slice(0, 8),
      }

      const runOnce = async (): Promise<ScriptResult> => {
        try {
          return await runScript(item, ctx)
        } catch (err) {
          return { status: 'failed', message: errorMessage(err), downloads: [] }
        }
      }

      let result = await runOnce()
      if (result.status === 'login_required' && autoRelogin) {
        logLines.push('检测到登录失效，正在尝试使用密码工具箱自动登录')
        try {
          const login = await autoRelogin(executorId)
          if (login.outcome === 'auto_login_success') {
            logLines.push('自动登录成功，重新执行采集')
            rmSync(runDir, { recursive: true, force: true })
            mkdirSync(runDir, { recursive: true })
            result = await runOnce()
            if (result.status === 'login_required') {
              result = {
                ...result,
                message: appendMessage(result.message, '自动登录后仍未登录'),
              }
              setLoginStatus?.(executorId, 'expired')
            }
          } else {
            const reason = `自动登录未成功：${login.message}`
            logLines.push(reason)
            result = { ...result, message: appendMessage(result.message, reason) }
          }
        } catch (err) {
          const reason = `自动登录失败：${errorMessage(err)}`
          logLines.push(reason)
          result = { ...result, message: appendMessage(result.message, reason) }
        }
      }
      if (result.message) logLines.push(result.message)

      if (result.status === 'ok') {
        const downloads = Array.isArray(result.downloads) ? result.downloads : []
        const validated = validateDownloads(outDir, downloads)
        if (typeof validated === 'string') {
          status = 'failed'
          message = validated
        } else {
          let failure: string | null = null
          for (const download of validated) {
            const parseFailure = await ingestDownload(
              item,
              download,
              period,
              account,
              params,
              logLines,
              rowCounts,
              parseErrors,
              rawFileIds,
            )
            if (parseFailure) failure ??= parseFailure
          }
          if (failure) {
            status = 'failed'
            message = failure
          } else {
            status = 'success'
            message = result.message ?? ''
            setLoginStatus?.(executorId, 'ready')
          }
        }
      } else if (result.status === 'login_required' || result.status === 'failed') {
        status = result.status
        message = result.message ?? ''
      } else {
        status = 'failed'
        message = `脚本返回未知状态：${String((result as { status?: unknown }).status)}`
      }
    } catch (err) {
      status = 'failed'
      message = errorMessage(err)
    } finally {
      try {
        rmSync(runDir, { recursive: true, force: true })
      } catch {
        // Cleanup failure must not mask the run outcome.
      }
    }

    finalizeRun(runId, status, message, logLines, rawFileIds, rowCounts, parseErrors)
  }

  const startTask = (work: () => Promise<void>): Promise<void> => {
    let task!: Promise<void>
    task = (async () => {
      try {
        await work()
      } finally {
        if (activeTask === task) activeTask = null
      }
    })()
    activeTask = task
    return task
  }

  const executeQueue = async (batchId: string, period: string, queue: QueueEntry[]): Promise<void> => {
    activeBatchId = batchId
    try {
      for (const entry of queue) {
        if (cancelledBatches.has(batchId)) {
          db.prepare(
            "UPDATE collection_runs SET status = 'failed', message = '已取消', finished_at = ? WHERE id = ? AND status = 'queued'",
          ).run(now().toISOString(), entry.runId)
          continue
        }
        try {
          await executeRun(entry, period)
        } catch (err) {
          finalizeRun(entry.runId, 'failed', errorMessage(err), [], [], {}, [])
        }
      }
    } finally {
      activeBatchId = null
      cancelledBatches.delete(batchId)
      db.prepare('UPDATE collection_batches SET finished_at = ? WHERE id = ?').run(
        now().toISOString(),
        batchId,
      )
    }
  }

  const validatePeriod = (period: unknown): string => {
    if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
      throw new Error(`无效的账期：${String(period)}`)
    }
    return period
  }

  const insertQueuedRun = (
    batchId: string,
    item: CollectionItem,
    account: AccountRow,
    executorAccountId: string | null = null,
  ): string => {
    const runId = newId()
    db.prepare(
      `INSERT INTO collection_runs
         (id, batch_id, item_id, account_id, account_name, executor_account_id, status, message, log_text,
          raw_file_ids_json, row_counts_json, parse_errors_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', '[]', '{}', '[]', NULL, NULL)`,
    ).run(runId, batchId, item.id, account.id, account.name, executorAccountId)
    return runId
  }

  const resolveWpsTargets = (
    item: CollectionItem,
    binding: CollectionBinding,
  ): { targets: WpsTarget[]; failures: { spreadsheetId: string; message: string }[] } => {
    const parsed = item.paramsSchema.safeParse(binding.params)
    if (!parsed.success) throw new Error('请先配置 WPS 采购登记表格映射')
    const tables = (parsed.data as { tables?: unknown }).tables
    if (!Array.isArray(tables) || tables.length === 0) {
      throw new Error('请先配置 WPS 采购登记表格映射')
    }
    const executor = db
      .prepare('SELECT id, name, profile_dir_name, category_id FROM accounts WHERE id = ?')
      .get(WPS_ACCOUNT_ID) as AccountRow | undefined
    if (!executor) throw new Error('内置 WPS 账号不存在')
    const spreadsheetById = new Map(wpsSpreadsheets.list().map((row) => [row.id, row]))
    const storeStmt = db.prepare(
      'SELECT id, name, profile_dir_name, category_id FROM accounts WHERE id = ?',
    )
    const targets: WpsTarget[] = []
    const failures: { spreadsheetId: string; message: string }[] = []
    for (const raw of tables) {
      const table = raw as {
        spreadsheetId: string
        sheetName: string
        headerRow: number
        columns: Record<string, string>
      }
      const spreadsheet = spreadsheetById.get(table.spreadsheetId)
      if (!spreadsheet) {
        failures.push({
          spreadsheetId: table.spreadsheetId,
          message: '在线表格绑定不存在或已删除：' + table.spreadsheetId,
        })
        continue
      }
      const store = storeStmt.get(spreadsheet.storeAccountId) as AccountRow | undefined
      if (!store) {
        failures.push({
          spreadsheetId: table.spreadsheetId,
          message: '店铺账号不存在：' + spreadsheet.storeAccountId,
        })
        continue
      }
      targets.push({
        store,
        executor,
        params: {
          url: spreadsheet.url,
          sheetName: table.sheetName,
          headerRow: table.headerRow,
          columns: table.columns,
          storeAccountId: store.id,
          storeName: store.name,
        },
      })
    }
    return { targets, failures }
  }

  const run: CollectionRunner['run'] = async (input) => {
    const period = validatePeriod(input?.period)
    if (activeTask) throw new Error('已有采集任务正在运行')

    const batchId = newId()
    const startedAt = now().toISOString()
    const queue: QueueEntry[] = []

    transaction(db, () => {
      db.prepare(
        'INSERT INTO collection_batches (id, period, started_at, finished_at) VALUES (?, ?, ?, NULL)',
      ).run(batchId, period, startedAt)

      for (const item of registry.list()) {
        const binding = readBinding(item)
        if (!binding.enabled) continue
        if (item.id === WPS_PURCHASE_ITEM_ID) {
          let resolved: ReturnType<typeof resolveWpsTargets>
          try {
            resolved = resolveWpsTargets(item, binding)
          } catch (err) {
            insertImmediateFailedRun(batchId, item, errorMessage(err))
            continue
          }
          for (const failure of resolved.failures) {
            insertImmediateFailedRun(batchId, item, failure.message)
          }
          for (const target of resolved.targets) {
            const runId = insertQueuedRun(batchId, item, target.store, WPS_ACCOUNT_ID)
            queue.push({
              runId,
              item,
              account: target.store,
              profileAccount: target.executor,
              params: target.params,
            })
          }
          continue
        }
        if (binding.categoryId === null) {
          insertImmediateFailedRun(batchId, item, '未绑定账号分类')
          continue
        }
        const accounts = resolveAccounts(binding)
        if (accounts.length === 0) {
          insertImmediateFailedRun(batchId, item, '该分类下没有账号')
          continue
        }
        const params = normalizeParams(item, binding.params)
        for (const account of accounts) {
          const runId = insertQueuedRun(batchId, item, account)
          queue.push({ runId, item, account, params })
        }
      }
    })

    startTask(() => executeQueue(batchId, period, queue))
    return { batchId }
  }

  const runItem: CollectionRunner['runItem'] = async (itemId, input) => {
    const item = registry.get(itemId)
    const period = validatePeriod(input?.period)
    if (activeTask) throw new Error('已有采集任务正在运行')

    const binding = readBinding(item)
    if (item.id === WPS_PURCHASE_ITEM_ID) {
      const resolved = resolveWpsTargets(item, binding)
      if (resolved.failures.length > 0) throw new Error(resolved.failures[0].message)
      const targets = resolved.targets
      const batchId = newId()
      const startedAt = now().toISOString()
      const queue: QueueEntry[] = []
      transaction(db, () => {
        db.prepare(
          'INSERT INTO collection_batches (id, period, started_at, finished_at) VALUES (?, ?, ?, NULL)',
        ).run(batchId, period, startedAt)
        for (const target of targets) {
          const runId = insertQueuedRun(batchId, item, target.store, WPS_ACCOUNT_ID)
          queue.push({
            runId,
            item,
            account: target.store,
            profileAccount: target.executor,
            params: target.params,
          })
        }
      })
      startTask(() => executeQueue(batchId, period, queue))
      return { batchId }
    }
    if (binding.categoryId === null) throw new Error('请先配置账号分类')
    const accounts = resolveAccounts(binding)
    if (accounts.length === 0) throw new Error('该分类下没有账号')
    const params = normalizeParams(item, binding.params)

    const batchId = newId()
    const startedAt = now().toISOString()
    const queue: QueueEntry[] = []
    transaction(db, () => {
      db.prepare(
        'INSERT INTO collection_batches (id, period, started_at, finished_at) VALUES (?, ?, ?, NULL)',
      ).run(batchId, period, startedAt)
      for (const account of accounts) {
        const runId = insertQueuedRun(batchId, item, account)
        queue.push({ runId, item, account, params })
      }
    })

    startTask(() => executeQueue(batchId, period, queue))
    return { batchId }
  }

  const latestRuns: CollectionRunner['latestRuns'] = () => {
    const out: Record<string, CollectionRun | null> = {}
    const stmt = db.prepare(
      `SELECT ${RUN_COLUMNS} FROM collection_runs WHERE item_id = ? ORDER BY rowid DESC LIMIT 1`,
    )
    for (const item of registry.list()) {
      const row = stmt.get(item.id) as RunRow | undefined
      out[item.id] = row ? mapRun(row) : null
    }
    return out
  }

  const retryRun: CollectionRunner['retryRun'] = async (runId) => {
    const old = db
      .prepare(
        'SELECT id, batch_id, item_id, account_id, account_name, executor_account_id FROM collection_runs WHERE id = ?',
      )
      .get(runId) as
      | {
          id: string
          batch_id: string
          item_id: string
          account_id: string
          account_name: string
          executor_account_id: string | null
        }
      | undefined
    if (!old) throw new Error(`采集记录不存在：${runId}`)
    if (activeTask) throw new Error('已有采集任务正在运行')

    const item = registry.get(old.item_id)
    const batch = db
      .prepare('SELECT period FROM collection_batches WHERE id = ?')
      .get(old.batch_id) as { period: string } | undefined
    if (!batch) throw new Error(`采集批次不存在：${old.batch_id}`)
    const binding = readBinding(item)
    let account: AccountRow | undefined
    let profileAccount: AccountRow | undefined
    let params: Record<string, unknown>
    let executorAccountId: string | null = old.executor_account_id ?? null
    if (item.id === WPS_PURCHASE_ITEM_ID) {
      const target = resolveWpsTargets(item, binding).targets.find(
        (entry) => entry.store.id === old.account_id,
      )
      if (!target) throw new Error('在线表格绑定不存在或已删除，请重新配置')
      account = target.store
      profileAccount = target.executor
      params = target.params
      executorAccountId = WPS_ACCOUNT_ID
    } else {
      account = db
        .prepare('SELECT id, name, profile_dir_name, category_id FROM accounts WHERE id = ?')
        .get(old.account_id) as AccountRow | undefined
      if (!account) throw new Error(`账号不存在：${old.account_id}`)
      params = normalizeParams(item, binding.params)
    }
    const newRunId = newId()
    db.prepare(
      `INSERT INTO collection_runs
         (id, batch_id, item_id, account_id, account_name, executor_account_id, status, message, log_text,
          raw_file_ids_json, row_counts_json, parse_errors_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', '[]', '{}', '[]', NULL, NULL)`,
    ).run(newRunId, old.batch_id, item.id, account.id, account.name, executorAccountId)
    db.prepare('UPDATE collection_batches SET finished_at = NULL WHERE id = ?').run(old.batch_id)

    const entry: QueueEntry = { runId: newRunId, item, account, profileAccount, params }
    startTask(async () => {
      try {
        await executeRun(entry, batch.period)
      } finally {
        db.prepare('UPDATE collection_batches SET finished_at = ? WHERE id = ?').run(
          now().toISOString(),
          old.batch_id,
        )
      }
    })
    return { runId: newRunId }
  }

  const cancelBatch = (batchId: string): void => {
    cancelledBatches.add(batchId)
    const ts = now().toISOString()
    db.prepare(
      "UPDATE collection_runs SET status = 'failed', message = '已取消', finished_at = ? WHERE batch_id = ? AND status = 'queued'",
    ).run(ts, batchId)
    if (activeBatchId !== batchId) {
      db.prepare(
        'UPDATE collection_batches SET finished_at = ? WHERE id = ? AND finished_at IS NULL',
      ).run(ts, batchId)
    }
  }

  const whenIdle = (): Promise<void> => activeTask ?? Promise.resolve()

  return {
    bindings,
    saveBinding,
    run,
    runItem,
    latestRuns,
    getBatch,
    listBatches,
    retryRun,
    cancelBatch,
    whenIdle,
  }
}
