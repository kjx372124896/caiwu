import { ALIPAY_BILL_HEADERS } from './alipayBill'

export const MANUAL_BILL_ACCOUNT_NAME_COLUMN = '账号名称'
export const MANUAL_BILL_COLUMNS: string[] = [
  MANUAL_BILL_ACCOUNT_NAME_COLUMN,
  ...ALIPAY_BILL_HEADERS,
]

export interface ManualDatasetDef {
  id: string
  title: string
  tableName: string
  description: string
  columns: string[]
}

export const BUILTIN_MANUAL_DATASETS: ManualDatasetDef[] = [
  {
    id: 'store-alipay-bill',
    title: '店铺支付宝账单',
    tableName: '店铺支付宝账单',
    description: '手动导入支付宝账务明细 CSV（店铺支付宝 20886427316302000156）',
    columns: [...MANUAL_BILL_COLUMNS],
  },
  {
    id: 'procurement-alipay-bill',
    title: '采购支付宝账单',
    tableName: '采购支付宝账单',
    description: '手动导入支付宝账务明细 CSV（采购支付宝 20889805834192210156）',
    columns: [...MANUAL_BILL_COLUMNS],
  },
]

export function getManualDataset(id: string): ManualDatasetDef | null {
  for (const dataset of BUILTIN_MANUAL_DATASETS) {
    if (dataset.id === id) return dataset
  }
  return null
}
