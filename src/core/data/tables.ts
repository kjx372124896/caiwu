import { type Db, transaction } from '../db/database'
import {
  assertValidDynamicTableName,
  planDynamicColumns,
  toDbText,
  type DynamicColumnMeta,
} from './tableNaming'

export interface CollectionTableMeta {
  itemId: string
  tableName: string
  title: string
  columns: DynamicColumnMeta[]
  updatedAt: string
}

interface MetaRow {
  采集项编号: string
  表名: string
  标题: string
  更新时间: string
}

interface ColumnRow {
  原始表头: string
  物理列名: string
  类型提示: string
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value
}

function loadColumns(db: Db, itemId: string): DynamicColumnMeta[] {
  const rows = db
    .prepare(
      `SELECT "原始表头","物理列名","类型提示" FROM "采集数据表列"
        WHERE "采集项编号" = ? ORDER BY "列序号"`,
    )
    .all(itemId) as unknown as ColumnRow[]
  return rows.map((row) => ({
    原始表头: row.原始表头,
    物理列名: row.物理列名,
    类型提示: row.类型提示 === '数字' ? '数字' : '文本',
  }))
}

export function getCollectionTableMeta(db: Db, itemId: string): CollectionTableMeta | null {
  const row = db
    .prepare(
      `SELECT "采集项编号","表名","标题","更新时间" FROM "采集数据表" WHERE "采集项编号" = ?`,
    )
    .get(itemId) as unknown as MetaRow | undefined
  if (!row) return null
  return {
    itemId: row.采集项编号,
    tableName: row.表名,
    title: row.标题,
    columns: loadColumns(db, itemId),
    updatedAt: toIso(row.更新时间),
  }
}

export function listCollectionTables(db: Db): CollectionTableMeta[] {
  const rows = db
    .prepare(
      `SELECT "采集项编号","表名","标题","更新时间" FROM "采集数据表" ORDER BY "序号"`,
    )
    .all() as unknown as MetaRow[]
  return rows.map((row) => ({
    itemId: row.采集项编号,
    tableName: row.表名,
    title: row.标题,
    columns: loadColumns(db, row.采集项编号),
    updatedAt: toIso(row.更新时间),
  }))
}

export interface WriteCollectionRowsInput {
  itemId: string
  tableName: string
  title: string
  rawFileId: string
  accountId: string
  period: string
  rows: Record<string, unknown>[]
  fixedColumns?: string[]
  now: string
}

const INSERT_CHUNK_SIZE = 200

function collectHeaders(
  rows: Record<string, unknown>[],
  existing: DynamicColumnMeta[],
  fixedColumns: string[] = [],
): string[] {
  const seen = new Set<string>()
  const headers: string[] = []
  for (const column of existing) {
    if (seen.has(column.原始表头)) continue
    seen.add(column.原始表头)
    headers.push(column.原始表头)
  }
  for (const column of fixedColumns) {
    if (typeof column !== 'string' || column === '' || seen.has(column)) continue
    seen.add(column)
    headers.push(column)
  }
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue
      seen.add(key)
      headers.push(key)
    }
  }
  return headers
}

function indexName(tableName: string, suffix: string): string {
  const maxPrefixBytes = 63 - Buffer.byteLength(suffix, 'utf8')
  let prefix = ''
  for (const ch of tableName) {
    if (Buffer.byteLength(prefix + ch, 'utf8') > maxPrefixBytes) break
    prefix += ch
  }
  return prefix + suffix
}

export function writeCollectionRows(
  db: Db,
  input: WriteCollectionRowsInput,
): CollectionTableMeta {
  assertValidDynamicTableName(input.tableName)
  return transaction(db, () => writeCollectionRowsInTransaction(db, input))
}

function writeCollectionRowsInTransaction(
  db: Db,
  input: WriteCollectionRowsInput,
): CollectionTableMeta {
  assertValidDynamicTableName(input.tableName)
  const table = quoteIdent(input.tableName)

  const existing = getCollectionTableMeta(db, input.itemId)
  if (existing && existing.tableName !== input.tableName) {
    throw new Error(
      `采集项 ${input.itemId} 的数据表配置不一致：已有 ${existing.tableName}，本次 ${input.tableName}`,
    )
  }

  db.prepare(
    `CREATE TABLE IF NOT EXISTS ${table} (
       "行序号" INTEGER PRIMARY KEY AUTOINCREMENT,
       "原始文件编号" TEXT NOT NULL,
       "账号编号" TEXT NOT NULL,
       "账期" TEXT NOT NULL
     )`,
  ).run()
  db.prepare(
    `CREATE INDEX IF NOT EXISTS ${quoteIdent(indexName(input.tableName, '_原始文件编号_idx'))}
       ON ${table} ("原始文件编号")`,
  ).run()
  db.prepare(
    `CREATE INDEX IF NOT EXISTS ${quoteIdent(indexName(input.tableName, '_账期_idx'))}
       ON ${table} ("账期")`,
  ).run()

  const actualColumns = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name),
  )

  const headers = collectHeaders(input.rows, existing?.columns ?? [], input.fixedColumns)
  const plan = planDynamicColumns(headers, existing?.columns ?? [], input.rows, input.tableName)

  for (const column of plan.columns) {
    if (!actualColumns.has(column.物理列名)) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN ${quoteIdent(column.物理列名)} TEXT`).run()
      actualColumns.add(column.物理列名)
    }
  }

  db.prepare(
    `INSERT INTO "采集数据表" ("采集项编号","表名","标题","更新时间")
     VALUES (?,?,?,?)
     ON CONFLICT ("采集项编号") DO UPDATE SET
       "表名" = EXCLUDED."表名",
       "标题" = EXCLUDED."标题",
       "更新时间" = EXCLUDED."更新时间"`,
  ).run(input.itemId, input.tableName, input.title, input.now)
  db.prepare(`DELETE FROM "采集数据表列" WHERE "采集项编号" = ?`).run(input.itemId)
  const insertColumnMeta = db.prepare(
    `INSERT INTO "采集数据表列" ("采集项编号","列序号","原始表头","物理列名","类型提示")
     VALUES (?,?,?,?,?)`,
  )
  for (let index = 0; index < plan.columns.length; index++) {
    const column = plan.columns[index]
    insertColumnMeta.run(
      input.itemId,
      index + 1,
      column.原始表头,
      column.物理列名,
      column.类型提示,
    )
  }

  db.prepare(`DELETE FROM ${table} WHERE "原始文件编号" = ?`).run(input.rawFileId)

  const columnNames = [
    '原始文件编号',
    '账号编号',
    '账期',
    ...plan.columns.map((column) => column.物理列名),
  ]
  const columnSql = columnNames.map(quoteIdent).join(', ')
  const placeholdersSql = `(${columnNames.map(() => '?').join(', ')})`
  const sourceHeaderByPhysical = new Map(
    plan.columns.map((column) => [column.物理列名, column.原始表头]),
  )
  const insertRow = db.prepare(
    `INSERT INTO ${table} (${columnSql}) VALUES ${placeholdersSql}`,
  )
  for (const row of input.rows) {
    const values: (string | null)[] = columnNames.map((column) => {
      if (column === '原始文件编号') return input.rawFileId
      if (column === '账号编号') return input.accountId
      if (column === '账期') return input.period
      const sourceHeader = sourceHeaderByPhysical.get(column)
      return toDbText(sourceHeader === undefined ? null : row[sourceHeader])
    })
    insertRow.run(...values)
  }

  return {
    itemId: input.itemId,
    tableName: input.tableName,
    title: input.title,
    columns: plan.columns,
    updatedAt: input.now,
  }
}
