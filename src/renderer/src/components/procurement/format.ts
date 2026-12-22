import { formatCents } from '../../../../core/money'
import type {
  AlipayFlowStatus,
  OrderAlipayStatus,
  OrderRegistrationStatus,
  RegistrationRowStatus,
} from '../../../../core/statistics/procurementReconciliation'

export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—'
  return `¥${formatCents(cents)}`
}

export function signedMoney(cents: number): string {
  if (cents === 0) return '¥0.00'
  return `${cents > 0 ? '+' : '-'}¥${formatCents(Math.abs(cents))}`
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const ALIPAY_STATUS_LABELS: Record<AlipayFlowStatus, string> = {
  matched: '已匹配',
  manual: '已手工匹配',
  unmatched: '未匹配',
  cross_month_refund: '跨月退款',
  excluded: '不计入采购',
}

export const ORDER_ALIPAY_STATUS_LABELS: Record<OrderAlipayStatus, string> = {
  matched: '已匹配',
  manual: '已手工匹配',
  unmatched: '未匹配',
  no_payment: '无需匹配',
}

export const REGISTRATION_ROW_STATUS_LABELS: Record<RegistrationRowStatus, string> = {
  matched: '已匹配',
  manual: '已手工匹配',
  unmatched: '未匹配',
}

export const ORDER_REGISTRATION_STATUS_LABELS: Record<OrderRegistrationStatus, string> = {
  matched: '已登记',
  manual: '已手工匹配',
  unregistered: '待补登记',
  no_payment: '无需登记',
}

export function statusClass(status: string): string {
  return `pr-status pr-status-${status}`
}

export function matchesKeyword(keyword: string, parts: Array<string | null | undefined>): boolean {
  const query = keyword.trim().toLowerCase()
  if (!query) return true
  return parts
    .filter((part): part is string => Boolean(part))
    .join(' ')
    .toLowerCase()
    .includes(query)
}
