import { quoteIdent, type PgDb } from '../db/pgDb'
import {
  assertValidDynamicTableName,
  planDynamicColumns,
  toDbText,
  type DynamicColumnMeta,
} from './tableNaming'

export interface ServerCollectionTableMeta {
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
  更新时间: Date | string
}

interface ColumnRow {
  原始表头: string
  物理列名: string
  类型提示: string
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

async function loadColumns(db: PgDb, itemId: string): Promise<DynamicColumnMeta[]> {
  const rows = await db.queryRows<ColumnRow>(
    `SELECT "原始表头","物理列名","类型提示" FROM "采集数据表列"
      WHERE "采集项编号" = $1 ORDER BY "列序号"`,
    [itemId],
  )
  return rows.map((row) => ({
    原始表头: row.原始表头,
    物理列名: row.物理列名,
    类型提示: row.类型提示 === '数字' ? '数字' : '文本',
  }))
}

export async function getCollectionTableMeta(
  db: PgDb,
  itemId: string,
): Promise<ServerCollectionTableMeta | null> {
  const rows = await db.queryRows<MetaRow>(
    `SELECT "采集项编号","表名","标题","更新时间" FROM "采集数据表" WHERE "采集项编号" = $1`,
    [itemId],
  )
  const row = rows[0]
  if (!row) return null
  return {
    itemId: row.采集项编号,
    tableName: row.表名,
    title: row.标题,
    columns: await loadColumns(db, itemId),
    updatedAt: toIso(row.更新时间),
  }
}

export async function listCollectionTables(db: PgDb): Promise<ServerCollectionTableMeta[]> {
  const rows = await db.queryRows<MetaRow>(
    `SELECT "采集项编号","表名","标题","更新时间" FROM "采集数据表" ORDER BY "序号"`,
  )
  const out: ServerCollectionTableMeta[] = []
  for (const row of rows) {
    out.push({
      itemId: row.采集项编号,
      tableName: row.表名,
      title: row.标题,
      columns: await loadColumns(db, row.采集项编号),
      updatedAt: toIso(row.更新时间),
    })
  }
  return out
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

export async function writeCollectionRows(
  db: PgDb,
  input: WriteCollectionRowsInput,
): Promise<ServerCollectionTableMeta> {
  assertValidDynamicTableName(input.tableName)
  return db.withTransaction((tx) => writeCollectionRowsInTransaction(tx, input))
}

export async function writeCollectionRowsInTransaction(
  tx: PgDb,
  input: WriteCollectionRowsInput,
): Promise<ServerCollectionTableMeta> {
  assertValidDynamicTableName(input.tableName)
  const table = quoteIdent(input.tableName)

  const existing = await getCollectionTableMeta(tx, input.itemId)
  if (existing && existing.tableName !== input.tableName) {
    throw new Error(
      `采集项 ${input.itemId} 的数据表配置不一致：已有 ${existing.tableName}，本次 ${input.tableName}`,
    )
  }

  await tx.query(
    `CREATE TABLE IF NOT EXISTS ${table} (
       "行序号" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       "原始文件编号" text NOT NULL,
       "账号编号" text NOT NULL,
       "账期" text NOT NULL
     )`,
  )
  await tx.query(
    `CREATE INDEX IF NOT EXISTS ${quoteIdent(indexName(input.tableName, '_原始文件编号_idx'))}
       ON ${table} ("原始文件编号")`,
  )
  await tx.query(
    `CREATE INDEX IF NOT EXISTS ${quoteIdent(indexName(input.tableName, '_账期_idx'))}
       ON ${table} ("账期")`,
  )

  const actualRows = await tx.queryRows<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1`,
    [input.tableName],
  )
  const actualColumns = new Set(actualRows.map((row) => row.column_name))

  const headers = collectHeaders(input.rows, existing?.columns ?? [], input.fixedColumns)
  const plan = planDynamicColumns(headers, existing?.columns ?? [], input.rows, input.tableName)

  for (const column of plan.columns) {
    if (!actualColumns.has(column.物理列名)) {
      await tx.query(`ALTER TABLE ${table} ADD COLUMN ${quoteIdent(column.物理列名)} text`)
      actualColumns.add(column.物理列名)
    }
  }

  await tx.query(
    `INSERT INTO "采集数据表" ("采集项编号","表名","标题","更新时间")
     VALUES ($1,$2,$3,$4)
     ON CONFLICT ("采集项编号") DO UPDATE SET
       "表名" = EXCLUDED."表名",
       "标题" = EXCLUDED."标题",
       "更新时间" = EXCLUDED."更新时间"`,
    [input.itemId, input.tableName, input.title, input.now],
  )
  await tx.query(`DELETE FROM "采集数据表列" WHERE "采集项编号" = $1`, [input.itemId])
  for (let index = 0; index < plan.columns.length; index++) {
    const column = plan.columns[index]
    await tx.query(
      `INSERT INTO "采集数据表列" ("采集项编号","列序号","原始表头","物理列名","类型提示")
       VALUES ($1,$2,$3,$4,$5)`,
      [input.itemId, index + 1, column.原始表头, column.物理列名, column.类型提示],
    )
  }

  await tx.query(`DELETE FROM ${table} WHERE "原始文件编号" = $1`, [input.rawFileId])

  const columnNames = [
    '原始文件编号',
    '账号编号',
    '账期',
    ...plan.columns.map((column) => column.物理列名),
  ]
  const columnSql = columnNames.map(quoteIdent).join(', ')
  const sourceHeaderByPhysical = new Map(
    plan.columns.map((column) => [column.物理列名, column.原始表头]),
  )
  for (let start = 0; start < input.rows.length; start += INSERT_CHUNK_SIZE) {
    const chunk = input.rows.slice(start, start + INSERT_CHUNK_SIZE)
    const values: unknown[] = []
    const tuples: string[] = []
    for (const row of chunk) {
      const placeholders: string[] = []
      for (const column of columnNames) {
        const sourceHeader = sourceHeaderByPhysical.get(column)
        values.push(
          column === '原始文件编号'
            ? input.rawFileId
            : column === '账号编号'
              ? input.accountId
              : column === '账期'
                ? input.period
                : toDbText(sourceHeader === undefined ? null : row[sourceHeader]),
        )
        placeholders.push(`$${values.length}`)
      }
      tuples.push(`(${placeholders.join(', ')})`)
    }
    await tx.query(
      `INSERT INTO ${table} (${columnSql}) VALUES ${tuples.join(', ')}`,
      values,
    )
  }

  return {
    itemId: input.itemId,
    tableName: input.tableName,
    title: input.title,
    columns: plan.columns,
    updatedAt: input.now,
  }
}
