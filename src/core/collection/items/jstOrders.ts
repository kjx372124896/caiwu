import { z } from 'zod'
import type { CollectionItem } from '../types'
import { DEFAULT_JST_EXPORT_FIELDS_TEXT } from './jstExportConfig'
import { buildJstOrdersScript } from './jstOrdersScript'

export const jstOrdersItem: CollectionItem = {
  id: 'jst-orders',
  name: '聚水潭-订单明细',
  description:
    '通过聚水潭导出订单页面（exportOrder）按付款时间筛选并导出订单明细，返回 Excel 原样入库',
  categoryHint: '聚水潭',
  paramFields: [
    {
      key: 'exportFields',
      label: '导出字段（逗号分隔）',
      kind: 'text',
      default: DEFAULT_JST_EXPORT_FIELDS_TEXT,
    },
  ],
  paramsSchema: z.object({
    exportFields: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().trim().default(DEFAULT_JST_EXPORT_FIELDS_TEXT),
    ),
  }),
  tableName: 'jst_orders_data',
  tableTitle: '聚水潭订单明细',
  buildScript: buildJstOrdersScript,
}
