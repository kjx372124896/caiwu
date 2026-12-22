import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, rmSync } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { parseExportFields } from '../collection/items/jstExportConfig'
import type { CollectionRegistry } from '../collection/registry'
import { parseJsonRows } from '../collection/rowParsing'
import type { CollectionItem } from '../collection/types'
import { type Db, transaction } from '../db/database'
import {
  decodeAlipayBillBytes,
  parseAlipayBillCsv,
  type ParsedAlipayBill,
} from '../imports/alipayBill'
import { getManualDataset, MANUAL_BILL_ACCOUNT_NAME_COLUMN } from '../imports/manualDatasets'
import { readSheetRows } from '../imports/sheet'
import { getBillAccountMapping } from './accountMappings'
import { assertSafePathSegment, isPathInside, PERIOD_RE, safeFileName } from './pathSafety'
import { writeCollectionRows } from './tables'

export interface RawFileRecord {
  id: string
  path: string
  sha256: string
  source: string
  period: string
  ownerType: 'account'
  ownerId: string
  ownerName: string
  batchId: string
  isCurrent: boolean
  parseStatus: 'pending' | 'done' | 'failed'
  importedAt: string
}

export interface IngestRawFileInput {
  itemId: string
  period: string
  accountId: string
  accountName: string
  params: Record<string, unknown>
  filePath: string
  fileName: string
}

export interface IngestRawFileResult {
  rawFile: RawFileRecord
  parseStatus: 'pending' | 'done' | 'failed'
  rowCount: number
  parseErrors: { rowNumber?: number; message: string }[]
  failure: string | null
  tableName: string
  columnCount: number
}

export type RawFileIngestor = (input: IngestRawFileInput) => Promise<IngestRawFileResult>

export interface IngestDeps {
  dataDir: string
  now?: () => Date
  newId?: () => string
}

interface RawFileRow {
  编号: string
  存储路径: string
  哈希: string
  来源: string
  账期: string
  所属类型: string
  所属编号: string
  所属名称: string
  版本批次编号: string
  是否当前: number | boolean
  解析状态: string
  采集时间: Date | string
}

