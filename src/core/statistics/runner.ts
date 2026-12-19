import { randomUUID } from 'node:crypto'
import { type Db, transaction } from '../db/database'
import type {
  ExceptionInput,
  Metric,
  StatItem,
  StatResult,
  StoreAccount,
} from './types'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export type Disposition = 'pending' | 'handled' | 'ignored'

const DISPOSITIONS: ReadonlySet<string> = new Set<Disposition>(['pending', 'handled', 'ignored'])

export interface ExceptionRow {
  id: number
  bizKey: string
  itemId: string
  period: string
  type: string
  storeId: string | null
  refKey: string
  amountCents: number | null
  message: string
  isOpen: boolean
  disposition: Disposition
  note: string
  handledBy: string | null
  handledAt: string | null
}

export interface LatestStatRun {
  runId: string
  status: 'success' | 'failed'
  startedAt: string
  metrics: Metric[]
  details: Record<string, string | number | null>[]
  exceptions: ExceptionRow[]
}

interface RunRow {
  id: string
  status: 'success' | 'failed'
  started_at: string
  details_json: string
}

interface MetricRow {
  store_id: string | null
  metric_key: string
  label: string
  value_cents: number
  note: string | null
}

interface ExceptionDbRow {
  id: number
  biz_key: string
  item_id: string
  period: string
  type: string
  store_id: string | null
  ref_key: string
  amount_cents: number | null
  message: string
  is_open: number
  disposition: Disposition
  note: string
  handled_by: string | null
  handled_at: string | null
}

function safeParamsJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '{}'
  } catch {
    return '{}'
  }
}

export function exceptionBizKey(
  itemId: string,
  period: string,
  ex: Pick<ExceptionInput, 'type' | 'storeId' | 'refKey'>,
): string {
  return `${itemId}|${period}|${ex.type}|${ex.storeId ?? '-'}|${ex.refKey}`
}

export type StatCompute = (input: {
  itemId: string
  period: string
  params: unknown
  stores: StoreAccount[]
}) => Promise<StatResult>

