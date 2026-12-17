import ExcelJS from 'exceljs'

export type CellValue = string | number | Date | null

const pad2 = (n: number): string => String(n).padStart(2, '0')

function formatLocalDateTime(date: Date): CellValue {
  if (Number.isNaN(date.getTime())) return null
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function cellToPrimitive(value: unknown): CellValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return formatLocalDateTime(value)
  if (isRecord(value)) {
    if (Array.isArray(value.richText)) {
      return value.richText
        .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
        .join('')
        .trim()
    }
    if (typeof value.text === 'string') return value.text.trim()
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

  const rows: Record<string, CellValue>[] = []
  for (let r = 2; r <= worksheet.rowCount; r++) {
    const row = worksheet.getRow(r)
    const record: Record<string, CellValue> = {}
    let hasValue = false
    for (const column of columns) {
      const value = cellToPrimitive(row.getCell(column.index).value)
      record[column.header] = value
      if (value !== null && value !== '') hasValue = true
    }
    if (hasValue) rows.push(record)
  }
  return rows
}
