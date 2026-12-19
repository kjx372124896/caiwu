import { z } from 'zod'
import { parseYuanToCents } from '../../money'
import type {
  ExceptionInput,
  Metric,
  StatContext,
  StatItem,
  StatQueryable,
  StatResult,
  StoreAccount,
} from '../types'

export type StoreSalesExpenseParams = {
  storeColumn: string
  orderNoColumn: string
  salesColumn: string
  expenseColumn: string
}

const TABLE_TITLE = '聚水潭订单明细'
const ITEM_ID = 'jst-orders'

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

function requireQueryable(db: StatContext['db']): StatQueryable {
  if (!('queryRows' in db)) throw new Error('统计项需要 PostgreSQL 查询接口')
  return db
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

interface OrderRow {
  row_no: string | number
  store_name: string | null
  order_no: string | null
  sales_amount: string | null
  expense_amount: string | null
}

interface StoreTotals {
  salesCents: number
  expenseCents: number
  orderNos: Set<string>
}

type AmountResult = { ok: true; cents: number } | { ok: false }

function parseAmount(raw: string | null | undefined): AmountResult {
  if (raw === null || raw === undefined || String(raw).trim() === '') return { ok: true, cents: 0 }
  try {
    return { ok: true, cents: parseYuanToCents(String(raw)) }
  } catch {
    return { ok: false }
  }
}

export const storeSalesExpenseItem: StatItem<StoreSalesExpenseParams> = {
  id: 'store-sales-expense',
  name: '每店月度销售额与支出',
  description: '按聚水潭订单明细（动态数据表）计算每店销售额、支出与净额',
  paramFields: [
    { key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺名称' },
    { key: 'orderNoColumn', label: '订单号列', kind: 'text', default: '内部订单号' },
    { key: 'salesColumn', label: '销售额列', kind: 'text', default: '卖家实收' },
    { key: 'expenseColumn', label: '支出列', kind: 'text', default: '' },
  ],
  paramsSchema: z.object({
    storeColumn: z.string().default('店铺名称'),
    orderNoColumn: z.string().default('内部订单号'),
    salesColumn: z.string().default('卖家实收'),
    expenseColumn: z.string().default(''),
  }),

  async run(ctx: StatContext, params: StoreSalesExpenseParams): Promise<StatResult> {
    const queryable = requireQueryable(ctx.db)
    const storeColumn = params.storeColumn.trim()
    const orderNoColumn = params.orderNoColumn.trim()
    const salesColumn = params.salesColumn.trim()
    const expenseColumn = params.expenseColumn.trim()

    const metaRows = await queryable.queryRows<{ 表名: string }>(
      `SELECT "表名" FROM "采集数据表" WHERE "采集项编号" = $1`,
      [ITEM_ID],
    )
    if (metaRows.length === 0) {
      throw new Error(`数据表「${TABLE_TITLE}」尚未创建，请先采集${TABLE_TITLE}`)
    }
    const tableName = metaRows[0].表名
    const colRows = await queryable.queryRows<{ 原始表头: string; 物理列名: string }>(
      `SELECT "原始表头","物理列名" FROM "采集数据表列"
        WHERE "采集项编号" = $1 ORDER BY "列序号"`,
      [ITEM_ID],
    )
    const physical = new Map(colRows.map((row) => [row.原始表头, row.物理列名]))
    const resolveColumn = (header: string): string => {
      const name = physical.get(header)
      if (!name) throw new Error(`数据表「${TABLE_TITLE}」缺少列：${header}`)
      return name
    }

    const storePhys = resolveColumn(storeColumn)
    const orderPhys = resolveColumn(orderNoColumn)
    const salesPhys = resolveColumn(salesColumn)
    const expensePhys = expenseColumn === '' ? null : resolveColumn(expenseColumn)

    const expenseSelect =
      expensePhys === null
        ? `NULL::text AS expense_amount`
        : `t.${quoteIdent(expensePhys)} AS expense_amount`
    const rows = await queryable.queryRows<OrderRow>(
      `SELECT t."行序号" AS row_no,
              t.${quoteIdent(storePhys)} AS store_name,
              t.${quoteIdent(orderPhys)} AS order_no,
              t.${quoteIdent(salesPhys)} AS sales_amount,
              ${expenseSelect}
         FROM ${quoteIdent(tableName)} t
         JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
        WHERE rf."是否当前" = true AND rf."账期" = $1
        ORDER BY t."行序号"`,
      [ctx.period],
    )

    const storeByName = new Map<string, StoreAccount>()
    for (const store of ctx.stores) {
      const name = store.name.trim()
      if (!storeByName.has(name)) storeByName.set(name, store)
    }
    const totalsByStore = new Map<string, StoreTotals>()
    for (const store of ctx.stores) {
      totalsByStore.set(store.id, { salesCents: 0, expenseCents: 0, orderNos: new Set() })
    }

    const unknownStoreNames = new Set<string>()
    const exceptions: ExceptionInput[] = []

    for (const row of rows) {
      const storeName = (row.store_name ?? '').trim()
      const store = storeByName.get(storeName)
      if (!store) {
        unknownStoreNames.add(storeName)
        continue
      }
      const sales = parseAmount(row.sales_amount)
      if (!sales.ok) {
        exceptions.push({
          type: 'invalid_amount',
          storeId: store.id,
          refKey: String(row.row_no),
          amountCents: null,
          message: `金额格式错误：${salesColumn} = ${String(row.sales_amount)}`,
        })
        continue
      }
      let expenseCents = 0
      if (expenseColumn !== '') {
        const expense = parseAmount(row.expense_amount)
        if (!expense.ok) {
          exceptions.push({
            type: 'invalid_amount',
            storeId: store.id,
            refKey: String(row.row_no),
            amountCents: null,
            message: `金额格式错误：${expenseColumn} = ${String(row.expense_amount)}`,
          })
          continue
        }
        expenseCents = expense.cents
      }
      const totals = totalsByStore.get(store.id)!
      totals.salesCents += sales.cents
      totals.expenseCents += expenseCents
      const orderNo = (row.order_no ?? '').trim()
      if (orderNo !== '') totals.orderNos.add(orderNo)
    }

    const metrics: Metric[] = []
    const details: StatResult['details'] = []
    for (const store of ctx.stores) {
      const totals = totalsByStore.get(store.id)!
      const salesCents = totals.salesCents
      const expenseCents = totals.expenseCents
      const netCents = salesCents - expenseCents
      metrics.push(
        { storeId: store.id, key: 'sales_cents', label: '销售额', valueCents: salesCents },
        { storeId: store.id, key: 'expense_cents', label: '支出', valueCents: expenseCents },
        { storeId: store.id, key: 'net_cents', label: '净额', valueCents: netCents },
      )
      details.push({
        storeId: store.id,
        storeName: store.name,
        orderCount: totals.orderNos.size,
        orderSalesCents: salesCents,
        refundCount: 0,
        refundCents: 0,
        expenseCents,
        salesCents,
        netCents,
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

    const storeOrder = new Map(ctx.stores.map((store, index) => [store.id, index]))
    exceptions.sort((a, b) => {
      const aIndex =
        a.storeId === null ? Number.MAX_SAFE_INTEGER : (storeOrder.get(a.storeId) ?? Number.MAX_SAFE_INTEGER)
      const bIndex =
        b.storeId === null ? Number.MAX_SAFE_INTEGER : (storeOrder.get(b.storeId) ?? Number.MAX_SAFE_INTEGER)
      if (aIndex !== bIndex) return aIndex - bIndex
      return compareText(a.refKey, b.refKey)
    })

    ctx.log(`读取订单明细 ${rows.length} 行（期间 ${ctx.period}）`)
    return { metrics, details, exceptions }
  },
}
