import { randomUUID } from 'node:crypto'
import { type Db, transaction } from '../db/database'
import { getCollectionTableMeta } from '../data/tables'
import {
  checkAlipayManualMatch,
  checkRegistrationManualMatch,
  reconcileProcurement,
  type ManualAlipayMatch,
  type ManualRegistrationMatch,
  type ProcurementReconciliationInput,
  type ProcurementReconciliationResult,
  type ReconciliationRawRow,
  type ReconciliationSourceInput,
  type RemoveAlipayManualMatchInput,
  type RemoveRegistrationManualMatchInput,
  type SaveAlipayManualMatchInput,
  type SaveRegistrationManualMatchInput,
} from './procurementReconciliation'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

const ALIPAY_REQUIRED = [
  '账号编号',
  '账务流水号',
  '业务流水号',
  '商户订单号',
  '商品名称',
  '发生时间',
  '收入金额（+元）',
  '支出金额（-元）',
  '业务类型',
  '备注',
]
const ALIPAY_OPTIONAL = ['账号名称']
const ALIBABA_REQUIRED = ['订单编号', '实付款(元)', '订单状态', '订单付款时间']
const ALIBABA_OPTIONAL = ['货品标题']
const WPS_REQUIRED = ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额']

type Sources = Pick<
  ProcurementReconciliationInput,
  'procurementAlipay' | 'alibabaOrders' | 'purchaseRegistration'
>

interface ManualMatches {
  manualAlipayMatches: ManualAlipayMatch[]
  manualRegistrationMatches: ManualRegistrationMatch[]
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

function validatePeriod(period: string): void {
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new Error(`无效的账期 period：${String(period)}`)
  }
}

function text(value: unknown): string {
  return String(value ?? '').trim()
}

function normalizeOrderNos(orderNos: unknown): string[] {
  if (!Array.isArray(orderNos)) return []
  const unique = new Set<string>()
  for (const value of orderNos) {
    const trimmed = text(value)
    if (trimmed) unique.add(trimmed)
  }
  return [...unique].sort((a, b) => a.localeCompare(b))
}

function toIsoTime(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? String(value ?? '') : date.toISOString()
}

function readDynamicSource(
  db: Db,
  itemId: string,
  period: string,
  requiredColumns: string[],
  optionalColumns: string[],
): ReconciliationSourceInput {
  const meta = getCollectionTableMeta(db, itemId)
  if (!meta) return { tableFound: false, missingColumns: [], rows: [] }

  const physicalByHeader = new Map(
    meta.columns.map((column) => [column.原始表头, column.物理列名]),
  )
  const missingColumns = requiredColumns.filter(
    (column) => column !== '账号编号' && !physicalByHeader.has(column),
  )
  if (missingColumns.length > 0) {
    return { tableFound: true, missingColumns, rows: [] }
  }

  const selectParts: string[] = []
  for (const column of [...requiredColumns, ...optionalColumns]) {
    if (physicalByHeader.has(column)) {
      selectParts.push(
        `t.${quoteIdent(physicalByHeader.get(column) as string)} AS ${quoteIdent(column)}`,
      )
    } else if (column === '账号编号') {
      selectParts.push('t."账号编号" AS "账号编号"')
    } else {
      selectParts.push(`NULL AS ${quoteIdent(column)}`)
    }
  }

  const rows = db
    .prepare(
      `SELECT ${selectParts.join(', ')}
         FROM ${quoteIdent(meta.tableName)} t
         JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
        WHERE rf."是否当前" = 1 AND t."账期" = ?`,
    )
    .all(period) as unknown as Record<string, unknown>[]

  const normalized: ReconciliationRawRow[] = rows.map((row) => {
    const out: ReconciliationRawRow = {}
    for (const key of Object.keys(row)) {
      const value = row[key]
      out[key] = value === null || value === undefined ? null : String(value)
    }
    return out
  })

  return { tableFound: true, missingColumns: [], rows: normalized }
}

function readSources(db: Db, period: string): Sources {
  const procurementAlipay = readDynamicSource(
    db,
    'procurement-alipay-bill',
    period,
    ALIPAY_REQUIRED,
    ALIPAY_OPTIONAL,
  )
  const alibabaOrders = readDynamicSource(
    db,
    'alibaba-orders',
    period,
    ALIBABA_REQUIRED,
    ALIBABA_OPTIONAL,
  )
  const purchaseRegistration = readDynamicSource(
    db,
    'wps-purchase-registration',
    period,
    WPS_REQUIRED,
    [],
  )
  return { procurementAlipay, alibabaOrders, purchaseRegistration }
}

