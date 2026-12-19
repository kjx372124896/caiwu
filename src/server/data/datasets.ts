import type { PgDb } from '../db/pgDb'
import { quoteIdent } from '../db/pgDb'
import { BUILTIN_MANUAL_DATASETS, getManualDataset } from '../../core/imports/manualDatasets'
import { ValidationError } from '../httpError'
import { listRawFiles } from './rawFiles'
import type { RawFileRecord } from './rawFiles'
import { getCollectionTableMeta, listCollectionTables } from './tables'

export interface DatasetColumn {
  key: string
  label: string
  kind: 'text'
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
  rows: Record<string, string | null>[]
  total: number
}

export type RawFileInfo = RawFileRecord

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || limit === null || Number.isNaN(limit)) return DEFAULT_LIMIT
  if (!Number.isFinite(limit)) return limit > 0 ? MAX_LIMIT : 0
  return Math.min(MAX_LIMIT, Math.max(0, Math.trunc(limit)))
}

function normalizeOffset(offset: number | undefined): number {
  if (offset === undefined || offset === null || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.trunc(offset))
}

export async function listServerDatasets(db: PgDb): Promise<DatasetDef[]> {
  const tables = await listCollectionTables(db)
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
      columns: dataset.columns.map((column) => ({
        key: column,
        label: column,
        kind: 'text' as const,
      })),
      manualImport: true,
      description: dataset.description,
    })
  }
  return out
}

export async function listServerRawFiles(
  db: PgDb,
  filter?: { period?: string; source?: string },
): Promise<RawFileInfo[]> {
  return listRawFiles(db, filter)
}

export async function queryServerDataset(
  db: PgDb,
  input: { datasetId: string } & DatasetQueryInput,
): Promise<DatasetQueryResult> {
  const meta = await getCollectionTableMeta(db, input.datasetId)
  if (!meta) {
    const manual = getManualDataset(input.datasetId)
    if (manual) {
      return {
        columns: manual.columns.map((column) => ({
          key: column,
          label: column,
          kind: 'text' as const,
        })),
        rows: [],
        total: 0,
      }
    }
    throw new ValidationError(`数据表不存在：${input.datasetId}`)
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
  const params: unknown[] = []
  const addParam = (value: unknown): string => {
    params.push(value)
    return `$${params.length}`
  }
  const where: string[] = ['rf."是否当前" = true']

  if (input.period) {
    where.push(`t."账期" = ${addParam(input.period)}`)
  }

  for (const [key, value] of Object.entries(input.filters ?? {})) {
    const physical = physicalByHeader.get(key)
    if (!physical) throw new ValidationError(`未知过滤列：${key}`)
    if (typeof value !== 'string' || value === '') continue
    where.push(`CAST(t.${quoteIdent(physical)} AS text) ILIKE ${addParam(`%${value}%`)}`)
  }

  const keyword = typeof input.keyword === 'string' ? input.keyword : ''
  if (keyword) {
    const placeholder = addParam(`%${keyword}%`)
    const parts = meta.columns.map(
      (column) => `CAST(t.${quoteIdent(column.物理列名)} AS text) ILIKE ${placeholder}`,
    )
    where.push(`(${parts.join(' OR ')})`)
  }

  const table = quoteIdent(meta.tableName)
  const whereSql = where.join(' AND ')
  const countRows = await db.queryRows<{ total: string | number }>(
    `SELECT COUNT(*) AS "total"
       FROM ${table} t JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
      WHERE ${whereSql}`,
    params,
  )
  const total = Number(countRows[0]?.total ?? 0)

  const selectColumns = meta.columns
    .map(
      (column) =>
        `t.${quoteIdent(column.物理列名)} AS ${quoteIdent(column.原始表头)}`,
    )
    .join(', ')
  const limit = normalizeLimit(input.limit)
  const offset = normalizeOffset(input.offset)
  const rows = await db.queryRows<Record<string, string | null>>(
    `SELECT ${selectColumns}
       FROM ${table} t JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
      WHERE ${whereSql}
      ORDER BY t."行序号" DESC
      LIMIT ${addParam(limit)} OFFSET ${addParam(offset)}`,
    params,
  )
  return { columns, rows, total }
}
