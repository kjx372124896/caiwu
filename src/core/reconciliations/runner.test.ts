import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z, ZodError } from 'zod'
import { migrate, openDatabase, type Db } from '../db/database'
import type { ExceptionInput, ItemResult, PeriodContext, ReconciliationItem } from './types'
import { getLatestRun, runReconciliation, setExceptionDisposition } from './runner'

const exA: ExceptionInput = {
  type: 'amount_mismatch',
  storeId: null,
  refKey: 'A',
  amountCents: 500,
  message: '金额不一致 A',
}
const exB: ExceptionInput = {
  type: 'missing_order',
  storeId: 'store-1',
  refKey: 'B',
  amountCents: 1200,
  message: '缺少订单 B',
}
const exC: ExceptionInput = {
  type: 'refund_mismatch',
  storeId: 'store-2',
  refKey: 'C',
  amountCents: null,
  message: '退款不一致 C',
}

function makeResult(exceptions: ExceptionInput[], overrides: Partial<ItemResult> = {}): ItemResult {
  return {
    metrics: [
      { storeId: null, key: 'total_diff', label: '总差异', valueCents: 1700, note: '含两家店' },
      { storeId: 'store-1', key: 'diff', label: '店铺差异', valueCents: 1200 },
    ],
    details: [
      { label: '订单数', value: 3 },
      { label: '备注', value: null },
    ],
    exceptions,
    inputRawFileIds: ['raw-1', 'raw-2'],
    ...overrides,
  }
}

type FakeItem = ReconciliationItem<{ flag: boolean }> & {
  next(exceptions: ExceptionInput[], overrides?: Partial<ItemResult>): void
  failWith(err: Error | null): void
  calls: { params: { flag: boolean }; ctx: PeriodContext }[]
}

function fakeItem(
  initial: ExceptionInput[],
  opts?: { async?: boolean; id?: string; name?: string }
): FakeItem {
  let current = initial
  let overrides: Partial<ItemResult> = {}
  let error: Error | null = null
  const calls: { params: { flag: boolean }; ctx: PeriodContext }[] = []
  const item: FakeItem = {
    id: opts?.id ?? 'fake',
    name: opts?.name ?? '假对账项',
    paramsSchema: z.object({ flag: z.boolean().default(true) }),
    calls,
    run(ctx, params) {
      calls.push({ params, ctx })
      const produce = (): ItemResult => {
        if (error) throw error
        return makeResult(current, overrides)
      }
      return opts?.async ? Promise.resolve().then(produce) : produce()
    },
    next(exceptions, o = {}) {
      current = exceptions
      overrides = o
      error = null
    },
    failWith(err) {
      error = err
    },
  }
  return item
}