interface AlipayMatchDbRow {
  账号编号: string
  账务流水号: string
  差额原因: string
  创建人编号: string | null
  创建时间: unknown
}

interface AlipayMatchItemDbRow {
  账号编号: string
  账务流水号: string
  订单编号: string
}

function readManualMatches(db: Db, period: string): ManualMatches {
  const alipayRows = db
    .prepare(
      `SELECT m."账号编号", m."账务流水号", m."差额原因", m."创建人编号", m."创建时间"
         FROM "手工支付宝匹配" m
        WHERE m."账期" = ?`,
    )
    .all(period) as unknown as AlipayMatchDbRow[]
  const alipayItems = db
    .prepare(
      `SELECT m."账号编号", m."账务流水号", i."订单编号"
         FROM "手工支付宝匹配" m
         JOIN "手工支付宝匹配订单" i ON i."匹配编号" = m."编号"
        WHERE m."账期" = ?`,
    )
    .all(period) as unknown as AlipayMatchItemDbRow[]
  const regRows = db
    .prepare(
      `SELECT "登记行标识","创建人编号","创建时间"
         FROM "手工登记匹配" WHERE "账期" = ?`,
    )
    .all(period) as unknown as { 登记行标识: string; 创建人编号: string | null; 创建时间: unknown }[]
  const regItems = db
    .prepare(
      `SELECT m."登记行标识", i."订单编号"
         FROM "手工登记匹配" m
         JOIN "手工登记匹配订单" i ON i."匹配编号" = m."编号"
        WHERE m."账期" = ?`,
    )
    .all(period) as unknown as { 登记行标识: string; 订单编号: string }[]

  const ordersByAlipayKey = new Map<string, string[]>()
  for (const item of alipayItems) {
    const key = `${item.账号编号}\u0000${item.账务流水号}`
    const list = ordersByAlipayKey.get(key) ?? []
    list.push(item.订单编号)
    ordersByAlipayKey.set(key, list)
  }
  const manualAlipayMatches: ManualAlipayMatch[] = alipayRows.map((row) => ({
    accountId: row.账号编号,
    transactionNo: row.账务流水号,
    orderNos: ordersByAlipayKey.get(`${row.账号编号}\u0000${row.账务流水号}`) ?? [],
    differenceReason: row.差额原因 ?? '',
    createdBy: row.创建人编号,
    createdAt: toIsoTime(row.创建时间),
  }))

  const ordersByRegKey = new Map<string, string[]>()
  for (const item of regItems) {
    const list = ordersByRegKey.get(item.登记行标识) ?? []
    list.push(item.订单编号)
    ordersByRegKey.set(item.登记行标识, list)
  }
  const manualRegistrationMatches: ManualRegistrationMatch[] = regRows.map((row) => ({
    registrationKey: row.登记行标识,
    orderNos: ordersByRegKey.get(row.登记行标识) ?? [],
    createdBy: row.创建人编号,
    createdAt: toIsoTime(row.创建时间),
  }))

  return { manualAlipayMatches, manualRegistrationMatches }
}

function reconcileFrom(
  period: string,
  sources: Sources,
  matches: ManualMatches,
): ProcurementReconciliationResult {
  return reconcileProcurement({
    period,
    ...sources,
    manualAlipayMatches: matches.manualAlipayMatches,
    manualRegistrationMatches: matches.manualRegistrationMatches,
  })
}

function loadProcurementReconciliationSync(
  db: Db,
  period: string,
): ProcurementReconciliationResult {
  validatePeriod(period)
  const sources = readSources(db, period)
  const matches = readManualMatches(db, period)
  return reconcileFrom(period, sources, matches)
}

export async function loadProcurementReconciliation(
  db: Db,
  period: string,
): Promise<ProcurementReconciliationResult> {
  return loadProcurementReconciliationSync(db, period)
}

