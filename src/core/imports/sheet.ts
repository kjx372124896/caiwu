import { readFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'

export type CellValue = string | number | Date | null

// 聚水潭 exports store cell strings as `<![CDATA[...]]>` inside inlineStr / shared
// strings. ExcelJS 4.4.0's saxes parser drops CDATA content, so unwrap CDATA into
// regular XML-escaped text before handing the archive to ExcelJS.
const CDATA_ENTRY = /^xl\/(?:sharedStrings\.xml|worksheets\/[^/]+\.xml)$/
const CDATA_BLOCK = /<!\[CDATA\[([\s\S]*?)\]\]>/g

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function readWorkbookBuffer(filePath: string): Promise<ArrayBuffer> {
  const original = await readFile(filePath)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(original)
  } catch {
    // Not a zip archive (or corrupt): let ExcelJS produce its original error.
    return toArrayBuffer(original)
  }

  let replaced = false
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !CDATA_ENTRY.test(name)) continue
    const xml = await entry.async('string')
    const unwrapped = xml.replace(CDATA_BLOCK, (_match, content: string) => {
      replaced = true
      return escapeXmlText(content)
    })
    if (unwrapped !== xml) zip.file(name, unwrapped)
  }
  if (!replaced) return toArrayBuffer(original)
  // ExcelJS's index.d.ts declares its own `Buffer extends ArrayBuffer`, so pass a
  // genuine ArrayBuffer instead of a Node Buffer.
  return toArrayBuffer(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
}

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
  const buffer = await readWorkbookBuffer(filePath)
  await wb.xlsx.load(buffer)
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
