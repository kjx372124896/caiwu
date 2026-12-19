import { resolve, sep } from 'node:path'
import { listCollectionTables, quoteIdent } from '../collection/tables'
import type { Db } from '../db/database'
import type { RawFile } from '../imports/rawFiles'

export interface DatasetColumn {
  key: string
  label: string
  kind: 'text' | 'number' | 'money' | 'date' | 'datetime'
}

export interface DatasetDef {
  id: string
  title: string
  itemId: string
  table: string
  columns: DatasetColumn[]
  manualImport?: boolean
  description?: string
}

export interface DatasetQueryInput {
  period?: string
  keyword?: string
  filters?: Record<string, string>
  limit?: number
  offset?: number
}

export interface DatasetQueryResult {
  columns: DatasetColumn[]
  rows: Record<string, string | number | null>[]
  total: number
}

export interface RawFileInfo extends RawFile {
  ownerName: string
}

const TABLE_NAME_RE = /^(?:[a-z][a-z0-9_]*|[\u4e00-\u9fff][\u4e00-\u9fff0-9]*)$/
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

function assertValidDef(def: DatasetDef): void {
  if (typeof def.table !== 'string' || !TABLE_NAME_RE.test(def.table)) {
    throw new Error(`数据表名不合法：${String(def.table)}`)
  }
  for (const column of def.columns) {
    if (typeof column.key !== 'string' || column.key === '' || column.key.includes('\0')) {
      throw new Error(`列名不合法：${String(column.key)}`)
    }
  }
}

export function listCollectionDatasets(db: Db): DatasetDef[] {
  return listCollectionTables(db).map((meta) => ({
    id: meta.itemId,
    title: meta.title,
    itemId: meta.itemId,
    table: meta.tableName,
    columns: meta.columns.map((key) => ({ key, label: key, kind: 'text' as const })),
  }))
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || limit === null || Number.isNaN(limit)) return DEFAULT_LIMIT
  if (!Number.isFinite(limit)) return limit > 0 ? MAX_LIMIT : 0
  return Math.min(MAX_LIMIT, Math.max(0, Math.trunc(limit)))
}

function normalizeOffset(offset: number | undefined): number {
  if (offset === undefined || offset === null || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.trunc(offset))
}

export function queryDataset(db: Db, def: DatasetDef, input: DatasetQueryInput = {}): DatasetQueryResult {
  // Table and column names are interpolated into SQL, so quote/validate every identifier.
  assertValidDef(def)
  if (def.columns.length === 0) return { columns: def.columns, rows: [], total: 0 }

  const columnKeys = new Set(def.columns.map((c) => c.key))
  const where: string[] = ['rf.is_current = 1']
  const params: (string | number)[] = []

  if (input.period) {
    where.push('t."_wb_period" = ?')
    params.push(input.period)
  }

  for (const [key, value] of Object.entries(input.filters ?? {})) {
    if (!columnKeys.has(key)) throw new Error(`未知过滤列：${key}`)
    if (typeof value !== 'string' || value === '') continue
    where.push(`CAST(t.${quoteIdent(key)} AS TEXT) LIKE ?`)
    params.push(`%${value}%`)
  }

  const keyword = typeof input.keyword === 'string' ? input.keyword : ''
  if (keyword) {
    const parts = def.columns.map((column) => `CAST(t.${quoteIdent(column.key)} AS TEXT) LIKE ?`)
    where.push(`(${parts.join(' OR ')})`)
    for (let i = 0; i < def.columns.length; i++) params.push(`%${keyword}%`)
  }

  const whereSql = where.join(' AND ')

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS "total"
       FROM ${quoteIdent(def.table)} t JOIN raw_files rf ON rf.id = t."_wb_raw_file_id"
       WHERE ${whereSql}`,
    )
    .get(...params) as { total: number } | undefined
  const total = Number(countRow?.total ?? 0)

  const selectColumns = def.columns
    .map((c) => `t.${quoteIdent(c.key)} AS ${quoteIdent(c.key)}`)
    .join(', ')
  const limit = normalizeLimit(input.limit)
  const offset = normalizeOffset(input.offset)
  const rows = db
    .prepare(
      `SELECT ${selectColumns}
       FROM ${quoteIdent(def.table)} t JOIN raw_files rf ON rf.id = t."_wb_raw_file_id"
       WHERE ${whereSql}
       ORDER BY t."_wb_row_id" DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Record<string, string | number | null>[]

  return { columns: def.columns, rows, total }
}

interface RawFileInfoRow {
  id: string
  path: string
  sha256: string
  source: string
  period: string
  ownerType: string
  ownerId: string
  batchId: string
  isCurrent: number
  parseStatus: string
  importedAt: string
  ownerName: string | null
}

/** Resolves a registered raw file's on-disk path, rejecting paths outside rawRoot. */
export function getRawFilePath(db: Db, rawRoot: string, id: string): string {
  const row = db.prepare('SELECT path FROM raw_files WHERE id = ?').get(id) as
    | { path: string }
    | undefined
  if (!row) throw new Error(`原始文件不存在：${id}`)
  const root = resolve(rawRoot)
  const resolved = resolve(row.path)
  if (!resolved.startsWith(root + sep)) {
    throw new Error('原始文件路径超出数据目录')
  }
  return resolved
}

export function listRawFiles(db: Db, filter?: { period?: string; source?: string }): RawFileInfo[] {
  const where: string[] = []
  const params: string[] = []
  if (filter?.period) {
    where.push('rf.period = ?')
    params.push(filter.period)
  }
  if (filter?.source) {
    where.push('rf.source = ?')
    params.push(filter.source)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const rows = db
    .prepare(
      `SELECT rf.id AS "id", rf.path AS "path", rf.sha256 AS "sha256", rf.source AS "source",
              rf.period AS "period", rf.owner_type AS "ownerType", rf.owner_id AS "ownerId",
              rf.batch_id AS "batchId", rf.is_current AS "isCurrent", rf.parse_status AS "parseStatus",
              rf.imported_at AS "importedAt", a.name AS "ownerName"
       FROM raw_files rf LEFT JOIN accounts a ON a.id = rf.owner_id
       ${whereSql}
       ORDER BY rf.imported_at DESC, rf.rowid DESC`,
    )
    .all(...params) as unknown as RawFileInfoRow[]

  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    sha256: row.sha256,
    source: row.source,
    period: row.period,
    ownerType: row.ownerType as RawFile['ownerType'],
    ownerId: row.ownerId,
    batchId: row.batchId,
    isCurrent: Number(row.isCurrent) === 1,
    parseStatus: row.parseStatus as RawFile['parseStatus'],
    importedAt: row.importedAt,
    ownerName: row.ownerName ?? '',
  }))
}
