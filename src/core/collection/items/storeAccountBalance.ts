import { z } from 'zod'
import type { CollectionItem } from '../types'
import { buildStoreAccountBalanceScript } from './storeAccountBalanceScript'

export const storeAccountBalanceItem: CollectionItem = {
  id: 'store-account-balance',
  name: '店铺账号-账户余额',
  description:
    '通过千牛资金管理月汇总、阿里妈妈万相台账户明细与保证金现金账单页面，抓取账期的聚合结算账户期末余额、万相台期末余额和保证金期末余额',
  categoryHint: '店铺账号',
  paramFields: [],
  paramsSchema: z.object({}),
  tableName: '店铺账号余额',
  tableTitle: '店铺账号余额',
  buildScript: buildStoreAccountBalanceScript,
}
