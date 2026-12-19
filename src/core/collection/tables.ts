import { type Db, transaction } from '../db/database'

export type { ParsedJsonRows } from './rowParsing'
export { parseJsonRows } from './rowParsing'

export interface CollectionTableMeta {
  itemId: string
  tableName: string
  title: string
  columns: string[]
  updatedAt: string
}

const TABLE_NAME_RE = /^(?:[a-z][a-z0-9_]*|[\u4e00-\u9fff][\u4e00-\u9fff0-9]*)$/
const SYSTEM_PREFIX = '_wb_'
const SYSTEM_COLUMNS = ['_wb_row_id', '_wb_raw_file_id', '_wb_account_id', '_wb_period']

interface MetaRow {
  item_id: string
  table_name: string
  title: string
  columns_json: string
  updated_at: string
}

export function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

export function assertValidTableName(name: string): void {
  if (typeof name !== 'string' || !TABLE_NAME_RE.test(name)) {
    throw new Error(`数据表名不合法：${String(name)}`)
  }
}

function normalizeColumnKey(key: unknown): string | null {
  if (typeof key !== 'string') return null
  if (key === '' || key.includes('\0')) return null
  if (key.startsWith(SYSTEM_PREFIX)) return null
  return key
}

function parseColumns(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    return value.filter(
      (entry): entry is string => typeof entry === 'string' && normalizeColumnKey(entry) !== null,
    )
  } catch {
    return []
  }
}

function mapMeta(row: MetaRow): CollectionTableMeta {
  return {
    itemId: row.item_id,
    tableName: row.table_name,
    title: row.title,
    columns: parseColumns(row.columns_json),
    updatedAt: row.updated_at,
  }
}

export function getCollectionTableMeta(db: Db, itemId: string): CollectionTableMeta | null {
  const row = db
    .prepare(
      `SELECT item_id, table_name, title, columns_json, updated_at
       FROM collection_item_tables WHERE item_id = ?`,
    )
    .get(itemId) as MetaRow | undefined
  return row ? mapMeta(row) : null
}

export function listCollectionTables(db: Db): CollectionTableMeta[] {
  const rows = db
    .prepare(
      `SELECT item_id, table_name, title, columns_json, updated_at
       FROM collection_item_tables ORDER BY rowid`,
    )
    .all() as unknown as MetaRow[]
  return rows.map(mapMeta)
}

function toDbValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

export function writeCollectionRows(
  db: Db,
  input: {
    itemId: string
    tableName: string
    title: string
    rawFileId: string
    accountId: string
    period: string
    rows: Record<string, unknown>[]
    now: string
  },
): CollectionTableMeta {
  assertValidTableName(input.tableName)
  const table = quoteIdent(input.tableName)

  return transaction(db, () => {
    const existing = getCollectionTableMeta(db, input.itemId)
    if (existing && existing.tableName !== input.tableName) {
      throw new Error(
        `采集项 ${input.itemId} 的数据表配置不一致：已有 ${existing.tableName}，本次 ${input.tableName}`,
      )
    }

    db.prepare(
      `CREATE TABLE IF NOT EXISTS ${table} (
         "_wb_row_id" INTEGER PRIMARY KEY AUTOINCREMENT,
         "_wb_raw_file_id" TEXT NOT NULL,
         "_wb_account_id" TEXT NOT NULL,
         "_wb_period" TEXT NOT NULL
       )`,
    ).run()

    const actualColumns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name),
    )
    const columns: string[] = []
    const seen = new Set<string>()
    for (const key of existing?.columns ?? []) {
      if (seen.has(key)) continue
      seen.add(key)
      columns.push(key)
    }
    for (const row of input.rows) {
      for (const key of Object.keys(row)) {
        const normalized = normalizeColumnKey(key)
        if (!normalized || seen.has(normalized)) continue
        seen.add(normalized)
        columns.push(normalized)
      }
    }

    for (const column of columns) {
      if (!actualColumns.has(column)) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${quoteIdent(column)}`).run()
        actualColumns.add(column)
      }
    }

    const meta: CollectionTableMeta = {
      itemId: input.itemId,
      tableName: input.tableName,
      title: input.title,
      columns,
      updatedAt: input.now,
    }
    db.prepare(
      `INSERT INTO collection_item_tables (item_id, table_name, title, columns_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(item_id) DO UPDATE SET
         table_name = excluded.table_name,
         title = excluded.title,
         columns_json = excluded.columns_json,
         updated_at = excluded.updated_at`,
    ).run(meta.itemId, meta.tableName, meta.title, JSON.stringify(columns), meta.updatedAt)

    db.prepare(`DELETE FROM ${table} WHERE "_wb_raw_file_id" = ?`).run(input.rawFileId)

    if (input.rows.length > 0) {
      const allColumns = [...SYSTEM_COLUMNS.slice(1), ...columns]
      const placeholders = allColumns.map(() => '?').join(', ')
      const stmt = db.prepare(
        `INSERT INTO ${table} (${allColumns.map(quoteIdent).join(', ')}) VALUES (${placeholders})`,
      )
      for (const row of input.rows) {
        const values: (string | number | null)[] = [
          input.rawFileId,
          input.accountId,
          input.period,
          ...columns.map((column) => toDbValue(row[column])),
        ]
        stmt.run(...values)
      }
    }

    return meta
  })
}
