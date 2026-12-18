import type { CollectionItem } from '../types'
import { JST_PARAM_FIELDS, jstParamsSchema, parseJstInput, pendingScript } from './jstShared'

const ITEM_NAME = '聚水潭-售后明细'

export const jstRefundsItem: CollectionItem = {
  id: 'jst-refunds',
  name: ITEM_NAME,
  description: '从聚水潭采集售后明细（店铺、订单号、业务日期、退款金额）并解析入库',
  categoryHint: '聚水潭',
  paramFields: JST_PARAM_FIELDS.filter((field) => field.key !== 'expenseColumn'),
  paramsSchema: jstParamsSchema({ withExpense: false }),
  datasets: [
    {
      id: 'jst-refunds',
      title: '聚水潭售后明细',
      itemId: 'jst-refunds',
      table: 'jst_refunds',
      columns: [
        { key: 'store_name', label: '店铺', kind: 'text' },
        { key: 'order_no', label: '订单号', kind: 'text' },
        { key: 'biz_date', label: '业务日期', kind: 'date' },
        { key: 'amount_cents', label: '退款金额', kind: 'money' },
      ],
    },
  ],
  buildScript: () => pendingScript(ITEM_NAME),
  parse: (input) => parseJstInput(input, { datasetId: 'jst-refunds', withExpense: false }),
}
