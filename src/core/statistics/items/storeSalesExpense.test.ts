import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Db, migrate, openDatabase } from '../../db/database'
import { createStatisticsBindings } from '../bindings'
import { createStatisticsRegistry } from '../registry'
import { getLatestStatRun, runStatistic } from '../runner'
import type { ExceptionInput, StatContext, StatResult, StoreAccount } from '../types'
import { BUILTIN_STAT_ITEMS } from './index'
import { storeSalesExpenseItem } from './storeSalesExpense'

const PERIOD = '2026-11'
const NOW = '2026-12-18T00:00:00.000Z'

const ORDER_NOV = 'rf-order-2026-11'
const REFUND_NOV = 'rf-refund-2026-11'
const ORDER_NOV_OLD = 'rf-order-2026-11-old'
const ORDER_OCT = 'rf-order-2026-10'

const STORES: StoreAccount[] = [
  { id: 's1', name: '联调店' },
  { id: 's2', name: '测试店' },
  { id: 's3', name: '无单店' },
]

function seedRaw(db: Db, id: string, source: string, period: string, isCurrent: boolean): void {
  db.prepare(
    `INSERT INTO raw_files
       (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
     VALUES (?, ?, ?, ?, ?, 'account', 'jst-acc-1', ?, ?, 'parsed', ?)`,
  ).run(id, `/raw/${id}.xlsx`, `sha-${id}`, source, period, `batch-${id}`, isCurrent ? 1 : 0, NOW)
}

function insertOrder(
  db: Db,
  rawFileId: string,
  storeName: string,
  orderNo: string,
  bizDate: string,
  amountCents: number,
  expenseCents = 0,
  period = PERIOD,
): void {
  db.prepare(
    `INSERT INTO jst_orders
       (raw_file_id, account_id, period, store_name, order_no, biz_date, amount_cents, expense_cents, raw_json)
     VALUES (?, 'jst-acc-1', ?, ?, ?, ?, ?, ?, '{}')`,
  ).run(rawFileId, period, storeName, orderNo, bizDate, amountCents, expenseCents)
}

function insertRefund(
  db: Db,
  rawFileId: string,
  storeName: string,
  orderNo: string,
  bizDate: string,
  amountCents: number,
  period = PERIOD,
): void {
  db.prepare(
    `INSERT INTO jst_refunds
       (raw_file_id, account_id, period, store_name, order_no, biz_date, amount_cents, raw_json)
     VALUES (?, 'jst-acc-1', ?, ?, ?, ?, ?, '{}')`,
  ).run(rawFileId, period, storeName, orderNo, bizDate, amountCents)
}

