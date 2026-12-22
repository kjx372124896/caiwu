/**
 * Pure decision helpers for the 聚水潭 order export script.
 *
 * Every function here is dependency-free plain JavaScript: `jstOrdersScript` embeds
 * their exact source (via `Function.prototype.toString`) into the generated script
 * (top level for `runFlow`, inside `stepFn` for page.evaluate) and unit tests import
 * them from this module, so tests exercise the same implementation that runs live.
 *
 * Do not reference module-level constants from inside these functions and do not
 * use template literals/backticks, because the function source is embedded as text.
 */

export interface ExportLogRecord {
  autoId: string | number
  status?: unknown
  remark?: unknown
  exportType?: unknown
  created?: unknown
}

/** 导出记录状态分类：失败（生成文件失败/已取消/失败）、可下载、其他（等待中）。 */
export function classifyExportStatus(status: unknown): 'failed' | 'ready' | 'pending' {
  const text = String(status || '')
  if (/生成文件失败|已取消|失败/.test(text)) return 'failed'
  if (/等待下载|可下载|下载完成|已完成|成功/.test(text)) return 'ready'
  return 'pending'
}

/** 订单导出记录判定：export_type 以「订单」开头（实测值为「订单」）。 */
export function isOrderExportRecord(record: { exportType?: unknown } | null | undefined): boolean {
  if (!record || typeof record !== 'object') return false
  const exportType = String(record.exportType || '').trim()
  return exportType.indexOf('订单') === 0
}

/** 解析本地时间字符串（`YYYY-MM-DD HH:mm:ss`，也容忍缺省秒/仅日期）为时间戳（毫秒）；不可解析返回 null。 */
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

/** 把 Date 格式化为本地时间 `YYYY-MM-DD HH:mm:ss`。 */
export function formatLocalDateTime(date: Date): string {
  const pad = (n: number): string => (n < 10 ? '0' + n : String(n))
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  )
}

/**
 * 从导出记录列表中选出本次触发的记录：
 * - 排除基线中已存在的 autoId；
 * - 只接受订单导出（exportType 以「订单」开头）；
 * - created 可解析且已知触发时间时，要求 created >= 触发时间 - 5 秒（允许时钟偏差）；
 * - 多个候选时取数值 autoId 最小（最早）的一条；无可用数值时取列表顺序第一条。
 * 没有合格记录时返回 null（继续轮询）。
 */
export function selectExportRecord(
  records: ExportLogRecord[] | null | undefined,
  baseline: Set<string> | string[] | null | undefined,
  triggerTime: string | null | undefined,
): ExportLogRecord | null {
  const list: ExportLogRecord[] = Array.isArray(records) ? records : []
  const hasBaseline = (id: string): boolean => {
    if (!baseline) return false
    if (typeof (baseline as Set<string>).has === 'function') {
      return (baseline as Set<string>).has(id)
    }
    return (baseline as string[]).indexOf(id) >= 0
  }
  const triggerMs = triggerTime ? parseLocalDateTime(triggerTime) : null
  const skewMs = 5000
  const eligible: ExportLogRecord[] = []
  for (const rec of list) {
    if (!rec || rec.autoId === undefined || rec.autoId === null) continue
    const autoId = String(rec.autoId)
    if (hasBaseline(autoId)) continue
    if (!isOrderExportRecord(rec)) continue
    const createdMs = parseLocalDateTime(rec.created)
    if (createdMs !== null && triggerMs !== null && createdMs < triggerMs - skewMs) continue
    eligible.push(rec)
  }
  if (eligible.length === 0) return null
  let picked: ExportLogRecord | null = null
  let pickedNum = 0
  for (const rec of eligible) {
    const text = String(rec.autoId)
    if (!/^\d+$/.test(text)) continue
    const num = Number(text)
    if (picked === null || num < pickedNum) {
      picked = rec
      pickedNum = num
    }
  }
  return picked !== null ? picked : eligible[0]
}

/** 把 `#_jt_data` JSON 的一行导出记录映射为脚本内部字段；缺少 auto_id 时返回 null。 */
export function recordFromExportLogJsonRow(row: unknown): ExportLogRecord | null {
  if (!row || typeof row !== 'object') return null
  const source = row as Record<string, unknown>
  if (source.auto_id === undefined || source.auto_id === null) return null
  const autoId = String(source.auto_id).trim()
  if (!autoId) return null
  return {
    autoId: autoId,
    status: String(source.status || '').replace(/\s+/g, ' ').trim(),
    remark: String(source.message || source.remark || source.oper || '')
      .replace(/\s+/g, ' ')
      .trim(),
    exportType: String(source.export_type || '').replace(/\s+/g, ' ').trim(),
    created: String(source.created || '').replace(/\s+/g, ' ').trim(),
  }
}

/**
 * 把 export_log.aspx 的 jTable 网格（表头文本 + 每行单元格文本）解析为导出记录。
 * 表头缺少记录ID/状态列时返回 null（调用方继续找下一个文档）。
 */
