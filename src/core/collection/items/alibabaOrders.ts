import { z } from 'zod'
import type { CollectionItem } from '../types'
import { buildAlibabaOrdersScript } from './alibabaOrdersScript'

export const alibabaOrdersItem: CollectionItem = {
  id: 'alibaba-orders',
  name: '阿里巴巴-订单明细',
  description:
    '通过阿里巴巴（1688）已买到的货品页面，按下单时间筛选账期月份，用“导出当前条件”导出全部订单 Excel 原样入库',
  categoryHint: '阿里巴巴',
  paramFields: [],
  paramsSchema: z.object({}),
  tableName: '阿里巴巴订单明细',
  tableTitle: '阿里巴巴订单明细',
  buildScript: buildAlibabaOrdersScript,
}
