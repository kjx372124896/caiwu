export type WpsPurchaseFieldKey =
  | 'date'
  | 'subOrderNo'
  | 'purchaseNo'
  | 'purchaseAmount'
  | 'refundAmount'

export const WPS_PURCHASE_FIELDS: readonly {
  key: WpsPurchaseFieldKey
  label: string
  column: string
}[] = [
  { key: 'date', label: '日期', column: '日期' },
  { key: 'subOrderNo', label: '子订单编号', column: '子订单编号' },
  { key: 'purchaseNo', label: '采购单号', column: '采购单号' },
  { key: 'purchaseAmount', label: '登记采购金额', column: '登记采购金额' },
  { key: 'refundAmount', label: '登记退款金额', column: '登记退款金额' },
]

export const WPS_PURCHASE_FIXED_COLUMNS: readonly string[] = [
  '店铺',
  '日期',
  '子订单编号',
  '采购单号',
  '登记采购金额',
  '登记退款金额',
]

export type WpsPurchaseColumnMapping = Record<WpsPurchaseFieldKey, string>

/** Parses supported date text / Excel serial values into YYYY-MM-DD, or null. */
export function parseWpsDate(value: unknown): string | null {
  function pad2(part: number): string {
    return part < 10 ? '0' + part : String(part)
  }
  function formatYmd(year: number, month: number, day: number): string | null {
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
    if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null
    const date = new Date(Date.UTC(year, month - 1, day))
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null
    }
    return String(year) + '-' + pad2(month) + '-' + pad2(day)
  }
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1) return null
    const days = Math.floor(value)
    const epochOffset = days >= 60 ? 25569 : 25568
    const ms = (days - epochOffset) * 86400000
    const date = new Date(ms)
    if (!Number.isFinite(date.getTime())) return null
    return formatYmd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
  }
  const text = String(value).trim()
  if (!text) return null
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const numeric = Number(text)
    if (numeric >= 1 && numeric <= 2958465) return parseWpsDate(numeric)
  }
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(text)
  if (!match) return null
  return formatYmd(Number(match[1]), Number(match[2]), Number(match[3]))
}

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export function resolveHeaderColumns(
  headerRow: unknown[],
  mapping: WpsPurchaseColumnMapping,
): { ok: true; indices: Record<WpsPurchaseFieldKey, number> } | { ok: false; missing: string[] } {
  const headers = (Array.isArray(headerRow) ? headerRow : []).map(cellText)
  const indices = {} as Record<WpsPurchaseFieldKey, number>
  const missing: string[] = []
  for (const field of WPS_PURCHASE_FIELDS) {
    const wanted = String(mapping[field.key] ?? '').trim()
    const index = wanted ? headers.indexOf(wanted) : -1
    if (index < 0) missing.push(wanted || field.label)
    else indices[field.key] = index
  }
  if (missing.length > 0) return { ok: false, missing }
  return { ok: true, indices }
}

export function buildWpsPurchaseRows(input: {
  headerRow: unknown[]
  dataRows: unknown[][]
  mapping: WpsPurchaseColumnMapping
  period: string
  storeName: string
}):
  | { ok: true; rows: Record<string, string>[]; skippedInvalidDate: number; skippedOtherMonth: number }
  | { ok: false; missing: string[] } {
  const resolved = resolveHeaderColumns(input.headerRow, input.mapping)
  if (!resolved.ok) return resolved
  const rows: Record<string, string>[] = []
  let skippedInvalidDate = 0
  let skippedOtherMonth = 0
  for (const row of input.dataRows) {
    if (!Array.isArray(row)) continue
    if (row.every((cell) => cellText(cell) === '')) continue
    const dateText = parseWpsDate(row[resolved.indices.date])
    if (dateText === null) {
      skippedInvalidDate += 1
      continue
    }
    if (String(input.period || '') !== '' && dateText.slice(0, 7) !== input.period) {
      skippedOtherMonth += 1
      continue
    }
    rows.push({
      店铺: input.storeName,
      日期: dateText,
      子订单编号: cellText(row[resolved.indices.subOrderNo]),
      采购单号: cellText(row[resolved.indices.purchaseNo]),
      登记采购金额: cellText(row[resolved.indices.purchaseAmount]),
      登记退款金额: cellText(row[resolved.indices.refundAmount]),
    })
  }
  return { ok: true, rows, skippedInvalidDate, skippedOtherMonth }
}
