import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ZodError, z } from 'zod'
import { type Db, migrate, openDatabase } from '../db/database'
import { getLatestStatRun, runStatistic, setExceptionDisposition } from './runner'
import type { ExceptionInput, StatContext, StatItem, StatResult } from './types'

const exA: ExceptionInput = {
  type: 't',
  storeId: null,
  refKey: 'k',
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

function makeResult(exceptions: ExceptionInput[], overrides: Partial<StatResult> = {}): StatResult {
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
    ...overrides,
  }
}

type FakeItem = StatItem<{ flag: boolean }> & {
  next(exceptions: ExceptionInput[], overrides?: Partial<StatResult>): void
  failWith(err: Error | null): void
  calls: { params: { flag: boolean }; ctx: StatContext }[]
}

function fakeItem(
  initial: ExceptionInput[],
  opts?: { async?: boolean; id?: string; name?: string },
): FakeItem {
  let current = initial
  let overrides: Partial<StatResult> = {}
  let error: Error | null = null
  const calls: { params: { flag: boolean }; ctx: StatContext }[] = []
  const item: FakeItem = {
    id: opts?.id ?? 'demo',
    name: opts?.name ?? '演示统计',
    description: '演示统计项',
    paramFields: [],
    paramsSchema: z.object({ flag: z.boolean().default(true) }),
    calls,
    run(ctx, params) {
      calls.push({ params, ctx })
      const produce = (): StatResult => {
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

function countRuns(db: Db): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM statistics_runs').get() as { n: number }).n)
}

describe('statistics runner', () => {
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
    const { runId, result } = await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    expect(runId).toBeTruthy()
    expect(result.exceptions).toHaveLength(2)

    const runRow = db.prepare('SELECT * FROM statistics_runs WHERE id = ?').get(runId) as Record<string, unknown>
    expect(runRow.status).toBe('success')
    expect(runRow.item_id).toBe('demo')
    expect(runRow.period).toBe('2026-11')
    expect(runRow.params_json).toBe(JSON.stringify({}))
    expect(JSON.parse(runRow.details_json as string)).toEqual(result.details)
    expect(runRow.started_at).toBeTruthy()
    expect(runRow.finished_at).toBeTruthy()
    expect(runRow.error).toBeNull()

    const latest = getLatestStatRun(db, 'demo', '2026-11')!
    expect(latest).not.toBeNull()
    expect(latest.runId).toBe(runId)
    expect(latest.status).toBe('success')
    expect(latest.startedAt).toBe(runRow.started_at)
    expect(latest.metrics).toEqual([
      { storeId: null, key: 'total_diff', label: '总差异', valueCents: 1700, note: '含两家店' },
      { storeId: 'store-1', key: 'diff', label: '店铺差异', valueCents: 1200 },
    ])
    expect(latest.details).toEqual(result.details)
    expect(latest.exceptions.map((e) => e.refKey)).toEqual(['k', 'B'])
    expect(latest.exceptions.map((e) => e.isOpen)).toEqual([true, true])
    expect(latest.exceptions.every((e) => e.disposition === 'pending' && e.note === '')).toBe(true)

    // 默认参数被 zod 应用
    expect(item.calls[0].params).toEqual({ flag: true })
  })

  it('passes period context with stores and log to item.run', async () => {
    const item = fakeItem([], { async: true })
    const stores = [{ id: 'store-1', name: '店铺一' }]
    await runStatistic(db, item, { period: '2026-11', params: { flag: false }, stores })
    const { ctx, params } = item.calls[0]
    expect(params).toEqual({ flag: false })
    expect(ctx.period).toBe('2026-11')
    expect(ctx.db).toBe(db)
    expect(ctx.stores).toEqual(stores)
    expect(() => ctx.log('hello')).not.toThrow()
  })

  it('re-run merges exceptions by biz_key, preserving handled disposition and closing missing ones', async () => {
    const item = fakeItem([exA, exB])
    const r1 = await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    expect(r1.runId).toBeTruthy()
    const rows = getLatestStatRun(db, 'demo', '2026-11')!.exceptions
    const firstA = rows.find((e) => e.refKey === 'k')!
    setExceptionDisposition(db, firstA.id, { disposition: 'handled', note: '已核实', handledBy: '财务小王' })

    // 第二次：A 仍在（金额变化）、B 消失
    item.next([{ ...exA, amountCents: 999 }])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const after = getLatestStatRun(db, 'demo', '2026-11')!.exceptions
    const a = after.find((e) => e.refKey === 'k')!
    expect(a.id).toBe(firstA.id)
    expect(a).toMatchObject({
      isOpen: true,
      disposition: 'handled',
      note: '已核实',
      handledBy: '财务小王',
      amountCents: 999,
    })
    expect(a.handledAt).toBeTruthy()
    const closedB = after.find((e) => e.refKey === 'B')
    expect(closedB).toBeDefined()
    expect(closedB!.isOpen).toBe(false)

    // 第三次：B 再次出现 → 重新打开且 disposition 仍为原值 pending
    item.next([exB])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const third = getLatestStatRun(db, 'demo', '2026-11')!.exceptions
    const reopened = third.find((e) => e.refKey === 'B')!
    expect(reopened.id).toBe(closedB!.id)
    expect(reopened.isOpen).toBe(true)
    expect(reopened.disposition).toBe('pending')
    // A 本次未出现 → 关闭
    expect(third.find((e) => e.refKey === 'k')!.isOpen).toBe(false)
  })

  it('reopening a closed exception preserves its prior disposition and note', async () => {
    const item = fakeItem([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const rowA = getLatestStatRun(db, 'demo', '2026-11')!.exceptions.find((e) => e.refKey === 'k')!
    setExceptionDisposition(db, rowA.id, { disposition: 'ignored', note: '历史问题', handledBy: '小王' })

    item.next([])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    expect(getLatestStatRun(db, 'demo', '2026-11')!.exceptions.find((e) => e.refKey === 'k')!.isOpen).toBe(false)

    item.next([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const reopened = getLatestStatRun(db, 'demo', '2026-11')!.exceptions.find((e) => e.refKey === 'k')!
    expect(reopened.isOpen).toBe(true)
    expect(reopened.disposition).toBe('ignored')
    expect(reopened.note).toBe('历史问题')
    expect(reopened.handledBy).toBe('小王')
  })

  it('does not close exceptions belonging to another period or item', async () => {
    const item = fakeItem([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    await runStatistic(db, item, { period: '2026-10', params: {}, stores: [] })
    const other = fakeItem([exB], { id: 'other', name: '另一统计项' })
    await runStatistic(db, other, { period: '2026-11', params: {}, stores: [] })

    item.next([])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })

    expect(getLatestStatRun(db, 'demo', '2026-11')!.exceptions.find((e) => e.refKey === 'k')!.isOpen).toBe(false)
    expect(getLatestStatRun(db, 'demo', '2026-10')!.exceptions.find((e) => e.refKey === 'k')!.isOpen).toBe(true)
    expect(getLatestStatRun(db, 'other', '2026-11')!.exceptions.find((e) => e.refKey === 'B')!.isOpen).toBe(true)
  })

  it('records a failed run and rethrows when item.run throws; getLatestStatRun keeps previous success', async () => {
    const item = fakeItem([exA])
    const first = await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })

    item.failWith(new Error('boom'))
    await expect(runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })).rejects.toThrow('boom')

    const runs = db
      .prepare("SELECT * FROM statistics_runs WHERE item_id = 'demo' AND period = '2026-11' ORDER BY started_at, rowid")
      .all() as Record<string, unknown>[]
    expect(runs).toHaveLength(2)
    const failed = runs[1]
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('boom')
    expect(failed.finished_at).toBeTruthy()
    expect(JSON.parse(failed.params_json as string)).toEqual({})

    const latest = getLatestStatRun(db, 'demo', '2026-11')!
    expect(latest.runId).toBe(first.runId)
    expect(latest.status).toBe('success')
  })

  it('falls back to {} for params_json when params cannot be serialized', async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const okItem: StatItem<unknown> = {
      id: 'demo',
      name: '演示统计',
      description: '',
      paramFields: [],
      paramsSchema: z.any(),
      run: () => makeResult([]),
    }
    const { runId } = await runStatistic(db, okItem, { period: '2026-11', params: circular, stores: [] })
    const okRow = db.prepare('SELECT params_json FROM statistics_runs WHERE id = ?').get(runId) as {
      params_json: string
    }
    expect(okRow.params_json).toBe('{}')

    const failItem: StatItem<unknown> = {
      ...okItem,
      run: () => {
        throw new Error('boom')
      },
    }
    await expect(
      runStatistic(db, failItem, { period: '2026-11', params: circular, stores: [] }),
    ).rejects.toThrow('boom')
    const failRow = db
      .prepare("SELECT params_json FROM statistics_runs WHERE status = 'failed' ORDER BY rowid DESC LIMIT 1")
      .get() as { params_json: string }
    expect(failRow.params_json).toBe('{}')
  })

  it('returns null from getLatestStatRun when only failed runs exist', async () => {
    const item = fakeItem([])
    item.failWith(new Error('boom'))
    await expect(runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })).rejects.toThrow('boom')
    expect(getLatestStatRun(db, 'demo', '2026-11')).toBeNull()
    expect(countRuns(db)).toBe(1)
  })

  it('throws ZodError and writes nothing for invalid params', async () => {
    const item = fakeItem([exA])
    await expect(
      runStatistic(db, item, { period: '2026-11', params: { flag: 'x' }, stores: [] }),
    ).rejects.toBeInstanceOf(ZodError)
    expect(countRuns(db)).toBe(0)
    expect(getLatestStatRun(db, 'demo', '2026-11')).toBeNull()
    expect(item.calls).toHaveLength(0)
  })

  it('throws and writes nothing for invalid period', async () => {
    const item = fakeItem([exA])
    for (const period of ['2026-13', '2026-00', '2026-1', '26-11', 'not-a-period', '']) {
      await expect(
        runStatistic(db, item, { period, params: {}, stores: [] }),
      ).rejects.toThrow(/无效的期间 period/)
    }
    expect(countRuns(db)).toBe(0)
    expect(item.calls).toHaveLength(0)
  })

  it('formats biz_key as item|period|type|storeId-or-dash|refKey', async () => {
    const item = fakeItem([exA, exB])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const keys = (
      db.prepare('SELECT biz_key FROM statistics_exceptions ORDER BY id').all() as { biz_key: string }[]
    ).map((r) => r.biz_key)
    expect(keys).toEqual([
      'demo|2026-11|t|-|k',
      'demo|2026-11|missing_order|store-1|B',
    ])
  })

  it('getLatestStatRun returns the newest successful run by started_at, then rowid, with metrics ordered by id', async () => {
    let tick = 0
    const now = () => new Date(Date.UTC(2026, 11, 17, 0, 0, tick++))
    let id = 0
    const deps = { now, newId: () => `run-${++id}` }
    const item = fakeItem([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] }, deps)
    // 第二次运行 start 时间更晚但结果不同
    item.next([exB], {
      metrics: [
        { storeId: null, key: 'm1', label: 'M1', valueCents: 1 },
        { storeId: null, key: 'm2', label: 'M2', valueCents: 2 },
      ],
      details: [{ x: 'y' }],
    })
    const second = await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] }, deps)
    expect(second.runId).toBe('run-2')
    const latest = getLatestStatRun(db, 'demo', '2026-11')!
    expect(latest.runId).toBe('run-2')
    expect(latest.metrics).toEqual([
      { storeId: null, key: 'm1', label: 'M1', valueCents: 1 },
      { storeId: null, key: 'm2', label: 'M2', valueCents: 2 },
    ])
    expect(latest.details).toEqual([{ x: 'y' }])
    expect(latest.exceptions.find((e) => e.refKey === 'k')!.isOpen).toBe(false)
    expect(latest.exceptions.find((e) => e.refKey === 'B')!.isOpen).toBe(true)
    // exceptions 按 is_open DESC, id 排序：开放的在关闭的之前
    expect(latest.exceptions.map((e) => e.isOpen)).toEqual([true, false])
  })

  it('setExceptionDisposition updates fields and preserves note when omitted', async () => {
    const item = fakeItem([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const row = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]

    const fixedNow = () => new Date('2026-12-17T08:00:00.000Z')
    setExceptionDisposition(db, row.id, { disposition: 'handled', note: '首次备注', handledBy: '甲' }, fixedNow)
    let updated = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]
    expect(updated.disposition).toBe('handled')
    expect(updated.note).toBe('首次备注')
    expect(updated.handledBy).toBe('甲')
    expect(updated.handledAt).toBe('2026-12-17T08:00:00.000Z')

    // 省略 note 与 handledBy：保留原值
    setExceptionDisposition(db, row.id, { disposition: 'ignored' })
    updated = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]
    expect(updated.disposition).toBe('ignored')
    expect(updated.note).toBe('首次备注')
    expect(updated.handledBy).toBe('甲')
    expect(updated.handledAt).toBeTruthy()
    expect(updated.handledAt).not.toBe('2026-12-17T08:00:00.000Z')

    // 显式传空 note：覆盖为空；回到 pending 清空处理人与处理时间
    setExceptionDisposition(db, row.id, { disposition: 'pending', note: '' })
    updated = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]
    expect(updated.note).toBe('')
    expect(updated.disposition).toBe('pending')
    expect(updated.handledAt).toBeNull()
    expect(updated.handledBy).toBeNull()
  })

  it('setExceptionDisposition validates disposition and only stamps handled_at for handled/ignored', async () => {
    const item = fakeItem([exA])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const row = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]

    expect(() =>
      setExceptionDisposition(db, row.id, { disposition: 'bogus' as never }),
    ).toThrow('无效的处理状态：bogus')
    expect(getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]).toMatchObject({
      disposition: 'pending',
      handledAt: null,
      handledBy: null,
    })

    const fixedNow = () => new Date('2026-12-17T08:00:00.000Z')
    setExceptionDisposition(db, row.id, { disposition: 'ignored', handledBy: '甲' }, fixedNow)
    let updated = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]
    expect(updated.handledAt).toBe('2026-12-17T08:00:00.000Z')
    expect(updated.handledBy).toBe('甲')

    // Returning to pending clears handled_at/handled_by even when handledBy is supplied.
    setExceptionDisposition(db, row.id, { disposition: 'pending', handledBy: '乙' }, fixedNow)
    updated = getLatestStatRun(db, 'demo', '2026-11')!.exceptions[0]
    expect(updated.disposition).toBe('pending')
    expect(updated.handledAt).toBeNull()
    expect(updated.handledBy).toBeNull()
  })

  it('setExceptionDisposition throws for unknown exception id', () => {
    expect(() => setExceptionDisposition(db, 9999, { disposition: 'handled' })).toThrow(/异常记录不存在/)
  })

  it('maps exception rows to camelCase fields', async () => {
    const item = fakeItem([exA, exB])
    await runStatistic(db, item, { period: '2026-11', params: {}, stores: [] })
    const rows = getLatestStatRun(db, 'demo', '2026-11')!.exceptions
    expect(rows[0]).toEqual({
      id: expect.any(Number),
      bizKey: 'demo|2026-11|t|-|k',
      itemId: 'demo',
      period: '2026-11',
      type: 't',
      storeId: null,
      refKey: 'k',
      amountCents: 500,
      message: '金额不一致 A',
      isOpen: true,
      disposition: 'pending',
      note: '',
      handledBy: null,
      handledAt: null,
    })
    expect(rows[1].storeId).toBe('store-1')
    expect(rows[1].bizKey).toBe('demo|2026-11|missing_order|store-1|B')
  })

  it('getLatestStatRun returns null for unknown item or period', () => {
    expect(getLatestStatRun(db, 'nope', '2026-11')).toBeNull()
    expect(getLatestStatRun(db, 'demo', '2026-11')).toBeNull()
  })
})
