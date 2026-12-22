import type { Db } from '../db/database'
import { BUILTIN_MANUAL_DATASETS, getManualDataset } from '../imports/manualDatasets'
import { getCollectionTableMeta, listCollectionTables } from './tables'

export type { RawFileRecord as RawFileInfo } from './rawFiles'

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

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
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

function manualColumns(columns: string[]): DatasetColumn[] {
  return columns.map((column) => ({ key: column, label: column, kind: 'text' as const }))
}

export function listDatasets(db: Db): DatasetDef[] {
  const tables = listCollectionTables(db)
  const manualById = new Map(BUILTIN_MANUAL_DATASETS.map((dataset) => [dataset.id, dataset]))
  const out: DatasetDef[] = tables.map((meta) => {
    const manual = manualById.get(meta.itemId)
    return {
      id: meta.itemId,
      title: meta.title,
      itemId: meta.itemId,
      table: meta.tableName,
      columns: meta.columns.map((column) => ({
        key: column.原始表头,
        label: column.原始表头,
        kind: 'text' as const,
      })),
      manualImport: Boolean(manual),
      ...(manual ? { description: manual.description } : {}),
    }
  })
  const present = new Set(out.map((dataset) => dataset.id))
  for (const dataset of BUILTIN_MANUAL_DATASETS) {
    if (present.has(dataset.id)) continue
    out.push({
      id: dataset.id,
      title: dataset.title,
      itemId: dataset.id,
      table: dataset.tableName,
      columns: manualColumns(dataset.columns),
      manualImport: true,
      description: dataset.description,
    })
  }
  return out
}

function runQuery(
  db: Db,
  input: { datasetId: string } & DatasetQueryInput,
  allRows: boolean,
): DatasetQueryResult {
  const meta = getCollectionTableMeta(db, input.datasetId)
  if (!meta) {
    const manual = getManualDataset(input.datasetId)
    if (manual) {
      return { columns: manualColumns(manual.columns), rows: [], total: 0 }
    }
    throw new Error(`数据表不存在：${input.datasetId}`)
  }

  const columns: DatasetColumn[] = meta.columns.map((column) => ({
    key: column.原始表头,
    label: column.原始表头,
    kind: 'text' as const,
  }))
  if (meta.columns.length === 0) return { columns, rows: [], total: 0 }

  const physicalByHeader = new Map(
    meta.columns.map((column) => [column.原始表头, column.物理列名]),
  )
  const params: string[] = []
  const where: string[] = ['rf."是否当前" = 1']

  if (input.period) {
    where.push('t."账期" = ?')
    params.push(input.period)
  }

  for (const [key, value] of Object.entries(input.filters ?? {})) {
    const physical = physicalByHeader.get(key)
    if (!physical) throw new Error(`未知过滤列：${key}`)
    if (typeof value !== 'string' || value === '') continue
    where.push(`CAST(t.${quoteIdent(physical)} AS TEXT) LIKE ?`)
    params.push(`%${value}%`)
  }

  const keyword = typeof input.keyword === 'string' ? input.keyword : ''
  if (keyword) {
    const parts = meta.columns.map(
      (column) => `CAST(t.${quoteIdent(column.物理列名)} AS TEXT) LIKE ?`,
    )
    for (const _column of meta.columns) params.push(`%${keyword}%`)
    where.push(`(${parts.join(' OR ')})`)
  }

  const table = quoteIdent(meta.tableName)
  const fromSql = `FROM ${table} t JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"`
  const whereSql = where.join(' AND ')

  const countRow = db
    .prepare(`SELECT COUNT(*) AS "total" ${fromSql} WHERE ${whereSql}`)
    .get(...params) as { total: number | bigint } | undefined
  const total = Number(countRow?.total ?? 0)

  const selectColumns = meta.columns
    .map((column) => `t.${quoteIdent(column.物理列名)} AS ${quoteIdent(column.原始表头)}`)
    .join(', ')
  const rows = allRows
    ? (db
        .prepare(
          `SELECT ${selectColumns} ${fromSql}
            WHERE ${whereSql}
            ORDER BY t."行序号" DESC`,
        )
        .all(...params) as unknown as Record<string, string | number | null>[])
    : (db
        .prepare(
          `SELECT ${selectColumns} ${fromSql}
            WHERE ${whereSql}
            ORDER BY t."行序号" DESC
            LIMIT ? OFFSET ?`,
        )
        .all(...params, normalizeLimit(input.limit), normalizeOffset(input.offset)) as unknown as Record<
        string,
        string | number | null
      >[])

  return { columns, rows: rows.map((row) => ({ ...row })), total }
}

export function queryDataset(
  db: Db,
  input: { datasetId: string } & DatasetQueryInput,
): DatasetQueryResult {
  return runQuery(db, input, false)
}

/** 导出时使用：应用相同的账期/关键词/列过滤，但不分页，返回全部匹配行。 */
export function queryDatasetAll(
  db: Db,
  input: { datasetId: string } & Omit<DatasetQueryInput, 'limit' | 'offset'>,
): DatasetQueryResult {
  return runQuery(db, input, true)
}
