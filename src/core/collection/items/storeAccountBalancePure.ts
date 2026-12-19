/**
 * Pure decision helpers for the 店铺账号-账户余额 collection script.
 *
 * Keep these functions free of module-level references and template literals:
 * their exact source is embedded into the generated EGO script via
 * `Function.prototype.toString`, and unit tests exercise the same implementation.
 */

export interface SettlementBalanceResult {
  ok: boolean
  balance: string | null
  error: string
}

export interface LatestBalanceSpec {
  dateHeader: string
  timeHeader: string
  balanceHeader: string
  dateIndex: number
  timeIndex: number
  balanceIndex: number
}

export interface LatestBalanceResult {
  ok: boolean
  balance: string | null
  matched: number
  total: number
  error: string
}

/** Extracts the first valid amount from a cell text (`￥10,433.15` -> `10433.15`, `500.00明细` -> `500.00`). */
export function normalizeMoney(value: unknown): string | null {
  const text = String(value == null ? '' : value)
    .replace(/[\s￥¥]/g, '')
    .replace(/−/g, '-')
  const match = /^([+-]?)(\d+(?:,\d{3})*(?:\.\d+)?)(?![.\d])/.exec(text)
  if (!match) return null
  const cleaned = match[2].replace(/,/g, '')
  return match[1] === '-' ? '-' + cleaned : cleaned
}

/** Parses `YYYY-MM-DD[ HH:mm:ss]` as UTC milliseconds; returns null when invalid. */
export function parseTableDateTime(value: unknown): number | null {
  const text = String(value == null ? '' : value).trim()
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = match[4] === undefined ? 0 : Number(match[4])
  const minute = match[5] === undefined ? 0 : Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  if (!Number.isFinite(ms)) return null
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

/** Returns the YYYY-MM-DD date 364 days before `endDate` (stays inside the 万相台 1-year range limit). */
export function lookbackStartDate(endDate: string): string {
  const text = String(endDate == null ? '' : endDate).trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) throw new Error('无效的日期：' + text)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const base = Date.UTC(year, month - 1, day)
  const check = new Date(base)
  if (
    !Number.isFinite(base) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error('无效的日期：' + text)
  }
  const past = new Date(base - 364 * 24 * 60 * 60 * 1000)
  const pad = (n: number): string => (n < 10 ? '0' + n : String(n))
  return (
    past.getUTCFullYear() + '-' + pad(past.getUTCMonth() + 1) + '-' + pad(past.getUTCDate())
  )
}

/** Picks the 期末余额 of the settlement monthly summary row whose 日期 equals `YYYYMM` of `period`. */
export function selectSettlementBalance(
  headers: unknown,
  rows: unknown,
  period: string,
): SettlementBalanceResult {
  const headerList = Array.isArray(headers)
    ? headers.map((entry) => String(entry == null ? '' : entry).trim())
    : []
  let dateIndex = -1
  let balanceIndex = -1
  for (let i = 0; i < headerList.length; i++) {
    if (dateIndex < 0 && headerList[i].indexOf('日期') >= 0) dateIndex = i
    if (balanceIndex < 0 && headerList[i].indexOf('期末余额') >= 0) balanceIndex = i
  }
  if (dateIndex < 0 || balanceIndex < 0) {
    return { ok: false, balance: null, error: '月汇总表格缺少日期或期末余额列' }
  }
  const periodKey = String(period == null ? '' : period).replace('-', '')
  const rowList: unknown[] = Array.isArray(rows) ? rows : []
  let target: unknown[] | null = null
  for (const row of rowList) {
    if (!Array.isArray(row)) continue
    const dateText = String(row[dateIndex] == null ? '' : row[dateIndex]).trim()
    if (dateText === periodKey) {
      target = row
      break
    }
  }
  if (!target) {
    return {
      ok: false,
      balance: null,
      error: '未找到账期 ' + String(period) + ' 的月汇总记录',
    }
  }
  const raw = String(target[balanceIndex] == null ? '' : target[balanceIndex]).trim()
  if (/^[-—]+$/.test(raw)) {
    return {
      ok: false,
      balance: null,
      error: '账期 ' + String(period) + ' 的期末余额暂未提供',
    }
  }
  const balance = normalizeMoney(raw)
  if (balance === null) {
    return { ok: false, balance: null, error: '期末余额格式无法识别：' + raw }
  }
  return { ok: true, balance: balance, error: '' }
}

/**
 * Filters table rows whose date part lies in [startDate, endDate], orders them by the
 * record-time column descending and returns the balance of the newest row.
 */
export function selectLatestBalance(
  headers: unknown,
  rows: unknown,
  spec: LatestBalanceSpec,
  startDate: string,
  endDate: string,
): LatestBalanceResult {
  const headerList = Array.isArray(headers)
    ? headers.map((entry) => String(entry == null ? '' : entry).trim())
    : []
  const findIndex = (name: unknown, fallback: unknown): number => {
    const headerName = String(name == null ? '' : name)
    const fallbackIndex = Number(fallback)
    if (headerName !== '') {
      for (let i = 0; i < headerList.length; i++) {
        if (headerList[i].indexOf(headerName) >= 0) return i
      }
    }
    return Number.isFinite(fallbackIndex) ? fallbackIndex : -1
  }
  const dateIndex = findIndex(spec.dateHeader, spec.dateIndex)
  const timeIndex = findIndex(spec.timeHeader, spec.timeIndex)
  const balanceIndex = findIndex(spec.balanceHeader, spec.balanceIndex)
  const rowList: unknown[] = Array.isArray(rows) ? rows : []
  let total = 0
  const matched: unknown[][] = []
  for (const row of rowList) {
    if (!Array.isArray(row)) continue
    total += 1
    const dateText = String(row[dateIndex] == null ? '' : row[dateIndex]).trim().slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) continue
    if (dateText < startDate || dateText > endDate) continue
    matched.push(row)
  }
  if (matched.length === 0) {
    if (total > 0) {
      return {
        ok: false,
        balance: null,
        matched: 0,
        total: total,
        error:
          '页面返回的记录日期不在账期 ' + startDate + ' ~ ' + endDate + ' 内',
      }
    }
    return { ok: false, balance: null, matched: 0, total: 0, error: '' }
  }
  const decorated = matched.map((row, index) => {
    const timeText = String(row[timeIndex] == null ? '' : row[timeIndex]).trim()
    let ms = parseTableDateTime(timeText)
    if (ms === null) {
      ms = parseTableDateTime(String(row[dateIndex] == null ? '' : row[dateIndex]).trim())
    }
    return { row: row, ms: ms === null ? 0 : ms, index: index }
  })
  decorated.sort((a, b) => {
    if (b.ms !== a.ms) return b.ms - a.ms
    return a.index - b.index
  })
  const top = decorated[0].row
  const raw = String(top[balanceIndex] == null ? '' : top[balanceIndex]).trim()
  const balance = normalizeMoney(raw)
  if (balance === null) {
    return {
      ok: false,
      balance: null,
      matched: matched.length,
      total: total,
      error: '余额格式无法识别：' + raw,
    }
  }
  return {
    ok: true,
    balance: balance,
    matched: matched.length,
    total: total,
    error: '',
  }
}
