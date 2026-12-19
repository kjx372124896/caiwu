import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  assertPathInside,
  assertSafePathSegment,
  PERIOD_RE,
  safeFileName,
} from '../data/pathSafety'
import { quoteIdent, type PgDb } from '../db/pgDb'
import { writeCollectionRowsInTransaction } from '../data/tables'

export interface ImportLegacySqliteInput {
  sqlitePath: string
  rawDir: string
  dataDir: string
  db: PgDb
  now?: () => Date
}

export interface ImportLegacySqliteResult {
  rawFiles: number
  tables: string[]
  rows: number
}

interface LegacyRawFileRow {
  id: string
  path: string
  sha256: string
  source: string
  period: string
  owner_type: string
  owner_id: string
  batch_id: string
  is_current: number
  parse_status: string
  imported_at: string
}

interface LegacyTableMetaRow {
  item_id: string
  table_name: string
  title: string
  columns_json: string
}

type DynamicRow = Record<string, unknown>

interface LegacyTableData {
  itemId: string
  tableName: string
  title: string
  columns: string[]
  rows: DynamicRow[]
}

const LEGACY_TABLE_MAP: Record<string, { itemId: string; tableName: string }> = {
  jst_orders_data: { itemId: 'jst-orders', tableName: '聚水潭订单明细' },
  alibaba_orders_data: { itemId: 'alibaba-orders', tableName: '阿里巴巴订单明细' },
}

const LEGACY_SYSTEM_COLUMNS = new Set(['_wb_row_id', '_wb_raw_file_id', '_wb_account_id', '_wb_period'])

function legacyFileName(legacyPath: string): string {
  const normalized = String(legacyPath ?? '').replace(/\\/g, '/')
  const raw = basename(normalized)
  if (!raw || raw === '.' || raw === '..') {
    throw new Error(`无效的原始文件路径：${String(legacyPath)}`)
  }
  return safeFileName(raw)
}

function parseLegacyColumns(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const entry of value) {
      if (typeof entry !== 'string' || entry === '' || entry.includes('\0')) continue
      if (entry.startsWith('_wb_') || LEGACY_SYSTEM_COLUMNS.has(entry)) continue
      if (seen.has(entry)) continue
      seen.add(entry)
      out.push(entry)
    }
    return out
  } catch {
    return []
  }
}

async function targetHasBusinessData(db: PgDb): Promise<boolean> {
  const counts = await db.queryRows<{ raw: string; tables: string }>(
    `SELECT
       (SELECT COUNT(*)::text FROM "原始文件") AS raw,
       (SELECT COUNT(*)::text FROM "采集数据表") AS tables`,
  )
  if (Number(counts[0]?.raw ?? 0) > 0 || Number(counts[0]?.tables ?? 0) > 0) return true
  const existing = await db.queryRows<{ jst: string | null; alibaba: string | null }>(
    `SELECT
       to_regclass('"聚水潭订单明细"')::text AS jst,
       to_regclass('"阿里巴巴订单明细"')::text AS alibaba`,
  )
  return Boolean(existing[0]?.jst || existing[0]?.alibaba)
}

function readLegacyData(sqlitePath: string): {
  accountNames: Map<string, string>
  rawFiles: LegacyRawFileRow[]
  tables: LegacyTableData[]
} {
  const legacy = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    const accountRows = legacy
      .prepare('SELECT id, name FROM accounts ORDER BY rowid')
      .all() as unknown as Array<{ id: string; name: string }>
    const accountNames = new Map<string, string>()
    for (const row of accountRows) accountNames.set(row.id, row.name)

    const rawFiles = legacy
      .prepare(
        `SELECT id, path, sha256, source, period, owner_type, owner_id, batch_id,
                is_current, parse_status, imported_at
           FROM raw_files ORDER BY rowid`,
      )
      .all() as unknown as LegacyRawFileRow[]

    const metas = legacy
      .prepare(
        'SELECT item_id, table_name, title, columns_json FROM collection_item_tables ORDER BY rowid',
      )
      .all() as unknown as LegacyTableMetaRow[]

    const tables: LegacyTableData[] = []
    for (const meta of metas) {
      const mapped = LEGACY_TABLE_MAP[meta.table_name]
      if (!mapped) throw new Error(`未知的采集数据表：${meta.table_name}`)
      const columns = parseLegacyColumns(meta.columns_json)
      const rows = legacy
        .prepare(`SELECT * FROM ${quoteIdent(meta.table_name)} ORDER BY "_wb_row_id"`)
        .all() as unknown as DynamicRow[]
      tables.push({
        itemId: mapped.itemId,
        tableName: mapped.tableName,
        title: meta.title || mapped.tableName,
        columns,
        rows,
      })
    }
    return { accountNames, rawFiles, tables }
  } finally {
    legacy.close()
  }
}

