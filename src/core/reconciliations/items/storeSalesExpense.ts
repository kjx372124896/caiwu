import { z } from 'zod'
import type { ExceptionInput, ItemResult, Metric, PeriodContext, ReconciliationItem } from '../types'

type StoreSalesExpenseParams = { includeRefunds: boolean }

interface OrderRow {
  raw_file_id: string
  store_id: string
  order_no: string
  amount_cents: number
  expense_cents: number
}

interface RefundRow {
  raw_file_id: string
  store_id: string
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

export const storeSalesExpenseItem: ReconciliationItem<StoreSalesExpenseParams> = {
  id: 'store-sales-expense',
  name: '每店月度销售额与支出',
  paramsSchema: z.object({ includeRefunds: z.boolean().default(true) }),

  async run(ctx: PeriodContext, params: StoreSalesExpenseParams): Promise<ItemResult> {
    const includeRefunds = params.includeRefunds !== false

    const orders = ctx.db
      .prepare(
        `SELECT o.raw_file_id, o.store_id, o.order_no, o.amount_cents, o.expense_cents
           FROM jst_orders o
           JOIN raw_files rf ON rf.id = o.raw_file_id
          WHERE rf.source = 'jst_order' AND rf.is_current = 1 AND rf.period = ?`
      )
      .all(ctx.period) as unknown as OrderRow[]

    const refunds: RefundRow[] = includeRefunds
      ? (ctx.db
          .prepare(
            `SELECT r.raw_file_id, r.store_id, r.order_no, r.amount_cents
               FROM jst_refunds r
               JOIN raw_files rf ON rf.id = r.raw_file_id
              WHERE rf.source = 'jst_refund' AND rf.is_current = 1 AND rf.period = ?`
          )
          .all(ctx.period) as unknown as RefundRow[])
      : []

    const inputRawFileIds: string[] = []
    const seenFiles = new Set<string>()
    for (const row of [...orders, ...refunds]) {
      if (!seenFiles.has(row.raw_file_id)) {
        seenFiles.add(row.raw_file_id)
        inputRawFileIds.push(row.raw_file_id)
      }
    }

    const orderSales = new Map<string, StoreTotals>()
    const orderExpense = new Map<string, StoreTotals>()
    const orderNosByStore = new Map<string, Set<string>>()
    for (const o of orders) {
      const sales = orderSales.get(o.store_id) ?? { count: 0, cents: 0 }
      sales.count += 1
      sales.cents += Number(o.amount_cents)
      orderSales.set(o.store_id, sales)

      const expense = orderExpense.get(o.store_id) ?? { count: 0, cents: 0 }
      expense.count += 1
      expense.cents += Number(o.expense_cents)
      orderExpense.set(o.store_id, expense)

      const orderNos = orderNosByStore.get(o.store_id) ?? new Set<string>()
      orderNos.add(o.order_no)
      orderNosByStore.set(o.store_id, orderNos)
    }

    const refundTotals = new Map<string, StoreTotals>()
    const orphanRefunds = new Map<string, { storeId: string; orderNo: string; amountCents: number }>()
    for (const r of refunds) {
      const amount = Number(r.amount_cents)
      if (orderNosByStore.get(r.store_id)?.has(r.order_no)) {
        // 仅与同店订单匹配的退款从销售额中扣减并计入 refundCount / refundCents
        const totals = refundTotals.get(r.store_id) ?? { count: 0, cents: 0 }
        totals.count += 1
        totals.cents += amount
        refundTotals.set(r.store_id, totals)
      } else {
        // 找不到对应订单的退款不扣减销售额，仅作为孤立退款异常输出
        const key = JSON.stringify([r.store_id, r.order_no])
        const orphan = orphanRefunds.get(key) ?? { storeId: r.store_id, orderNo: r.order_no, amountCents: 0 }
        orphan.amountCents += amount
        orphanRefunds.set(key, orphan)
      }
    }

    const metrics: Metric[] = []
    const details: ItemResult['details'] = []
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
        { storeId: store.id, key: 'net_cents', label: '净额', valueCents: netCents }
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
    const exceptions: ExceptionInput[] = [...orphanRefunds.values()]
      .sort((a, b) => {
        const aIndex = storeOrder.get(a.storeId) ?? Number.MAX_SAFE_INTEGER
        const bIndex = storeOrder.get(b.storeId) ?? Number.MAX_SAFE_INTEGER
        if (aIndex !== bIndex) return aIndex - bIndex
        return compareText(a.storeId, b.storeId) || compareText(a.orderNo, b.orderNo)
      })
      .map((orphan) => ({
        type: 'orphan_refund',
        storeId: orphan.storeId,
        refKey: `${orphan.storeId}:${orphan.orderNo}`,
        amountCents: orphan.amountCents,
        message: `售后退款未找到对应订单：${orphan.orderNo}`,
      }))

    return { metrics, details, exceptions, inputRawFileIds }
  },
}
