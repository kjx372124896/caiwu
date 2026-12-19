export const ALIPAY_BILL_HEADERS = [
  '账务流水号',
  '业务流水号',
  '商户订单号',
  '商品名称',
  '发生时间',
  '对方账号',
  '收入金额（+元）',
  '支出金额（-元）',
  '账户余额（元）',
  '交易渠道',
  '业务类型',
  '备注',
] as const

export interface AlipayBillParseError {
  rowNumber?: number
  message: string
}

export interface ParsedAlipayBill {
  rows: Record<string, string | null>[]
  parseErrors: AlipayBillParseError[]
  accountId: string
  period: string
  startAt: string | null
  endAt: string | null
  exportedAt: string | null
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
export const ALIPAY_BILL_ACCOUNT_RE = /^[0-9A-Za-z@._+-]+$/

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function cleanCell(value: string): string {
  return String(value ?? '')
    .replace(/^[\t ]+|[\t ]+$/g, '')
    .trim()
}

function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  out.push(current)
  return out
}

function parseChineseDate(value: string): string | null {
  const match =
    /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
      value.trim(),
    )
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  let text = `${year}-${pad2(month)}-${pad2(day)}`
  if (match[4] !== undefined) {
    text += ` ${pad2(Number(match[4]))}:${match[5]}:${match[6] ?? '00'}`
  }
  return text
}

/** Decodes an Alipay bill export: UTF-8 (with/without BOM) or GB18030/GBK. */
export function decodeAlipayBillBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (utf8.includes('账务流水号')) return utf8
  } catch {
    // Not valid UTF-8; fall through to GB18030.
  }
  return new TextDecoder('gb18030').decode(bytes)
}

/**
 * Parses an Alipay 账务明细 CSV export. The metadata (#账号/#起始日期) supplies the
 * Alipay account and billing period, falling back to `账号_YYYYMM_...` in the file name.
 */
export function parseAlipayBillCsv(text: string, fileName?: string): ParsedAlipayBill {
  const normalized = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')

  let headerIndex = -1
  let headers: string[] = []
  let metaAccount = ''
  let metaStart = ''
  let metaEnd = ''
  let metaExported = ''

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith('#')) {
      const account = /账号[：:]\s*\[([^\]]*)\]/.exec(raw)
      if (account && !metaAccount) metaAccount = account[1].trim()
      const start = /起始日期[：:]\s*\[([^\]]*)\]/.exec(raw)
      if (start && !metaStart) metaStart = start[1].trim()
      const end = /终止日期[：:]\s*\[([^\]]*)\]/.exec(raw)
      if (end && !metaEnd) metaEnd = end[1].trim()
      const exported = /导出时间[：:]\s*\[([^\]]*)\]/.exec(raw)
      if (exported && !metaExported) metaExported = exported[1].trim()
      continue
    }
    headerIndex = i
    headers = splitCsvLine(raw).map((cell) => cleanCell(cell).replace(/^\uFEFF/, ''))
    break
  }

  if (headerIndex < 0) {
    throw new Error('不是有效的支付宝账务明细 CSV：未找到表头行')
  }
  const expected = [...ALIPAY_BILL_HEADERS]
  if (
    headers.length !== expected.length ||
    expected.some((name, index) => headers[index] !== name)
  ) {
    throw new Error(
      `不是有效的支付宝账务明细 CSV：表头应为 ${expected.length} 列（${expected.join('、')}）`,
    )
  }

  const startAt = metaStart ? parseChineseDate(metaStart) : null
  const endAt = metaEnd ? parseChineseDate(metaEnd) : null
  const exportedAt = metaExported ? parseChineseDate(metaExported) : null

  const fileMatch = /(\d{6,})_(\d{4})(\d{2})_/.exec(String(fileName ?? ''))
  const accountId = metaAccount || (fileMatch ? fileMatch[1] : '')
  const period = startAt
    ? startAt.slice(0, 7)
    : fileMatch
      ? `${fileMatch[2]}-${fileMatch[3]}`
      : ''

  if (!PERIOD_RE.test(period)) {
    throw new Error('无法识别账期：文件中缺少 #起始日期 元信息，文件名也不是 账号_YYYYMM_... 格式')
  }
  if (!accountId || accountId.includes('..') || !ALIPAY_BILL_ACCOUNT_RE.test(accountId)) {
    throw new Error(`无法识别支付宝账号：${accountId || '文件中缺少 #账号 元信息或文件名格式不正确'}`)
  }

  const rows: Record<string, string | null>[] = []
  const parseErrors: AlipayBillParseError[] = []
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const cells = splitCsvLine(raw)
    if (cells.length !== expected.length) {
      parseErrors.push({
        rowNumber: i + 1,
        message: `列数不一致：期望 ${expected.length} 列，实际 ${cells.length} 列`,
      })
      continue
    }
    const row: Record<string, string | null> = {}
    for (let c = 0; c < expected.length; c++) {
      const value = cleanCell(cells[c])
      row[expected[c]] = value === '' ? null : value
    }
    rows.push(row)
  }

  return { rows, parseErrors, accountId, period, startAt, endAt, exportedAt }
}
