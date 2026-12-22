export const SYSTEM_COLUMNS = ['行序号', '原始文件编号', '账号编号', '账期'] as const
const SYSTEM_SET = new Set<string>(SYSTEM_COLUMNS)

export type TypeHint = '数字' | '文本'

export interface DynamicColumnMeta {
  原始表头: string
  物理列名: string
  类型提示: TypeHint
}

const TABLE_NAME_RE = /^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$/
const CJK_RE = /[\u4e00-\u9fff]/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const NUMERIC_RE = /^-?\d+(\.\d+)?$/

export function assertValidDynamicTableName(name: string): void {
  if (
    typeof name !== 'string' ||
    !TABLE_NAME_RE.test(name) ||
    Buffer.byteLength(name, 'utf8') > 63
  ) {
    throw new Error(`数据表名不合法：${String(name)}`)
  }
}

export function isDirectColumnName(header: string, tableName: string): boolean {
  if (typeof header !== 'string' || header === '') return false
  if (CONTROL_RE.test(header)) return false
  if (!CJK_RE.test(header)) return false
  if (Buffer.byteLength(header, 'utf8') > 63) return false
  if (SYSTEM_SET.has(header)) return false
  if (tableName && header === tableName) return false
  return true
}

export function inferTypeHint(value: unknown): TypeHint {
  if (typeof value === 'number') return Number.isFinite(value) ? '数字' : '文本'
  if (typeof value === 'string' && NUMERIC_RE.test(value.trim())) return '数字'
  return '文本'
}

export function toDbText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  const text = JSON.stringify(value)
  return text === undefined ? null : text
}

function firstNonNullValue(samples: Record<string, unknown>[], header: string): unknown {
  for (const row of samples) {
    if (!Object.prototype.hasOwnProperty.call(row, header)) continue
    const value = row[header]
    if (value !== null && value !== undefined) return value
  }
  return null
}

export function planDynamicColumns(
  headers: string[],
  existing: DynamicColumnMeta[],
  samples: Record<string, unknown>[],
  tableName = '',
): { columns: DynamicColumnMeta[]; added: DynamicColumnMeta[] } {
  const columns: DynamicColumnMeta[] = existing.map((column) => ({ ...column }))
  const seenHeaders = new Set(columns.map((column) => column.原始表头))
  const usedPhysical = new Set<string>([...SYSTEM_COLUMNS, ...columns.map((c) => c.物理列名)])
  const added: DynamicColumnMeta[] = []

  for (const header of headers) {
    if (typeof header !== 'string' || header === '') continue
    if (seenHeaders.has(header)) continue
    seenHeaders.add(header)
    let physical: string
    if (isDirectColumnName(header, tableName) && !usedPhysical.has(header)) {
      physical = header
    } else {
      let index = 1
      while (usedPhysical.has(`列${index}`)) index += 1
      physical = `列${index}`
    }
    usedPhysical.add(physical)
    const meta: DynamicColumnMeta = {
      原始表头: header,
      物理列名: physical,
      类型提示: inferTypeHint(firstNonNullValue(samples, header)),
    }
    columns.push(meta)
    added.push(meta)
  }
  return { columns, added }
}