function addCategory(db: Db, id: string, name: string): void {
  db.prepare(
    `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
  ).run(id, name, id.toLowerCase(), NOW, NOW)
}

describe('storeSalesExpenseItem', () => {
  let db: Db

  const makeCtx = (stores: StoreAccount[] = STORES, period = PERIOD): StatContext => ({
    period,
    db,
    stores,
    log: () => {},
  })

  const run = async (
    params: { includeRefunds: boolean } = { includeRefunds: true },
    stores: StoreAccount[] = STORES,
  ): Promise<StatResult> => storeSalesExpenseItem.run(makeCtx(stores), params)

  const metric = (res: StatResult, storeId: string, key: string): number =>
    res.metrics.find((m) => m.storeId === storeId && m.key === key)!.valueCents

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)

    // 当前期间的订单/售后文件，另有一份同期间旧版本订单文件与一份其他期间订单文件
    seedRaw(db, ORDER_NOV, 'jst-orders', PERIOD, true)
    seedRaw(db, REFUND_NOV, 'jst-refunds', PERIOD, true)
    seedRaw(db, ORDER_NOV_OLD, 'jst-orders', PERIOD, false)
    seedRaw(db, ORDER_OCT, 'jst-orders', '2026-10', true)

    // 订单：联调店 2 单（100 元支出 10 元、50 元支出 5 元）；测试店 1 单（200 元）+ 带空格的「  测试店  」1 单（30 元）；
    // 未知店铺幽灵店 1 单（700 元）
    insertOrder(db, ORDER_NOV, '联调店', 'A1', '2026-11-01', 10000, 1000)
    insertOrder(db, ORDER_NOV, '联调店', 'A2', '2026-11-02', 5000, 500)
    insertOrder(db, ORDER_NOV, '测试店', 'T1', '2026-11-02', 20000, 0)
    insertOrder(db, ORDER_NOV, '  测试店  ', 'T2', '2026-11-03', 3000, 0)
    insertOrder(db, ORDER_NOV, '幽灵店', 'B1', '2026-11-03', 70000, 0)
    // 旧版本（is_current=0）与其他期间的订单不应计入
    insertOrder(db, ORDER_NOV_OLD, '联调店', 'OLD1', '2026-11-04', 99900, 0)
    insertOrder(db, ORDER_OCT, '联调店', 'OCT1', '2026-10-05', 88800, 0)

    // 售后：联调店 A1 退 20（匹配）；联调店 X999 退 5（孤立）；幽灵店 B1 退 7（未知店铺）
    insertRefund(db, REFUND_NOV, '联调店', 'A1', '2026-11-04', 2000)
    insertRefund(db, REFUND_NOV, '联调店', 'X999', '2026-11-05', 500)
    insertRefund(db, REFUND_NOV, '幽灵店', 'B1', '2026-11-06', 700)
  })

  afterEach(() => {
    db.close()
  })

  it('exposes id, name, description, paramFields and paramsSchema', () => {
    expect(storeSalesExpenseItem.id).toBe('store-sales-expense')
    expect(storeSalesExpenseItem.name).toBe('每店月度销售额与支出')
    expect(storeSalesExpenseItem.description).toBe(
      '按聚水潭订单明细与售后明细计算每店销售额、支出与净额',
    )
    expect(storeSalesExpenseItem.paramFields).toEqual([
      { key: 'includeRefunds', label: '扣减售后退款', kind: 'boolean', default: true },
    ])
    expect(storeSalesExpenseItem.paramsSchema.parse({})).toEqual({ includeRefunds: true })
    expect(storeSalesExpenseItem.paramsSchema.parse({ includeRefunds: false })).toEqual({
      includeRefunds: false,
    })
  })

  it('computes per-store metrics, details and exceptions from current-period datasets', async () => {
    const res = await run()

    expect(res.metrics).toEqual([
      { storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 13000 },
      { storeId: 's1', key: 'expense_cents', label: '支出', valueCents: 1500 },
      { storeId: 's1', key: 'net_cents', label: '净额', valueCents: 11500 },
      { storeId: 's2', key: 'sales_cents', label: '销售额', valueCents: 23000 },
      { storeId: 's2', key: 'expense_cents', label: '支出', valueCents: 0 },
      { storeId: 's2', key: 'net_cents', label: '净额', valueCents: 23000 },
      { storeId: 's3', key: 'sales_cents', label: '销售额', valueCents: 0 },
      { storeId: 's3', key: 'expense_cents', label: '支出', valueCents: 0 },
      { storeId: 's3', key: 'net_cents', label: '净额', valueCents: 0 },
    ])

    // 联调店 10000 + 5000 - 2000 = 13000；测试店 20000 + 3000 = 23000（trim 匹配）
    expect(metric(res, 's1', 'sales_cents')).toBe(13000)
    expect(metric(res, 's1', 'expense_cents')).toBe(1500)
    expect(metric(res, 's1', 'net_cents')).toBe(11500)
    expect(metric(res, 's2', 'sales_cents')).toBe(23000)
    expect(metric(res, 's2', 'expense_cents')).toBe(0)
    expect(metric(res, 's2', 'net_cents')).toBe(23000)
    expect(metric(res, 's3', 'sales_cents')).toBe(0)
    expect(metric(res, 's3', 'expense_cents')).toBe(0)
    expect(metric(res, 's3', 'net_cents')).toBe(0)

    expect(res.details).toEqual([
      {
        storeId: 's1',
        storeName: '联调店',
        orderCount: 2,
        orderSalesCents: 15000,
        refundCount: 1,
        refundCents: 2000,
        expenseCents: 1500,
        salesCents: 13000,
        netCents: 11500,
      },
      {
        storeId: 's2',
        storeName: '测试店',
        orderCount: 2,
        orderSalesCents: 23000,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 0,
        salesCents: 23000,
        netCents: 23000,
      },
      {
        storeId: 's3',
        storeName: '无单店',
        orderCount: 0,
        orderSalesCents: 0,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 0,
        salesCents: 0,
        netCents: 0,
      },
    ])
    expect(Object.keys(res.details[0])).toEqual([
      'storeId',
      'storeName',
      'orderCount',
      'orderSalesCents',
      'refundCount',
      'refundCents',
      'expenseCents',
      'salesCents',
      'netCents',
    ])

    expect(res.exceptions).toEqual([
      {
        type: 'orphan_refund',
        storeId: 's1',
        refKey: 's1:X999',
        amountCents: 500,
        message: '售后退款未找到对应订单：X999',
      },
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
    ])
  })

  it('does not count superseded files or other periods', async () => {
    const res = await run()
    // 旧版本 99900 元与其他期间 88800 元订单均不计入联调店
    expect(metric(res, 's1', 'sales_cents')).toBe(13000)
    expect(res.details[0].orderCount).toBe(2)
    expect(res.details[0].orderSalesCents).toBe(15000)

    // 旧版本文件中的退款也不参与扣减
    insertRefund(db, ORDER_NOV_OLD, '联调店', 'A1', '2026-11-07', 9990)
    const again = await run()
    expect(metric(again, 's1', 'sales_cents')).toBe(13000)
    expect(again.details[0].refundCents).toBe(2000)
  })

  it('ignores refunds and orphan refunds when includeRefunds is false', async () => {
    const res = await run({ includeRefunds: false })

    expect(metric(res, 's1', 'sales_cents')).toBe(15000)
    expect(metric(res, 's1', 'expense_cents')).toBe(1500)
    expect(metric(res, 's1', 'net_cents')).toBe(13500)
    expect(metric(res, 's2', 'sales_cents')).toBe(23000)
    expect(metric(res, 's2', 'net_cents')).toBe(23000)
    expect(res.details[0]).toEqual({
      storeId: 's1',
      storeName: '联调店',
      orderCount: 2,
      orderSalesCents: 15000,
      refundCount: 0,
      refundCents: 0,
      expenseCents: 1500,
      salesCents: 15000,
      netCents: 13500,
    })
    // 退款不扣减，也不产生 orphan_refund；未知店铺订单仍产生 unknown_store
    expect(res.exceptions).toEqual([
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
    ])
  })

  it('matches trimmed store names on both sides', async () => {
    const paddedStores: StoreAccount[] = [{ id: 's2', name: '  测试店  ' }]
    const res = await storeSalesExpenseItem.run(makeCtx(paddedStores), { includeRefunds: true })
    expect(res.metrics).toEqual([
      { storeId: 's2', key: 'sales_cents', label: '销售额', valueCents: 23000 },
      { storeId: 's2', key: 'expense_cents', label: '支出', valueCents: 0 },
      { storeId: 's2', key: 'net_cents', label: '净额', valueCents: 23000 },
    ])
    expect(res.details[0]).toMatchObject({ orderCount: 2, orderSalesCents: 23000 })
  })

  it('emits unknown_store for an unknown store that only has refunds, and ignores its refunds', async () => {
    insertRefund(db, REFUND_NOV, '空退款店', 'Z1', '2026-11-07', 1234)

    const res = await run()
    expect(res.exceptions.filter((e) => e.type === 'unknown_store')).toEqual([
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '空退款店',
        amountCents: null,
        message: '未找到店铺账号：空退款店',
      },
    ])
    expect(res.exceptions.some((e) => e.type === 'orphan_refund' && e.refKey.includes('Z1'))).toBe(
      false,
    )
    expect(metric(res, 's1', 'sales_cents')).toBe(13000)
    expect(metric(res, 's2', 'sales_cents')).toBe(23000)

    // includeRefunds=false 时不读取退款，只有退款的未知店铺不再产生 unknown_store
    const noRefunds = await run({ includeRefunds: false })
    expect(noRefunds.exceptions.map((e) => e.refKey)).toEqual(['幽灵店'])
  })

  it('groups orphan refunds per store account and order, sorted by store order then refKey', async () => {
    // 同店同订单第二条未匹配退款：X999 合计 500 + 250 = 750
    insertRefund(db, REFUND_NOV, '联调店', 'X999', '2026-11-08', 250)
    // 同一店铺另一孤立订单 A100：1000
    insertRefund(db, REFUND_NOV, '联调店', 'A100', '2026-11-09', 1000)
    // 测试店两条 Q1 退款合计 900 + 100 = 1000
    insertRefund(db, REFUND_NOV, '测试店', 'Q1', '2026-11-10', 900)
    insertRefund(db, REFUND_NOV, '  测试店  ', 'Q1', '2026-11-11', 100)
    // 测试店的 A1 是联调店的订单号，同店铺内找不到 → 孤立退款
    insertRefund(db, REFUND_NOV, '测试店', 'A1', '2026-11-12', 300)
    // 另一未知店铺只有订单
    insertOrder(db, ORDER_NOV, '阿猫店', 'M1', '2026-11-04', 5000, 0)

    const res = await run()
    const expected: ExceptionInput[] = [
      {
        type: 'orphan_refund',
        storeId: 's1',
        refKey: 's1:A100',
        amountCents: 1000,
        message: '售后退款未找到对应订单：A100',
      },
      {
        type: 'orphan_refund',
        storeId: 's1',
        refKey: 's1:X999',
        amountCents: 750,
        message: '售后退款未找到对应订单：X999',
      },
      {
        type: 'orphan_refund',
        storeId: 's2',
        refKey: 's2:A1',
        amountCents: 300,
        message: '售后退款未找到对应订单：A1',
      },
      {
        type: 'orphan_refund',
        storeId: 's2',
        refKey: 's2:Q1',
        amountCents: 1000,
        message: '售后退款未找到对应订单：Q1',
      },
      // 未知店铺异常排在最后，按店名排序
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '幽灵店',
        amountCents: null,
        message: '未找到店铺账号：幽灵店',
      },
      {
        type: 'unknown_store',
        storeId: null,
        refKey: '阿猫店',
        amountCents: null,
        message: '未找到店铺账号：阿猫店',
      },
    ]
    expect(res.exceptions).toEqual(expected)

    // 孤立退款不扣减销售额
    expect(metric(res, 's1', 'sales_cents')).toBe(13000)
    expect(metric(res, 's2', 'sales_cents')).toBe(23000)

    // 异常顺序跟随 ctx.stores 的顺序
    const reversed = await storeSalesExpenseItem.run(
      makeCtx([STORES[1], STORES[0], STORES[2]]),
      { includeRefunds: true },
    )
    expect(reversed.exceptions.map((e) => e.refKey)).toEqual([
      's2:A1',
      's2:Q1',
      's1:A100',
      's1:X999',
      '幽灵店',
      '阿猫店',
    ])
  })

  it('re-resolves store accounts on rerun without re-collecting data', async () => {
    const rebound: StoreAccount[] = [
      { id: 's1', name: '联调店' },
      { id: 's2', name: '测试店' },
      { id: 's3', name: '幽灵店' },
    ]
    const res = await run({ includeRefunds: true }, rebound)

    // 幽灵店订单 B1 70000 计入 s3，退款 B1 700 匹配到该单 → sales 69300
    expect(res.details[2]).toEqual({
      storeId: 's3',
      storeName: '幽灵店',
      orderCount: 1,
      orderSalesCents: 70000,
      refundCount: 1,
      refundCents: 700,
      expenseCents: 0,
      salesCents: 69300,
      netCents: 69300,
    })
    expect(metric(res, 's3', 'sales_cents')).toBe(69300)
    expect(res.metrics.filter((m) => m.storeId === 's3').map((m) => m.valueCents)).toEqual([
      69300, 0, 69300,
    ])
    // unknown_store 消失；B1 的退款不再孤立（联调店 X999 孤立退款仍在）
    expect(res.exceptions).toEqual([
      {
        type: 'orphan_refund',
        storeId: 's1',
        refKey: 's1:X999',
        amountCents: 500,
        message: '售后退款未找到对应订单：X999',
      },
    ])
    // 其他店铺不受影响
    expect(metric(res, 's1', 'sales_cents')).toBe(13000)
    expect(metric(res, 's2', 'sales_cents')).toBe(23000)
  })

  it('registers BUILTIN_STAT_ITEMS and runs end-to-end through runner, bindings and registry', async () => {
    expect(BUILTIN_STAT_ITEMS).toContain(storeSalesExpenseItem)

    addCategory(db, 'cat-store', '店铺')
    const registry = createStatisticsRegistry()
    for (const item of BUILTIN_STAT_ITEMS) registry.register(item)
    expect(registry.list().map((i) => i.id)).toEqual(['store-sales-expense'])
    expect(registry.listInfo()).toEqual([
      {
        id: 'store-sales-expense',
        name: '每店月度销售额与支出',
        description: '按聚水潭订单明细与售后明细计算每店销售额、支出与净额',
        paramFields: [
          { key: 'includeRefunds', label: '扣减售后退款', kind: 'boolean', default: true },
        ],
      },
    ])

    const bindings = createStatisticsBindings(db, registry)
    expect(bindings.list()).toEqual([
      {
        itemId: 'store-sales-expense',
        storeCategoryId: 'cat-store',
        enabled: true,
        params: { includeRefunds: true },
      },
    ])
    const binding = bindings.list()[0]
    const item = registry.get(binding.itemId)

    const { runId } = await runStatistic(db, item, {
      period: PERIOD,
      params: binding.params,
      stores: STORES,
    })
    const latest = getLatestStatRun(db, 'store-sales-expense', PERIOD)
    expect(latest).not.toBeNull()
    expect(latest!.runId).toBe(runId)
    expect(latest!.status).toBe('success')
    expect(latest!.metrics).toHaveLength(9)
    expect(
      latest!.metrics.find((m) => m.storeId === 's1' && m.key === 'sales_cents')!.valueCents,
    ).toBe(13000)
    expect(latest!.metrics.find((m) => m.storeId === 's2' && m.key === 'net_cents')!.valueCents).toBe(
      23000,
    )
    expect(latest!.details).toHaveLength(3)
    expect(latest!.exceptions.map((e) => [e.type, e.storeId, e.refKey, e.amountCents])).toEqual([
      ['orphan_refund', 's1', 's1:X999', 500],
      ['unknown_store', null, '幽灵店', null],
    ])

    // 用 runStatistic 再跑一次改绑后的店铺列表：unknown_store 关闭、s3 计入幽灵店
    await runStatistic(db, item, {
      period: PERIOD,
      params: binding.params,
      stores: [
        { id: 's1', name: '联调店' },
        { id: 's2', name: '测试店' },
        { id: 's3', name: '幽灵店' },
      ],
    })
    const rerun = getLatestStatRun(db, 'store-sales-expense', PERIOD)!
    expect(rerun.metrics.find((m) => m.storeId === 's3' && m.key === 'sales_cents')!.valueCents).toBe(
      69300,
    )
    // unknown_store 被关闭（不再开放），仅剩联调店 X999 孤立退款
    expect(rerun.exceptions.filter((e) => e.isOpen).map((e) => e.refKey)).toEqual(['s1:X999'])
    expect(rerun.exceptions.find((e) => e.refKey === '幽灵店')!.isOpen).toBe(false)
  })
})
