import { ALIPAY_BILL_ACCOUNT_RE } from './alipayBill'

export interface BillAccountMapping {
  datasetId: string
  accountId: string
  accountName: string
  updatedAt: string
}

export function normalizeBillAccountId(value: unknown): string {
  const accountId = typeof value === 'string' ? value.trim() : ''
  if (!accountId) throw new Error('支付宝账号不能为空')
  if (accountId.includes('..') || !ALIPAY_BILL_ACCOUNT_RE.test(accountId)) {
    throw new Error('支付宝账号格式不正确')
  }
  return accountId
}

export function normalizeBillAccountMapping(input: {
  accountId?: unknown
  accountName?: unknown
}): { accountId: string; accountName: string } {
  const accountId = normalizeBillAccountId(input.accountId)
  const accountName = typeof input.accountName === 'string' ? input.accountName.trim() : ''
  if (!accountName) throw new Error('账号名称不能为空')
  return { accountId, accountName }
}
