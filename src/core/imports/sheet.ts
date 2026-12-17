import ExcelJS from 'exceljs'

export type CellValue = string | number | Date | null

const pad2 = (n: number): string => String(n).padStart(2, '0')

// ExcelJS decodes date-formatted cells into a Date whose UTC components are the
// Excel wall-clock time, so format with UTC getters to avoid local-timezone shifts.
function formatDateTime(date: Date): CellValue {
  if (Number.isNaN(date.getTime())) return null
  return (
    `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ` +
    `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function normalizeText(value: string): CellValue {
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function cellToPrimitive(value: unknown): CellValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return normalizeText(value)
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return formatDateTime(value)
  if (isRecord(value)) {
    if (Array.isArray(value.richText)) {
      return normalizeText(
        value.richText
          .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
          .join(''),
      )
    }
    if (typeof value.text === 'string') return normalizeText(value.text)
    if ('result' in value || 'formula' in value) return cellToPrimitive(value.result)
    if ('error' in value) return String(value.error)
    return String(value)
  }
  return String(value)
}

function cellToText(value: unknown): string {
  const primitive = cellToPrimitive(value)
  if (primitive === null) return ''
  return String(primitive).trim()
}

export async function readSheetRows(filePath: string, sheetName?: string): Promise<Record<string, CellValue>[]> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(filePath)
  const worksheet = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0]
  if (!worksheet) {
    throw new Error(sheetName ? `Sheet "${sheetName}" not found in ${filePath}` : `No sheet found in ${filePath}`)
  }

  const headerRow = worksheet.getRow(1)
  const columns: { index: number; header: string }[] = []
  for (let c = 1; c <= worksheet.columnCount; c++) {
    const header = cellToText(headerRow.getCell(c).value)
    if (header) columns.push({ index: c, header })
  }

  // Keep one record per worksheet row (including blank rows) so that
  // consumers can rely on row index + 2 being the true Excel row number.
  const rows: Record<string, CellValue>[] = []
  for (let r = 2; r <= worksheet.rowCount; r++) {
    const row = worksheet.getRow(r)
    const record: Record<string, CellValue> = {}
    for (const column of columns) {
      record[column.header] = cellToPrimitive(row.getCell(column.index).value)
    }
    rows.push(record)
  }
  return rows
}