describe('reconciliation runner', () => {
  let db: Db

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
  })

  afterEach(() => {
    db.close()
  })

  it('first run stores metrics, details, exceptions and status success', async () => {
    const item = fakeItem([exA, exB])
    const { runId, result } = await runReconciliation(db, item, { period: '2026-11', params: {} })
    expect(runId).toBeTruthy()
    expect(result.exceptions).toHaveLength(2)

    const runRow = db.prepare('SELECT * FROM reconciliation_runs WHERE id = ?').get(runId) as Record<string, unknown>
    expect(runRow.status).toBe('success')
    expect(runRow.item_id).toBe('fake')
    expect(runRow.period).toBe('2026-11')
    expect(runRow.params_json).toBe(JSON.stringify({}))
    expect(JSON.parse(runRow.input_raw_file_ids_json as string)).toEqual(['raw-1', 'raw-2'])
    expect(JSON.parse(runRow.details_json as string)).toEqual(result.details)
    expect(runRow.started_at).toBeTruthy()
    expect(runRow.finished_at).toBeTruthy()
    expect(runRow.error).toBeNull()

    const latest = getLatestRun(db, 'fake', '2026-11')!
    expect(latest).not.toBeNull()
    expect(latest.runId).toBe(runId)
    expect(latest.status).toBe('success')
    expect(latest.startedAt).toBe(runRow.started_at)
    expect(latest.metrics).toEqual([
      { storeId: null, key: 'total_diff', label: '总差异', valueCents: 1700, note: '含两家店' },
      { storeId: 'store-1', key: 'diff', label: '店铺差异', valueCents: 1200 },
    ])
    expect(latest.details).toEqual(result.details)
    expect(latest.exceptions.map((e) => e.refKey)).toEqual(['A', 'B'])
    expect(latest.exceptions.map((e) => e.isOpen)).toEqual([true, true])
    expect(latest.exceptions.every((e) => e.disposition === 'pending' && e.note === '')).toBe(true)

    // 默认参数被 zod 应用
    expect(item.calls[0].params).toEqual({ flag: true })
  })

  it('passes period context with stores and log to item.run', async () => {
    const item = fakeItem([], { async: true })
    await runReconciliation(db, item, { period: '2026-11', params: { flag: false } })
    const { ctx, params } = item.calls[0]
    expect(params).toEqual({ flag: false })
    expect(ctx.period).toBe('2026-11')
    expect(ctx.db).toBe(db)
    expect(ctx.stores).toEqual([])
    expect(() => ctx.log('hello')).not.toThrow()
  })

  it('stores metrics, details and exceptions; re-run merges by biz_key', async () => {
    const item = fakeItem([exA, exB])
    const r1 = await runReconciliation(db, item, { period: '2026-11', params: {} })
    expect(r1.runId).toBeTruthy()
    const rows = getLatestRun(db, 'fake', '2026-11')!.exceptions
    const firstA = rows.find((e) => e.refKey === 'A')!
    setExceptionDisposition(db, firstA.id, { disposition: 'handled', note: '已核实', handledBy: '财务小王' })

    // 第二次：exA 仍在（金额变化）、exB 消失、exC 新增
    item.next([{ ...exA, amountCents: 999 }, exC])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const after = getLatestRun(db, 'fake', '2026-11')!.exceptions
    const a = after.find((e) => e.refKey === 'A')!
    expect(a.id).toBe(firstA.id)
    expect(a.isOpen && a.disposition === 'handled' && a.note === '已核实' && a.amountCents === 999).toBe(true)
    expect(a.handledBy).toBe('财务小王')
    expect(a.handledAt).toBeTruthy()
    expect(after.find((e) => e.refKey === 'B')!.isOpen).toBe(false)
    const c = after.find((e) => e.refKey === 'C')!
    expect(c.disposition).toBe('pending')
    expect(c.isOpen).toBe(true)

    // 第三次 exB 再次出现：重新打开且 disposition 仍保留
    item.next([exA, exB])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const third = getLatestRun(db, 'fake', '2026-11')!.exceptions
    const reopened = third.find((e) => e.refKey === 'B')!
    expect(reopened.isOpen).toBe(true)
    expect(third.find((e) => e.refKey === 'C')!.isOpen).toBe(false)
  })

  it('reopening a closed exception preserves its prior disposition and note', async () => {
    const item = fakeItem([exA])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const rowA = getLatestRun(db, 'fake', '2026-11')!.exceptions.find((e) => e.refKey === 'A')!
    setExceptionDisposition(db, rowA.id, { disposition: 'ignored', note: '历史问题', handledBy: '小王' })

    item.next([])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    expect(getLatestRun(db, 'fake', '2026-11')!.exceptions.find((e) => e.refKey === 'A')!.isOpen).toBe(false)

    item.next([exA])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const reopened = getLatestRun(db, 'fake', '2026-11')!.exceptions.find((e) => e.refKey === 'A')!
    expect(reopened.isOpen).toBe(true)
    expect(reopened.disposition).toBe('ignored')
    expect(reopened.note).toBe('历史问题')
    expect(reopened.handledBy).toBe('小王')
  })

  it('does not close exceptions belonging to another period or item', async () => {
    const item = fakeItem([exA])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    await runReconciliation(db, item, { period: '2026-10', params: {} })
    const other = fakeItem([exB], { id: 'other', name: '另一对账项' })
    await runReconciliation(db, other, { period: '2026-11', params: {} })

    item.next([])
    await runReconciliation(db, item, { period: '2026-11', params: {} })

    expect(getLatestRun(db, 'fake', '2026-11')!.exceptions.find((e) => e.refKey === 'A')!.isOpen).toBe(false)
    expect(getLatestRun(db, 'fake', '2026-10')!.exceptions.find((e) => e.refKey === 'A')!.isOpen).toBe(true)
    expect(getLatestRun(db, 'other', '2026-11')!.exceptions.find((e) => e.refKey === 'B')!.isOpen).toBe(true)
  })

  it('records a failed run and rethrows when item.run throws; getLatestRun keeps previous success', async () => {
    const item = fakeItem([exA])
    const first = await runReconciliation(db, item, { period: '2026-11', params: {} })

    item.failWith(new Error('bom 解析失败'))
    await expect(runReconciliation(db, item, { period: '2026-11', params: {} })).rejects.toThrow('bom 解析失败')

    const runs = db
      .prepare("SELECT * FROM reconciliation_runs WHERE item_id = 'fake' AND period = '2026-11' ORDER BY started_at, rowid")
      .all() as Record<string, unknown>[]
    expect(runs).toHaveLength(2)
    const failed = runs[1]
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('bom 解析失败')
    expect(failed.finished_at).toBeTruthy()
    expect(JSON.parse(failed.params_json as string)).toEqual({})

    const latest = getLatestRun(db, 'fake', '2026-11')!
    expect(latest.runId).toBe(first.runId)
    expect(latest.status).toBe('success')
  })

  it('keeps the original error when params cannot be serialised for the failed run record', async () => {
    const item = fakeItem([])
    item.failWith(new Error('原始错误'))
    await expect(
      runReconciliation(db, item, { period: '2026-11', params: { flag: true, bad: BigInt(1) } })
    ).rejects.toThrow('原始错误')
    const failed = db
      .prepare("SELECT status, error, params_json FROM reconciliation_runs WHERE item_id = 'fake'")
      .get() as Record<string, unknown>
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('原始错误')
    expect(failed.params_json).toBe('{}')
  })

  it('returns null from getLatestRun when only failed runs exist', async () => {
    const item = fakeItem([])
    item.failWith(new Error('boom'))
    await expect(runReconciliation(db, item, { period: '2026-11', params: {} })).rejects.toThrow('boom')
    expect(getLatestRun(db, 'fake', '2026-11')).toBeNull()
    const count = db.prepare('SELECT COUNT(*) AS n FROM reconciliation_runs').get() as { n: number }
    expect(count.n).toBe(1)
  })

  it('throws ZodError and writes nothing for invalid params', async () => {
    const item = fakeItem([exA])
    await expect(
      runReconciliation(db, item, { period: '2026-11', params: { flag: 'x' } })
    ).rejects.toBeInstanceOf(ZodError)
    const count = db.prepare('SELECT COUNT(*) AS n FROM reconciliation_runs').get() as { n: number }
    expect(count.n).toBe(0)
    expect(getLatestRun(db, 'fake', '2026-11')).toBeNull()
    expect(item.calls).toHaveLength(0)
  })

  it('throws and writes nothing for invalid period', async () => {
    const item = fakeItem([exA])
    for (const period of ['2026-13', '2026-00', '2026-1', '26-11', 'not-a-period', '']) {
      await expect(runReconciliation(db, item, { period, params: {} })).rejects.toThrow(/period|期间/i)
    }
    const count = db.prepare('SELECT COUNT(*) AS n FROM reconciliation_runs').get() as { n: number }
    expect(count.n).toBe(0)
    expect(item.calls).toHaveLength(0)
  })

  it('formats biz_key as item|period|type|storeId-or-dash|refKey', async () => {
    const item = fakeItem([exA, exB])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const keys = (
      db.prepare('SELECT biz_key FROM exceptions ORDER BY id').all() as { biz_key: string }[]
    ).map((r) => r.biz_key)
    expect(keys).toEqual([
      'fake|2026-11|amount_mismatch|-|A',
      'fake|2026-11|missing_order|store-1|B',
    ])
  })

  it('getLatestRun returns the newest successful run by started_at, then rowid', async () => {
    let tick = 0
    const now = () => new Date(Date.UTC(2026, 11, 17, 0, 0, tick++))
    let id = 0
    const deps = { now, newId: () => `run-${++id}` }
    const item = fakeItem([exA])
    await runReconciliation(db, item, { period: '2026-11', params: {} }, deps)
    // 第二次运行 start 时间更晚但结果不同
    item.next([exB], {
      metrics: [{ storeId: null, key: 'm', label: 'M', valueCents: 1 }],
      details: [{ x: 'y' }],
    })
    const second = await runReconciliation(db, item, { period: '2026-11', params: {} }, deps)
    expect(second.runId).toBe('run-2')
    const latest = getLatestRun(db, 'fake', '2026-11')!
    expect(latest.runId).toBe('run-2')
    expect(latest.metrics).toEqual([{ storeId: null, key: 'm', label: 'M', valueCents: 1 }])
    expect(latest.details).toEqual([{ x: 'y' }])
    // 最新运行没有关闭旧的 A（A 仍在 exB 那次？不，A 不在第二次集合里 → 关闭）
    expect(latest.exceptions.find((e) => e.refKey === 'A')!.isOpen).toBe(false)
    expect(latest.exceptions.find((e) => e.refKey === 'B')!.isOpen).toBe(true)
  })

  it('setExceptionDisposition updates fields and preserves note when omitted', async () => {
    const item = fakeItem([exA])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const row = getLatestRun(db, 'fake', '2026-11')!.exceptions[0]

    const fixedNow = () => new Date('2026-12-17T08:00:00.000Z')
    setExceptionDisposition(db, row.id, { disposition: 'handled', note: '首次备注', handledBy: '甲' }, fixedNow)
    let updated = getLatestRun(db, 'fake', '2026-11')!.exceptions[0]
    expect(updated.disposition).toBe('handled')
    expect(updated.note).toBe('首次备注')
    expect(updated.handledBy).toBe('甲')
    expect(updated.handledAt).toBe('2026-12-17T08:00:00.000Z')

    // 省略 note 与 handledBy：保留原值
    setExceptionDisposition(db, row.id, { disposition: 'ignored' })
    updated = getLatestRun(db, 'fake', '2026-11')!.exceptions[0]
    expect(updated.disposition).toBe('ignored')
    expect(updated.note).toBe('首次备注')
    expect(updated.handledBy).toBe('甲')
    expect(updated.handledAt).toBeTruthy()
    expect(updated.handledAt).not.toBe('2026-12-17T08:00:00.000Z')

    // 显式传空 note：覆盖为空
    setExceptionDisposition(db, row.id, { disposition: 'pending', note: '' })
    updated = getLatestRun(db, 'fake', '2026-11')!.exceptions[0]
    expect(updated.note).toBe('')
    expect(updated.disposition).toBe('pending')
  })

  it('setExceptionDisposition throws for unknown exception id', () => {
    expect(() => setExceptionDisposition(db, 9999, { disposition: 'handled' })).toThrow()
  })

  it('maps exception rows to camelCase fields', async () => {
    const item = fakeItem([exA, exB])
    await runReconciliation(db, item, { period: '2026-11', params: {} })
    const rows = getLatestRun(db, 'fake', '2026-11')!.exceptions
    expect(rows[0]).toEqual({
      id: expect.any(Number),
      bizKey: 'fake|2026-11|amount_mismatch|-|A',
      itemId: 'fake',
      period: '2026-11',
      type: 'amount_mismatch',
      storeId: null,
      refKey: 'A',
      amountCents: 500,
      message: '金额不一致 A',
      isOpen: true,
      disposition: 'pending',
      note: '',
      handledBy: null,
      handledAt: null,
    })
    expect(rows[1].storeId).toBe('store-1')
    expect(rows[1].bizKey).toBe('fake|2026-11|missing_order|store-1|B')
  })

  it('getLatestRun returns null for unknown item or period', () => {
    expect(getLatestRun(db, 'nope', '2026-11')).toBeNull()
    expect(getLatestRun(db, 'fake', '2026-11')).toBeNull()
  })
})