export async function runStatistic(
  db: Db,
  item: StatItem<any>,
  input: { period: string; params: unknown; stores: StoreAccount[] },
  deps: { compute: StatCompute; now?: () => Date; newId?: () => string },
): Promise<{ runId: string; result: StatResult }> {
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID

  const { period } = input
  if (!PERIOD_RE.test(period)) throw new Error(`无效的期间 period：${period}`)

  const startedAt = now().toISOString()
  const recordFailed = (error: unknown, paramsJson: string): void => {
    const finishedAt = now().toISOString()
    const message = error instanceof Error ? error.message : String(error)
    db.prepare(
      `INSERT INTO statistics_runs
         (id, item_id, period, params_json, status, error, details_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, 'failed', ?, '[]', ?, ?)`,
    ).run(newId(), item.id, period, paramsJson, message, startedAt, finishedAt)
  }

  let parsed: unknown
  try {
    parsed = item.paramsSchema.parse(input.params)
  } catch (err) {
    recordFailed(err, '{}')
    throw err
  }

  let result: StatResult
  try {
    result = await deps.compute({
      itemId: item.id,
      period,
      params: parsed,
      stores: input.stores,
    })
  } catch (err) {
    recordFailed(err, safeParamsJson(input.params))
    throw err
  }

  const finishedAt = now().toISOString()
  return transaction(db, () => {
    const runId = newId()
    db.prepare(
      `INSERT INTO statistics_runs
         (id, item_id, period, params_json, status, error, details_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, 'success', NULL, ?, ?, ?)`,
    ).run(
      runId,
      item.id,
      period,
      safeParamsJson(input.params),
      JSON.stringify(result.details),
      startedAt,
      finishedAt,
    )

    const insertMetric = db.prepare(
      `INSERT INTO statistics_results (run_id, store_id, metric_key, label, value_cents, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    for (const metric of result.metrics) {
      insertMetric.run(
        runId,
        metric.storeId,
        metric.key,
        metric.label,
        metric.valueCents,
        metric.note ?? null,
      )
    }

    const findException = db.prepare('SELECT id FROM statistics_exceptions WHERE biz_key = ?')
    const updateException = db.prepare(
      `UPDATE statistics_exceptions
          SET type = ?, store_id = ?, ref_key = ?, amount_cents = ?, message = ?, last_run_id = ?, is_open = 1
        WHERE id = ?`,
    )
    const insertException = db.prepare(
      `INSERT INTO statistics_exceptions
         (biz_key, item_id, period, type, store_id, ref_key, amount_cents, message, is_open,
          first_run_id, last_run_id, disposition, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'pending', '')`,
    )

    const openBizKeys = new Set<string>()
    for (const ex of result.exceptions) {
      const bizKey = exceptionBizKey(item.id, period, ex)
      openBizKeys.add(bizKey)
      const existing = findException.get(bizKey) as { id: number } | undefined
      if (existing) {
        updateException.run(
          ex.type,
          ex.storeId,
          ex.refKey,
          ex.amountCents,
          ex.message,
          runId,
          existing.id,
        )
      } else {
        insertException.run(
          bizKey,
          item.id,
          period,
          ex.type,
          ex.storeId,
          ex.refKey,
          ex.amountCents,
          ex.message,
          runId,
          runId,
        )
      }
    }

    const openRows = db
      .prepare(
        'SELECT id, biz_key FROM statistics_exceptions WHERE item_id = ? AND period = ? AND is_open = 1',
      )
      .all(item.id, period) as unknown as { id: number; biz_key: string }[]
    const closeException = db.prepare('UPDATE statistics_exceptions SET is_open = 0 WHERE id = ?')
    for (const row of openRows) {
      if (!openBizKeys.has(row.biz_key)) closeException.run(row.id)
    }

    return { runId, result }
  })
}

export function getLatestStatRun(db: Db, itemId: string, period: string): LatestStatRun | null {
  const run = db
    .prepare(
      `SELECT id, status, started_at, details_json
         FROM statistics_runs
        WHERE item_id = ? AND period = ? AND status = 'success'
        ORDER BY started_at DESC, rowid DESC
        LIMIT 1`,
    )
    .get(itemId, period) as RunRow | undefined
  if (!run) return null

  const metricRows = db
    .prepare(
      `SELECT store_id, metric_key, label, value_cents, note
         FROM statistics_results
        WHERE run_id = ?
        ORDER BY id`,
    )
    .all(run.id) as unknown as MetricRow[]
  const metrics: Metric[] = metricRows.map((row) => {
    const metric: Metric = {
      storeId: row.store_id,
      key: row.metric_key,
      label: row.label,
      valueCents: row.value_cents,
    }
    if (row.note !== null) metric.note = row.note
    return metric
  })

  const exceptionRows = db
    .prepare(
      `SELECT * FROM statistics_exceptions
        WHERE item_id = ? AND period = ?
        ORDER BY is_open DESC, id`,
    )
    .all(itemId, period) as unknown as ExceptionDbRow[]
  const exceptions: ExceptionRow[] = exceptionRows.map((row) => ({
    id: row.id,
    bizKey: row.biz_key,
    itemId: row.item_id,
    period: row.period,
    type: row.type,
    storeId: row.store_id,
    refKey: row.ref_key,
    amountCents: row.amount_cents,
    message: row.message,
    isOpen: Boolean(row.is_open),
    disposition: row.disposition,
    note: row.note,
    handledBy: row.handled_by,
    handledAt: row.handled_at,
  }))

  return {
    runId: run.id,
    status: run.status,
    startedAt: run.started_at,
    metrics,
    details: JSON.parse(run.details_json) as Record<string, string | number | null>[],
    exceptions,
  }
}

export function setExceptionDisposition(
  db: Db,
  exceptionId: number,
  input: { disposition: Disposition; note?: string; handledBy?: string },
  now: () => Date = () => new Date(),
): void {
  if (!DISPOSITIONS.has(input.disposition)) {
    throw new Error(`无效的处理状态：${String(input.disposition)}`)
  }
  const sets = ['disposition = ?']
  const values: (string | number | null)[] = [input.disposition]
  if (input.disposition === 'pending') {
    // Returning to pending clears any previous handling metadata.
    sets.push('handled_at = NULL', 'handled_by = NULL')
  } else {
    sets.push('handled_at = ?')
    values.push(now().toISOString())
  }
  if (input.note !== undefined) {
    sets.push('note = ?')
    values.push(input.note)
  }
  if (input.handledBy !== undefined && input.disposition !== 'pending') {
    sets.push('handled_by = ?')
    values.push(input.handledBy)
  }
  values.push(exceptionId)
  const result = db
    .prepare(`UPDATE statistics_exceptions SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values)
  if (Number(result.changes) === 0) throw new Error(`异常记录不存在：${exceptionId}`)
}