const RAW_FILE_COLUMNS =
  '"编号","存储路径","哈希","来源","账期","所属类型","所属编号","所属名称","版本批次编号","是否当前","解析状态","采集时间"'

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapRawFile(row: RawFileRow): RawFileRecord {
  return {
    id: row.编号,
    path: row.存储路径,
    sha256: row.哈希,
    source: row.来源,
    period: row.账期,
    ownerType: row.所属类型 as 'account',
    ownerId: row.所属编号,
    ownerName: row.所属名称,
    batchId: row.版本批次编号,
    isCurrent: Boolean(row.是否当前),
    parseStatus: row.解析状态 as RawFileRecord['parseStatus'],
    importedAt: toIso(row.采集时间),
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

function findRawFile(
  db: Db,
  key: { source: string; period: string; ownerType: string; ownerId: string; sha256: string },
): RawFileRecord | null {
  const row = db
    .prepare(
      `SELECT ${RAW_FILE_COLUMNS} FROM "原始文件"
        WHERE "来源" = ? AND "账期" = ? AND "所属类型" = ? AND "所属编号" = ? AND "哈希" = ?`,
    )
    .get(key.source, key.period, key.ownerType, key.ownerId, key.sha256) as unknown as
    | RawFileRow
    | undefined
  return row ? mapRawFile(row) : null
}

function resolveStoredRawFilePath(dataDir: string, storedPath: string): string {
  const root = resolve(dataDir)
  const absolutePath = resolve(root, ...storedPath.split('/'))
  if (!isPathInside(root, absolutePath)) throw new Error('原始文件路径超出数据目录')
  return absolutePath
}

function markParseStatus(db: Db, id: string, status: 'done' | 'failed'): void {
  db.prepare(`UPDATE "原始文件" SET "解析状态" = ? WHERE "编号" = ?`).run(status, id)
}

async function parseRowsFromFile(
  item: CollectionItem,
  input: { params: Record<string, unknown>; filePath: string; fileName: string },
): Promise<{ rows: Record<string, unknown>[]; parseErrors: { rowNumber?: number; message: string }[] }> {
  const ext = extname(input.fileName || input.filePath).toLowerCase()
  if (ext === '.json') {
    const text = await readFile(input.filePath, 'utf8')
    const parsed = parseJsonRows(text)
    return { rows: parsed.rows, parseErrors: parsed.errors }
  }
  if (ext === '.xlsx') {
    const sheetRows = await readSheetRows(input.filePath)
    const rows = sheetRows.filter((row) => Object.values(row).some((value) => value !== null))
    if (item.paramFields.some((field) => field.key === 'exportFields') && rows.length > 0) {
      const parsedParams = item.paramsSchema.parse(input.params) as { exportFields?: unknown }
      const expectedFields = parseExportFields(
        typeof parsedParams.exportFields === 'string' ? parsedParams.exportFields : '',
      )
      const headerKeys = Object.keys(rows[0] ?? {})
      const missing = expectedFields.filter((field) => !headerKeys.includes(field))
      if (missing.length > 0) {
        throw new Error(`导出文件列与配置的导出字段不一致：缺少 ${missing.join('、')}`)
      }
    }
    return { rows: rows as Record<string, unknown>[], parseErrors: [] }
  }
  throw new Error(`不支持的文件格式：${ext || '未知'}`)
}

interface IngestResolvedItem {
  id: string
  tableName: string
  tableTitle: string
  fixedColumns?: string[]
}

interface IngestResolvedInput {
  sourceFile: string
  fileName?: string
  source: string
  period: string
  ownerType: 'account'
  ownerId: string
  ownerName: string
  uploadUserId: string | null
}

type ParseResolvedFile = (
  filePath: string,
  fileName: string,
) => Promise<{
  rows: Record<string, unknown>[]
  parseErrors: { rowNumber?: number; message: string }[]
}>

function validateIngestInput(input: IngestRawFileInput): void {
  if (!PERIOD_RE.test(input.period)) {
    throw new Error(`Invalid period "${input.period}": expected YYYY-MM`)
  }
  if (!input.filePath) throw new Error('filePath is required')
  if (typeof input.accountId !== 'string' || !input.accountId.trim()) {
    throw new Error('accountId is required')
  }
  if (typeof input.itemId !== 'string' || !input.itemId.trim()) {
    throw new Error('itemId is required')
  }
  assertSafePathSegment(input.itemId, 'itemId')
  assertSafePathSegment(input.accountId, 'accountId')
}

function validateResolvedInput(input: IngestResolvedInput): void {
  if (!PERIOD_RE.test(input.period)) {
    throw new Error(`Invalid period "${input.period}": expected YYYY-MM`)
  }
  if (!input.sourceFile) throw new Error('sourceFile is required')
  if (typeof input.ownerId !== 'string' || !input.ownerId.trim()) {
    throw new Error('ownerId is required')
  }
  if (typeof input.source !== 'string' || !input.source.trim()) {
    throw new Error('source is required')
  }
  if (input.ownerType !== 'account') {
    throw new Error(`Invalid ownerType "${String(input.ownerType)}"`)
  }
  assertSafePathSegment(input.source, 'source')
  assertSafePathSegment(input.ownerId, 'ownerId')
}

async function ingestResolvedFile(
  db: Db,
  item: IngestResolvedItem,
  input: IngestResolvedInput,
  deps: IngestDeps,
  parseFile: ParseResolvedFile,
): Promise<IngestRawFileResult> {
  validateResolvedInput(input)

  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID
  const dataDir = deps.dataDir

  const sha256 = await hashFile(input.sourceFile)

  let rawFile = findRawFile(db, {
    source: input.source,
    period: input.period,
    ownerType: input.ownerType,
    ownerId: input.ownerId,
    sha256,
  })

  if (!rawFile) {
    const rowId = newId()
    const ms = now().getTime()
    const fileName = safeFileName(input.fileName || input.sourceFile)
    const relativePath = [
      'raw',
      input.period,
      input.source,
      `account-${input.ownerId}`,
      `${ms}-${rowId.slice(0, 8)}-${fileName}`,
    ].join('/')
    const dest = join(dataDir, ...relativePath.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    await copyFile(input.sourceFile, dest)
    const importedAt = now().toISOString()
    try {
      transaction(db, () => {
        db.prepare(
          `UPDATE "原始文件" SET "是否当前" = 0
            WHERE "来源" = ? AND "账期" = ? AND "所属类型" = ? AND "所属编号" = ? AND "是否当前" = 1`,
        ).run(input.source, input.period, input.ownerType, input.ownerId)
        db.prepare(
          `INSERT INTO "原始文件"
             ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
              "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
           VALUES (?,?,?,?,?,?,?,?,?,?,1,'pending',?,?)`,
        ).run(
          rowId,
          relativePath,
          fileName,
          sha256,
          input.source,
          input.period,
          input.ownerType,
          input.ownerId,
          input.ownerName ?? '',
          newId(),
          importedAt,
          input.uploadUserId,
        )
      })
    } catch (err) {
      rmSync(dest, { force: true })
      throw err
    }
    rawFile = {
      id: rowId,
      path: relativePath,
      sha256,
      source: input.source,
      period: input.period,
      ownerType: input.ownerType,
      ownerId: input.ownerId,
      ownerName: input.ownerName ?? '',
      batchId: '',
      isCurrent: true,
      parseStatus: 'pending',
      importedAt,
    }
    // Reload to get the persisted version batch id and normalized timestamp.
    rawFile =
      findRawFile(db, {
        source: input.source,
        period: input.period,
        ownerType: input.ownerType,
        ownerId: input.ownerId,
        sha256,
      }) ?? rawFile
  }

  const filePath = resolveStoredRawFilePath(dataDir, rawFile.path)

  if (!rawFile.isCurrent) {
    const matchedId = rawFile.id
    transaction(db, () => {
      db.prepare(
        `UPDATE "原始文件" SET "是否当前" = 0
          WHERE "来源" = ? AND "账期" = ? AND "所属类型" = ? AND "所属编号" = ? AND "是否当前" = 1`,
      ).run(input.source, input.period, input.ownerType, input.ownerId)
      db.prepare(`UPDATE "原始文件" SET "是否当前" = 1 WHERE "编号" = ?`).run(matchedId)
    })
    rawFile = { ...rawFile, isCurrent: true }
  }

  if (!existsSync(filePath)) {
    mkdirSync(dirname(filePath), { recursive: true })
    await copyFile(input.sourceFile, filePath)
  }

  let rows: Record<string, unknown>[] = []
  let parseErrors: { rowNumber?: number; message: string }[] = []
  try {
    const parsed = await parseFile(filePath, rawFile.path)
    rows = parsed.rows
    parseErrors = parsed.parseErrors
  } catch (err) {
    markParseStatus(db, rawFile.id, 'failed')
    return {
      rawFile: { ...rawFile, parseStatus: 'failed' },
      parseStatus: 'failed',
      rowCount: 0,
      parseErrors,
      failure: `解析失败：${errorMessage(err)}`,
      tableName: item.tableName,
      columnCount: 0,
    }
  }

  try {
    const meta = writeCollectionRows(db, {
      itemId: item.id,
      tableName: item.tableName,
      title: item.tableTitle,
      rawFileId: rawFile.id,
      accountId: input.ownerId,
      period: input.period,
      rows,
      fixedColumns: item.fixedColumns,
      now: now().toISOString(),
    })
    markParseStatus(db, rawFile.id, 'done')
    return {
      rawFile: { ...rawFile, parseStatus: 'done' },
      parseStatus: 'done',
      rowCount: rows.length,
      parseErrors,
      failure: null,
      tableName: meta.tableName,
      columnCount: meta.columns.length,
    }
  } catch (err) {
    markParseStatus(db, rawFile.id, 'failed')
    return {
      rawFile: { ...rawFile, parseStatus: 'failed' },
      parseStatus: 'failed',
      rowCount: 0,
      parseErrors,
      failure: `解析失败：${errorMessage(err)}`,
      tableName: item.tableName,
      columnCount: 0,
    }
  }
}

export async function importRawFileAndIngest(
  db: Db,
  registry: CollectionRegistry,
  input: IngestRawFileInput,
  deps: IngestDeps,
): Promise<IngestRawFileResult> {
  validateIngestInput(input)
  let item: CollectionItem
  try {
    item = registry.get(input.itemId)
  } catch (err) {
    throw new Error(errorMessage(err))
  }
  return ingestResolvedFile(
    db,
    item,
    {
      sourceFile: input.filePath,
      fileName: input.fileName,
      source: input.itemId,
      period: input.period,
      ownerType: 'account',
      ownerId: input.accountId,
      ownerName: input.accountName,
      uploadUserId: null,
    },
    deps,
    (filePath, fileName) =>
      parseRowsFromFile(item, { params: input.params, filePath, fileName }),
  )
}

export async function importManualBillAndIngest(
  db: Db,
  input: { datasetId: string; filePath: string; fileName: string },
  deps: IngestDeps,
): Promise<IngestRawFileResult> {
  const dataset = getManualDataset(input.datasetId)
  if (!dataset) throw new Error(`未知的手动导入数据表：${String(input.datasetId)}`)
  if (!input.filePath) throw new Error('filePath is required')
  let parsed: ParsedAlipayBill
  try {
    const bytes = await readFile(input.filePath)
    parsed = parseAlipayBillCsv(decodeAlipayBillBytes(bytes), input.fileName)
  } catch (err) {
    throw new Error(errorMessage(err))
  }
  const mapping = getBillAccountMapping(db, dataset.id, parsed.accountId)
  if (!mapping) {
    throw new Error(
      `账单账号 ${parsed.accountId} 未配置账号映射，请先点击「账号映射」配置后再导入`,
    )
  }
  const rows = parsed.rows.map((row) => ({
    [MANUAL_BILL_ACCOUNT_NAME_COLUMN]: mapping.accountName,
    ...row,
  }))
  return ingestResolvedFile(
    db,
    { id: dataset.id, tableName: dataset.tableName, tableTitle: dataset.title },
    {
      sourceFile: input.filePath,
      fileName: input.fileName,
      source: dataset.id,
      period: parsed.period,
      ownerType: 'account',
      ownerId: parsed.accountId,
      ownerName: mapping.accountName,
      uploadUserId: null,
    },
    deps,
    async () => ({ rows, parseErrors: parsed.parseErrors }),
  )
}

export function hasAccountData(db: Db, accountId: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS one FROM "原始文件" WHERE "所属编号" = ? LIMIT 1`)
    .get(accountId)
  return row !== undefined
}

export function listRawFiles(
  db: Db,
  filter?: { period?: string; source?: string },
): RawFileRecord[] {
  const where: string[] = []
  const params: string[] = []
  if (filter?.period) {
    params.push(filter.period)
    where.push(`"账期" = ?`)
  }
  if (filter?.source) {
    params.push(filter.source)
    where.push(`"来源" = ?`)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db
    .prepare(
      `SELECT ${RAW_FILE_COLUMNS} FROM "原始文件" ${whereSql}
        ORDER BY "采集时间" DESC, "序号" DESC`,
    )
    .all(...params) as unknown as RawFileRow[]
  return rows.map(mapRawFile)
}

export function getRawFileDownload(
  db: Db,
  dataDir: string,
  id: string,
): { absolutePath: string; fileName: string } {
  const row = db
    .prepare(`SELECT "存储路径","原始文件名" FROM "原始文件" WHERE "编号" = ?`)
    .get(id) as { 存储路径: string; 原始文件名: string } | undefined
  if (!row) throw new Error(`原始文件不存在：${id}`)
  const absolutePath = resolveStoredRawFilePath(dataDir, row.存储路径)
  if (!existsSync(absolutePath)) throw new Error(`原始文件不存在：${id}`)
  return {
    absolutePath,
    fileName: row.原始文件名 || basename(row.存储路径),
  }
}
