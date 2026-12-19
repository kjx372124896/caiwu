import { z } from 'zod'
import type { CollectionItem } from '../types'
import { WPS_PURCHASE_FIXED_COLUMNS } from './wpsPurchasePure'
import { buildWpsPurchaseRegistrationScript } from './wpsPurchaseRegistrationScript'

export const WPS_PURCHASE_ITEM_ID = 'wps-purchase-registration'
export const WPS_PURCHASE_TABLE_NAME = '采购登记明细'

export interface WpsPurchaseTableConfig {
  spreadsheetId: string
  sheetName: string
  headerRow: number
  columns: {
    date: string
    subOrderNo: string
    purchaseNo: string
    purchaseAmount: string
    refundAmount: string
  }
}

export interface WpsPurchaseParams {
  tables: WpsPurchaseTableConfig[]
}

const columnsSchema = z.object({
  date: z.string().trim().min(1),
  subOrderNo: z.string().trim().min(1),
  purchaseNo: z.string().trim().min(1),
  purchaseAmount: z.string().trim().min(1),
  refundAmount: z.string().trim().min(1),
})

export const wpsPurchaseParamsSchema = z.object({
  tables: z
    .array(
      z.object({
        spreadsheetId: z.string().trim().min(1),
        sheetName: z.string().trim().min(1),
        headerRow: z.number().int().min(1).default(1),
        columns: columnsSchema,
      }),
    )
    .min(1)
    .superRefine((tables, ctx) => {
      const seen = new Set<string>()
      tables.forEach((table, index) => {
        if (seen.has(table.spreadsheetId)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'spreadsheetId'],
            message: '在线表格重复',
          })
        }
        seen.add(table.spreadsheetId)
      })
    }),
})

export function parseWpsPurchaseParams(raw: unknown): WpsPurchaseParams {
  return wpsPurchaseParamsSchema.parse(raw)
}

export const wpsPurchaseRegistrationItem: CollectionItem = {
  id: WPS_PURCHASE_ITEM_ID,
  name: 'WPS-采购登记',
  description:
    '通过共享 WPS 环境的金山文档在线表格，按日期筛选账期并统一提取店铺、日期、子订单编号、采购单号、登记采购金额、登记退款金额',
  categoryHint: 'WPS',
  paramFields: [],
  paramsSchema: wpsPurchaseParamsSchema,
  tableName: WPS_PURCHASE_TABLE_NAME,
  tableTitle: WPS_PURCHASE_TABLE_NAME,
  fixedColumns: [...WPS_PURCHASE_FIXED_COLUMNS],
  buildScript: buildWpsPurchaseRegistrationScript,
}
