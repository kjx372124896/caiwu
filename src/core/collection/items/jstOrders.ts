import type { CollectionItem } from '../types'
import { JST_PARAM_FIELDS, jstParamsSchema, parseJstInput, pendingScript } from './jstShared'

const ITEM_NAME = '聚水潭-订单明细'

export const jstOrdersItem: CollectionItem = {
  id: 'jst-orders',
  name: ITEM_NAME,
  description: '从聚水潭采集订单明细（店铺、订单号、业务日期、金额、支出）并解析入库',
  categoryHint: '聚水潭',
  paramFields: JST_PARAM_FIELDS,
  paramsSchema: jstParamsSchema({ withExpense: true }),
  datasets: [
    {
      id: 'jst-orders',
      title: '聚水潭订单明细',
      itemId: 'jst-orders',
      table: 'jst_orders',
      columns: [
        { key: 'store_name', label: '店铺', kind: 'text' },
        { key: 'order_no', label: '订单号', kind: 'text' },
        { key: 'biz_date', label: '业务日期', kind: 'date' },
        { key: 'amount_cents', label: '金额', kind: 'money' },
        { key: 'expense_cents', label: '支出', kind: 'money' },
      ],
    },
  ],
  buildScript: () => pendingScript(ITEM_NAME),
  parse: (input) => parseJstInput(input, { datasetId: 'jst-orders', withExpense: true }),
}