export async function importLegacySqlite(
  input: ImportLegacySqliteInput,
): Promise<ImportLegacySqliteResult> {
  const { sqlitePath, rawDir, dataDir, db } = input
  const now = input.now ?? (() => new Date())

  if (await targetHasBusinessData(db)) {
    throw new Error('目标数据库已有业务数据，拒绝导入')
  }

  const legacy = readLegacyData(sqlitePath)

  const rawPlans = legacy.rawFiles.map((file) => {
    if (!PERIOD_RE.test(file.period)) {
      throw new Error(`Invalid period "${file.period}": expected YYYY-MM`)
    }
    if (file.owner_type !== 'account') {
      throw new Error(`Invalid ownerType "${String(file.owner_type)}"`)
    }
    assertSafePathSegment(file.source, 'source')
    assertSafePathSegment(file.owner_id, 'ownerId')
    const fileName = legacyFileName(file.path)
    const sourcePath = join(
      rawDir,
      file.period,
      file.source,
      `${file.owner_type}-${file.owner_id}`,
      fileName,
    )
    const relativePath = `raw/${file.period}/${file.source}/account-${file.owner_id}/${fileName}`
    const destPath = join(dataDir, relativePath)
    assertPathInside(rawDir, sourcePath, '原始文件')
    assertPathInside(dataDir, destPath, '原始文件')
    return {
      file,
      fileName,
      sourcePath,
      relativePath,
      destPath,
    }
  })

  for (const plan of rawPlans) {
    if (!existsSync(plan.sourcePath)) {
      throw new Error(`原始文件不存在：${plan.sourcePath}`)
    }
  }

  const copiedFiles: string[] = []
  try {
    for (const plan of rawPlans) {
      mkdirSync(dirname(plan.destPath), { recursive: true })
      copyFileSync(plan.sourcePath, plan.destPath)
      copiedFiles.push(plan.destPath)
    }

    const importedTables: string[] = []
    let rowCount = 0
    await db.withTransaction(async (tx) => {
      for (const plan of rawPlans) {
        const { file } = plan
        await tx.query(
          `INSERT INTO "原始文件"
             ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
              "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL)`,
          [
            file.id,
            plan.relativePath,
            plan.fileName,
            file.sha256,
            file.source,
            file.period,
            file.owner_type,
            file.owner_id,
            legacy.accountNames.get(file.owner_id) ?? '',
            file.batch_id,
            Boolean(Number(file.is_current)),
            file.parse_status,
            file.imported_at,
          ],
        )
      }

      for (const table of legacy.tables) {
        const groups = new Map<string, DynamicRow[]>()
        for (const row of table.rows) {
          const rawFileId = String(row['_wb_raw_file_id'] ?? '')
          const bucket = groups.get(rawFileId) ?? []
          bucket.push(row)
          groups.set(rawFileId, bucket)
        }
        for (const [rawFileId, groupRows] of groups) {
          const accountId = String(groupRows[0]['_wb_account_id'] ?? '')
          const period = String(groupRows[0]['_wb_period'] ?? '')
          const rows = groupRows.map((rawRow) => {
            const record: Record<string, unknown> = {}
            for (const column of table.columns) record[column] = rawRow[column]
            return record
          })
          await writeCollectionRowsInTransaction(tx, {
            itemId: table.itemId,
            tableName: table.tableName,
            title: table.title,
            rawFileId,
            accountId,
            period,
            rows,
            now: now().toISOString(),
          })
          rowCount += rows.length
        }
        if (groups.size > 0) importedTables.push(table.tableName)
      }
    })

    return { rawFiles: rawPlans.length, tables: importedTables, rows: rowCount }
  } catch (err) {
    for (const destPath of copiedFiles) {
      try {
        rmSync(destPath, { force: true })
      } catch {
        // Best effort cleanup; keep the original error.
      }
    }
    throw err
  }
}