export async function saveAlipayManualMatch(
  db: Db,
  input: SaveAlipayManualMatchInput,
): Promise<ProcurementReconciliationResult> {
  validatePeriod(input.period)
  const accountId = text(input.accountId)
  const transactionNo = text(input.transactionNo)
  if (!accountId || !transactionNo) throw new Error('缺少支付宝流水标识')
  const orderNos = normalizeOrderNos(input.orderNos)

  return transaction(db, () => {
    const sources = readSources(db, input.period)
    const matches = readManualMatches(db, input.period)
    const others = matches.manualAlipayMatches.filter(
      (match) => !(match.accountId === accountId && match.transactionNo === transactionNo),
    )
    const base = reconcileFrom(input.period, sources, {
      manualAlipayMatches: others,
      manualRegistrationMatches: matches.manualRegistrationMatches,
    })
    const check = checkAlipayManualMatch(base, {
      accountId,
      transactionNo,
      orderNos,
      differenceReason: input.differenceReason,
    })
    if (!check.ok) throw new Error(check.message ?? '手工匹配参数无效')

    db.prepare(
      `DELETE FROM "手工支付宝匹配"
        WHERE "账期" = ? AND "账号编号" = ? AND "账务流水号" = ?`,
    ).run(input.period, accountId, transactionNo)
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    db.prepare(
      `INSERT INTO "手工支付宝匹配"
         ("编号","账期","账号编号","账务流水号","差额原因","创建人编号","创建时间")
       VALUES (?,?,?,?,?,?,?)`,
    ).run(id, input.period, accountId, transactionNo, check.normalizedReason, null, createdAt)
    const insertItem = db.prepare(
      `INSERT INTO "手工支付宝匹配订单" ("匹配编号","订单编号") VALUES (?,?)`,
    )
    for (const orderNo of orderNos) {
      insertItem.run(id, orderNo)
    }

    return reconcileFrom(input.period, sources, {
      manualAlipayMatches: [
        ...others,
        {
          accountId,
          transactionNo,
          orderNos,
          differenceReason: check.normalizedReason,
          createdBy: null,
          createdAt,
        },
      ],
      manualRegistrationMatches: matches.manualRegistrationMatches,
    })
  })
}

export async function removeAlipayManualMatch(
  db: Db,
  input: RemoveAlipayManualMatchInput,
): Promise<ProcurementReconciliationResult> {
  validatePeriod(input.period)
  const accountId = text(input.accountId)
  const transactionNo = text(input.transactionNo)
  return transaction(db, () => {
    db.prepare(
      `DELETE FROM "手工支付宝匹配"
        WHERE "账期" = ? AND "账号编号" = ? AND "账务流水号" = ?`,
    ).run(input.period, accountId, transactionNo)
    return loadProcurementReconciliationSync(db, input.period)
  })
}

export async function saveRegistrationManualMatch(
  db: Db,
  input: SaveRegistrationManualMatchInput,
): Promise<ProcurementReconciliationResult> {
  validatePeriod(input.period)
  const registrationKey = text(input.registrationKey)
  if (!registrationKey) throw new Error('缺少采购登记行标识')
  const orderNos = normalizeOrderNos(input.orderNos)

  return transaction(db, () => {
    const sources = readSources(db, input.period)
    const matches = readManualMatches(db, input.period)
    const others = matches.manualRegistrationMatches.filter(
      (match) => match.registrationKey !== registrationKey,
    )
    const base = reconcileFrom(input.period, sources, {
      manualAlipayMatches: matches.manualAlipayMatches,
      manualRegistrationMatches: others,
    })
    const check = checkRegistrationManualMatch(base, { registrationKey, orderNos })
    if (!check.ok) throw new Error(check.message ?? '手工匹配参数无效')

    db.prepare(`DELETE FROM "手工登记匹配" WHERE "账期" = ? AND "登记行标识" = ?`).run(
      input.period,
      registrationKey,
    )
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    db.prepare(
      `INSERT INTO "手工登记匹配"
         ("编号","账期","登记行标识","创建人编号","创建时间") VALUES (?,?,?,?,?)`,
    ).run(id, input.period, registrationKey, null, createdAt)
    const insertItem = db.prepare(
      `INSERT INTO "手工登记匹配订单" ("匹配编号","订单编号") VALUES (?,?)`,
    )
    for (const orderNo of orderNos) {
      insertItem.run(id, orderNo)
    }

    return reconcileFrom(input.period, sources, {
      manualAlipayMatches: matches.manualAlipayMatches,
      manualRegistrationMatches: [
        ...others,
        { registrationKey, orderNos, createdBy: null, createdAt },
      ],
    })
  })
}

export async function removeRegistrationManualMatch(
  db: Db,
  input: RemoveRegistrationManualMatchInput,
): Promise<ProcurementReconciliationResult> {
  validatePeriod(input.period)
  const registrationKey = text(input.registrationKey)
  return transaction(db, () => {
    db.prepare(`DELETE FROM "手工登记匹配" WHERE "账期" = ? AND "登记行标识" = ?`).run(
      input.period,
      registrationKey,
    )
    return loadProcurementReconciliationSync(db, input.period)
  })
}
