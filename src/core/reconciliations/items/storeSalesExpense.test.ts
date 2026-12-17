import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../../db/database'
import { createRecordsService, type Store } from '../../records/service'
import type { ItemResult, PeriodContext } from '../types'
import { storeSalesExpenseItem } from './storeSalesExpense'

const ORDER_NOV_CURRENT = 'rf-order-2026-11'
const ORDER_OCT_CURRENT = 'rf-order-2026-10'
const ORDER_NOV_OLD = 'rf-order-2026-11-old'
const REFUND_NOV_CURRENT = 'rf-refund-2026-11'

const NOW = '2026-12-17T00:00:00.000Z'

function insertAccount(db: Db, id: string, type: string, name: string): void {
  db.prepare('INSERT INTO accounts (id, type, name, profile_dir, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    type,
    name,
    `dir-${id}`,
    NOW,
  )
}

function insertRawFile(db: Db, id: string, source: string, period: string, isCurrent: boolean): void {
  db.prepare(
    `INSERT INTO raw_files
       (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
     VALUES (?, ?, ?, ?, ?, 'account', 'acc-jst-1', ?, ?, 'parsed', ?)`,
  ).run(id, `/raw/${id}.xlsx`, `sha-${id}`, source, period, `batch-${id}`, isCurrent ? 1 : 0, NOW)
}

function insertOrder(
  db: Db,
  rawFileId: string,
  storeId: string,
  orderNo: string,
  bizDate: string,
  amountCents: number,
  expenseCents = 0,
): void {
  db.prepare(
    `INSERT INTO jst_orders (raw_file_id, store_id, order_no, biz_date, amount_cents, expense_cents, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, '{}')`,
  ).run(rawFileId, storeId, orderNo, bizDate, amountCents, expenseCents)
}

function insertRefund(
  db: Db,
  rawFileId: string,
  storeId: string,
  orderNo: string,
  bizDate: string,
  amountCents: number,
): void {
  db.prepare(
    `INSERT INTO jst_refunds (raw_file_id, store_id, order_no, biz_date, amount_cents, raw_json)
     VALUES (?, ?, ?, ?, ?, '{}')`,
  ).run(rawFileId, storeId, orderNo, bizDate, amountCents)
}

