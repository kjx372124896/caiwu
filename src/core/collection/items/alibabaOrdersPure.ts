/**
 * Pure decision helpers for the 阿里巴巴（1688）订单导出脚本.
 *
 * Keep these functions free of template literals and module-level references: their
 * exact source is embedded into the generated EGO script via `Function.prototype.toString`,
 * and unit tests exercise the same implementation.
 */

/** 解析本地时间字符串（`YYYY-MM-DD HH:mm:ss`）为时间戳（毫秒）；不可解析返回 null。 */
export function parseLocalDateTime(value: unknown): number | null {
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
  const ms = new Date(year, month - 1, day, hour, minute, second).getTime()
  return Number.isFinite(ms) ? ms : null
}

export function classifyAlibabaExportStatus(status: unknown): 'failed' | 'ready' | 'pending' {
  const text = String(status == null ? '' : status)
  if (/失败|取消|异常/.test(text)) return 'failed'
  if (/成功|已完成|完成/.test(text)) return 'ready'
  return 'pending'
}

export function parseAlibabaExportResponse(
  text: unknown,
): { ok: boolean; createdAtMs: number | null; error: string } {
  const raw = String(text == null ? '' : text)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      createdAtMs: null,
      error: '导出接口返回内容无法解析：' + String((err && (err as Error).message) || err),
    }
  }
  const body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const ret = Array.isArray(body.ret) ? body.ret.map((item) => String(item || '')) : []
  const retText = ret.length > 0 ? ret[0] : ''
  const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {}
  const rawStamp = data.data
  const stamp =
    typeof rawStamp === 'number'
      ? String(rawStamp)
      : typeof rawStamp === 'string'
        ? rawStamp.trim()
        : ''
  if (/^SUCCESS/i.test(retText) && /^\d+$/.test(stamp)) {
    return { ok: true, createdAtMs: Number(stamp), error: '' }
  }
  let message = ''
  if (retText) {
    const sep = retText.indexOf('::')
    message = sep >= 0 ? retText.slice(sep + 2).trim() : retText.trim()
  }
  if (!message) {
    const fallback = body.msg || body.message || body.errorMessage
    if (typeof fallback === 'string' && fallback.trim()) message = fallback.trim()
  }
  return {
    ok: false,
    createdAtMs: null,
    error: message || '导出接口响应无效',
  }
}

export function selectAlibabaExportRecord<T extends { createdAt?: unknown }>(
  rows: T[] | null | undefined,
  expectedCreatedAtMs: number,
  toleranceMs?: number,
): T | null {
  const list: T[] = Array.isArray(rows) ? rows : []
  const expected = Number(expectedCreatedAtMs)
  if (!Number.isFinite(expected)) return null
  const tolerance =
    typeof toleranceMs === 'number' && Number.isFinite(toleranceMs) && toleranceMs >= 0
      ? toleranceMs
      : 15000
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const rowMs = parseLocalDateTime(row.createdAt)
    if (rowMs === null) continue
    if (Math.abs(rowMs - expected) <= tolerance) return row
  }
  return null
}

export function isLoginErrorMessage(message: unknown): boolean {
  return /登录|会话|令牌|未授权|session|token|passport/i.test(String(message == null ? '' : message))
}
