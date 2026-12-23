import ExcelJS from 'exceljs'
import type { Db } from '../db/database'
import { queryDatasetAll } from './datasets'

export interface ExportColumn {
  key: string
  label: string
}

export type ExportCell = string | number | null | undefined

export interface DatasetExportInput {
  datasetId: string
  period?: string
  keyword?: string
  filters?: Record<string, string>
  /** 仅导出这些列（按给定顺序）；不传则导出全部列。 */
  columns?: string[]
  /** 工作表名称，通常为数据表标题。 */
  title?: string
}

export interface ExcelExportTableInput {
  sheetName: string
  columns: ExportColumn[]
  rows: Record<string, ExportCell>[]
}

export type ExcelExportResult =
  | { canceled: true }
  | { canceled: false; filePath: string; rowCount: number }

const MAX_SHEET_NAME_BYTES = 31

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').trim()
  if (!cleaned) return '数据'
  let out = ''
  for (const ch of cleaned) {
    if (Buffer.byteLength(out + ch, 'utf8') > MAX_SHEET_NAME_BYTES) break
    out += ch
  }
  return out || '数据'
}

function stringLength(value: ExportCell): number {
  if (value === null || value === undefined) return 0
  const text = String(value)
  let width = 0
  for (const ch of text) width += ch.charCodeAt(0) > 0xff ? 2 : 1
  return width
}

function columnWidth(column: ExportColumn, rows: Record<string, ExportCell>[]): number {
  let max = stringLength(column.label)
  for (const row of rows) max = Math.max(max, stringLength(row[column.key]))
  return Math.min(60, Math.max(10, max + 2))
}

function normalizeCell(value: ExportCell): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  return value
}

/**
 * 把列/行数据写成 xlsx 文件。首行写入列标题，数值保持数值类型，文本原样写入；
 * 冻结表头并附加自动筛选，便于在 Excel 中继续处理。
 */
export async function writeExcelFile(
  filePath: string,
  input: ExcelExportTableInput,
): Promise<number> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(sanitizeSheetName(input.sheetName))
  sheet.columns = input.columns.map((column) => ({
    header: column.label,
    key: column.key,
    width: columnWidth(column, input.rows),
  }))

  const headerRow = sheet.getRow(1)
  headerRow.font = { bold: true }
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF2F4F7' },
  }
  headerRow.alignment = { vertical: 'middle' }

  for (const row of input.rows) {
    const values = input.columns.map((column) => normalizeCell(row[column.key]))
    sheet.addRow(values)
  }

  if (input.columns.length > 0) {
    sheet.views = [{ state: 'frozen', ySplit: 1 }]
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: input.columns.length },
    }
  }

  await workbook.xlsx.writeFile(filePath)
  return input.rows.length
}

export async function exportDatasetToFile(
  db: Db,
  input: DatasetExportInput & { filePath: string },
): Promise<number> {
  const result = queryDatasetAll(db, {
    datasetId: input.datasetId,
    period: input.period,
    keyword: input.keyword,
    filters: input.filters,
  })
  const requestedKeys = input.columns
  const columns = requestedKeys
    ? requestedKeys
        .map((key) => result.columns.find((column) => column.key === key))
        .filter((column): column is NonNullable<typeof column> => column !== undefined)
    : result.columns
  if (columns.length === 0) throw new Error('没有可导出的列')
  return writeExcelFile(input.filePath, {
    sheetName: input.title ?? input.datasetId,
    columns,
    rows: result.rows,
  })
}