describe('storeSalesExpenseItem', () => {
  let db: Db
  let stores: Store[]
  let shop1: string
  let shop2: string

  const makeCtx = (storeList: Store[] = stores): PeriodContext => ({
    period: '2026-11',
    db,
    stores: storeList,
    log: () => {},
  })

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    insertAccount(db, 'acc-store-1', 'store', '联调店店铺账号')
    insertAccount(db, 'acc-store-2', 'store', '乌琦商行店铺账号')
    insertAccount(db, 'acc-jst-1', 'jst', '聚水潭账号')

    let seq = 0
    const records = createRecordsService(db, { newId: () => `id-${++seq}` })
    shop1 = records.createStore({ name: '联调店', storeAccountId: 'acc-store-1', jstAccountId: 'acc-jst-1' }).id
    shop2 = records.createStore({ name: '乌琦商行', storeAccountId: 'acc-store-2', jstAccountId: 'acc-jst-1' }).id
    stores = records.listStores()

    // 三份订单原始文件（2026-11 当前、2026-10 当前、2026-11 旧版本）与一份 2026-11 售后当前文件
    insertRawFile(db, ORDER_NOV_CURRENT, 'jst_order', '2026-11', true)
    insertRawFile(db, ORDER_OCT_CURRENT, 'jst_order', '2026-10', true)
    insertRawFile(db, ORDER_NOV_OLD, 'jst_order', '2026-11', false)
    insertRawFile(db, REFUND_NOV_CURRENT, 'jst_refund', '2026-11', true)

    // 订单：联调店 11 月 1000.00 + 200.00（第二笔 expense 15.00）；旧版本 500.00 不应计入；
    // 乌琦商行 11 月 300.00；2026-10 的 999.00 不计
    insertOrder(db, ORDER_NOV_CURRENT, shop1, 'TB001', '2026-11-03', 1000_00, 0)
    insertOrder(db, ORDER_NOV_CURRENT, shop1, 'TB002', '2026-11-05', 200_00, 15_00)
    insertOrder(db, ORDER_NOV_OLD, shop1, 'TB003', '2026-11-06', 500_00, 0)
    insertOrder(db, ORDER_NOV_CURRENT, shop2, 'W001', '2026-11-07', 300_00, 0)
    insertOrder(db, ORDER_OCT_CURRENT, shop1, 'TB010', '2026-10-20', 999_00, 0)

    // 售后：联调店对 TB001 退 100.00；联调店对 TB999（无对应订单）退 50.00；乌琦商行对 W001 退 30.00
    insertRefund(db, REFUND_NOV_CURRENT, shop1, 'TB001', '2026-11-08', 100_00)
    insertRefund(db, REFUND_NOV_CURRENT, shop1, 'TB999', '2026-11-09', 50_00)
    insertRefund(db, REFUND_NOV_CURRENT, shop2, 'W001', '2026-11-10', 30_00)
  })

  afterEach(() => {
    db.close()
  })

  it('exposes id, name and paramsSchema with includeRefunds defaulting to true', () => {
    expect(storeSalesExpenseItem.id).toBe('store-sales-expense')
    expect(storeSalesExpenseItem.name).toBe('每店月度销售额与支出')
    expect(storeSalesExpenseItem.paramsSchema.parse({})).toEqual({ includeRefunds: true })
    expect(storeSalesExpenseItem.paramsSchema.parse({ includeRefunds: false })).toEqual({
      includeRefunds: false,
    })
  })

  it('computes per-store sales, expense and net from current period files only', async () => {
    const ctx = makeCtx()
    const res: ItemResult = await storeSalesExpenseItem.run(ctx, { includeRefunds: true })
    const m = (storeId: string, key: string) =>
      res.metrics.find((x) => x.storeId === storeId && x.key === key)!.valueCents

    expect(m(shop1, 'sales_cents')).toBe(1000_00 + 200_00 - 100_00) // 110000
    expect(m(shop1, 'expense_cents')).toBe(15_00)
    expect(m(shop1, 'net_cents')).toBe(110000 - 1500)
    expect(m(shop2, 'sales_cents')).toBe(300_00 - 30_00) // 27000
    expect(m(shop2, 'expense_cents')).toBe(0)
    expect(m(shop2, 'net_cents')).toBe(27000)

    expect(res.metrics).toHaveLength(6)
    expect(res.exceptions).toEqual([
      {
        type: 'orphan_refund',
        storeId: shop1,
        refKey: `${shop1}:TB999`,
        amountCents: 5000,
        message: '售后退款未找到对应订单：TB999',
      },
    ])

    expect(res.details).toHaveLength(2)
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
    expect(res.details).toEqual([
      {
        storeId: shop1,
        storeName: '联调店',
        orderCount: 2,
        orderSalesCents: 120000,
        refundCount: 1,
        refundCents: 10000,
        expenseCents: 1500,
        salesCents: 110000,
        netCents: 108500,
      },
      {
        storeId: shop2,
        storeName: '乌琦商行',
        orderCount: 1,
        orderSalesCents: 30000,
        refundCount: 1,
        refundCents: 3000,
        expenseCents: 0,
        salesCents: 27000,
        netCents: 27000,
      },
    ])

    expect(res.inputRawFileIds).toContain(ORDER_NOV_CURRENT)
    expect(res.inputRawFileIds).toContain(REFUND_NOV_CURRENT)
    expect(res.inputRawFileIds).not.toContain(ORDER_NOV_OLD)
    expect(res.inputRawFileIds).not.toContain(ORDER_OCT_CURRENT)
    expect([...res.inputRawFileIds!].sort()).toEqual([ORDER_NOV_CURRENT, REFUND_NOV_CURRENT].sort())
  })

  it('emits three labelled metrics per store for sales, expense and net', async () => {
    const res = await storeSalesExpenseItem.run(makeCtx(), { includeRefunds: true })
    expect(res.metrics.filter((x) => x.storeId === shop1)).toEqual([
      { storeId: shop1, key: 'sales_cents', label: '销售额', valueCents: 110000 },
      { storeId: shop1, key: 'expense_cents', label: '支出', valueCents: 1500 },
      { storeId: shop1, key: 'net_cents', label: '净额', valueCents: 108500 },
    ])
    expect(res.metrics.filter((x) => x.storeId === shop2)).toEqual([
      { storeId: shop2, key: 'sales_cents', label: '销售额', valueCents: 27000 },
      { storeId: shop2, key: 'expense_cents', label: '支出', valueCents: 0 },
      { storeId: shop2, key: 'net_cents', label: '净额', valueCents: 27000 },
    ])
  })

  it('ignores refunds and refund raw files when includeRefunds is false', async () => {
    const res = await storeSalesExpenseItem.run(makeCtx(), { includeRefunds: false })
    const m = (storeId: string, key: string) =>
      res.metrics.find((x) => x.storeId === storeId && x.key === key)!.valueCents

    expect(m(shop1, 'sales_cents')).toBe(120000)
    expect(m(shop1, 'expense_cents')).toBe(1500)
    expect(m(shop1, 'net_cents')).toBe(120000 - 1500)
    expect(m(shop2, 'sales_cents')).toBe(30000)
    expect(m(shop2, 'net_cents')).toBe(30000)

    expect(res.details[0]).toEqual({
      storeId: shop1,
      storeName: '联调店',
      orderCount: 2,
      orderSalesCents: 120000,
      refundCount: 0,
      refundCents: 0,
      expenseCents: 1500,
      salesCents: 120000,
      netCents: 118500,
    })
    expect(res.details[1]).toMatchObject({ storeId: shop2, refundCount: 0, refundCents: 0, salesCents: 30000 })

    expect(res.exceptions).toEqual([])
    expect(res.inputRawFileIds).toEqual([ORDER_NOV_CURRENT])
    expect(res.inputRawFileIds).not.toContain(REFUND_NOV_CURRENT)
  })

  it('groups unmatched refunds per store+order and orders exceptions by store then orderNo', async () => {
    // 同店同订单的第二条未匹配退款（TB999 合计 50 + 25 = 75）
    insertRefund(db, REFUND_NOV_CURRENT, shop1, 'TB999', '2026-11-11', 25_00)
    // 新的未匹配订单 A100，两条退款合计 10 + 5 = 15
    insertRefund(db, REFUND_NOV_CURRENT, shop1, 'A100', '2026-11-12', 10_00)
    insertRefund(db, REFUND_NOV_CURRENT, shop1, 'A100', '2026-11-13', 5_00)
    // 乌琦商行的 TB002 在联调店存在，但同店铺内无对应订单 → 仍是孤立退款
    insertRefund(db, REFUND_NOV_CURRENT, shop2, 'TB002', '2026-11-14', 4_00)
    insertRefund(db, REFUND_NOV_CURRENT, shop2, 'Z001', '2026-11-15', 7_00)

    const res = await storeSalesExpenseItem.run(makeCtx(), { includeRefunds: true })
    expect(res.exceptions).toEqual([
      {
        type: 'orphan_refund',
        storeId: shop1,
        refKey: `${shop1}:A100`,
        amountCents: 1500,
        message: '售后退款未找到对应订单：A100',
      },
      {
        type: 'orphan_refund',
        storeId: shop1,
        refKey: `${shop1}:TB999`,
        amountCents: 7500,
        message: '售后退款未找到对应订单：TB999',
      },
      {
        type: 'orphan_refund',
        storeId: shop2,
        refKey: `${shop2}:TB002`,
        amountCents: 400,
        message: '售后退款未找到对应订单：TB002',
      },
      {
        type: 'orphan_refund',
        storeId: shop2,
        refKey: `${shop2}:Z001`,
        amountCents: 700,
        message: '售后退款未找到对应订单：Z001',
      },
    ])

    // 异常顺序跟随 ctx.stores 的顺序
    const reversed = await storeSalesExpenseItem.run(makeCtx([stores[1], stores[0]]), {
      includeRefunds: true,
    })
    expect(reversed.exceptions.map((e) => e.refKey)).toEqual([
      `${shop2}:TB002`,
      `${shop2}:Z001`,
      `${shop1}:A100`,
      `${shop1}:TB999`,
    ])
  })
})
