import { type Db, transaction } from '../db/database'
import {
  normalizeBillAccountId,
  normalizeBillAccountMapping,
  type BillAccountMapping,
} from '../imports/accountMappings'
import {
  getManualDataset,
  MANUAL_BILL_ACCOUNT_NAME_COLUMN,
  type ManualDatasetDef,
} from '../imports/manualDatasets'
import { getCollectionTableMeta } from './tables'

interface MappingRow {
  数据集编号: string
  账号编号: string
  账号名称: string
  更新时间: Date | string
}

const MAPPING_COLUMNS = '"数据集编号","账号编号","账号名称","更新时间"'

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapMapping(row: MappingRow): BillAccountMapping {
  return {
    datasetId: row.数据集编号,
    accountId: row.账号编号,
    accountName: row.账号名称,
    updatedAt: toIso(row.更新时间),
  }
}

function requireManualDataset(datasetId: string): ManualDatasetDef {
  const dataset = typeof datasetId === 'string' ? getManualDataset(datasetId) : null
  if (!dataset) throw new Error(`未知的手动导入数据表：${String(datasetId)}`)
  return dataset
}

function backfillBillRows(
  db: Db,
  dataset: ManualDatasetDef,
  accountId: string,
  accountName: string,
): void {
  const meta = getCollectionTableMeta(db, dataset.id)
  if (!meta) return
  const table = quoteIdent(meta.tableName)
  const actualColumns = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name),
  )
  const existingColumn = meta.columns.find(
    (column) => column.原始表头 === MANUAL_BILL_ACCOUNT_NAME_COLUMN,
  )
  let physicalName: string
  if (existingColumn) {
    physicalName = existingColumn.物理列名
    if (!actualColumns.has(physicalName)) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN ${quoteIdent(physicalName)} TEXT`).run()
    }
  } else {
    const usedPhysical = new Set(meta.columns.map((column) => column.物理列名))
    physicalName = MANUAL_BILL_ACCOUNT_NAME_COLUMN
    if (usedPhysical.has(physicalName)) {
      let index = 1
      while (usedPhysical.has(`列${index}`)) index += 1
      physicalName = `列${index}`
    }
    if (!actualColumns.has(physicalName)) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN ${quoteIdent(physicalName)} TEXT`).run()
    }
    const nextColumns = [
      {
        原始表头: MANUAL_BILL_ACCOUNT_NAME_COLUMN,
        物理列名: physicalName,
        类型提示: '文本' as const,
      },
      ...meta.columns,
    ]
    db.prepare(`DELETE FROM "采集数据表列" WHERE "采集项编号" = ?`).run(dataset.id)
    const insertColumn = db.prepare(
      `INSERT INTO "采集数据表列" ("采集项编号","列序号","原始表头","物理列名","类型提示")
       VALUES (?,?,?,?,?)`,
    )
    for (let index = 0; index < nextColumns.length; index++) {
      const column = nextColumns[index]
      insertColumn.run(dataset.id, index + 1, column.原始表头, column.物理列名, column.类型提示)
    }
  }

  db.prepare(
    `UPDATE ${table} SET ${quoteIdent(physicalName)} = ?
      WHERE "原始文件编号" IN (
        SELECT "编号" FROM "原始文件"
        WHERE "来源" = ? AND "所属类型" = 'account' AND "所属编号" = ?
      )`,
  ).run(accountName, dataset.id, accountId)
}

export function listBillAccountMappings(db: Db, datasetId: string): BillAccountMapping[] {
  const dataset = requireManualDataset(datasetId)
  const rows = db
    .prepare(
      `SELECT ${MAPPING_COLUMNS} FROM "支付宝账单账号映射"
        WHERE "数据集编号" = ? ORDER BY "账号编号"`,
    )
    .all(dataset.id) as unknown as MappingRow[]
  return rows.map(mapMapping)
}

export function getBillAccountMapping(
  db: Db,
  datasetId: string,
  accountId: string,
): BillAccountMapping | null {
  const dataset = requireManualDataset(datasetId)
  const normalizedAccountId = typeof accountId === 'string' ? accountId.trim() : ''
  if (!normalizedAccountId) return null
  const row = db
    .prepare(
      `SELECT ${MAPPING_COLUMNS} FROM "支付宝账单账号映射"
        WHERE "数据集编号" = ? AND "账号编号" = ?`,
    )
    .get(dataset.id, normalizedAccountId) as unknown as MappingRow | undefined
  return row ? mapMapping(row) : null
}

export function saveBillAccountMapping(
  db: Db,
  input: { datasetId: string; accountId: string; accountName: string },
  now: Date = new Date(),
): BillAccountMapping {
  const dataset = requireManualDataset(input.datasetId)
  let normalized: { accountId: string; accountName: string }
  try {
    normalized = normalizeBillAccountMapping(input)
  } catch (err) {
    throw new Error(errorMessage(err))
  }
  const updatedAt = now.toISOString()
  return transaction(db, () => {
    const row = db
      .prepare(
        `INSERT INTO "支付宝账单账号映射" ("数据集编号","账号编号","账号名称","更新时间")
         VALUES (?,?,?,?)
         ON CONFLICT ("数据集编号","账号编号") DO UPDATE SET
           "账号名称" = EXCLUDED."账号名称",
           "更新时间" = EXCLUDED."更新时间"
         RETURNING ${MAPPING_COLUMNS}`,
      )
      .get(dataset.id, normalized.accountId, normalized.accountName, updatedAt) as unknown as MappingRow
    db.prepare(
      `UPDATE "原始文件" SET "所属名称" = ?
        WHERE "来源" = ? AND "所属类型" = 'account' AND "所属编号" = ?`,
    ).run(normalized.accountName, dataset.id, normalized.accountId)
    backfillBillRows(db, dataset, normalized.accountId, normalized.accountName)
    return mapMapping(row)
  })
}

export function removeBillAccountMapping(db: Db, input: { datasetId: string; accountId: string }): void {
  const dataset = requireManualDataset(input.datasetId)
  let accountId: string
  try {
    accountId = normalizeBillAccountId(input.accountId)
  } catch (err) {
    throw new Error(errorMessage(err))
  }
  db.prepare(
    `DELETE FROM "支付宝账单账号映射" WHERE "数据集编号" = ? AND "账号编号" = ?`,
  ).run(dataset.id, accountId)
}