export function parseExportLogGridRows(
  headerTexts: unknown,
  rows: unknown,
): { ok: boolean; records: ExportLogRecord[] } | null {
  const headers = Array.isArray(headerTexts) ? headerTexts.map((s) => String(s || '')) : []
  const idIdx = headers.findIndex((s) => s.indexOf('记录ID') >= 0 || /auto/i.test(s))
  const statusIdx = headers.findIndex((s) => s.indexOf('状态') >= 0)
  if (idIdx < 0 || statusIdx < 0) return null
  const remarkIdx = headers.findIndex((s) => /错误消息|备注|说明|原因|消息|信息/.test(s))
  const exportTypeIdx = headers.findIndex((s) => s.indexOf('导出类型') >= 0)
  const createdIdx = headers.findIndex((s) => s.indexOf('创建时间') >= 0)
  const records: ExportLogRecord[] = []
  const list = Array.isArray(rows) ? rows : []
  for (const rawTexts of list) {
    const cells = Array.isArray(rawTexts) ? rawTexts.map((t) => String(t || '')) : []
    if (cells.length === 0) continue
    const autoId = String(cells[idIdx] || '').trim()
    if (!autoId || !/^[0-9A-Za-z_-]+$/.test(autoId)) continue
    records.push({
      autoId: autoId,
      status: String(cells[statusIdx] || '').trim(),
      remark: String(remarkIdx >= 0 ? cells[remarkIdx] || '' : '').trim(),
      exportType: String(exportTypeIdx >= 0 ? cells[exportTypeIdx] || '' : '').trim(),
      created: String(createdIdx >= 0 ? cells[createdIdx] || '' : '').trim(),
    })
  }
  return { ok: true, records: records }
}

/** 从 GetTemplate 返回的 FldMaps 提取字段名：按 `;` 分段，取每段最后一个空格之后的文本。 */
export function namesFromFldMaps(rv: unknown): string[] {
  const names: string[] = []
  const raw =
    rv && typeof rv === 'object' ? (rv as { FldMaps?: unknown }).FldMaps : null
  const maps =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : ({} as Record<string, unknown>)
  for (const key of Object.keys(maps)) {
    const val = maps[key]
    if (typeof val !== 'string' || val === '') continue
    for (const part of val.split(';')) {
      const seg = part.trim()
      if (!seg) continue
      const sp = seg.lastIndexOf(' ')
      const name = sp >= 0 ? seg.slice(sp + 1).trim() : seg
      if (name) names.push(name)
    }
  }
  // 特殊字段（如「订单退款金额」对应的 #refund）不在 FldMaps 的字符串分组里，
  // 而是以布尔开关返回；这些开关为 true 时同样视为已勾选字段。
  const specialFlags: Record<string, string> = {
    refund: '订单退款金额',
    gj_lid: '国际物流公司及单号',
    costprice: '成本价',
    isshortname: '简称',
    ismultishortname: '多简称',
    isskucode: '国标码',
    issplitcombine: '拆分组合商品成单品',
    cb_sign_time: '物流签收时间',
  }
  for (const flag of Object.keys(specialFlags)) {
    const value = maps[flag]
    if (value === true || value === 'true' || value === 1 || value === '1') {
      names.push(specialFlags[flag])
    }
  }
  return names
}

/** 比较配置字段与实际勾选字段：返回未勾选字段与被忽略之外的多余勾选字段。 */
export function compareFieldSelection(
  fields: string[],
  checkedNames: string[],
  isIgnored?: ((name: string) => boolean) | null,
): { notChecked: string[]; extra: string[] } {
  const checkedSet = new Set(checkedNames)
  const notChecked: string[] = []
  const extra: string[] = []
  for (const f of fields) {
    if (checkedSet.has(f)) continue
    notChecked.push(f)
  }
  for (const name of checkedNames) {
    if (fields.indexOf(name) >= 0) continue
    if (extra.indexOf(name) >= 0) continue
    if (typeof isIgnored === 'function' && isIgnored(name)) continue
    extra.push(name)
  }
  return { notChecked: notChecked, extra: extra }
}

/** 比较 FldSorts 序号与配置字段顺序；只比较出现在 FldSorts 中的配置字段。不一致时返回提示文本。 */
export function fieldOrderMismatch(fields: string[], sorts: unknown): string {
  const map =
    sorts && typeof sorts === 'object' ? (sorts as Record<string, unknown>) : ({} as Record<string, unknown>)
  const present = Object.keys(map).filter((n) => fields.indexOf(n) >= 0)
  if (present.length === 0) return ''
  const expected = fields.filter((f) => present.indexOf(f) >= 0)
  const actual = present.slice().sort((a, b) => Number(map[a]) - Number(map[b]))
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] !== actual[i]) return '保存后字段顺序不一致'
  }
  return ''
}

/** 汇总 verifyByRpc 的三类校验（未勾选/多余勾选/乱序），返回校验结果与错误消息。 */
export function checkFldMaps(
  rv: unknown,
  fields: string[],
  isIgnored?: ((name: string) => boolean) | null,
): { ok: boolean; error: string; notChecked: string[]; extra: string[]; orderMismatch: string } {
  const checkedNames = namesFromFldMaps(rv)
  const compared = compareFieldSelection(fields, checkedNames, isIgnored)
  const sorts = rv && typeof rv === 'object' ? (rv as { FldSorts?: unknown }).FldSorts : null
  const orderMismatch = fieldOrderMismatch(fields, sorts)
  const parts: string[] = []
  if (compared.notChecked.length > 0) parts.push('未勾选字段：' + compared.notChecked.join('、'))
  if (compared.extra.length > 0) parts.push('多余勾选字段：' + compared.extra.join('、'))
  if (orderMismatch) parts.push(orderMismatch)
  return {
    ok: parts.length === 0,
    error: parts.join('；'),
    notChecked: compared.notChecked,
    extra: compared.extra,
    orderMismatch: orderMismatch,
  }
}
