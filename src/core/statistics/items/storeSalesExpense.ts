import { z } from 'zod'
import type {
  ExceptionInput,
  Metric,
  StatContext,
  StatItem,
  StatResult,
  StoreAccount,
} from '../types'

type StoreSalesExpenseParams = { includeRefunds: boolean }

interface OrderRow {
  store_name: string
  order_no: string
  amount_cents: number
  expense_cents: number
}

interface RefundRow {
  store_name: string
  order_no: string
  amount_cents: number
}

interface StoreTotals {
  count: number
  cents: number
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export const storeSalesExpenseItem: StatItem<StoreSalesExpenseParams> = {
  id: 'store-sales-expense',
  name: '每店月度销售额与支出',
  description: '按聚水潭订单明细与售后明细计算每店销售额、支出与净额',
  paramFields: [{ key: 'includeRefunds', label: '扣减售后退款', kind: 'boolean', default: true }],
  paramsSchema: z.object({ includeRefunds: z.boolean().default(true) }),

  run(ctx: StatContext, params: StoreSalesExpenseParams): StatResult {
    const includeRefunds = params.includeRefunds !== false

    const orders = ctx.db
      .prepare(
        `SELECT o.store_name, o.order_no, o.amount_cents, o.expense_cents
           FROM jst_orders o
           JOIN raw_files rf ON rf.id = o.raw_file_id
          WHERE rf.is_current = 1 AND rf.period = ?`,
      )
      .all(ctx.period) as unknown as OrderRow[]

    const refunds: RefundRow[] = includeRefunds
      ? (ctx.db
          .prepare(
            `SELECT r.store_name, r.order_no, r.amount_cents
               FROM jst_refunds r
               JOIN raw_files rf ON rf.id = r.raw_file_id
              WHERE rf.is_current = 1 AND rf.period = ?`,
          )
          .all(ctx.period) as unknown as RefundRow[])
      : []

    // 运行时按店名解析店铺账号：store_name 去首尾空格后与 ctx.stores[].name.trim() 精确匹配
    const storeByName = new Map<string, StoreAccount>()
    for (const store of ctx.stores) {
      const name = store.name.trim()
      if (!storeByName.has(name)) storeByName.set(name, store)
    }

    const unknownStoreNames = new Set<string>()

    const orderSales = new Map<string, StoreTotals>()
    const orderExpense = new Map<string, StoreTotals>()
    const orderNosByStore = new Map<string, Set<string>>()
    for (const o of orders) {
      const storeName = o.store_name.trim()
      const store = storeByName.get(storeName)
      if (!store) {
        unknownStoreNames.add(storeName)
        continue
      }
      const sales = orderSales.get(store.id) ?? { count: 0, cents: 0 }
      sales.count += 1
      sales.cents += Number(o.amount_cents)
      orderSales.set(store.id, sales)

      const expense = orderExpense.get(store.id) ?? { count: 0, cents: 0 }
      expense.count += 1
      expense.cents += Number(o.expense_cents)
      orderExpense.set(store.id, expense)

      const orderNos = orderNosByStore.get(store.id) ?? new Set<string>()
      orderNos.add(o.order_no)
      orderNosByStore.set(store.id, orderNos)
    }

    const refundTotals = new Map<string, StoreTotals>()
    const orphanRefunds = new Map<string, { storeId: string; orderNo: string; amountCents: number }>()
    for (const r of refunds) {
      const storeName = r.store_name.trim()
      const store = storeByName.get(storeName)
      if (!store) {
        unknownStoreNames.add(storeName)
        continue
      }
      const amount = Number(r.amount_cents)
      if (orderNosByStore.get(store.id)?.has(r.order_no)) {
        // 仅与同店订单匹配的退款从销售额中扣减并计入 refundCount / refundCents
        const totals = refundTotals.get(store.id) ?? { count: 0, cents: 0 }
        totals.count += 1
        totals.cents += amount
        refundTotals.set(store.id, totals)
      } else {
        // 找不到对应订单的退款不扣减销售额，仅作为孤立退款异常输出
        const key = JSON.stringify([store.id, r.order_no])
        const orphan = orphanRefunds.get(key) ?? {
          storeId: store.id,
          orderNo: r.order_no,
          amountCents: 0,
        }
        orphan.amountCents += amount
        orphanRefunds.set(key, orphan)
      }
    }

    const metrics: Metric[] = []
    const details: StatResult['details'] = []
    for (const store of ctx.stores) {
      const ordersForStore = orderSales.get(store.id) ?? { count: 0, cents: 0 }
      const expenseForStore = orderExpense.get(store.id) ?? { count: 0, cents: 0 }
      const refundsForStore = refundTotals.get(store.id) ?? { count: 0, cents: 0 }

      const orderSalesCents = ordersForStore.cents
      const refundCount = refundsForStore.count
      const refundCents = refundsForStore.cents
      const expenseCents = expenseForStore.cents
      const salesCents = orderSalesCents - refundCents
      const netCents = salesCents - expenseCents

      metrics.push(
        { storeId: store.id, key: 'sales_cents', label: '销售额', valueCents: salesCents },
        { storeId: store.id, key: 'expense_cents', label: '支出', valueCents: expenseCents },
        { storeId: store.id, key: 'net_cents', label: '净额', valueCents: netCents },
      )
      details.push({
        storeId: store.id,
        storeName: store.name,
        orderCount: ordersForStore.count,
        orderSalesCents,
        refundCount,
        refundCents,
        expenseCents,
        salesCents,
        netCents,
      })
    }

    const storeOrder = new Map(ctx.stores.map((store, index) => [store.id, index]))
    const exceptions: ExceptionInput[] = []

    for (const orphan of orphanRefunds.values()) {
      exceptions.push({
        type: 'orphan_refund',
        storeId: orphan.storeId,
        refKey: `${orphan.storeId}:${orphan.orderNo}`,
        amountCents: orphan.amountCents,
        message: `售后退款未找到对应订单：${orphan.orderNo}`,
      })
    }
    for (const name of unknownStoreNames) {
      exceptions.push({
        type: 'unknown_store',
        storeId: null,
        refKey: name,
        amountCents: null,
        message: `未找到店铺账号：${name}`,
      })
    }

    // 异常先按店铺在 ctx.stores 中的顺序，再按 refKey；未知店铺（storeId 为 null）排在最后
    exceptions.sort((a, b) => {
      const aIndex = a.storeId === null ? Number.MAX_SAFE_INTEGER : storeOrder.get(a.storeId) ?? Number.MAX_SAFE_INTEGER
      const bIndex = b.storeId === null ? Number.MAX_SAFE_INTEGER : storeOrder.get(b.storeId) ?? Number.MAX_SAFE_INTEGER
      if (aIndex !== bIndex) return aIndex - bIndex
      return compareText(a.refKey, b.refKey)
    })

    ctx.log(`读取订单 ${orders.length} 行、售后 ${refunds.length} 行（期间 ${ctx.period}）`)

    return { metrics, details, exceptions }
  },
}
